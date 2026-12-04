/**
 * The optional native git sidecar: one `faro-native` process per daemon instead of a `git`
 * process per read (260–296 ms each cold on Windows). `server/git.ts` asks it first and falls
 * back to the CLI whenever anything is off, so a missing, stale, crashing or disagreeing binary
 * costs speed, never correctness.
 *
 * The binary is opened lazily. Before the first use its SHA-256 is checked against
 * `native/faro-native/manifest.json`; a mismatch or a missing entry leaves the sidecar off.
 * Requests time out, one crash is restarted, and the immutable reads (`head`, `top`) are compared
 * with the CLI in the background for their first three answers: an op that ever disagrees is
 * disabled for the rest of the process. The comparison never sits on the caller's path, and a
 * mutable read (`status`, `summary`, `ls_files`, `hash_files`) is never compared at all: another
 * agent editing between the two reads would look like a disagreement and turn it off for good.
 *
 * `FARO_NATIVE=0` forces the CLI. `FARO_NATIVE_BIN` points at another build (a fake `node`
 * script in tests works: `.js`/`.mjs`/`.cjs` is run with the current Node), and
 * `FARO_NATIVE_MANIFEST` at another manifest.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, readFile, stat } from "node:fs/promises";
import type { Socket } from "node:net";
import { homedir } from "node:os";
import { createInterface, type Interface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { normPath } from "../shared/path";

const exec = promisify(execFile);
let root: string | null | undefined;

/**
 * The plugin folder, found on first use and never at load: the daemon evaluates the server bundle
 * away from the checkout, where `import.meta.url` is undefined. Beside this file first (sources and
 * tests), then the path the daemon config names for `faro`; null leaves the sidecar off.
 */
function pluginRoot(): string | null {
  if (root !== undefined) return root;
  root = null;
  try {
    const url: unknown = import.meta.url;
    if (typeof url === "string" && url.startsWith("file:")) {
      const near = resolve(dirname(fileURLToPath(url)), "..");
      if (existsSync(join(near, "native", "faro-native"))) return (root = near);
    }
  } catch {
    // no module URL in this host: ask the config below
  }
  try {
    const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
    const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { plugins?: Record<string, { path?: unknown }> };
    const path = config.plugins?.faro?.path;
    if (typeof path === "string" && path) root = path;
  } catch {
    // no readable config: the CLI does every read
  }
  return root;
}
const PARITY_CALLS = 3;
const TIMEOUT_MS = 8000;
const PING_MS = 3000;
const MAX_STDERR = 4096;

/**
 * 1.25: `rev_count` (rev-list --count HEAD), `diff_numstat` (diff --numstat HEAD), `log_touches` (how
 * often each path changed in the last N commits) and `merkle_root` (one hash for the worktree). An
 * older sidecar that lacks one answers with an error, and every caller falls back to the CLI.
 * 1.27: `common_dir` (the repository's shared git folder, the same for every linked worktree).
 */
export type NativeOp = "ping" | "head" | "top" | "status" | "ls_files" | "hash_files" | "summary" | "rev_count" | "diff_numstat" | "log_touches" | "merkle_root" | "common_dir";

export type NativeStatus = {
  /** The binary passed its manifest check and has not been disabled since. */
  enabled: boolean;
  bin: string | null;
  version: string | null;
  running: boolean;
  /** Unexpected exits followed by a restart. */
  restarts: number;
  /** Ops that disagreed with the CLI, or that failed too often, and now always use the CLI. */
  disabledOps: string[];
  reason: string | null;
};

type Entry = { path: string; code: string };

type Proc = {
  child: ChildProcess;
  generation: number;
  /** The reader on the child's stdout, closed with the process. */
  lines?: Interface;
};

