/**
 * Faro 1.16 C, "Does it start?": tests can pass while the app no longer starts (a bad import that only
 * runs at boot, an env var read at startup, a route that throws on load). On your tap Faro starts the
 * app from a throwaway copy on a free port, waits until it is up, asks it for a page on this computer
 * and says whether it started. When it didn't, it tries the same on the change's base, so you know
 * whether the change broke it. Pure functions shared by the daemon and the client: nothing here runs
 * git, a shell or a model (server/boot.ts does the running).
 *
 * What it reads: the address a dev server prints (Vite, Next, Astro, Remix, Nuxt, CRA, Django, Flask,
 * uvicorn, Rails and Phoenix all print an http://localhost, 127.0.0.1 or [::1] one), the lines that
 * look like errors, and the answers to a few requests. It never says "starts" without a page that
 * answered, and never says "doesn't start" when the cause may be the copy (a port taken, an env file
 * the repo lists and your folder lacks, a command that simply finishes).
 */
import { stripAnsi } from "./clean";
import { redactSecrets } from "./redact";

// ── The address a dev server prints ────────────────────────────────────────────────────────────

export type BootHost = "localhost" | "127.0.0.1" | "[::1]";
export type BootAddress = { host: BootHost; port: number; path: string };

/** The three loopback addresses and nothing else; the port is digits (the 6th digit of a port is never one). */
const PRINTED = /\bhttp:\/\/(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?!\d)([/?#][^\s"'<>`]*)?/i;
/** A configured address, whole: the port may be `$PORT`, so a command and its address can say the same thing. */
const CONFIGURED = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}|\$PORT|\$\{PORT\}|\$FARO_PORT|\$\{FARO_PORT\}))?(\/[^\s]*)?$/i;

const addressOf = (host: string, port: string | undefined, path: string | undefined): BootAddress | null => {
  const n = port === undefined ? 80 : Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return { host: host.toLowerCase() as BootHost, port: n, path: (path ?? "/").replace(/[.,;:!?)\]}'"]+$/, "") || "/" };
};

/** Every line of some output, as a reader of the terminal would see it: no colour codes, any line ending. */
export const outputLines = (text: string): string[] => stripAnsi(text).split(/\r\n|\r|\n/);

/**
 * The http://localhost, 127.0.0.1 and [::1] addresses with a port in some output, in the order they are
 * printed, at most 20. Colour codes are removed first (Vite bolds the port, so the address is not even
 * there until they are) and a line that looks like an error is skipped: "connect ECONNREFUSED
 * http://127.0.0.1:5432" is the app failing to reach something, not the app listening.
 */
export function findAddresses(output: string): BootAddress[] {
  const out: BootAddress[] = [];
  for (const line of outputLines(output)) {
    if (out.length >= 20) break;
    const text = line.length > 2000 ? line.slice(0, 2000) : line;
    const m = PRINTED.exec(text);
    const a = m && !ERROR_RE.test(text) ? addressOf(m[1]!, m[2], m[3]) : null;
    if (a) out.push(a);
  }
  return out;
}

/** The first one. */
export const findAddress = (output: string): BootAddress | null => findAddresses(output)[0] ?? null;

/** `http://localhost:41234`, without the path. */
export const originOf = (a: BootAddress): string => `http://${a.host}:${a.port}`;

/** `$PORT`, `${PORT}`, `$FARO_PORT` and `${FARO_PORT}` as the number they stand for. A Windows shell expands none of them, so Faro does. */
export const fillPort = (text: string, port: number): string => text.replace(/\$(?:\{(?:FARO_)?PORT\}|(?:FARO_)?PORT(?![A-Za-z0-9_]))/g, String(port));
export const usesPort = (text: string): boolean => fillPort(text, 0) !== text;

/** A configured address as a loopback one, after the port is filled in. Null for anything else. */
export function configuredAddress(raw: string, port: number): BootAddress | null {
  const m = CONFIGURED.exec(fillPort(raw, port));
  return m ? addressOf(m[1]!, m[2], m[3]) : null;
}

// ── Ready ──────────────────────────────────────────────────────────────────────────────────────

