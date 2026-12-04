/**
 * Faro 1.16 C, "Does it start?", over the sandbox in lab.ts. It makes one copy of your files as they are
 * (the last commit with every change laid over it, the way coverage does), starts your app there with
 * its own start command on a free port, waits until it says it is up, asks it for a page on this
 * computer and says whether it started (shared/boot.ts has the words and the verdicts). When it didn't
 * start it does the same in a copy of the change's base, so you know whether the change broke it.
 * Both copies are always removed, and so is every process the app started. Your own files are never written.
 *
 * Which command: `boot` in the trusted `.faro/config.json`, else a package.json `dev` or `start` script
 * through the lockfile's package manager, else Django's runserver. The daemon finds it on your folder
 * and shows it before you tap; a client never sends one. Nothing is installed or fetched.
 *
 * What the app sees: PORT and FARO_PORT (a free one), HOST=127.0.0.1, BROWSER=none, NO_COLOR=1 and no CI.
 * It may reach the network the way it does when you run it; Faro itself sends nothing anywhere and asks
 * only for pages on localhost, 127.0.0.1 or ::1. Files `worktree.copyFiles` lists (an `.env.local`) are
 * copied into the copy, never over a file it has.
 *
 * It starts only from a tap, one run per repository through the lab's gate.
 */
import { randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import {
  PAGE_TIMEOUT_MS,
  PORT_TAKEN,
  bootTellText,
  bootWhy,
  configuredAddress,
  detectBoot,
  fillPort,
  findAddresses,
  judgeBoot,
  lastLines,
  originOf,
  pickErrors,
  readyMatches,
  readyRegex,
  usesPort,
  type BootAddress,
  type BootPage,
  type BootSetup,
  type BootVerdict,
  type PageError,
  type ReadyBy,
  type Vars,
} from "../shared/boot";
import { bootRecord, bootRun, bootState, bootStop, bootTell, type BootResult } from "../shared/boot-contracts";
import { overlayOf } from "../shared/lab";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { git } from "./git";
import { baseRef } from "./hardchecks";
import { LabGate, createSandbox, repoTop, treeOfCommit } from "./lab";
import { Stopped, changesSince } from "./lab-run";
import { insideRepo, projectConfig } from "./project";
import { fixDepsOf } from "./review-wire";
import { runShell, type ShellRun } from "./shell";
import { faroState } from "./state";
import { trustState } from "./trust";

export type BootRecord = BootResult;

/** More changed files than this aren't copied into a throwaway folder (coverage's and Prove's limit too). */
const MAX_CHANGES = 2000;
/** The same cap bootstrap.ts puts on the files it copies into a worktree. */
const COPY_MAX_BYTES = 5 * 1024 * 1024;
/** How much of what it printed is kept to read: the end of it. */
const LOG_KEEP = 256 * 1024;
const BODY_MAX = 256 * 1024;
const LINES_KEPT = 12;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const halt = (ctx: { stopped?: () => boolean; signal?: AbortSignal }): void => {
  if (ctx.stopped?.() || ctx.signal?.aborted) throw new Stopped();
};

// ── The command ────────────────────────────────────────────────────────────────────────────────

async function text(path: string, max = 512 * 1024): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > max) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** The folder's own virtual environment's Python, relative to it, when it has one. */
async function venvPython(cwd: string): Promise<string | null> {
  const win = process.platform === "win32";
  for (const dir of [".venv", "venv"]) {
    if (await exists(join(cwd, dir, win ? "Scripts" : "bin", win ? "python.exe" : "python"))) return win ? `${dir}\\Scripts\\python` : `${dir}/bin/python`;
  }
  return null;
}