type Pending = {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let inspected = false;
let inspecting: Promise<boolean> | null = null;
let enabled = false;
let reason: string | null = null;
let binPath: string | null = null;
let version: string | null = null;
let proc: Proc | null = null;
let starting: Promise<void> | null = null;
let generation = 0;
let restarts = 0;
let sequence = 0;
let stderr = "";
const pending = new Map<number, Pending>();
const disabledOps = new Set<string>();
const parity = new Map<string, number>();

const isScript = (path: string): boolean => /\.(?:c|m)?js$/i.test(path);
const arch = (): string => `${process.platform}-${process.arch}`;
const exe = (): string => (process.platform === "win32" ? "faro-native.exe" : "faro-native");
const forcedOff = (): boolean => process.env.FARO_NATIVE === "0";

function defaultBin(): string | null {
  const base = pluginRoot();
  return base ? join(base, "native", "faro-native", "bin", arch(), exe()) : null;
}

type BinEntry = { sha256?: string; version?: string };

/** A manifest can be `{"binaries":{"linux-arm64":{...}}}` or the same table at the top level. */
function manifestEntry(manifest: any, key: string): BinEntry | null {
  const table = manifest?.binaries ?? manifest;
  const value = table?.[key];
  if (typeof value === "string") return { sha256: value };
  if (value && typeof value === "object" && typeof value.sha256 === "string") return value as BinEntry;
  return null;
}

async function inspect(): Promise<boolean> {
  if (inspected) return enabled;
  inspecting ??= look().finally(() => {
    inspecting = null;
  });
  return inspecting;
}

async function look(): Promise<boolean> {
  inspected = true;
  enabled = false;
  reason = null;
  binPath = null;
  version = null;
  if (forcedOff()) {
    reason = "FARO_NATIVE=0";
    return false;
  }
  const bin = process.env.FARO_NATIVE_BIN?.trim() || defaultBin();
  if (!bin) {
    reason = "plugin folder unknown in this host";
    return false;
  }
  binPath = resolve(bin);
  const info = await stat(binPath).catch(() => null);
  if (!info?.isFile()) {
    reason = `no native binary at ${binPath}`;
    return false;
  }
  const base = pluginRoot();
  const candidates = [
    process.env.FARO_NATIVE_MANIFEST,
    join(dirname(binPath), "manifest.json"),
    base ? join(base, "native", "faro-native", "manifest.json") : null,
  ].filter(
    (path): path is string => !!path,
  );
  let manifest: any = null;
  let source: string | null = null;
  for (const path of candidates) {
    const text = await readFile(path, "utf8").catch(() => null);
    if (text === null) continue;
    try {
      manifest = JSON.parse(text);
      source = path;
      break;
    } catch {
      reason = `the manifest is not JSON: ${path}`;
      return false;
    }
  }
  if (!manifest) {
    reason = "no native manifest";
    return false;
  }
  const entry = manifestEntry(manifest, arch());
  if (!entry?.sha256) {
    reason = `the manifest has no ${arch()} entry (${source})`;
    return false;
  }
  const actual = createHash("sha256").update(await readFile(binPath)).digest("hex");
  if (actual.toLowerCase() !== entry.sha256.toLowerCase()) {
    reason = `sha256 mismatch for ${binPath}`;
    return false;
  }
  enabled = true;
  version = entry.version ?? null;
  return true;
}

// ── Keeping the event loop free ────────────────────────────────────────────────────────────────
//
// The sidecar stays warm for the daemon's whole life, but it must never be what keeps a host
// alive: a CLI script or a test that made one git read would otherwise wait forever on the child
// and its pipes. So the process and its three pipes are unreferenced whenever no request is in
// flight, and referenced again while one is (Node must not exit mid-request).

// Spawned with "pipe", each stdio stream is a net.Socket under its Writable/Readable type.
const streams = (child: ChildProcess): (Partial<Pick<Socket, "ref" | "unref">> | null)[] =>
  [child.stdin, child.stdout, child.stderr] as (Socket | null)[];

function refSidecar(child: ChildProcess): void {
  child.ref?.();
  for (const stream of streams(child)) stream?.ref?.();
}

function unrefSidecar(child: ChildProcess): void {
  child.unref?.();
  for (const stream of streams(child)) stream?.unref?.();
}

/** Lets the running process go once nothing waits on it. */
function idle(): void {
  if (pending.size === 0 && proc) unrefSidecar(proc.child);
}

let exitHooked = false;
/** A host that exits on its own takes the sidecar with it, so no `faro-native` is left behind. */
function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.on("exit", () => nativeDispose());
}

function rejectAll(error: Error): void {
  for (const [, item] of pending) {
    clearTimeout(item.timer);
    item.reject(error);
  }
  pending.clear();
  idle();
}

/** Stops a process this module no longer tracks: its reader, its stdin, then the process. */
function stop(old: Proc | null): void {
  if (!old) return;
  old.lines?.close();
  try {
    old.child.stdin?.end();
  } catch {
    // already closed
  }
  old.child.kill();
}