/** A configured `ready` pattern is at most this long, and runs against at most `READY_LINE` characters of a line. */
export const READY_MAX = 200;
export const READY_LINE = 400;
/** A group that repeats inside a repeated group: the shape that makes a regex take forever on a long line. */
const NESTED = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/;
/** Alternation in a repeated group (`(a|aa)+`): overlapping choices make the same exponential backtracking. */
const ALTERNATION = /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/;

/** The pattern a config names for "it is ready", or null when it is too long, too risky or not a pattern. */
export function readyRegex(source: unknown): RegExp | null {
  if (typeof source !== "string") return null;
  const text = source.trim();
  if (!text || text.length > READY_MAX || NESTED.test(text) || ALTERNATION.test(text)) return null;
  try {
    return new RegExp(text, "i");
  } catch {
    return null;
  }
}

/** Whether any line of the output matches the pattern, each line cut to `READY_LINE` first. */
export const readyMatches = (re: RegExp, output: string): boolean => outputLines(output).some((l) => re.test(l.length > READY_LINE ? l.slice(0, READY_LINE) : l));

/** How it came to be ready: it printed its address, a configured pattern matched, or the port answered. */
export type ReadyBy = "url" | "pattern" | "port";

/** The output says another program holds the port. */
export const PORT_TAKEN = /\bEADDRINUSE\b|address already in use|port \d+ is (?:already )?in use|only one usage of each socket address/i;

// ── Error lines ────────────────────────────────────────────────────────────────────────────────

export const ERROR_LINES = 12;
const LINE_MAX = 300;
const ERROR_RE = /\bError:|\bTypeError\b|Cannot find module|ModuleNotFoundError|\bTraceback\b|\bpanic:|\bEADDRINUSE\b|\bERR!|\bUnhandled|failed to compile|\bSyntaxError\b/i;
/** The first frame of a stack: Node's `at`, Python's `File "…"`, Go's tab-indented `file.go:12`. */
const FRAME = /^\s+at\s+\S|^\s+File "|^\t\S+\.go:\d+/;

const tidy = (line: string): string => redactSecrets(line.trim()).slice(0, LINE_MAX);

/**
 * The lines of some output that look like an error, redacted: at most 12, and after each the first
 * frame of the stack that follows it. A repeated line is kept once.
 */
export function pickErrors(output: string): string[] {
  const all = outputLines(output).map((l) => l.slice(0, 2000));
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (line: string): void => {
    const clean = tidy(line);
    if (!clean || seen.has(clean) || out.length >= ERROR_LINES) return;
    seen.add(clean);
    out.push(clean);
  };
  for (let i = 0; i < all.length && out.length < ERROR_LINES; i++) {
    if (!ERROR_RE.test(all[i]!)) continue;
    add(all[i]!);
    for (let j = i + 1; j < Math.min(all.length, i + 7); j++) {
      if (FRAME.test(all[j]!)) {
        add(all[j]!);
        break;
      }
      if (ERROR_RE.test(all[j]!)) break;
    }
  }
  return out;
}

/** What it printed last, redacted: for when it stopped and nothing in the output looks like an error. */
export function lastLines(output: string, n = 6): string[] {
  return outputLines(output)
    .map(tidy)
    .filter(Boolean)
    .slice(-n);
}

// ── What a request answered ────────────────────────────────────────────────────────────────────

/** `reset`: the connection closed without an answer. `refused`: nothing listened. `timeout`: no answer in 5 seconds. */
export type PageError = "reset" | "refused" | "timeout" | "other";
export type BootPage = { path: string; status: number | null; ms: number; error: PageError | null };
/** How long one request waits. */
export const PAGE_TIMEOUT_MS = 5000;
export const PAGES_MAX = 3;

// ── The verdict ────────────────────────────────────────────────────────────────────────────────

export type BootVerdict = "starts" | "page-fails" | "no-start" | "inconclusive";
export type Vars = Record<string, string | number>;

