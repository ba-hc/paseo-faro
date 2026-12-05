/**
 * Worktrees that are ready to run. A fresh checkout has no `.env`, no `node_modules`, and every
 * dev server in it wants port 3000. When Paseo creates a worktree, Faro reads the source repo's
 * trusted `.faro/config.json` and:
 *
 *   - copies the ignored files it lists (`worktree.copyFiles`, e.g. `.env.local`), never over a file
 *     the checkout already has;
 *   - gives the worktree its own block of 10 ports (`worktree.ports`), as FARO_PORT / PORT for every
 *     agent and terminal opened in it;
 *   - runs `worktree.setup` in the background, with its result shown in the Overview panel;
 *   - runs `worktree.teardown` when the workspace is archived, then frees the ports.
 *
 * Records live in `~/.paseo/faro-state.json`, so ports and teardowns survive a daemon restart.
 */
import { copyFile, lstat, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { projectConfig, type WorktreeSetup } from "./project";
import { runShell, type ShellRun } from "./shell";
import { faroState } from "./state";
import { realUnder } from "./trust";
import { normPath } from "../shared/path";

const STATE_KEY = "worktrees";
const PORT_BASE = 4100;
const PORT_BLOCK = 10;
const PORT_SLOTS = 500;
const COPY_MAX_BYTES = 5 * 1024 * 1024;
const SETUP_TIMEOUT_MS = 15 * 60_000;

export type SetupState = { command: string; state: "running" | "ok" | "failed"; output: string; at: string; ms: number };
export type WorktreeRecord = {
  path: string;
  source: string;
  branch: string;
  port: number | null;
  copied: string[];
  missing: string[];
  setup: SetupState | null;
  teardown: string | null;
  createdAt: string;
};

const norm = normPath;

function records(): Record<string, WorktreeRecord> {
  return { ...((faroState.get(STATE_KEY) as unknown as Record<string, WorktreeRecord> | undefined) ?? {}) };
}

function save(all: Record<string, WorktreeRecord>): void {
  faroState.set(STATE_KEY, JSON.parse(JSON.stringify(all)));
}

/** Ports other tools usually hold (Vite, Postgres, Redis, the usual 8000s): a block with one is skipped. */
const WELL_KNOWN = [4200, 4321, 4443, 5000, 5001, 5173, 5432, 5500, 5672, 5900, 6006, 6379, 6443, 7000, 8000, 8008, 8080, 8081, 8443, 8888, 9000, 9001, 9090];
const holdsWellKnown = (port: number) => WELL_KNOWN.some((p) => p >= port && p < port + PORT_BLOCK);

/**
 * A stable slot for a path, probing past slots other worktrees hold, blocks with a well-known
 * port, and `skip` (blocks found busy). Exported for tests.
 */
export function portFor(path: string, taken: ReadonlySet<number>, skip: ReadonlySet<number> = new Set()): number | null {
  let h = 2166136261;
  for (const ch of norm(path)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  for (let i = 0; i < PORT_SLOTS; i++) {
    const port = PORT_BASE + ((h + i) % PORT_SLOTS) * PORT_BLOCK;
    if (!taken.has(port) && !skip.has(port) && !holdsWellKnown(port)) return port;
  }
  return null;
}

/** True when nothing on this machine listens on `port`. */
export async function portFree(port: number): Promise<boolean> {
  const { createServer } = await import("node:net");
  return await new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    // No host: the wildcard address, so a server on any interface makes it busy.
    server.listen({ port, exclusive: true }, () => server.close(() => done(true)));
  });
}

/** portFor, past blocks whose first port something outside Faro already listens on. */
export async function freePortFor(path: string, taken: ReadonlySet<number>): Promise<number | null> {
  const busy = new Set<number>();
  for (let tries = 0; tries < 20; tries++) {
    const port = portFor(path, taken, busy);
    if (port === null || (await portFree(port))) return port;
    busy.add(port);
  }
  return portFor(path, taken, busy);
}

/** The record for a folder: the worktree itself or a folder inside it. */
export function recordFor(cwd: string): WorktreeRecord | null {
  const key = norm(cwd);
  for (const [path, rec] of Object.entries(records())) if (key === path || key.startsWith(`${path}/`)) return rec;
  return null;
}

/** Environment for agents and terminals in a worktree with ports. */
export function portEnv(cwd: string): Record<string, string> {
  const rec = cwd ? recordFor(cwd) : null;
  if (!rec?.port) return {};
  return { FARO_PORT: String(rec.port), PORT: String(rec.port), FARO_PORT_END: String(rec.port + PORT_BLOCK - 1), FARO_WORKTREE: rec.path };
}

async function copyListed(source: string, dest: string, files: readonly string[]): Promise<{ copied: string[]; missing: string[] }> {
  const copied: string[] = [];
  const missing: string[] = [];
  for (const rel of files) {
    try {
      // Resolved through symlinks on both ends: a linked folder in the repo that points elsewhere
      // (`config -> ~/.ssh`) must not read a file from outside it, or write one outside the worktree.
      const [from, to] = await Promise.all([realUnder(source, rel), realUnder(dest, rel)]);
      if (!from || !to) {
        missing.push(rel);
        continue;
      }
      // lstat, not stat: a `.env.local` that is a link to your keys is not a file to copy into a
      // worktree an agent can read and commit. (The same rule boot.ts's copy has.)
      const info = await lstat(join(source, rel));
      if (!info.isFile() || info.size > COPY_MAX_BYTES) {
        missing.push(rel);
        continue;
      }
      // The checkout already has it (tracked, or made by a hook): leave it alone.
      if (await stat(to).then(() => true, () => false)) continue;
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to);
      copied.push(rel);
    } catch {
      missing.push(rel);
    }
  }
  return { copied, missing };
}