function drop(reasonText: string): void {
  enabled = false;
  reason = reasonText;
  rejectAll(new Error(reasonText));
  generation++;
  const old = proc;
  proc = null;
  stop(old);
}

async function spawnProcess(): Promise<void> {
  if (!enabled) throw new Error(reason ?? "native sidecar is off");
  const bin = binPath;
  if (!bin) throw new Error("native sidecar has no binary");
  const gen = ++generation;
  stderr = "";
  // A packaged binary can lose its executable bit on the way here; POSIX needs it to spawn.
  if (process.platform !== "win32") await chmod(bin, 0o755).catch(() => undefined);
  const child = isScript(bin)
    ? spawn(process.execPath, [bin], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: process.env })
    : spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: process.env });
  const current: Proc = { child, generation: gen };
  proc = current;
  hookExit();
  unrefSidecar(child);

  child.stderr?.on("data", (chunk: Buffer) => {
    if (proc?.generation !== gen) return;
    stderr = (stderr + chunk.toString("utf8")).slice(-MAX_STDERR);
  });
  child.on("error", (error) => {
    if (proc?.generation !== gen) return;
    drop(`native sidecar failed: ${error.message}`);
  });
  child.on("exit", (code, signal) => {
    if (proc?.generation !== gen) return;
    proc.lines?.close();
    proc = null;
    rejectAll(new Error(`native sidecar exited (${code ?? signal ?? "unknown"})`));
    if (!enabled) return;
    if (restarts < 1) {
      restarts++;
      // Through `starting`, so a request arriving meanwhile waits for the new process's ping
      // instead of writing to a process that is not up yet.
      const restart = spawnProcess().finally(() => {
        if (starting === restart) starting = null;
      });
      starting = restart;
      void restart.catch((error) => drop(`native sidecar restart failed: ${error.message}`));
      return;
    }
    drop(`native sidecar exited twice (${code ?? signal ?? "unknown"}${stderr ? `: ${stderr.trim()}` : ""})`);
  });

  if (child.stdout) {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    current.lines = lines;
    lines.on("line", (line) => {
      if (proc?.generation !== gen || !line.trim()) return;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const id = typeof message?.id === "number" ? message.id : null;
      const item = id === null ? undefined : pending.get(id);
      if (id === null || !item) return;
      pending.delete(id);
      clearTimeout(item.timer);
      idle();
      if (message.ok) item.resolve(message.data);
      else item.reject(new Error(typeof message.error === "string" ? message.error : "native sidecar said no"));
    });
  }

  // The first answer proves the process speaks this protocol; a silent or confused binary is off.
  try {
    const pong = await sendRaw<{ version?: string }>("ping", pluginRoot() ?? process.cwd(), [], PING_MS);
    if (typeof pong?.version !== "string") throw new Error("ping answered without a version");
    version = pong.version;
    idle();
  } catch (error) {
    drop(`native sidecar did not answer ping: ${(error as Error).message}`);
    throw error;
  }
}

async function ensureProcess(): Promise<void> {
  if (!(await inspect())) throw new Error(reason ?? "native sidecar is off");
  // Wait out a spawn (or a restart) whose ping is still in flight: a request must not race it.
  if (starting) return starting;
  if (proc) return;
  if (!enabled) throw new Error(reason ?? "native sidecar is off");
  const start = spawnProcess().finally(() => {
    if (starting === start) starting = null;
  });
  starting = start;
  await start;
}

function sendRaw<T>(op: string, cwd: string, args: string[], timeoutMs = TIMEOUT_MS): Promise<T> {
  const child = proc?.child;
  if (!child?.stdin) return Promise.reject(new Error("native sidecar is not running"));
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      idle();
      reject(new Error(`native ${op} timed out after ${timeoutMs} ms`));
      // A stuck process would also wedge every later request; the exit handler restarts it once.
      child.kill();
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { resolve: resolve as (data: unknown) => void, reject, timer });
    refSidecar(child);
    child.stdin!.write(`${JSON.stringify({ id, op, cwd, args })}\n`, (error) => {
      if (!error) return;
      pending.delete(id);
      clearTimeout(timer);
      idle();
      reject(error);
    });
  });
}

// ── Parity with the CLI ────────────────────────────────────────────────────────────────────────