/** Every sentence the check says about why, so a translation can be checked against them. */
export const bootWhy = {
  starts: "It came up and the page answered.",
  pageFails: "It came up, but a page failed.",
  pageSlow: "It came up, but no page answered within 5 seconds. It may still be compiling.",
  exited: "It stopped before it was ready (exit code {code}).",
  exitedNoCode: "It stopped before it was ready.",
  noSignal: "It never said it was listening in {secs} seconds. If it listens somewhere else, set url and ready under boot in .faro/config.json.",
  quiet: "It ran and finished without listening on a port, so it may not be a server.",
  portTaken: "The port it wanted is already taken, so Faro can't tell.",
  missingEnv: "{files} is listed in worktree.copyFiles but isn't in your folder, so Faro can't tell.",
  noCommand: "Faro found no command to start this app. Add boot to .faro/config.json.",
  untrusted: "This repo's .faro files aren't trusted yet. Trust them on the repo's card first.",
  badConfig: "The boot setting in .faro/config.json isn't valid, so Faro won't start anything. The command must be one line, the address must be on localhost and ready must be a short pattern.",
  noPort: "Faro couldn't find a free port on this computer.",
  tooMany: "Too many files changed to copy into a throwaway folder.",
  noCommit: "This repository has no commit yet, so there is nothing to copy.",
  noMain: "There is no main branch to compare with here.",
  unchanged: "Nothing changed since the branch forked, so there is nothing to compare with.",
  baseStopped: "Stopped before the check on the base finished.",
} as const;

/** The English of each title. */
export const bootTitles = {
  starts: "Starts",
  "page-fails": "Starts, but the page fails",
  "no-start": "Doesn't start",
  inconclusive: "Couldn't tell",
} as const;

/** The title for a verdict. */
export const bootTitle = (v: BootVerdict): string => bootTitles[v];

/** What the check says about the base: did it start before this change. */
export const baseTitles = {
  started: "It started before this change",
  never: "It didn't start before either",
  unknown: "Couldn't tell whether it started before this change",
} as const;

/** A verdict on the base as the sentence the card shows: a pass or a failing page both mean the program came up. */
export const baseTitle = (v: BootVerdict): string => (v === "starts" || v === "page-fails" ? baseTitles.started : v === "no-start" ? baseTitles.never : baseTitles.unknown);

/** The English of a sentence with its `{name}` values in. */
export const fill = (text: string, vars: Vars = {}): string => text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));

export type BootFacts = {
  /** A ready signal was seen: the address, the pattern or the port. */
  ready: boolean;
  /** The process ended on its own before one was seen. */
  exited: boolean;
  code: number | null;
  /** How long it was given. */
  seconds: number;
  pages: readonly BootPage[];
  /** The lines that look like an error. */
  errors: readonly string[];
  /** The output says another program holds the port, or the port it was told to use was taken at the start. */
  portBusy: boolean;
  /** Files `worktree.copyFiles` lists that aren't in your folder. */
  missing: readonly string[];
};

const failing = (p: BootPage): boolean => (p.status !== null && p.status >= 500) || p.error === "reset" || p.error === "refused" || p.error === "other";

/**
 * Starts, starts but the page fails, doesn't start, or can't tell. A server that came up and answered
 * below 500 starts (a 404 or a redirect is an answer); 500 or more, or a connection that closed without
 * one, is a page that fails. Not ready is "doesn't start" only when nothing explains it away: a port
 * another program holds, an env file the repo lists and your folder lacks and a command that ends by
 * itself without errors all leave it "couldn't tell".
 */
export function judgeBoot(f: BootFacts): { verdict: BootVerdict; why: string; vars: Vars } {
  const out = (verdict: BootVerdict, why: string, vars: Vars = {}) => ({ verdict, why, vars });
  if (!f.ready) {
    if (f.portBusy) return out("inconclusive", bootWhy.portTaken);
    if (f.exited && f.code === 0 && !f.errors.length) return out("inconclusive", bootWhy.quiet);
    if (f.missing.length) return out("inconclusive", bootWhy.missingEnv, { files: f.missing.slice(0, 3).join(", ") + (f.missing.length > 3 ? ` and ${f.missing.length - 3} more` : "") });
    if (f.exited) return f.code === null ? out("no-start", bootWhy.exitedNoCode) : out("no-start", bootWhy.exited, { code: f.code });
    return out("no-start", bootWhy.noSignal, { secs: f.seconds });
  }
  if (f.pages.some(failing)) return out("page-fails", bootWhy.pageFails);
  if (f.pages.some((p) => p.status !== null) || !f.pages.length) return out("starts", bootWhy.starts);
  return out("inconclusive", bootWhy.pageSlow);
}