/** How the repo's own files say to start the app, or null. Nothing but a dev or start script and Django is guessed. */
export async function detectedBoot(cwd: string): Promise<BootSetup | null> {
  const managePy = await exists(join(cwd, "manage.py"));
  const packageJson = await text(join(cwd, "package.json"));
  // Nothing to look for: no need to ask git where the repository's top is (the panel asks every few seconds).
  if (!managePy && !packageJson) return null;
  const lockfilesIn = async (dir: string): Promise<string[]> => {
    const found: string[] = [];
    for (const name of ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]) if (await exists(join(dir, name))) found.push(name);
    return found;
  };
  // A monorepo's lockfile is at the top, not in the package's folder.
  let lockfiles = packageJson ? await lockfilesIn(cwd) : [];
  if (packageJson && !lockfiles.length) {
    const top = (await repoTop(cwd))?.top;
    if (top && normPath(top) !== normPath(cwd)) lockfiles = await lockfilesIn(top);
  }
  const python = managePy ? await venvPython(cwd) : null;
  return detectBoot({ packageJson, lockfiles, managePy, ...(python ? { python } : {}) });
}

/**
 * What Start it would run here, and why there is nothing when there isn't. The same rule as the project
 * check and coverage: `.faro` files you haven't trusted mean no command at all (a detected one would run
 * something other than what the trust card shows). A trusted config's `boot` beats a detected command,
 * and a `boot` the config has but Faro refused (an address off this computer…) means nothing runs.
 */
export async function bootSetup(cwd: string): Promise<{ setup: BootSetup | null; why: string | null }> {
  if (!cwd || !isAbsolute(cwd)) return { setup: null, why: bootWhy.noCommand };
  const state = await trustState(cwd);
  if ((state.files.length || state.oversized.length) && !state.trusted) return { setup: null, why: bootWhy.untrusted };
  const config = await projectConfig(cwd);
  if (config?.boot) return { setup: { ...config.boot, source: ".faro/config.json → boot" }, why: null };
  if (config?.refused.some((r) => r.startsWith("boot."))) return { setup: null, why: bootWhy.badConfig };
  const found = await detectedBoot(cwd);
  return found ? { setup: found, why: null } : { setup: null, why: bootWhy.noCommand };
}

// ── Ports and pages ────────────────────────────────────────────────────────────────────────────

/** A port nothing on this computer listens on, asked of the system (and given back at once). */
function freePort(): Promise<number | null> {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(null));
    // No host: the wildcard address, so a port that is free here is free on every interface.
    server.listen({ port: 0 }, () => {
      const at = server.address();
      const port = at && typeof at === "object" ? at.port : null;
      server.close(() => done(port));
    });
  });
}

/** Whether something accepts a connection on this port, on 127.0.0.1 or ::1. */
function answers(port: number, timeoutMs = 300): Promise<boolean> {
  const one = (host: string) =>
    new Promise<boolean>((done) => {
      const socket = connect({ host, port });
      const end = (ok: boolean) => {
        socket.destroy();
        done(ok);
      };
      socket.setTimeout(timeoutMs, () => end(false));
      socket.once("connect", () => end(true));
      socket.once("error", () => end(false));
    });
  return Promise.all([one("127.0.0.1"), one("::1")]).then(([a, b]) => a || b);
}

/** After the process is stopped: nothing may answer on its ports. False when something still does after a few seconds. */
async function released(ports: readonly number[]): Promise<boolean> {
  const end = Date.now() + 3000;
  for (;;) {
    const open = await Promise.all(ports.map((p) => answers(p)));
    if (!open.some(Boolean)) return true;
    if (Date.now() > end) return false;
    await sleep(150);
  }
}

type Answer = { status: number | null; error: PageError | null };

