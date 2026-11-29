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
import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { projectConfig, type WorktreeSetup } from "./project";
import { runShell, type ShellRun } from "./shell";
import { faroState } from "./state";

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

const norm = (p: string) => {
  const slashed = p.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
};

function records(): Record<string, WorktreeRecord> {
  return { ...((faroState.get(STATE_KEY) as unknown as Record<string, WorktreeRecord> | undefined) ?? {}) };
}

function save(all: Record<string, WorktreeRecord>): void {
  faroState.set(STATE_KEY, JSON.parse(JSON.stringify(all)));
}

/** A stable slot for a path, probing past slots other worktrees hold. Exported for tests. */
export function portFor(path: string, taken: ReadonlySet<number>): number | null {
  let h = 2166136261;
  for (const ch of norm(path)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  for (let i = 0; i < PORT_SLOTS; i++) {
    const port = PORT_BASE + ((h + i) % PORT_SLOTS) * PORT_BLOCK;
    if (!taken.has(port)) return port;
  }
  return null;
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
    const from = join(source, rel);
    const to = join(dest, rel);
    try {
      const info = await stat(from);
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

  private readonly onSetupDone: (rec: WorktreeRecord) => void;

  constructor(onSetupDone: (rec: WorktreeRecord) => void = () => undefined) {
    this.onSetupDone = onSetupDone;
  }

  /** `worktree.create.after`: copy, ports, then setup in the background. */
  async created(worktree: { path: string; branch: string; sourceCheckout: string }): Promise<WorktreeRecord | null> {
    const config = await projectConfig(worktree.sourceCheckout).catch(() => null);
    const setup: WorktreeSetup | null = config?.worktree ?? null;
    if (!setup) return null;
    const all = records();
    const key = norm(worktree.path);
    const taken = new Set(Object.entries(all).filter(([k]) => k !== key).map(([, r]) => r.port).filter((p): p is number => typeof p === "number"));
    const { copied, missing } = await copyListed(worktree.sourceCheckout, worktree.path, setup.copyFiles);
    const rec: WorktreeRecord = {
      path: worktree.path,
      source: worktree.sourceCheckout,
      branch: worktree.branch,
      port: setup.ports ? portFor(worktree.path, taken) : null,
      copied,
      missing,
      setup: null,
      teardown: setup.teardown,
      createdAt: new Date().toISOString(),
    };
    all[key] = rec;
    save(all);
    if (setup.setup) void this.runSetup(worktree.path, setup.setup);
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
    const job = runShell(rec.path, line, { timeoutMs: SETUP_TIMEOUT_MS, env: { ...portEnv(rec.path), FARO_SOURCE: rec.source } })
      .then((run) => {
        const next = this.update(key, { setup: { command: line, state: run.ok ? "ok" : "failed", output: run.output, at: new Date().toISOString(), ms: run.ms } });
        if (next) this.onSetupDone(next);
        return run;
      })
      .finally(() => this.running.delete(key));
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