// ── What a run left, and what is said about it ─────────────────────────────────────────────────

export type BootSummaryInput = {
  verdict: BootVerdict;
  command: string;
  why: string;
  vars: Vars;
  secs: number;
  pages: readonly BootPage[];
  base: { verdict: BootVerdict; commit: string } | null;
};

const pageWords = (p: BootPage): string => (p.status !== null ? `${p.path} answered ${p.status}` : p.error === "timeout" ? `${p.path} didn't answer in time` : `${p.path} closed the connection`);

/**
 * One line for "Checked by Faro": the verdict, the command and what answered, with the base when it
 * was tried. The caller says whether it is about the files as they are now (the record's `tree`).
 */
export function bootSummary(r: BootSummaryInput): string {
  const head = r.verdict === "starts" ? `Starts: \`${r.command}\` came up in ${r.secs} s and ${r.pages.map(pageWords).join(", ")}.` : `${bootTitle(r.verdict)}: ${fill(r.why, r.vars)}${r.verdict === "page-fails" ? ` ${r.pages.filter((p) => failing(p) || p.error === "timeout").map(pageWords).join(", ")}.` : ""}`;
  return r.base ? `${head} ${baseTitle(r.base.verdict)}.` : head;
}

export type BootTellInput = BootSummaryInput & { lines: readonly string[] };

const TELL_LINES = 12;

/**
 * What "Tell the agent" sends: how the app was started, what happened and the lines it printed, and
 * whether it started on the base, which says whether the change broke it. Null when it started, or
 * when Faro couldn't tell: there is nothing to ask for.
 */
export function bootTellText(r: BootTellInput): string | null {
  if (r.verdict !== "no-start" && r.verdict !== "page-fails") return null;
  const lines = r.lines.slice(0, TELL_LINES);
  const failed = r.pages.filter((p) => failing(p) || p.error === "timeout");
  const before = r.base ? (r.base.verdict === "starts" || r.base.verdict === "page-fails" ? `It started before this change (the base, ${r.base.commit}), so something in the change broke it.` : `It didn't start on the base (${r.base.commit}) either, so the cause may not be this change.`) : "";
  return [
    `Faro started your app with \`${r.command}\` from a copy of your files and ${r.verdict === "no-start" ? "it didn't start" : "it came up but a page failed"}: ${fill(r.why, r.vars)}`,
    r.verdict === "page-fails" && failed.length ? `Asked for ${failed.map(pageWords).join(", ")}.` : "",
    "",
    lines.length ? "```text" : "",
    ...(lines.length ? lines : []),
    lines.length ? "```" : "",
    before,
    "The copy has no ignored files such as .env, apart from the ones the repo lists in worktree.copyFiles.",
    "",
    "Find what stops it and fix it. Start it the same way and quote the first lines it prints.",
  ]
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n");
}

// ── The command ────────────────────────────────────────────────────────────────────────────────

/** What a trusted `.faro/config.json` says about starting the app. Only `command` is required. */
export type BootConfig = { command: string; url: string | null; ready: string | null; seconds: number; paths: string[] };
/** What Faro will run, and where it came from. */
export type BootSetup = BootConfig & { source: string };

export const BOOT_SECONDS = { min: 10, max: 180, def: 60 } as const;
/** A command is cut short by nothing: one longer than this is refused, which leaves room for the redirect Faro adds. */
export const BOOT_COMMAND_MAX = 300;

/** The time to wait for it to come up: 10 to 180 seconds, 60 when the config says nothing usable. */
export function bootSeconds(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return BOOT_SECONDS.def;
  return Math.min(BOOT_SECONDS.max, Math.max(BOOT_SECONDS.min, Math.round(v)));
}

/** A page path: starts with a slash, one line, no spaces. */
const pathOk = (p: string): boolean => p.startsWith("/") && p.length <= 200 && !/[\s\u0000-\u001f\u007f]/.test(p);