export class Bootstrap {
  private running = new Map<string, Promise<ShellRun>>();
  /** The stop switch of each running setup, so archiving its worktree doesn't leave it writing there. */
  private readonly stopping = new Map<string, AbortController>();

  private readonly onSetupDone: (rec: WorktreeRecord) => void;

  constructor(onSetupDone: (rec: WorktreeRecord) => void = () => undefined) {
    this.onSetupDone = onSetupDone;
  }

  /** `worktree.create.after`: copy, ports, then setup in the background. */
  async created(worktree: { path: string; branch: string; sourceCheckout: string }): Promise<WorktreeRecord | null> {
    const config = await projectConfig(worktree.sourceCheckout).catch(() => null);
    const setup: WorktreeSetup | null = config?.worktree ?? null;
    if (!setup) return null;
    const key = norm(worktree.path);
    const takenIn = (all: Record<string, WorktreeRecord>) =>
      new Set(Object.entries(all).filter(([k]) => k !== key).map(([, r]) => r.port).filter((p): p is number => typeof p === "number"));
    const { copied, missing } = await copyListed(worktree.sourceCheckout, worktree.path, setup.copyFiles);
    let port = setup.ports ? await freePortFor(worktree.path, takenIn(records())) : null;
    // Read the records again after the awaits: another worktree made meanwhile keeps its record
    // and its block, and nothing between here and the save yields.
    let all = records();
    // Another worktree took that block while this one was copying: pick again, past blocks that
    // something outside Faro already listens on too.
    if (port !== null && takenIn(all).has(port)) {
      port = await freePortFor(worktree.path, takenIn(all));
      // A second worktree can be made during that probe: the last pick is synchronous, and the
      // records are read once more before the save, so two records never hold one block.
      all = records();
      if (port !== null && takenIn(all).has(port)) port = portFor(worktree.path, takenIn(all));
    }
    const rec: WorktreeRecord = {
      path: worktree.path,
      source: worktree.sourceCheckout,
      branch: worktree.branch,
      port,
      copied,
      missing,
      setup: null,
      teardown: setup.teardown,
      createdAt: new Date().toISOString(),
    };
    all[key] = rec;
    save(all);
    if (setup.setup) void this.runSetup(worktree.path, setup.setup)?.catch((error) => console.error("Faro: worktree setup:", error));
    return rec;
  }

  /** Runs (or re-runs) the setup command; one run per worktree at a time. */
  runSetup(path: string, command?: string): Promise<ShellRun> | null {
    const key = norm(path);
    const inFlight = this.running.get(key);
    if (inFlight) return inFlight;
    const rec = records()[key];
    const line = command ?? rec?.setup?.command;
    if (!rec || !line) return null;
    this.update(key, { setup: { command: line, state: "running", output: "", at: new Date().toISOString(), ms: 0 } });
    const started = Date.now();
    const stop = new AbortController();
    this.stopping.set(key, stop);
    const job = runShell(rec.path, line, { timeoutMs: SETUP_TIMEOUT_MS, env: { ...portEnv(rec.path), FARO_SOURCE: rec.source }, signal: stop.signal })
      .then((run) => {
        const next = this.update(key, { setup: { command: line, state: run.ok ? "ok" : "failed", output: run.output, at: new Date().toISOString(), ms: run.ms } });
        if (next) this.onSetupDone(next);
        return run;
      })
      .catch((error: unknown) => {
        // The shell itself failing to start is still a failed setup with a reason, not a rejection
        // nobody awaits (the hook that ran it returns as soon as it starts).
        const message = error instanceof Error ? error.message : String(error);
        console.error("Faro: worktree setup:", message);
        const ms = Date.now() - started;
        const next = this.update(key, { setup: { command: line, state: "failed", output: message.slice(-4000), at: new Date().toISOString(), ms } });
        if (next) this.onSetupDone(next);
        return { command: line, ok: false, code: null, output: message, ms, timedOut: false } satisfies ShellRun;
      })
      .finally(() => {
        this.running.delete(key);
        if (this.stopping.get(key) === stop) this.stopping.delete(key);
      });
    this.running.set(key, job);
    return job;
  }

  /** `workspace.archive.after`: teardown, then the ports go back to the pool. */
  async archived(cwd: string): Promise<ShellRun | null> {
    const all = records();
    const key = Object.keys(all).find((k) => k === norm(cwd));
    if (!key) return null;
    const rec = all[key]!;
    delete all[key];
    save(all);
    // A setup still writing in a worktree that is being archived would keep its files open (Windows
    // holds them) and could start something the teardown never stops. Stop it and wait for it first.
    this.stopping.get(key)?.abort();
    const setupJob = this.running.get(key);
    if (setupJob) await setupJob.catch(() => undefined);
    if (!rec.teardown) return null;
    // The checkout may already be gone: then the teardown runs in the source repo, told which worktree it was.
    const here = await stat(rec.path).then((s) => s.isDirectory(), () => false);
    const run = await runShell(here ? rec.path : rec.source, rec.teardown, {
      timeoutMs: 5 * 60_000,
      env: { FARO_WORKTREE: rec.path, FARO_SOURCE: rec.source, ...(rec.port ? { FARO_PORT: String(rec.port), PORT: String(rec.port) } : {}) },
    });
    if (!run.ok) console.error(`Faro: teardown for ${rec.path} failed: ${run.output.slice(-400)}`);
    return run;
  }

  status(cwd: string): WorktreeRecord | null {
    return recordFor(cwd);
  }

  private update(key: string, patch: Partial<WorktreeRecord>): WorktreeRecord | null {
    const all = records();
    const rec = all[key];
    if (!rec) return null;
    all[key] = { ...rec, ...patch };
    save(all);
    return all[key]!;
  }
}