async function cli(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], {
    cwd,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 8 * 1024 * 1024,
    timeout: TIMEOUT_MS,
    windowsHide: true,
  });
  return String(stdout);
}

/** `git status --porcelain=v1 --branch -z`, read the same way `server/git.ts` reads it. */
function parsePorcelain(raw: string): { head: { branch: string | null; upstream: string | null; ahead: number; behind: number }; entries: Entry[] } {
  const head = { branch: null as string | null, upstream: null as string | null, ahead: 0, behind: 0 };
  const entries: Entry[] = [];
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (!field) continue;
    if (field.startsWith("## ")) {
      const line = field.slice(3);
      const match = /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(line);
      head.branch = match?.[1] && !match[1].startsWith("HEAD (no branch)") ? match[1] : null;
      head.upstream = match?.[2] ?? null;
      const info = match?.[3] ?? "";
      head.ahead = Number(/ahead (\d+)/.exec(info)?.[1] ?? 0);
      head.behind = Number(/behind (\d+)/.exec(info)?.[1] ?? 0);
      continue;
    }
    if (field.length < 4) continue;
    const code = field.slice(0, 2);
    entries.push({ path: field.slice(3), code: code.trim() || "M" });
    if (code[0] === "R" || code[0] === "C") i++;
  }
  return { head, entries };
}

/** Porcelain's two columns: `code` when given, else the index/worktree pair the spec names. */
function codeOf(entry: any): string {
  if (typeof entry?.code === "string") return entry.code;
  const raw = `${entry?.index ?? " "}${entry?.worktree ?? " "}`.trim();
  if (raw) return raw;
  return entry?.untracked === true ? "??" : "M";
}

function sameEntries(a: any[], b: any[]): boolean {
  if (a.length !== b.length) return false;
  const normalize = (list: any[]): Entry[] =>
    list.map((entry) => ({ path: String(entry?.path ?? ""), code: codeOf(entry) }));
  const left = normalize(a).sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  const right = normalize(b).sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  return left.every((entry, i) => entry.path === right[i]!.path && entry.code === right[i]!.code);
}

async function sameAsCli(op: string, cwd: string, args: string[], data: any): Promise<boolean> {
  // Every op answers with an object; a bare string, number or null is a protocol failure.
  if (!data || typeof data !== "object") return false;
  switch (op) {
    case "ping":
      return typeof data?.version === "string";
    case "head": {
      const expected = await cli(cwd, ["rev-parse", "HEAD"]).then(
        (out) => out.trim() || null,
        () => null,
      );
      return (data?.head ?? null) === expected;
    }
    case "top": {
      const expected = await cli(cwd, ["rev-parse", "--show-toplevel"]).then(
        (out) => (out.trim() ? normPath(out.trim()) : null),
        () => null,
      );
      return (data?.top ? normPath(String(data.top)) : null) === expected;
    }
    case "status": {
      const raw = await cli(cwd, ["status", "--porcelain=v1", "--branch", "-z", "-unormal"]).catch(() => null);
      // Where the CLI read fails, dirtyPathsOrNull is null. A native answer there would turn an
      // unknown tree into a clean one, so that is a disagreement, not a pass.
      if (raw === null) return false;
      const expected = parsePorcelain(raw);
      if (!sameEntries(expected.entries, Array.isArray(data?.entries) ? data.entries : [])) return false;
      // `status` promises the entries. The branch line rides along for the summary caller; it is
      // checked when present, but a sidecar that returns only entries is not wrong.
      if (!data?.head || typeof data.head !== "object") return true;
      const divergence = args.includes("--branch") || args.includes("--divergence");
      return (
        data.head.branch === expected.head.branch &&
        data.head.upstream === expected.head.upstream &&
        (!divergence ||
          (Number(data.head.ahead ?? 0) === expected.head.ahead && Number(data.head.behind ?? 0) === expected.head.behind))
      );
    }
    case "summary": {
      const raw = await cli(cwd, ["status", "--porcelain=v1", "--branch", "-z", "-unormal"]).catch(() => null);
      if (raw === null) return false;
      const expected = parsePorcelain(raw);
      if (data?.branch !== expected.head.branch) return false;
      if (Number(data?.ahead ?? 0) !== expected.head.ahead || Number(data?.behind ?? 0) !== expected.head.behind) return false;
      if (Number(data?.dirty ?? -1) !== expected.entries.length) return false;
      if ("upstream" in data && data.upstream !== expected.head.upstream) return false;
      // `head` is not part of the requested summary shape; gitSummary asks for it through status.
      if (!("head" in data)) return true;
      const head = await cli(cwd, ["rev-parse", "HEAD"]).then(
        (out) => out.trim() || null,
        () => null,
      );
      return (data.head ?? null) === head;
    }
    case "ls_files": {
      if (args.length) return true;
      const raw = await cli(cwd, ["ls-files", "-z"]).catch(() => null);
      if (raw === null) return false;
      const expected = raw.split("\0").filter(Boolean);
      const actual: string[] = Array.isArray(data?.files) ? data.files : [];
      return sameStrings(actual, expected);
    }
    case "hash_files": {
      for (const path of args) {
        let hash: string | null = null;
        try {
          hash = createHash("sha256").update(await readFile(join(cwd, path))).digest("hex");
        } catch {
          hash = null;
        }
        if ((data?.hashes?.[path] ?? null) !== hash) return false;
      }
      return true;
    }
    default:
      return true;
  }
}