/** One GET to an IP on this computer: no redirect is followed, and the body is read (to a limit) so the app sees a normal request. */
function get(ip: string, port: number, hostHeader: string, path: string, signal: AbortSignal | undefined): Promise<Answer> {
  return new Promise((done) => {
    // A Stop that landed before this request was set up must not wait out its timeout.
    if (signal?.aborted) return done({ status: null, error: "other" });
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (a: Answer): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      done(a);
    };
    const req = request(
      { host: ip, port, path, method: "GET", agent: false, headers: { host: hostHeader, accept: "text/html,application/json;q=0.9,*/*;q=0.8", "user-agent": "Faro-boot-check", connection: "close" } },
      (res) => {
        const status = res.statusCode ?? null;
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > BODY_MAX) res.destroy();
        });
        // A body cut short still came with a status: that is the answer.
        res.on("end", () => finish({ status, error: null }));
        res.on("close", () => finish({ status, error: null }));
        res.on("error", () => finish({ status, error: null }));
      },
    );
    const onAbort = (): void => {
      req.destroy();
      finish({ status: null, error: "other" });
    };
    timer = setTimeout(() => {
      req.destroy();
      finish({ status: null, error: "timeout" });
    }, PAGE_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (error: NodeJS.ErrnoException) => {
      const reset = error.code === "ECONNRESET" || error.code === "EPIPE" || /hang up|aborted/i.test(error.message);
      finish({ status: null, error: error.code === "ECONNREFUSED" ? "refused" : reset ? "reset" : "other" });
    });
    req.end();
  });
}

/**
 * One page, asked on this computer only: `localhost` is tried as 127.0.0.1 and then ::1, and the other two
 * hosts as themselves. A request that timed out is asked once more: the first one to a dev server often pays for compiling.
 */
async function askPage(address: BootAddress, path: string, signal: AbortSignal | undefined): Promise<BootPage> {
  const ips = address.host === "localhost" ? ["127.0.0.1", "::1"] : address.host === "[::1]" ? ["::1"] : ["127.0.0.1"];
  const started = Date.now();
  let last: Answer = { status: null, error: "refused" };
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const ip of ips) {
      last = await get(ip, address.port, `${address.host}:${address.port}`, path, signal);
      if (last.error !== "refused") break;
    }
    if (last.error !== "timeout") break;
  }
  return { path, status: last.status, ms: Math.max(0, Date.now() - started), error: last.error };
}

// ── What it printed ────────────────────────────────────────────────────────────────────────────

/**
 * The process's output goes to a file outside the copy, which is read as it grows: `runShell` hands the
 * output back only when the process ends, and a server doesn't end. The file is removed afterwards.
 */
class LogTail {
  readonly path: string;
  private offset = 0;

  constructor(path: string) {
    this.path = path;
  }

