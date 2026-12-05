/**
 * One trusted shell command, run on the daemon with no model: worktree setup and teardown, repo
 * hooks, preview captures. Same rules as the project check: the command comes from a trusted
 * `.faro/config.json` (never from a client), runs in its own process tree, is stopped on timeout,
 * and only the cleaned tail of its output is kept.
 */
import { cleanOutput } from "../shared/clean";
import { safeCommand } from "./trust";

/** Where Homebrew puts `gh`, `git` and friends on Apple silicon and on Intel Macs. */
const MAC_TOOL_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];

/**
 * The environment with Homebrew's folders on PATH (2.0.3). Paseo Desktop opened from Finder or the
 * Dock gets launchd's bare PATH (/usr/bin:/bin:/usr/sbin:/sbin), so `gh` and Homebrew tools look
 * missing. On macOS the two folders are appended when absent (never twice, never ahead of yours);
 * every other platform gets the environment back unchanged.
 */
export function withToolPath<E extends Record<string, string | undefined>>(env: E, platform: NodeJS.Platform = process.platform): E {
  if (platform !== "darwin") return env;
  const path = env.PATH ?? "";
  const parts = path.split(":").filter(Boolean);
  const missing = MAC_TOOL_DIRS.filter((dir) => !parts.includes(dir));
  if (!missing.length) return env;
  return { ...env, PATH: [...parts, ...missing].join(":") };
}

/** `stopped` is set (to true) only when an abort signal ended the run. */
export type ShellRun = { command: string; ok: boolean; code: number | null; output: string; ms: number; timedOut: boolean; stopped?: boolean; raw?: string };

const KEEP = 128 * 1024;
const TAIL = 4000;
/** After a stop, how long to wait for the process tree to go before answering anyway. */
const STOP_WAIT_MS = 2500;

function killTree(pid: number | undefined, win: boolean): void {
  if (!pid) return;
  if (win) {
    void import("node:child_process")
      .then(({ spawn }) => spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => undefined))
      .catch(() => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * Runs `command` in `cwd`. Refuses anything `safeCommand` refuses (multi-line, backticks, control characters).
 * An abort `signal` ends the run at once: the process tree is killed the way a timeout kills it, and the
 * answer is "Stopped." with `stopped` set. `withRaw` also returns the output as the process wrote it (up to
 * `keep` bytes): `output` has its runs of passing lines folded, which hides a test runner's summary.
 */
export async function runShell(
  cwd: string,
  command: string,
  options: { timeoutMs?: number; env?: Record<string, string>; keep?: number; tail?: number; signal?: AbortSignal; withRaw?: boolean } = {},
): Promise<ShellRun> {
  const keep = options.keep ?? KEEP;
  const tail = options.tail ?? TAIL;
  const win = process.platform === "win32";
  // cmd.exe silently truncates a longer command line; refuse it before anything runs.
  const raw = command.trim();
  if (win && raw.length > 8191) return { command: raw, ok: false, code: null, output: "Refused: command exceeds Windows 8191-character limit.", ms: 0, timedOut: false };
  const line = safeCommand(command);
  if (!line) return { command, ok: false, code: null, output: "Refused: the command must be one line with no backticks.", ms: 0, timedOut: false };
  if (win && line.length > 8191) return { command: line, ok: false, code: null, output: "Refused: command exceeds Windows 8191-character limit.", ms: 0, timedOut: false };
  const started = Date.now();
  if (options.signal?.aborted) return { command: line, ok: false, code: null, output: "Stopped.", ms: 0, timedOut: false, stopped: true };
  const { spawn } = await import("node:child_process");
  return await new Promise<ShellRun>((done) => {
    const child = spawn(line, {
      cwd,
      shell: true,
      detached: !win,
      windowsHide: true,
      env: withToolPath({ ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1", ...options.env }),
    });
    let raw = "";
    const add = (chunk: Buffer) => {
      raw += chunk.toString("utf8");
      if (raw.length > keep) raw = raw.slice(-keep);
    };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    let settled = false;
    let stopping = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const finish = (code: number | null, timedOut: boolean, failure?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      options.signal?.removeEventListener("abort", stop);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const clean = cleanOutput(raw);
      const output = clean.length > tail ? `…\n${clean.slice(-tail)}` : clean;
      const ok = code === 0 && !timedOut && !failure && !stopping;
      const text = stopping ? "Stopped." : output.trim() || failure || (ok ? "(no output)" : `Exited with code ${code ?? "?"}`);
      done({ command: line, ok, code: stopping ? null : code, output: text, ms: Date.now() - started, timedOut: timedOut && !stopping, ...(stopping ? { stopped: true } : {}), ...(options.withRaw ? { raw } : {}) });
    };
    const timer = setTimeout(() => {
      killTree(child.pid, win);
      finish(null, true);
    }, options.timeoutMs ?? 10 * 60_000);
    // A stop kills the tree the way a timeout does, then waits a moment for it to go, so a folder the
    // process held open can be removed right after.
    const stop = () => {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(timer);
      killTree(child.pid, win);
      if (grace) clearTimeout(grace);
      grace = setTimeout(() => finish(null, false), STOP_WAIT_MS);
    };
    options.signal?.addEventListener("abort", stop, { once: true });
    // The abort may have landed between the check before the spawn and this listener; an abort
    // event that already fired is not replayed by addEventListener.
    if (options.signal?.aborted) stop();
    child.on("error", (error) => finish(null, false, error.message));
    child.on("exit", (code) => {
      if (grace) clearTimeout(grace);
      grace = setTimeout(() => finish(code, false), stopping ? 50 : 500);
    });
    child.on("close", (code) => finish(code, false));
  });
}

export const GH_MISSING = "The GitHub CLI (gh) isn't installed on this host.";

/**
 * `gh` with arguments (no shell), for PR, CI and issue reads. `missing` when there is no gh to
 * run: then stderr is empty and only the spawn error says so, which a "not found" in gh's own
 * answer (an issue that doesn't exist) must not be mistaken for.
 */
export async function gh(cwd: string, args: string[], timeoutMs = 20_000): Promise<{ ok: boolean; stdout: string; stderr: string; missing: boolean }> {
  const { execFile } = await import("node:child_process");
  return await new Promise((done) => {
    execFile("gh", args, { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: withToolPath({ ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }) }, (error, stdout, stderr) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      const message = error instanceof Error ? error.message : "";
      done({ ok: !error, stdout: String(stdout ?? ""), stderr: missing ? GH_MISSING : String(stderr || message), missing });
    });
  });
}