/** At most three paths; one that isn't a path is left out. */
export function bootPaths(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p): p is string => typeof p === "string" && pathOk(p.trim())).map((p) => p.trim()).slice(0, PAGES_MAX);
}

/**
 * The `boot` key of a config: null (and a name in `refused`) when the command isn't one safe line of at
 * most 300 characters, the address isn't on localhost, 127.0.0.1 or ::1, or `ready` is too long or too
 * risky a pattern. Nothing is cut or mended: a different command or address is not what was trusted.
 * `command` is the command the caller already checked (project.ts's one-safe-line rule), null when it failed.
 */
export function readBoot(raw: Record<string, unknown>, command: string | null, refused: string[]): BootConfig | null {
  if (!command) return null;
  if (command.length > BOOT_COMMAND_MAX) {
    refused.push("boot.command");
    return null;
  }
  let url: string | null = null;
  if (raw.url !== undefined && raw.url !== null && raw.url !== "") {
    const text = typeof raw.url === "string" ? raw.url.trim() : "";
    if (text.length > 300 || !CONFIGURED.test(text)) {
      refused.push("boot.url");
      return null;
    }
    url = text;
  }
  let ready: string | null = null;
  if (raw.ready !== undefined && raw.ready !== null && raw.ready !== "") {
    if (!readyRegex(raw.ready)) {
      refused.push("boot.ready");
      return null;
    }
    ready = (raw.ready as string).trim();
  }
  return { command, url, ready, seconds: bootSeconds(raw.seconds), paths: bootPaths(raw.paths) };
}

export type BootDetect = {
  /** The text of package.json. */
  packageJson?: string | null;
  /** The lockfiles the folder has, by name. */
  lockfiles?: readonly string[];
  /** The folder has a manage.py. */
  managePy?: boolean;
  /** The Python to run it with: the folder's own virtual environment's when it has one. */
  python?: string;
};

/** The package manager a project uses: what package.json declares, else the lockfile, else npm. */
function managerOf(pkg: Record<string, unknown>, lockfiles: readonly string[]): string {
  const declared = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0]?.trim() : "";
  if (declared && ["pnpm", "yarn", "bun", "npm"].includes(declared)) return declared;
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm";
  if (lockfiles.includes("yarn.lock")) return "yarn";
  if (lockfiles.includes("bun.lock") || lockfiles.includes("bun.lockb")) return "bun";
  return "npm";
}

/** A script that only fails or prints something: npm's placeholder and an empty one. */
const placeholder = (script: string): boolean => {
  if (/no test specified/i.test(script)) return true;
  // Written as string checks: `^\s*(?:echo\b[^&|;]*)?\s*$` took O(n²) on a long line of spaces
  // (placeholder() is asked on every panel poll, and package.json can be half a megabyte).
  const line = script.trim();
  if (!line) return true;
  if (/^echo\b/.test(line)) return !/[&|;]/.test(line.slice(4));
  return /^exit\s+\d+$/.test(line);
};

/**
 * How to start the app from the repo's own files, and nothing else is guessed: Django's
 * `manage.py runserver 127.0.0.1:$PORT`, else a package.json `dev` script (preferred) or `start`
 * script through the lockfile's package manager. Every other kind of project needs `boot` in the config.
 */
export function detectBoot(f: BootDetect): BootSetup | null {
  const base = { url: null, ready: null, seconds: BOOT_SECONDS.def, paths: [] as string[] };
  // A Django project's package.json is usually its assets (a watcher that never serves), so manage.py comes first.
  if (f.managePy) return { ...base, command: `${f.python || "python"} manage.py runserver 127.0.0.1:$PORT`, source: "manage.py: Django" };
  if (!f.packageJson) return null;
  let pkg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(f.packageJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    pkg = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const scripts = pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts) ? (pkg.scripts as Record<string, unknown>) : {};
  const name = (["dev", "start"] as const).find((s) => typeof scripts[s] === "string" && !placeholder(scripts[s] as string));
  if (!name) return null;
  const manager = managerOf(pkg, f.lockfiles ?? []);
  const command = manager === "pnpm" || manager === "yarn" ? `${manager} ${name}` : `${manager} run ${name}`;
  return { ...base, command, source: `package.json: ${name} script` };
}