  /** What was written since the last read (at most the last 256 KB of it). */
  async read(): Promise<string> {
    let handle;
    try {
      handle = await open(this.path, "r");
      const { size } = await handle.stat();
      if (size <= this.offset) return "";
      const from = Math.max(this.offset, size - LOG_KEEP);
      const buffer = Buffer.alloc(size - from);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
      this.offset = size;
      return buffer.subarray(0, bytesRead).toString("utf8");
    } catch {
      return "";
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async remove(): Promise<void> {
    await rm(this.path, { force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}

/** Removes logs a daemon that crashed in the middle of a run left in the temp folder: those over an hour old. Returns how many went. */
export async function sweepBootLogs(opts: { tmp?: string; now?: number; maxAgeMs?: number } = {}): Promise<number> {
  const dir = opts.tmp ?? tmpdir();
  const now = opts.now ?? Date.now();
  let removed = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!/^faro-boot-[0-9a-f]{12}\.log$/.test(name)) continue;
    const info = await stat(join(dir, name)).catch(() => null);
    if (!info?.isFile() || now - info.mtimeMs < (opts.maxAgeMs ?? 60 * 60_000)) continue;
    await rm(join(dir, name), { force: true }).then(() => void removed++, () => undefined);
  }
  return removed;
}

/** `command` with its output sent to the log, or null when the path can't be quoted the same way in the shell or the line gets too long. */
export function toLog(command: string, path: string, platform: string = process.platform): string | null {
  // What the shell would read as more than the name inside its quotes: cmd's % ^ ! and quote, sh's single quote.
  if (platform === "win32" ? /["%^&|<>!\r\n]/.test(path) : /['\r\n]/.test(path)) return null;
  const quoted = platform === "win32" ? `"${path}"` : `'${path}'`;
  const line = `(${command}) > ${quoted} 2>&1`;
  return line.length <= 400 ? line : null;
}

const capped = (s: string): string => (s.length > LOG_KEEP ? s.slice(-LOG_KEEP) : s);
/** Only the lines that are finished: a line that is still being written may hold half an address. */
const finished = (s: string): string => s.slice(0, s.lastIndexOf("\n") + 1);

/** Where the copy was, in what it printed, as `<copy>`: the lines say what failed, not where Faro put the copy. */
async function withoutCopy(output: string, dirs: readonly string[]): Promise<string> {
  const forms = new Set<string>();
  for (const dir of dirs) {
    const real = await realpath(dir).catch(() => "");
    for (const d of [dir, real]) {
      if (d.length < 4) continue;
      forms.add(d);
      forms.add(d.replace(/\\/g, "/"));
      forms.add(d.replace(/\//g, "\\"));
    }
  }
  let out = output;
  // The longest first: the folder it ran in is inside the copy's.
  for (const form of [...forms].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), process.platform === "win32" ? "gi" : "g"), "<copy>");
  return out;
}

// ── Files the repo lists for a worktree ────────────────────────────────────────────────────────

/**
 * Copies the files `worktree.copyFiles` lists from your folder into the copy (an `.env.local` is in no
 * commit), never over a file the copy already has and never through a link into your folder. Returns
 * the ones that couldn't be: not in your folder, not a file, over the size cap.
 */
async function copyListed(from: string, to: string, files: readonly string[], links: readonly string[]): Promise<string[]> {
  const missing: string[] = [];
  for (const rel of files) {
    if (!insideRepo(rel)) {
      missing.push(rel);
      continue;
    }
    const source = join(from, rel);
    const dest = join(to, rel);
    try {
      const info = await lstat(source);
      if (!info.isFile() || info.size > COPY_MAX_BYTES || links.some((l) => normPath(dest).startsWith(`${normPath(l)}/`))) {
        missing.push(rel);
        continue;
      }
      // The copy already has it (the commit carries it): leave it alone.
      if (await lstat(dest).then(() => true, () => false)) continue;
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(source, dest);
    } catch {
      missing.push(rel);
    }
  }
  return missing;
}

// ── One start ──────────────────────────────────────────────────────────────────────────────────

export type BootCtx = {
  cwd: string;
  setup: BootSetup;
  /** What the job is doing now: "copy", "start", "wait" (for an address) or "ask" (for a page), and whether it is on the base. */
  step?: (code: string, detail: string, base: boolean) => void;
  stopped?: () => boolean;
  /** Aborted by a Stop: the app and everything it started are killed at once. */
  signal?: AbortSignal;
};

type Outcome = {
  verdict: BootVerdict;
  why: string;
  vars: Vars;
  secs: number;
  readyBy: ReadyBy | null;
  url: string | null;
  pages: BootPage[];
  lines: string[];
  code: number | null;
  left: boolean;
};

type Start = { ctx: BootCtx; dir: string; dirs: readonly string[]; missing: readonly string[]; base: boolean };

/**
 * Starts the app in `dir` and says what happened. Waits for a ready signal (an address it prints, a
 * configured pattern, or its port answering), asks for each page, then kills the process tree and
 * checks that nothing still answers on its port.
 */
async function startIn(s: Start): Promise<Outcome> {
  const { ctx } = s;
  const setup = ctx.setup;
  const step = (code: string, detail = ""): void => ctx.step?.(code, detail.slice(0, 200), s.base);
  const none = (verdict: BootVerdict, why: string): Outcome => ({ verdict, why, vars: {}, secs: 0, readyBy: null, url: null, pages: [], lines: [], code: null, left: false });

  const port = await freePort();
  if (port === null) return none("inconclusive", bootWhy.noPort);
  // Where it should listen when the config says: a port in the address that isn't `$PORT` is the app's own, and must be free.
  const expected = setup.url ? configuredAddress(setup.url, port) : null;
  const watch = expected?.port ?? port;
  if (expected && !usesPort(setup.url ?? "") && (await answers(expected.port))) return none("inconclusive", bootWhy.portTaken);

  const log = new LogTail(join(tmpdir(), `faro-boot-${randomBytes(6).toString("hex")}.log`));
  const command = fillPort(setup.command, port);
  const line = toLog(command, log.path) ?? command;
  const redirected = line !== command;
  const stopper = new AbortController();
  const relay = (): void => stopper.abort();
  ctx.signal?.addEventListener("abort", relay, { once: true });
  // `CI` is unset, not empty: a tool that asks whether it runs in CI must be told no.
  const env = { PORT: String(port), FARO_PORT: String(port), HOST: "127.0.0.1", BROWSER: "none", NO_COLOR: "1", PYTHONUNBUFFERED: "1", CI: undefined as unknown as string };
  const started = Date.now();
  const deadline = started + setup.seconds * 1000;
  const running: Promise<ShellRun> = runShell(s.dir, line, { timeoutMs: setup.seconds * 1000 + 120_000, env, signal: stopper.signal, keep: 64 * 1024, tail: 6000 });
  let ended: ShellRun | null = null;
  // A shell that couldn't be started at all rejects: the `finally` below still awaits it, so this
  // observer must not leave a second, unhandled rejection behind.
  void running.then(
    (r) => void (ended = r),
    () => undefined,
  );

  try {
    halt(ctx);
    step("start");
    const re = setup.ready ? readyRegex(setup.ready) : null;
    let output = "";
    let readyBy: ReadyBy | null = null;
    let printed: BootAddress | null = null;
    let exited = false;
    step("wait", expected ? originOf(expected) : `http://127.0.0.1:${port}`);
    for (let tick = 0; ; tick++) {
      halt(ctx);
      const gone = ended !== null;
      output = capped(output + (await log.read()));
      const late = gone || Date.now() >= deadline;
      const seen = late ? output : finished(output);
      // With an address in the config, only that one counts: a dev server may print several.
      const found = findAddresses(seen).find((a) => !expected || a.port === expected.port) ?? null;
      if (found) {
        printed = found;
        readyBy = "url";
        break;
      }
      if (re && readyMatches(re, seen)) {
        readyBy = "pattern";
        break;
      }
      if (tick % 2 === 0 && (await answers(watch))) {
        readyBy = "port";
        break;
      }
      if (gone) {
        exited = true;
        break;
      }
      if (late) break;
      await sleep(200);
    }
    const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
    const code = exited ? ((ended as ShellRun | null)?.code ?? null) : null;

    let pages: BootPage[] = [];
    let target: BootAddress | null = null;
    if (readyBy) {
      target = expected ?? printed ?? { host: "127.0.0.1", port, path: "/" };
      for (const path of setup.paths.length ? setup.paths : [target.path]) {
        halt(ctx);
        step("ask", path);
        pages.push(await askPage(target, path, ctx.signal));
      }
      // What the requests made it print (a stack for a page that threw) lands in the log a moment later.
      await sleep(300);
      output = capped(output + (await log.read()));
    }

    // Everything it started goes now, and nothing may be left listening.
    stopper.abort();
    const last = await running;
    // A Stop that came while it ended is a Stop: what the killed process left isn't an answer.
    halt(ctx);
    if (!redirected && !output) output = last.output;
    const left = !(await released([...new Set([port, watch, ...(printed ? [printed.port] : [])])]));

    const shown = await withoutCopy(output, s.dirs);
    const errors = pickErrors(shown);
    const judged = judgeBoot({ ready: readyBy !== null, exited, code, seconds: setup.seconds, pages, errors, portBusy: !readyBy && PORT_TAKEN.test(shown), missing: s.missing });
    const lines = (errors.length ? errors : judged.verdict === "no-start" ? lastLines(shown) : []).slice(0, LINES_KEPT);
    return { ...judged, secs, readyBy, url: target ? originOf(target) : null, pages, lines, code, left };
  } finally {
    ctx.signal?.removeEventListener("abort", relay);
    stopper.abort();
    // The log is ours to remove whether the shell ended cleanly or its promise rejected.
    try {
      await running;
    } catch {
      // The rejection already came from the body's own await, or the run is failing; either way
      // the answer is above and the log still goes.
    } finally {
      await log.remove();
    }
  }
}

// ── The check ──────────────────────────────────────────────────────────────────────────────────

export type BootBaseCore = { commit: string; verdict: BootVerdict; why: string; vars: Vars; secs: number; lines: string[] };

export type BootCore = Outcome & {
  /** The same on the change's base, when it didn't start. */
  base: BootBaseCore | null;
  /** Why the base wasn't tried (a sentence), when it would have been. */
  baseWhy: string | null;
  /** The id of the files it ran on. */
  tree: string | null;
};

/**
 * The check: a copy of your files as they are, the app started in it, and, when it doesn't start, a copy
 * of the change's base and the same there. The setup is the caller's: found on your folder, never sent
 * by a client. A Stop during the first start throws `Stopped`; during the base it leaves the first answer.
 */
export async function bootWith(ctx: BootCtx): Promise<BootCore> {
  const none = (why: string, more: Partial<BootCore> = {}): BootCore => ({ verdict: "inconclusive", why, vars: {}, secs: 0, readyBy: null, url: null, pages: [], lines: [], code: null, left: false, base: null, baseWhy: null, tree: null, ...more });
  halt(ctx);
  const head = (await git(ctx.cwd, ["rev-parse", "HEAD"]).catch(() => "")).trim();
  if (!/^[0-9a-f]{40}$/i.test(head)) return none(bootWhy.noCommit);
  const changes = await changesSince(ctx.cwd, head);
  if (changes.length > MAX_CHANGES) return none(bootWhy.tooMany);

  ctx.step?.("copy", "", false);
  const sandbox = await createSandbox(ctx.cwd, head);
  let main: Outcome;
  let tree: string | null;
  let missing: string[];
  try {
    // Your files as they are: the last commit with every change laid over it.
    await sandbox.overlay(overlayOf(changes));
    tree = await sandbox.tree();
    missing = await copyListed(ctx.cwd, sandbox.runDir, (await projectConfig(ctx.cwd).catch(() => null))?.worktree?.copyFiles ?? [], sandbox.links);
    main = await startIn({ ctx, dir: sandbox.runDir, dirs: [sandbox.runDir, sandbox.dir], missing, base: false });
  } finally {
    await sandbox.dispose();
  }

  let base: BootBaseCore | null = null;
  let baseWhy: string | null = null;
  if (main.verdict === "no-start") {
    const commit = await baseRef(ctx.cwd);
    if (!commit) baseWhy = bootWhy.noMain;
    else if (tree && (await treeOfCommit(ctx.cwd, commit)) === tree) baseWhy = bootWhy.unchanged;
    else {
      try {
        halt(ctx);
        ctx.step?.("copy", "", true);
        const old = await createSandbox(ctx.cwd, commit);
        try {
          await copyListed(ctx.cwd, old.runDir, (await projectConfig(ctx.cwd).catch(() => null))?.worktree?.copyFiles ?? [], old.links);
          const o = await startIn({ ctx, dir: old.runDir, dirs: [old.runDir, old.dir], missing, base: true });
          base = { commit: commit.slice(0, 12), verdict: o.verdict, why: o.why, vars: o.vars, secs: o.secs, lines: o.lines };
        } finally {
          await old.dispose();
        }
      } catch (error) {
        if (!(error instanceof Stopped)) throw error;
        baseWhy = bootWhy.baseStopped;
      }
    }
  }
  return { ...main, base, baseWhy, tree };
}

// ── The last result for each folder ────────────────────────────────────────────────────────────

const RESULTS_KEY = "bootResults";
const FOLDERS_KEPT = 20;

const stored = (): Record<string, unknown> => {
  const value: unknown = faroState.get(RESULTS_KEY);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
};

/** Notes a result for the folder. Only the latest is kept, for the 20 folders last checked. */
export function noteBoot(cwd: string, record: BootRecord): void {
  const all = stored();
  all[normPath(cwd)] = record;
  const keys = Object.keys(all);
  if (keys.length > FOLDERS_KEPT) {
    const at = (key: string): string => String((all[key] as { at?: unknown } | undefined)?.at ?? "");
    for (const key of keys.sort((a, b) => (at(a) < at(b) ? -1 : 1)).slice(0, keys.length - FOLDERS_KEPT)) delete all[key];
  }
  faroState.set(RESULTS_KEY, JSON.parse(JSON.stringify(all)));
}

/**
 * The last result for a folder, with `tree`: the id of the files it ran on (`treeOf` in lab.ts). The
 * result is about those files; compare `tree` with `treeOf(cwd)` to know whether they are still the ones.
 * `verdict` is "starts", "page-fails", "no-start" or "inconclusive"; `base` says whether it started before.
 */
export function latestBoot(cwd: string): BootRecord | null {
  const parsed = bootRecord.safeParse(stored()[normPath(cwd)]);
  return parsed.success ? parsed.data : null;
}

// ── Wired to the daemon ────────────────────────────────────────────────────────────────────────

type Job = { startedAt: string; step: { code: string; detail: string; base: boolean }; stopRequested: boolean; abort: AbortController };

export type BootDeps = {
  /** The lab's gate, so a boot check and a lab job share its limits. Without one, one run at a time. */
  gate?: LabGate;
};

export type BootWire = { dispose(): void };

const firstLine = (e: unknown): string => redactSecrets((e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "").slice(0, 300);
const busy = (status: unknown): boolean => status === "running" || status === "initializing";

export function registerBoot(server: PluginServerContext, deps: BootDeps = {}): BootWire {
  const gate = deps.gate ?? new LabGate(1);
  const jobs = new Map<string, Job>();
  let disposed = false;
  // Once, as Faro starts: what an earlier daemon that was killed mid-run left behind.
  void sweepBootLogs().catch(() => undefined);

  /** Runs `work` as the folder's job: one per repository through the lab's gate, polled by the panel. */
  const start = async (cwd: string, work: (job: Job) => Promise<void>): Promise<{ ok: boolean; message: string }> => {
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    const at = await repoTop(cwd);
    // The daemon may have started disposing while git was answering: don't begin a run for it.
    if (disposed) return { ok: false, message: "Faro is restarting." };
    if (!at) return { ok: false, message: "This folder isn't in a git repository, so there is nothing to copy." };
    const key = normPath(cwd);
    if (jobs.has(key)) return { ok: false, message: "Faro is already starting the app here." };
    const release = gate.acquire(at.top);
    if (typeof release === "string") return { ok: false, message: release };
    const job: Job = { startedAt: new Date().toISOString(), step: { code: "copy", detail: "", base: false }, stopRequested: false, abort: new AbortController() };
    jobs.set(key, job);
    void work(job)
      .catch((error) => {
        if (!(error instanceof Stopped)) console.error("Faro: boot:", error);
      })
      .finally(() => {
        jobs.delete(key);
        release();
      });
    return { ok: true, message: "Starting your app in a throwaway copy. Your files aren't touched." };
  };

  /** A result, kept within the card's own limits so a long command or line can't make it unreadable. */
  const keep = (cwd: string, o: { setup: BootSetup; at: string }, core: BootCore): void => {
    const record: BootRecord = {
      at: o.at,
      command: redactSecrets(o.setup.command).slice(0, 400),
      source: o.setup.source.slice(0, 200),
      seconds: o.setup.seconds,
      verdict: core.verdict,
      why: core.why.slice(0, 400),
      vars: core.vars,
      secs: core.secs,
      readyBy: core.readyBy,
      url: core.url ? core.url.slice(0, 200) : null,
      pages: core.pages.slice(0, 3).map((p) => ({ ...p, path: redactSecrets(p.path).slice(0, 200) })),
      lines: core.lines.slice(0, LINES_KEPT).map((l) => redactSecrets(l).slice(0, 300)),
      code: core.code,
      left: core.left,
      base: core.base ? { ...core.base, why: core.base.why.slice(0, 400), lines: core.base.lines.slice(0, LINES_KEPT).map((l) => redactSecrets(l).slice(0, 300)) } : null,
      baseWhy: core.baseWhy,
      tree: core.tree,
      canTell: false,
    };
    record.canTell = bootTellText(record) !== null;
    try {
      noteBoot(cwd, bootRecord.parse(record));
    } catch (error) {
      console.error("Faro: boot result:", error);
    }
  };

  const ctxOf = (cwd: string, setup: BootSetup, job: Job): BootCtx => ({
    cwd,
    setup,
    step: (code, detail, base) => void (job.step = { code, detail, base }),
    stopped: () => job.stopRequested || disposed,
    // A Stop kills the app in progress; it doesn't wait for it.
    signal: job.abort.signal,
  });

  server.handle(bootRun, async ({ cwd }) => {
    if (!isAbsolute(cwd)) return { ok: false, message: "The folder must be an absolute path." };
    // You tapped Start it with the command in view on the Checks tab: it is found again here, on the daemon.
    const { setup, why } = await bootSetup(cwd).catch(() => ({ setup: null as BootSetup | null, why: bootWhy.noCommand as string | null }));
    if (!setup) return { ok: false, message: why ?? bootWhy.noCommand };
    return start(cwd, async (job) => {
      const meta = { setup, at: new Date().toISOString() };
      try {
        keep(cwd, meta, await bootWith(ctxOf(cwd, setup, job)));
      } catch (error) {
        if (error instanceof Stopped) return;
        // A copy that couldn't be made (no git, a full disk) is an answer too, in words.
        keep(cwd, meta, { verdict: "inconclusive", why: `Faro couldn't finish: ${firstLine(error)}`, vars: {}, secs: 0, readyBy: null, url: null, pages: [], lines: [], code: null, left: false, base: null, baseWhy: null, tree: null });
        throw error;
      }
    });
  });

  server.handle(bootStop, async ({ cwd }) => {
    const job = jobs.get(normPath(cwd));
    if (!job) return { ok: false, message: "Nothing is running here." };
    job.stopRequested = true;
    // The app in progress is killed now, with every process it started, its copy removed, and the run ends.
    job.abort.abort();
    return { ok: true, message: "Stopping." };
  });

  server.handle(bootState, async ({ cwd }) => {
    const found = await bootSetup(cwd).catch(() => ({ setup: null as BootSetup | null, why: bootWhy.noCommand as string | null }));
    const job = jobs.get(normPath(cwd)) ?? null;
    return {
      setup: found.setup ? { command: found.setup.command, source: found.setup.source, seconds: found.setup.seconds, url: found.setup.url, paths: found.setup.paths } : null,
      why: found.setup ? null : found.why,
      job: job ? { startedAt: job.startedAt, step: job.step, stopping: job.stopRequested } : null,
      result: latestBoot(cwd),
    };
  });

  // Tell the agent: the verdict, the error lines and whether it started before, sent now or queued for the end of its turn.
  server.handle(bootTell, async ({ cwd, agentId }, { paseo }: { paseo: PaseoApi }) => {
    const result = latestBoot(cwd);
    if (!result) return { ok: false, message: "There is no result to send.", queued: false };
    const body = bootTellText(result);
    if (!body) return { ok: false, message: "This result has nothing to tell the agent.", queued: false };
    // Through the same send and queue Fix and the lab's Tell use.
    const via = fixDepsOf(paseo);
    const message = redactSecrets(body);
    try {
      const agent = await via.agent(agentId);
      if (!agent) return { ok: false, message: "That agent is gone.", queued: false };
      if (!busy(agent.status)) {
        await via.send(agentId, message);
        return { ok: true, queued: false, message: "Sent to the agent." };
      }
      if ((await via.queue.read(agentId)).includes(message)) return { ok: true, queued: true, message: "That is already queued for the agent." };
      await via.queue.add(agentId, message);
      return { ok: true, queued: true, message: "Queued for when the turn ends." };
    } catch (error) {
      return { ok: false, message: firstLine(error) || "Couldn't reach the agent.", queued: false };
    }
  });

  return {
    dispose() {
      disposed = true;
      for (const job of jobs.values()) {
        job.stopRequested = true;
        job.abort.abort();
      }
    },
  };
}