function sameStrings(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, i) => value === right[i]);
}

// ── The public surface ─────────────────────────────────────────────────────────────────────────

/** Reads that don't change under a running agent, so a later CLI read can confirm them. */
const PARITY_OPS: ReadonlySet<NativeOp> = new Set<NativeOp>(["head", "top"]);
/** Background comparisons still running, for tests that want to wait on them. */
const checking = new Set<Promise<void>>();

/**
 * Ask the sidecar one question. Throws when it is off, times out, crashes twice, or an op was
 * disabled: callers fall back to the CLI on any throw. The first three answers of `head` and
 * `top` are compared with the CLI in the background (never on the caller's path); a disagreement
 * disables that op for this process. Mutable reads are never compared.
 */
export async function nativeCall<T = unknown>(op: NativeOp, cwd: string, args: string[] = []): Promise<T> {
  if (disabledOps.has(op)) throw new Error(`native ${op} is disabled after disagreeing with git`);
  await ensureProcess();
  const data = (await sendRaw(op, cwd, args)) as T;
  // Every op answers with an object; a bare string, number or null is a protocol failure.
  if (!data || typeof data !== "object") throw new Error(`native ${op} answered without an object`);
  const left = parity.get(op) ?? PARITY_CALLS;
  if (PARITY_OPS.has(op) && left > 0) {
    parity.set(op, left - 1);
    const gen = generation;
    // If the comparison itself cannot run, leave the op on: only a real answer that differs counts.
    const job: Promise<void> = sameAsCli(op, cwd, args, data)
      .catch(() => true)
      .then((agree) => {
        if (!agree && gen === generation) disabledOps.add(op);
      })
      .finally(() => checking.delete(job));
    checking.add(job);
  }
  return data;
}

/** Resolves once every background parity check started so far has finished. For tests. */
export async function nativeSettled(): Promise<void> {
  while (checking.size) await Promise.all([...checking]);
}

/** What the sidecar is doing, for `/doctor`-style surfaces and tests. Never spawns it. */
export function nativeStatus(): NativeStatus {
  return {
    enabled: !forcedOff() && enabled,
    bin: binPath,
    version,
    running: proc !== null,
    restarts,
    disabledOps: [...disabledOps].sort(),
    reason: forcedOff() ? "FARO_NATIVE=0" : reason,
  };
}

/**
 * Stops the process on plugin unload, so a reload never leaves a `faro-native` behind. Pending
 * requests fail (their callers fall back to the CLI); the decisions made so far are kept.
 */
export function nativeDispose(): void {
  generation++;
  const old = proc;
  proc = null;
  starting = null;
  rejectAll(new Error("native sidecar disposed"));
  stop(old);
}

/** Stop the process and forget every decision. Tests use it; the daemon never needs to. */
export function nativeReset(): void {
  generation++;
  const old = proc;
  proc = null;
  rejectAll(new Error("native sidecar reset"));
  stop(old);
  inspected = false;
  inspecting = null;
  enabled = false;
  reason = null;
  binPath = null;
  version = null;
  starting = null;
  restarts = 0;
  sequence = 0;
  stderr = "";
  pending.clear();
  disabledOps.clear();
  parity.clear();
}
