/**
 * Faro 1.16 A, "New problems": was it already broken? Agents often say "those errors were already
 * there". Faro runs the repo's own type checker and linters on the old code and on your files as
 * they are now, each in a throwaway copy, and splits what they report into new (this change
 * introduced them), fixed (gone) and already there. Pure functions shared by the daemon and the
 * client: nothing here runs git or a shell (server/problems.ts does).
 *
 * What it reads: `tsc` (`file(line,col): error TS1234: msg`), ESLint `-f json`, ruff
 * `--output-format concise`, mypy, pyright `--outputjson`, `go vet`, `cargo check --message-format
 * short`, and any other `file:line:col: message` line. Paths come out relative to the repository
 * with `/`, whatever the tool printed (a Windows path, the copy's own folder, a `./` in front).
 *
 * How old problems become new ones: the line a problem was on is carried through the diff's hunks
 * to where that line is now (a file that was renamed is followed), and two problems are the same
 * when they share the tool, the file, the code and the message (digits and quoted names kept,
 * spaces collapsed) and the carried line is the line they are on. A problem whose line moved by
 * a few is still the same; one that moved far is the same only when nothing else could be. Each
 * old problem is used once, so a second copy of an old mistake counts as new.
 */
import { stripAnsi } from "./clean";
import type { Change } from "./lab";
import { redactSecrets } from "./redact";

// ── A problem ──────────────────────────────────────────────────────────────────────────────────

export type Severity = "error" | "warning" | "info";

/** One thing a tool reported. `path` is relative to the repository, with `/`. `tool` is set by whoever ran the tool. */
export type Problem = { path: string; line: number; col?: number; code?: string; severity: Severity; message: string; tool?: string };

export type ParserId = "tsc" | "eslint" | "ruff" | "mypy" | "pyright" | "govet" | "cargo" | "generic" | "any";

export type ParseOpts = {
  /** Folders a tool may print in front of a path: the copy's, the repository's. Taken off, with the slash after them. */
  roots?: readonly string[];
  /** Where the folder the tool ran in is inside the repository ("" at the top, "app" for a subfolder), put in front of a relative path. */
  prefix?: string;
};

/** The most a tool may report before Faro says it is too much to compare. */
export const MAX_PROBLEMS = 5000;
const MESSAGE_MAX = 400;

// ── Paths and messages ─────────────────────────────────────────────────────────────────────────

const slashes = (p: string): string => p.replace(/\\/g, "/");
const absolute = (p: string): boolean => p.startsWith("/") || /^[A-Za-z]:\//.test(p);
const drive = (p: string): boolean => /^[A-Za-z]:\//.test(p);
/** The folder every Faro copy lives in, whatever the system's temp folder is called. */
const LAB = /(?:^|\/)faro-lab-[0-9a-f]{12}\/(.*)$/i;
const LAB_IN_TEXT = /(?:[A-Za-z]:)?[^\s'"`<>|]*?faro-lab-[0-9a-f]{12}(?:[\\/]|\b)/g;

/** `a/./b/../c` as `a/c`; a path that climbs out of its start keeps its `..`. */
function collapse(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** A path as a tool printed it, as the repository names it. */
export function repoPathOf(raw: string, opts: ParseOpts = {}): string {
  let p = slashes(raw.trim().replace(/^["'`]|["'`]$/g, ""));
  p = p.replace(/^file:\/\/\/([A-Za-z]:\/)/i, "$1").replace(/^file:\/\//i, "");
  for (const root of opts.roots ?? []) {
    const r = slashes(root).replace(/\/+$/, "");
    if (!r) continue;
    const head = `${r}/`;
    // Windows paths differ in case from one tool to the next; others don't.
    const same = drive(r) ? p.slice(0, head.length).toLowerCase() === head.toLowerCase() : p.startsWith(head);
    if (same) return collapse(p.slice(head.length));
  }
  if (absolute(p)) {
    const lab = LAB.exec(p);
    return lab ? collapse(lab[1]!) : p;
  }
  const prefix = slashes(opts.prefix ?? "").replace(/^\/+|\/+$/g, "");
  return collapse(prefix ? `${prefix}/${p}` : p);
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Message text with the copy's folder (and the repository's) taken out, so the old copy and the new one say the same thing. */
export function scrubMessage(text: string, opts: ParseOpts = {}): string {
  let out = text;
  for (const root of opts.roots ?? []) {
    const r = slashes(root).replace(/\/+$/, "");
    if (r.length < 4) continue;
    out = out.replace(new RegExp(`${escapeRe(r).replace(/\//g, "[\\\\/]")}(?:[\\\\/]|\\b)`, "gi"), "");
  }
  return out.replace(LAB_IN_TEXT, "");
}

/** A message as it is compared: spaces collapsed, nothing else changed (digits and quoted names stay). */
export const normMessage = (message: string): string => scrubMessage(message).replace(/\s+/g, " ").trim();

const SEV = (word: string): Severity => (/^warn/i.test(word) ? "warning" : /^(?:info|note|message|suggestion|hint)/i.test(word) ? "info" : "error");

type Raw = { path: string; line: number; col?: number; code?: string; severity: Severity; message: string };

function make(raw: Raw, opts: ParseOpts): Problem | null {
  const path = repoPathOf(raw.path, opts);
  const message = redactSecrets(scrubMessage(raw.message, opts)).replace(/\s+/g, " ").trim().slice(0, MESSAGE_MAX);
  if (!path || !message) return null;
  const problem: Problem = { path, line: Number.isFinite(raw.line) && raw.line > 0 ? Math.floor(raw.line) : 1, severity: raw.severity, message };
  if (raw.col && Number.isFinite(raw.col) && raw.col > 0) problem.col = Math.floor(raw.col);
  if (raw.code) problem.code = raw.code.slice(0, 60);
  return problem;
}

/** `text` without the byte-order mark some tools write first. */
const unbom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/**
 * The lines of tool output, with CRLF, colour codes and a leading byte-order mark gone. A line the
 * cleaned output folded ("…  (×3)") counts as the three lines it stood for.
 */
function linesOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of stripAnsi(unbom(text)).split(/\r?\n/)) {
    // No diagnostic is this long; a minified file or a dump isn't searched for one.
    if (raw.length > 4000) continue;
    const m = /^(.*\S)\s+\(×(\d+)\)$/.exec(raw);
    const times = m ? Math.min(Number(m[2]), 50) : 1;
    for (let i = 0; i < times; i++) out.push(m ? m[1]! : raw);
  }
  return out;
}

// ── tsc ────────────────────────────────────────────────────────────────────────────────────────

const TSC = /^(.+?)\((\d+),(\d+)\):\s+(error|warning|info|message|suggestion)\s+TS(\d+):\s*(.*)$/;
/** What `--pretty` writes when the colours are off: `file:line:col - error TS1234: msg`. */
const TSC_PRETTY = /^(.+?):(\d+):(\d+)\s+-\s+(error|warning|info|message|suggestion)\s+TS(\d+):\s*(.*)$/;

const fromTsc = (line: string, opts: ParseOpts): Problem | null => {
  const m = TSC.exec(line) ?? TSC_PRETTY.exec(line);
  return m ? make({ path: m[1]!, line: Number(m[2]), col: Number(m[3]), code: `TS${m[5]}`, severity: SEV(m[4]!), message: m[6]! }, opts) : null;
};

/** `tsc --noEmit --pretty false`. An error with no file (a missing tsconfig, TS18003) isn't a problem in any file and is left out. */
export function parseTsc(text: string, opts: ParseOpts = {}): Problem[] {
  return linesOf(text).flatMap((l) => fromTsc(l, opts) ?? []);
}

// ── ruff ───────────────────────────────────────────────────────────────────────────────────────

/** `file:line:col: F401 [*] message`: the `[*]` says a fix exists, which is not part of the message. */
const RUFF = /^(.+?):(\d+):(\d+):\s+([A-Z]{1,5}\d{1,4})\s+(?:\[\*\]\s+)?(.*)$/;

const fromRuff = (line: string, opts: ParseOpts): Problem | null => {
  const m = RUFF.exec(line);
  return m ? make({ path: m[1]!, line: Number(m[2]), col: Number(m[3]), code: m[4]!, severity: "error", message: m[5]! }, opts) : null;
};

/** `ruff check --output-format concise`. */
export function parseRuff(text: string, opts: ParseOpts = {}): Problem[] {
  return linesOf(text).flatMap((l) => fromRuff(l, opts) ?? []);
}

// ── mypy ───────────────────────────────────────────────────────────────────────────────────────

const MYPY = /^(.+?):(\d+)(?::(\d+))?:\s+(error|warning|note):\s+(.*?)(?:\s{2,}\[([\w-]+)\])?$/;

const fromMypy = (line: string, opts: ParseOpts): Problem | null => {
  const m = MYPY.exec(line);
  // A note explains the error above it; it isn't one.
  if (!m || m[4] === "note") return null;
  return make({ path: m[1]!, line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined, code: m[6], severity: SEV(m[4]!), message: m[5]! }, opts);
};

/** `mypy`: `file:line: error: message  [code]`, with a column when mypy was asked for one. */
export function parseMypy(text: string, opts: ParseOpts = {}): Problem[] {
  return linesOf(text).flatMap((l) => fromMypy(l, opts) ?? []);
}

// ── cargo ──────────────────────────────────────────────────────────────────────────────────────

const CARGO = /^(.+?):(\d+):(\d+):\s+(error|warning)(?:\[([A-Za-z]\d{3,5})\])?:\s+(.*)$/;

const fromCargo = (line: string, opts: ParseOpts): Problem | null => {
  const m = CARGO.exec(line);
  return m ? make({ path: m[1]!, line: Number(m[2]), col: Number(m[3]), code: m[5], severity: SEV(m[4]!), message: m[6]! }, opts) : null;
};

/** `cargo check --message-format short`. The summary lines ("error: could not compile…") name no file and are left out. */
export function parseCargo(text: string, opts: ParseOpts = {}): Problem[] {
  return linesOf(text).flatMap((l) => fromCargo(l, opts) ?? []);
}

// ── go vet, and any `file:line:col: message` ───────────────────────────────────────────────────

const GENERIC = /^(?:vet:\s+)?(.+?):(\d+)(?::(\d+))?:\s*(?:(fatal error|error|warning|info|note|hint)\b:?\s*)?(.+)$/i;
/** A path worth believing: it has an extension or a folder, and isn't a URL. */
const PLAUSIBLE = (path: string): boolean => path === path.trim() && !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path) && (/\.[A-Za-z0-9]{1,10}$/.test(path) || /[\\/]/.test(path));

const fromGeneric = (line: string, opts: ParseOpts): Problem | null => {
  const m = GENERIC.exec(line);
  if (!m || !PLAUSIBLE(m[1]!)) return null;
  const word = (m[4] ?? "error").toLowerCase();
  if (word === "note") return null;
  return make({ path: m[1]!, line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined, severity: SEV(word), message: m[5]! }, opts);
};

/** `go vet ./...`: `# pkg` lines and `vet:` prefixes are left out; the rest is `file:line:col: message`. */
export function parseGoVet(text: string, opts: ParseOpts = {}): Problem[] {
  return linesOf(text).flatMap((l) => (l.startsWith("#") ? [] : (fromGeneric(l, opts) ?? [])));
}

/** Whatever `file:line:col: message` a command prints. */
export function parseGeneric(text: string, opts: ParseOpts = {}): Problem[] {
  return linesOf(text).flatMap((l) => fromGeneric(l, opts) ?? []);
}

// ── JSON: ESLint and pyright ───────────────────────────────────────────────────────────────────

/** The JSON in `text` that starts with `open`, even with a warning printed before it or after it. Undefined when there is none. */
function jsonIn(text: string, open: "[" | "{"): unknown {
  const t = stripAnsi(unbom(text)).trim();
  const close = open === "[" ? "]" : "}";
  const starts = [0];
  for (const m of t.matchAll(open === "[" ? /^\[/gm : /^\{/gm)) if (m.index !== undefined && m.index > 0) starts.push(m.index);
  for (const at of starts.slice(0, 4)) {
    if (t[at] !== open) continue;
    for (const end of [t.length, t.lastIndexOf(close) + 1]) {
      if (end <= at) continue;
      try {
        return JSON.parse(t.slice(at, end)) as unknown;
      } catch {
        // Try the next cut.
      }
    }
  }
  return undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * ESLint `-f json`. Null when `text` isn't ESLint's JSON (so a failed run isn't taken for a clean
 * one); an empty list when it is and nothing was reported. The warning ESLint gives for a file it
 * was told to lint and ignores is not a problem in that file.
 */
export function parseEslint(raw: string, opts: ParseOpts = {}): Problem[] | null {
  const data = jsonIn(raw, "[");
  if (!Array.isArray(data)) return null;
  const out: Problem[] = [];
  for (const file of data) {
    if (!isObject(file) || typeof file.filePath !== "string" || !Array.isArray(file.messages)) return null;
    for (const m of file.messages) {
      if (!isObject(m)) continue;
      const message = str(m.message);
      const code = str(m.ruleId) || undefined;
      if (!code && /^File ignored\b/.test(message)) continue;
      const made = make({ path: file.filePath, line: num(m.line), col: num(m.column), code, severity: num(m.severity) === 1 ? "warning" : "error", message }, opts);
      if (made) out.push(made);
    }
  }
  return out;
}

/** pyright `--outputjson`: lines and columns count from 0 there. Null when `text` isn't pyright's JSON. */
export function parsePyright(raw: string, opts: ParseOpts = {}): Problem[] | null {
  const data = jsonIn(raw, "{");
  if (!isObject(data) || !Array.isArray(data.generalDiagnostics)) return null;
  const out: Problem[] = [];
  for (const d of data.generalDiagnostics) {
    if (!isObject(d) || typeof d.file !== "string") continue;
    const start = isObject(d.range) && isObject(d.range.start) ? d.range.start : {};
    const severity: Severity = d.severity === "warning" ? "warning" : d.severity === "error" ? "error" : "info";
    const made = make({ path: d.file, line: num(start.line) + 1, col: num(start.character) + 1, code: str(d.rule) || undefined, severity, message: str(d.message) }, opts);
    if (made) out.push(made);
  }
  return out;
}

// ── Any of them ────────────────────────────────────────────────────────────────────────────────

/** The line formats in the order they are tried: the most specific first, so a code is kept when there is one. */
const LINE_FORMATS: ReadonlyArray<(line: string, opts: ParseOpts) => Problem | null> = [fromTsc, fromCargo, fromMypy, fromRuff, fromGeneric];

/** The generic reader and every known one: JSON when it is ESLint's or pyright's, else line by line. For commands the config names. */
export function parseAny(raw: string, opts: ParseOpts = {}): Problem[] {
  if (/^\s*[[{]/m.test(raw)) {
    const eslint = parseEslint(raw, opts);
    if (eslint) return eslint;
    const pyright = parsePyright(raw, opts);
    if (pyright) return pyright;
  }
  return linesOf(raw).flatMap((line) => {
    for (const read of LINE_FORMATS) {
      const p = read(line, opts);
      if (p) return [p];
    }
    return [];
  });
}

/** Problems from a tool's output, read the way that tool prints them. Null for JSON that isn't that tool's. */
export function parseWith(parser: ParserId, raw: string, opts: ParseOpts = {}): Problem[] | null {
  switch (parser) {
    case "tsc":
      return parseTsc(raw, opts);
    case "eslint":
      return parseEslint(raw, opts);
    case "ruff":
      return parseRuff(raw, opts);
    case "mypy":
      return parseMypy(raw, opts);
    case "pyright":
      return parsePyright(raw, opts);
    case "govet":
      return parseGoVet(raw, opts);
    case "cargo":
      return parseCargo(raw, opts);
    case "generic":
      return parseGeneric(raw, opts);
    default:
      return parseAny(raw, opts);
  }
}

// ── Every sentence Faro says here ──────────────────────────────────────────────────────────────

export const problemsWhy = {
  clean: "Nothing the tools report now is new: it was all there before this change.",
  fresh: "The tools didn't report these on the old code.",
  unknown: "A tool couldn't run on one side, so Faro can't say what is new.",
  noChanges: "Nothing changed since that point.",
  tooMany: "Too many files changed to copy into a throwaway folder.",
  noTools: "Faro found no type checker or linter to run here. Add commands to .faro/config.json.",
  untrusted: "This repo's .faro files aren't trusted yet. Trust them on the repo's card first.",
  noMain: "There is no main branch to compare with here.",
  noTurn: "Faro has no kept turn for this folder. Choose Branch to compare with where the branch forked.",
  slow: "It ran past its time limit.",
  missing: "It isn't installed here, or it couldn't start.",
  noOutput: "It exited with an error and printed nothing Faro can read.",
  unreadable: "It printed something Faro can't read.",
  tooManyProblems: "It reported too many problems to compare.",
  noCopy: "Faro couldn't make a copy of the repo to run it in.",
} as const;

/** Which side a tool failed on. */
export const sideWords = {
  old: "It couldn't run on the old code.",
  new: "It couldn't run on your files.",
  both: "It couldn't run on the old code or on your files.",
} as const;

/** Why a tool Faro knows of isn't going to run: its program isn't there. */
export const skipWords = {
  node: "{name} isn't installed in this folder's node_modules, so Faro skips it.",
  exe: "{name} isn't installed on this computer, so Faro skips it.",
} as const;

export type SkipCode = keyof typeof skipWords;

const MISSING = /not recognized as an internal or external command|command not found|is not recognized as|No such file or directory|ENOENT|could not determine executable|npx canceled|missing packages|Cannot find module|MODULE_NOT_FOUND|executable file not found|Unable to locate|is not installed/i;

export type RunOutput = { code: number | null; timedOut: boolean; output: string };
export type Read = { ok: true; problems: Problem[] } | { ok: false; why: string };

/**
 * What a tool's run says. A tool that exits with an error after reporting problems did its job (the
 * exit code is how it says there are some); one that exits with an error and reports nothing
 * Faro can read did not run, and nothing is claimed from it. JSON from ESLint or pyright counts as
 * read whatever the exit code, even when it lists nothing.
 */
export function readOutput(parser: ParserId, run: RunOutput, opts: ParseOpts = {}): Read {
  if (run.timedOut) return { ok: false, why: problemsWhy.slow };
  const problems = parseWith(parser, run.output, opts);
  const json = parser === "eslint" || parser === "pyright";
  if (problems === null) return { ok: false, why: MISSING.test(run.output) ? problemsWhy.missing : problemsWhy.unreadable };
  if (problems.length > MAX_PROBLEMS) return { ok: false, why: problemsWhy.tooManyProblems };
  if (json || run.code === 0 || problems.length > 0) return { ok: true, problems };
  return { ok: false, why: run.code === null || MISSING.test(run.output) ? problemsWhy.missing : problemsWhy.noOutput };
}

// ── What a change did to the lines ─────────────────────────────────────────────────────────────

/** One hunk of a `-U0` diff: `oldCount` lines from `oldStart` became `newCount` lines from `newStart`. */
export type Hunk = { oldStart: number; oldCount: number; newStart: number; newCount: number };

/**
 * What happened to a file between the old code and now. `path` is where it is now (where it was, for
 * a deleted one) and `from` where it was before when it was renamed. `hunks` is null when they
 * aren't known: then no line can be carried, only matched by nearness.
 */
export type FileMove = { path: string; from: string | null; status: "A" | "M" | "D" | "R"; hunks: Hunk[] | null };

/**
 * `git diff --name-status -z -M`: "M\0path\0", "R087\0old\0new\0", "A\0path\0". A copy counts as added.
 * Paths are as git writes them; a `\` is turned into `/`.
 */
export function parseMoves(raw: string): FileMove[] {
  const fields = raw.split("\0");
  const out: FileMove[] = [];
  for (let i = 0; i < fields.length; ) {
    const code = fields[i]?.trim() ?? "";
    if (!code) {
      i++;
      continue;
    }
    if (code[0] === "R" || code[0] === "C") {
      const from = fields[i + 1];
      const path = fields[i + 2];
      i += 3;
      if (!from || !path) continue;
      out.push(code[0] === "R" ? { path: slashes(path), from: slashes(from), status: "R", hunks: [] } : { path: slashes(path), from: null, status: "A", hunks: [] });
      continue;
    }
    const path = fields[i + 1];
    i += 2;
    if (!path) continue;
    out.push({ path: slashes(path), from: null, status: code[0] === "A" ? "A" : code[0] === "D" ? "D" : "M", hunks: [] });
  }
  return out;
}

/** The hunks of a `-U0` diff, per file as it is now. Binary files and mode-only changes have none. */
export function parseHunks(diff: string): Map<string, Hunk[]> {
  const out = new Map<string, Hunk[]>();
  let hunks: Hunk[] | null = null;
  for (const raw of diff.split(/\r?\n/)) {
    if (raw.startsWith("diff --git ")) {
      hunks = null;
      const rest = raw.slice("diff --git ".length);
      // "a/x b/x": the path is the half both sides share (a name with spaces still splits at the one place the halves are equal).
      let path = "";
      for (let at = rest.indexOf(" b/"); at >= 0; at = rest.indexOf(" b/", at + 1)) {
        if (rest.startsWith("a/") && rest.slice(2, at) === rest.slice(at + 3)) {
          path = rest.slice(at + 3);
          break;
        }
      }
      if (!path) path = rest.slice(rest.lastIndexOf(" b/") + 3);
      hunks = [];
      out.set(slashes(path), hunks);
      continue;
    }
    if (hunks && raw.startsWith("rename to ")) {
      // A rename names its new path here; the header above had the old one twice or a guess.
      for (const [key, value] of out) if (value === hunks) out.delete(key);
      out.set(slashes(raw.slice("rename to ".length)), hunks);
      continue;
    }
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (m && hunks) hunks.push({ oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newCount: m[4] === undefined ? 1 : Number(m[4]) });
  }
  return out;
}

/** The moves with their hunks put in, from the diff of the files that have problems. A file the diff doesn't mention keeps none; one in `unsure` has them unknown. */
export function withHunks(moves: readonly FileMove[], diff: string, unsure: ReadonlySet<string> = new Set()): FileMove[] {
  const hunks = parseHunks(diff);
  return moves.map((m) => (unsure.has(m.path) ? { ...m, hunks: null } : { ...m, hunks: hunks.get(m.path) ?? [] }));
}

/**
 * Where line `line` of the old file is in the new one. `exact` when the line itself is still there;
 * otherwise (it was changed or removed) the closest place to where it was, which is only a guess.
 */
export function mapLine(hunks: readonly Hunk[] | null, line: number): { line: number; exact: boolean } {
  if (hunks === null) return { line, exact: false };
  let delta = 0;
  for (const h of hunks) {
    if (h.oldCount === 0) {
      // Lines were put in after old line `oldStart`.
      if (line <= h.oldStart) break;
      delta += h.newCount;
      continue;
    }
    if (line < h.oldStart) break;
    if (line < h.oldStart + h.oldCount) return { line: Math.max(1, h.newStart + Math.min(line - h.oldStart, Math.max(h.newCount - 1, 0))), exact: false };
    delta += h.newCount - h.oldCount;
  }
  return { line: Math.max(1, line + delta), exact: true };
}

// ── Old problems against new ───────────────────────────────────────────────────────────────────

export type Matched = {
  /** On your files and not on the old code. */
  fresh: Problem[];
  /** On the old code and not on your files any more. */
  fixed: Problem[];
  /** On both. */
  kept: number;
};

/** How far apart the lines of two problems may be to be the same one, once the diff has carried the old line. */
const NEAR = 3;

const byPlace = (a: Problem, b: Problem): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line || (a.col ?? 0) - (b.col ?? 0));

/**
 * Splits two lists of problems from the same tool into new, fixed and already there. `moves` says
 * what the change did to each file (null when it isn't known). Each old problem is used once: the
 * same line first, then the nearest within 3 lines, then the same file, code and message anywhere.
 */
export function matchProblems(base: readonly Problem[], now: readonly Problem[], moves: readonly FileMove[] | null): Matched {
  const byOld = new Map<string, FileMove>();
  for (const m of moves ?? []) if (m.status !== "A") byOld.set(m.from ?? m.path, m);
  type Slot = { path: string | null; line: number; exact: boolean; key: string };
  const keyOf = (p: Problem, path: string): string => `${p.tool ?? ""}\u0001${path}\u0001${p.code ?? ""}\u0001${normMessage(p.message)}`;
  const slots: Slot[] = base.map((p) => {
    const move = byOld.get(p.path);
    if (move?.status === "D") return { path: null, line: p.line, exact: false, key: "" };
    const path = move ? move.path : p.path;
    const at = moves === null ? { line: p.line, exact: false } : mapLine(move ? move.hunks : [], p.line);
    return { path, line: at.line, exact: at.exact, key: keyOf(p, path) };
  });
  const groups = new Map<string, number[]>();
  now.forEach((p, j) => {
    const key = keyOf(p, p.path);
    const list = groups.get(key);
    if (list) list.push(j);
    else groups.set(key, [j]);
  });
  const taken = new Array<boolean>(now.length).fill(false);
  const paired = new Array<number>(base.length).fill(-1);
  /** A column apart is a tie-break and never a reason to refuse. */
  const cols = (a: Problem, b: Problem): number => (a.col !== undefined && b.col !== undefined ? Math.min(Math.abs(a.col - b.col), 999) : 0);

  const pick = (i: number, j: number): void => {
    paired[i] = j;
    taken[j] = true;
  };

  // Each key is paired on its own: two problems with different tools, files, codes or messages
  // never meet. A small group is cheaper to scan than to index; a large one (thousands of copies
  // of the same message) is answered by sorted lines and columns, so it isn't quadratic.
  const slotsOf = new Map<string, number[]>();
  for (let i = 0; i < base.length; i++) {
    const slot = slots[i]!;
    if (slot.path === null) continue;
    const list = slotsOf.get(slot.key);
    if (list) list.push(i);
    else slotsOf.set(slot.key, [i]);
  }

  const SCAN = 4096;
  for (const [key, at] of slotsOf) {
    const found = groups.get(key);
    if (!found || !found.length) continue;
    if (at.length * found.length <= SCAN) {
      const pass = (distance: (slot: Slot, p: Problem) => number | null): void => {
        for (const i of at) {
          if (paired[i]! >= 0) continue;
          const slot = slots[i]!;
          let best = -1;
          let bestD = Number.POSITIVE_INFINITY;
          for (const j of found) {
            if (taken[j]) continue;
            const d = distance(slot, now[j]!);
            if (d === null) continue;
            const total = d * 1000 + cols(base[i]!, now[j]!);
            if (total < bestD) {
              best = j;
              bestD = total;
            }
          }
          if (best >= 0) pick(i, best);
        }
      };
      pass((s, p) => (s.exact && p.line === s.line ? 0 : null));
      pass((s, p) => (Math.abs(p.line - s.line) <= NEAR ? Math.abs(p.line - s.line) : null));
      pass((s, p) => Math.abs(p.line - s.line));
      continue;
    }

    // A new problem at a line and column, with where it sits in the group (its order is the last tie-break).
    type Item = { j: number; line: number; col: number | undefined; li: number; ci: number };
    type Line = {
      all: Item[];
      allAt: number;
      none: Item[];
      noneAt: number;
      cols: number[];
      colItems: Item[][];
      colAt: number[];
      colCount: number[];
      next: number[];
      prev: number[];
    };
    const items: Item[] = found.map((j) => ({ j, line: now[j]!.line, col: now[j]!.col, li: -1, ci: -1 }));
    const itemOf = new Map<number, Item>(items.map((it) => [it.j, it]));
    const byLine = new Map<number, Item[]>();
    for (const it of items) {
      const list = byLine.get(it.line);
      if (list) list.push(it);
      else byLine.set(it.line, [it]);
    }
    const lineNos = [...byLine.keys()].sort((a, b) => a - b);
    const lineAt = new Map<number, number>();
    lineNos.forEach((line, li) => lineAt.set(line, li));

    // "The first still-free index at or after this one", and the same going down. Taking a line or
    // column only ever removes it, so the chains never have to be undone.
    const findNext = (next: number[], n: number, from: number): number => {
      let at = from;
      while (at < n && next[at] !== at) at = next[at]!;
      while (from < n && next[from] !== from) {
        const step = next[from]!;
        next[from] = at;
        from = step;
      }
      return at;
    };
    const findPrev = (prev: number[], from: number): number => {
      if (from < 0) return -1;
      let at = from;
      while (at >= 0 && prev[at] !== at) at = prev[at]!;
      while (from >= 0 && prev[from] !== from) {
        const step = prev[from]!;
        prev[from] = at;
        from = step;
      }
      return at;
    };
    const lower = (values: readonly number[], value: number): number => {
      let lo = 0;
      let hi = values.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (values[mid]! < value) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    const lines: Line[] = [];
    const lineCount: number[] = [];
    lineNos.forEach((line, li) => {
      const list = byLine.get(line)!;
      list.sort((a, b) => a.j - b.j);
      const none = list.filter((it) => it.col === undefined);
      const byCol = new Map<number, Item[]>();
      for (const it of list) {
        it.li = li;
        if (it.col === undefined) continue;
        const col = byCol.get(it.col);
        if (col) col.push(it);
        else byCol.set(it.col, [it]);
      }
      const colVals = [...byCol.keys()].sort((a, b) => a - b);
      const colItems = colVals.map((col, ci) => {
        const held = byCol.get(col)!;
        held.sort((a, b) => a.j - b.j);
        for (const it of held) it.ci = ci;
        return held;
      });
      const n = colVals.length;
      lines.push({ all: list, allAt: 0, none, noneAt: 0, cols: colVals, colItems, colAt: new Array<number>(n).fill(0), colCount: colItems.map((held) => held.length), next: Array.from({ length: n }, (_, k) => k), prev: Array.from({ length: n }, (_, k) => k) });
      lineCount.push(list.length);
    });
    const lineNext = Array.from({ length: lineNos.length }, (_, k) => k);
    const linePrev = Array.from({ length: lineNos.length }, (_, k) => k);

    const remove = (it: Item): void => {
      const li = it.li;
      if (--lineCount[li]! === 0) {
        lineNext[li] = findNext(lineNext, lineNos.length, li + 1);
        linePrev[li] = findPrev(linePrev, li - 1);
      }
      if (it.ci < 0) return;
      const line = lines[li]!;
      if (--line.colCount[it.ci]! === 0) {
        line.next[it.ci] = findNext(line.next, line.cols.length, it.ci + 1);
        line.prev[it.ci] = findPrev(line.prev, it.ci - 1);
      }
    };

    /** The best free problem on one line for a column: nearest column first, then the earlier problem. */
    const onLine = (li: number, col: number | undefined): { d: number; j: number } | null => {
      const line = lines[li]!;
      while (line.allAt < line.all.length && taken[line.all[line.allAt]!.j]) line.allAt++;
      const earliest = (): { d: number; j: number } | null => (line.allAt < line.all.length ? { d: 0, j: line.all[line.allAt]!.j } : null);
      if (col === undefined) return earliest();
      let best: { d: number; j: number } | null = null;
      while (line.noneAt < line.none.length && taken[line.none[line.noneAt]!.j]) line.noneAt++;
      if (line.noneAt < line.none.length) best = { d: 0, j: line.none[line.noneAt]!.j };
      const take = (ci: number): void => {
        if (ci < 0 || ci >= line.cols.length) return;
        const held = line.colItems[ci]!;
        let at = line.colAt[ci]!;
        while (at < held.length && taken[held[at]!.j]) at++;
        line.colAt[ci] = at;
        if (at >= held.length) return;
        const d = Math.abs(line.cols[ci]! - col);
        // 999 is the cap: from there on every column counts the same, so the earliest problem wins.
        if (d >= 999) return;
        const j = held[at]!.j;
        if (!best || d < best.d || (d === best.d && j < best.j)) best = { d, j };
      };
      const lo = lower(line.cols, col);
      take(findNext(line.next, line.cols.length, lo));
      take(findPrev(line.prev, lo - 1));
      if (best) return best;
      // Every free problem on the line is 999 or more columns away: they all count alike.
      return line.allAt < line.all.length ? { d: 999, j: line.all[line.allAt]!.j } : null;
    };

    const nearest = (line: number): Array<{ li: number; d: number }> => {
      const lo = lower(lineNos, line);
      const up = findNext(lineNext, lineNos.length, lo);
      const down = findPrev(linePrev, lo - 1);
      const du = up < lineNos.length ? lineNos[up]! - line : Number.POSITIVE_INFINITY;
      const dd = down >= 0 ? line - lineNos[down]! : Number.POSITIVE_INFINITY;
      const d = Math.min(du, dd);
      const out: Array<{ li: number; d: number }> = [];
      if (d === Number.POSITIVE_INFINITY) return out;
      if (du === d) out.push({ li: up, d: du });
      if (dd === d) out.push({ li: down, d: dd });
      return out;
    };

    // 1. The same line, when the diff says the line itself is still there.
    for (const i of at) {
      if (paired[i]! >= 0) continue;
      const slot = slots[i]!;
      if (!slot.exact) continue;
      const li = lineAt.get(slot.line);
      if (li === undefined) continue;
      const best = onLine(li, base[i]!.col);
      if (best) {
        pick(i, best.j);
        remove(itemOf.get(best.j)!);
      }
    }
    // 2. Within three lines, and 3. the same file, code and message anywhere.
    for (const reach of [NEAR, Number.POSITIVE_INFINITY]) {
      for (const i of at) {
        if (paired[i]! >= 0) continue;
        const slot = slots[i]!;
        const near = reach === NEAR ? (dl: number): boolean => dl <= NEAR : (): boolean => true;
        let best: { total: number; j: number } | null = null;
        const consider = (li: number, d: number): void => {
          if (!near(d)) return;
          const got = onLine(li, base[i]!.col);
          if (!got) return;
          const total = d * 1000 + got.d;
          if (!best || total < best.total || (total === best.total && got.j < best.j)) best = { total, j: got.j };
        };
        if (reach === NEAR) {
          for (let d = 0; d <= NEAR; d++) {
            for (const line of d === 0 ? [slot.line] : [slot.line - d, slot.line + d]) {
              const li = lineAt.get(line);
              if (li !== undefined) consider(li, d);
            }
          }
        } else {
          for (const hit of nearest(slot.line)) consider(hit.li, hit.d);
        }
        if (best) {
          const j = (best as { total: number; j: number }).j;
          pick(i, j);
          remove(itemOf.get(j)!);
        }
      }
    }
  }
  return {
    fresh: now.filter((_, j) => !taken[j]).sort(byPlace),
    fixed: base.filter((_, i) => paired[i]! < 0).sort(byPlace),
    kept: paired.filter((j) => j >= 0).length,
  };
}

// ── Several tools ──────────────────────────────────────────────────────────────────────────────

/** One side of one tool: what it reported, or why it couldn't be read. */
export type SideRun = { problems: Problem[]; failed: string | null; secs: number; tail: string };

export type ToolRun = { id: string; label: string; command: string; source: string; old: SideRun; now: SideRun };

export type ToolOutcome = {
  id: string;
  label: string;
  command: string;
  source: string;
  status: "compared" | "failed";
  /** Which side failed, when one did. */
  side: "old" | "new" | "both" | null;
  /** Why, in a sentence from `problemsWhy`. */
  why: string;
  tail: string;
  base: number;
  now: number;
  fresh: number;
  fixed: number;
  kept: number;
  secs: number;
};

export type Compared = { tools: ToolOutcome[]; fresh: Problem[]; fixed: Problem[]; kept: number };

/** Every tool's two runs, matched. A tool that couldn't run on a side claims nothing: it is named, and its problems are left out. */
export function compareRuns(runs: readonly ToolRun[], moves: readonly FileMove[] | null): Compared {
  const tools: ToolOutcome[] = [];
  const fresh: Problem[] = [];
  const fixed: Problem[] = [];
  let kept = 0;
  for (const r of runs) {
    const head = { id: r.id, label: r.label, command: r.command, source: r.source, secs: r.old.secs + r.now.secs };
    if (r.old.failed !== null || r.now.failed !== null) {
      const side = r.old.failed !== null && r.now.failed !== null ? "both" : r.old.failed !== null ? "old" : "new";
      tools.push({ ...head, status: "failed", side, why: (side === "new" ? r.now.failed : r.old.failed) ?? problemsWhy.noOutput, tail: side === "new" ? r.now.tail : r.old.tail, base: 0, now: 0, fresh: 0, fixed: 0, kept: 0 });
      continue;
    }
    const base = r.old.problems.map((p) => ({ ...p, tool: r.id }));
    const now = r.now.problems.map((p) => ({ ...p, tool: r.id }));
    const m = matchProblems(base, now, moves);
    tools.push({ ...head, status: "compared", side: null, why: "", tail: "", base: base.length, now: now.length, fresh: m.fresh.length, fixed: m.fixed.length, kept: m.kept });
    fresh.push(...m.fresh);
    fixed.push(...m.fixed);
    kept += m.kept;
  }
  // By file and line, whichever tool said it, so a list that is cut keeps whole files.
  return { tools, fresh: fresh.sort(byPlace), fixed: fixed.sort(byPlace), kept };
}

// ── What it says ───────────────────────────────────────────────────────────────────────────────

export type ProblemsVerdict = "clean" | "new" | "unknown";

/**
 * "No new problems" only when every tool was compared. A new problem is real whatever else
 * couldn't be compared; the tool that couldn't is named beside it.
 */
export function problemsVerdict(t: { fresh: number; tools: ReadonlyArray<{ status: "compared" | "failed" }> }): { verdict: ProblemsVerdict; why: string } {
  if (t.fresh > 0) return { verdict: "new", why: problemsWhy.fresh };
  if (!t.tools.length || t.tools.some((x) => x.status === "failed")) return { verdict: "unknown", why: problemsWhy.unknown };
  return { verdict: "clean", why: problemsWhy.clean };
}

/** The English of each title; "new" takes `n`. */
export const problemsTitles = {
  clean: "No new problems",
  new: "{n} new problems",
  newOne: "1 new problem",
  unknown: "Couldn't compare",
} as const;

/** The title for a result: a key of `problemsTitles` and the values for its placeholders. */
export function problemsTitle(r: { verdict: ProblemsVerdict; freshTotal: number }): { key: string; vars?: { n: number } } {
  if (r.verdict !== "new") return { key: problemsTitles[r.verdict] };
  return r.freshTotal === 1 ? { key: problemsTitles.newOne } : { key: problemsTitles.new, vars: { n: r.freshTotal } };
}

/** The title in English, with its number in. */
export function problemsTitleText(r: { verdict: ProblemsVerdict; freshTotal: number }): string {
  const { key, vars } = problemsTitle(r);
  return vars ? key.replace(/\{(\w+)\}/g, (m, k: string) => String((vars as Record<string, number>)[k] ?? m)) : key;
}

/** The pieces of "3 new problems · 2 fixed · 41 already there": keys for the client to translate, each with its number. */
export const problemsPieces = { fixed: "{n} fixed", kept: "{n} already there" } as const;

/** "3 new problems · 2 fixed · 41 already there", in English, for a line that has no translation step. Nothing is said of fixed ones when none were. */
export function problemsSummaryText(r: { verdict: ProblemsVerdict; freshTotal: number; fixedTotal: number; kept: number }): string {
  if (r.verdict === "unknown") return problemsTitles.unknown;
  const parts = [problemsTitleText(r)];
  if (r.fixedTotal > 0) parts.push(problemsPieces.fixed.replace("{n}", String(r.fixedTotal)));
  parts.push(problemsPieces.kept.replace("{n}", String(r.kept)));
  return parts.join(" · ");
}

export type ProblemsMessageInput = {
  verdict: ProblemsVerdict;
  scope: "turn" | "branch";
  tools: ReadonlyArray<{ label: string; status: "compared" | "failed" }>;
  fresh: ReadonlyArray<Pick<Problem, "path" | "line" | "code" | "message">>;
  freshTotal: number;
};

const TELL_PROBLEMS = 30;

/** What "Tell the agent" sends: the new problems and what to do about them. Null when there are none. */
export function problemsMessage(r: ProblemsMessageInput): string | null {
  if (r.verdict !== "new" || !r.fresh.length) return null;
  const ran = r.tools.filter((t) => t.status === "compared").map((t) => t.label);
  const failed = r.tools.filter((t) => t.status === "failed").map((t) => t.label);
  const shown = r.fresh.slice(0, TELL_PROBLEMS);
  const rest = r.freshTotal - shown.length;
  return [
    `Faro ran ${ran.join(", ") || "the repo's checks"} on a clean copy of the code ${r.scope === "turn" ? "from before your last turn" : "from where the branch forked"} and on your files as they are now, and compared what they report. ${r.freshTotal === 1 ? "1 problem is" : `${r.freshTotal} problems are`} new: the tools didn't report ${r.freshTotal === 1 ? "it" : "them"} on the old code.`,
    "",
    "```text",
    ...shown.map((p) => `${p.path}:${p.line}  ${p.code ? `${p.code} ` : ""}${p.message}`.slice(0, 300)),
    "```",
    rest > 0 ? `${rest} more not listed.` : "",
    failed.length ? `${failed.join(", ")} couldn't be compared, so anything it would report isn't in this list.` : "",
    "",
    "Fix these in the code you changed. Don't touch problems that were already there. If one of these isn't a real problem, say why instead of changing the code. Run the checks again and quote the result.",
  ]
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n");
}

// ── Finding the tools in the repo's own files ──────────────────────────────────────────────────

export type ProblemTool = {
  /** "tsc", "eslint", "ruff", "mypy", "pyright", "go", "cargo", or "cfg1"… for a command from the config. */
  id: string;
  label: string;
  /** What runs. For a tool that takes files (`files`), the part before them. */
  command: string;
  /** Where it was found. */
  source: string;
  parser: ParserId;
  /** The command takes the changed files only, on both sides. */
  files: boolean;
  /** It builds the project again in each copy, which takes a while. */
  recompiles: boolean;
  /** Told not to fetch anything (Go's proxy, cargo's network): for the tools Faro found itself. */
  offline: boolean;
};

export type Skipped = { label: string; why: SkipCode };

export type ProblemFacts = {
  /** The names of the files at the top of the folder. */
  names: readonly string[];
  packageJson?: string | null;
  /** tsconfig.json's text, and the configs it references that exist (relative, `/`). */
  tsconfig?: { text: string; refs: readonly string[] } | null;
  /** pyproject.toml, setup.cfg, tox.ini, mypy.ini, requirements and the like. */
  python?: ReadonlyArray<{ name: string; text: string }>;
  /** Programs in node_modules/.bin, in the folder or above it. */
  bins?: readonly string[];
  /** Programs that can be run: the word that starts each (a bare name, or a path into a virtual environment). */
  exe?: Readonly<Record<string, string>>;
};

/** One safe word of a path: what can be put in a command line without quoting, on any shell. */
export const SAFE_PATH = /^[A-Za-z0-9_@.+/][A-Za-z0-9_@.+/-]*$/;

const TSC_BASE = "npx --no-install tsc --noEmit --pretty false";
const ESLINT_BASE = "npx --no-install eslint -f json --no-error-on-unmatched-pattern";
const ESLINT_CONFIG = /^(?:eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.(?:c?js|json|ya?ml))?)$/;
const MAX_TOOLS = 6;

/** JSON with comments and trailing commas, as tsconfig.json is written, read as plain JSON. */
function plainJson(text: string): string {
  let out = "";
  // Where the last comma went, while only blanks have followed it: a closing bracket takes it away.
  let comma = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      comma = -1;
      i = j;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else {
      // A `,}` inside a string is part of the string, not a trailing comma: the scan above copies strings whole.
      if (ch === ",") comma = out.length;
      else if (ch === "}" || ch === "]") {
        if (comma >= 0) out = out.slice(0, comma) + out.slice(comma + 1);
        comma = -1;
      } else if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") comma = -1;
      out += ch;
    }
  }
  return out;
}

/** A relative path with `.` and `..` folded, or null when it climbs out of the folder (a tsconfig reference, a tool's path). */
function foldRel(path: string): string | null {
  const out: string[] = [];
  for (const part of slashes(path).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

/**
 * Whether a tsconfig.json is only a list of other projects (`"files": []` and `references`, what Vite's
 * templates write: `tsc --noEmit` on it checks nothing), and where those projects are, relative to its folder.
 */
export function tsconfigInfo(text: string): { solution: boolean; refs: string[] } {
  let data: unknown;
  try {
    data = JSON.parse(plainJson(unbom(text)));
  } catch {
    return { solution: false, refs: [] };
  }
  if (!isObject(data) || !Array.isArray(data.references)) return { solution: false, refs: [] };
  const refs = data.references
    .map((r) => (isObject(r) && typeof r.path === "string" && !absolute(slashes(r.path)) ? foldRel(r.path) : null))
    .filter((p): p is string => !!p)
    .map((p) => (/\.json$/i.test(p) ? p : `${p}/tsconfig.json`));
  const solution = refs.length > 0 && ((Array.isArray(data.files) && data.files.length === 0) || (data.files === undefined && data.include === undefined));
  return { solution, refs };
}

const mentions = (text: string, name: string): boolean => new RegExp(`(?:^|[\\s"'\\[,])${name}(?![\\w.-])`, "im").test(text);

/** The tools Faro would run here, from the repo's own files, and the ones it knows of but can't run. Nothing is installed. */
export function detectProblems(f: ProblemFacts): { tools: ProblemTool[]; skipped: Skipped[] } {
  const tools: ProblemTool[] = [];
  const skipped: Skipped[] = [];
  const names = new Set(f.names);
  const bins = new Set(f.bins ?? []);
  const python = f.python ?? [];
  const pyproject = python.find((p) => p.name === "pyproject.toml")?.text ?? "";
  const add = (tool: Omit<ProblemTool, "offline" | "files" | "recompiles"> & Partial<Pick<ProblemTool, "files" | "recompiles">>): void => void tools.push({ files: false, recompiles: false, offline: true, ...tool });

  // TypeScript.
  if (f.tsconfig) {
    if (!bins.has("tsc")) skipped.push({ label: "TypeScript", why: "node" });
    else {
      const info = tsconfigInfo(f.tsconfig.text);
      const refs = info.solution ? f.tsconfig.refs.filter((r) => SAFE_PATH.test(r)).slice(0, 2) : [];
      if (refs.length) for (const ref of refs) add({ id: `tsc:${ref}`, label: `TypeScript (${ref})`, command: `${TSC_BASE} -p ${ref}`, source: `tsconfig.json → ${ref}`, parser: "tsc" });
      else add({ id: "tsc", label: "TypeScript", command: TSC_BASE, source: "tsconfig.json", parser: "tsc" });
    }
  }

  // ESLint, on the changed files only.
  const eslintConfig = f.names.find((n) => ESLINT_CONFIG.test(n));
  let inPackage = false;
  if (!eslintConfig && f.packageJson) {
    try {
      const pkg: unknown = JSON.parse(f.packageJson);
      inPackage = isObject(pkg) && "eslintConfig" in pkg;
    } catch {
      inPackage = false;
    }
  }
  if (eslintConfig || inPackage) {
    if (!bins.has("eslint")) skipped.push({ label: "ESLint", why: "node" });
    else add({ id: "eslint", label: "ESLint", command: ESLINT_BASE, source: eslintConfig ?? "package.json: eslintConfig", parser: "eslint", files: true });
  }

  // pyright, only when it is in node_modules.
  const pyrightIn = names.has("pyrightconfig.json") ? "pyrightconfig.json" : /^\s*\[tool\.pyright\b/m.test(pyproject) ? "pyproject.toml: [tool.pyright]" : null;
  if (pyrightIn) {
    if (!bins.has("pyright")) skipped.push({ label: "pyright", why: "node" });
    else add({ id: "pyright", label: "pyright", command: "npx --no-install pyright --outputjson", source: pyrightIn, parser: "pyright" });
  }

  // ruff.
  const ruffIn = names.has("ruff.toml") ? "ruff.toml" : names.has(".ruff.toml") ? ".ruff.toml" : /^\s*\[tool\.ruff\b/m.test(pyproject) ? "pyproject.toml: [tool.ruff]" : (() => {
    const hit = python.find((p) => mentions(p.text, "ruff"));
    return hit ? `${hit.name}: ruff` : null;
  })();
  if (ruffIn) {
    if (!f.exe?.ruff) skipped.push({ label: "ruff", why: "exe" });
    else add({ id: "ruff", label: "ruff", command: `${f.exe.ruff} check --output-format concise`, source: ruffIn, parser: "ruff" });
  }

  // mypy.
  const mypyFile = python.find((p) => (p.name === "mypy.ini" || p.name === ".mypy.ini") || ((p.name === "setup.cfg" || p.name === "tox.ini") && /^\s*\[mypy\b/m.test(p.text)) || (p.name === "pyproject.toml" && /^\s*\[tool\.mypy\b/m.test(p.text)));
  const mypyIn = names.has("mypy.ini") ? "mypy.ini" : names.has(".mypy.ini") ? ".mypy.ini" : mypyFile ? `${mypyFile.name}: mypy` : (() => {
    const hit = python.find((p) => /requirements|Pipfile/i.test(p.name) && mentions(p.text, "mypy"));
    return hit ? `${hit.name}: mypy` : null;
  })();
  if (mypyIn) {
    if (!f.exe?.mypy) skipped.push({ label: "mypy", why: "exe" });
    else {
      // A config that names what to check needs no folder after the command.
      const named = mypyFile ? /^\s*(?:files|packages|modules)\s*=/m.test(mypyFile.text) : false;
      add({ id: "mypy", label: "mypy", command: named ? f.exe.mypy : `${f.exe.mypy} .`, source: mypyIn, parser: "mypy" });
    }
  }

  // Go and Rust.
  if (names.has("go.mod")) {
    if (!f.exe?.go) skipped.push({ label: "go vet", why: "exe" });
    else add({ id: "go", label: "go vet", command: `${f.exe.go} vet ./...`, source: "go.mod", parser: "govet" });
  }
  if (names.has("Cargo.toml")) {
    if (!f.exe?.cargo) skipped.push({ label: "cargo check", why: "exe" });
    else add({ id: "cargo", label: "cargo check", command: `${f.exe.cargo} check --message-format short`, source: "Cargo.toml", parser: "cargo", recompiles: true });
  }
  return { tools: tools.slice(0, MAX_TOOLS), skipped };
}

/** A short name for a command: the program that does the work, without `npx --no-install` or `npm run` in front. */
export function commandLabel(command: string): string {
  const skip = new Set(["npx", "pnpm", "yarn", "npm", "bunx", "bun", "exec", "run", "dlx", "--no-install", "-y", "--yes"]);
  const words = command.trim().split(/\s+/);
  return (words.find((w) => !skip.has(w) && !w.startsWith("-")) ?? words[0] ?? "command").slice(0, 24);
}

/** The tools for the commands a trusted config names: each is run as written, and its output read by every known reader. */
export function configuredTools(commands: readonly string[]): ProblemTool[] {
  return commands.slice(0, 4).map((command, i) => ({ id: `cfg${i + 1}`, label: commandLabel(command), command, source: ".faro/config.json → problems", parser: "any", files: false, recompiles: false, offline: false }));
}

// ── Which files ESLint gets ────────────────────────────────────────────────────────────────────

const LINTABLE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
/** The most files a linter is given on each side. */
export const MAX_LINT_FILES = 150;

/**
 * The changed files a linter is given, on the old code and on your files. Both lists come from the
 * same files, so a file is never linted on one side only because of a cut. Paths are relative to
 * the folder the tool runs in (`prefix` is that folder inside the repository); a file outside it
 * isn't given. `unsafe` counts files whose names can't go on a command line as they are.
 */
export function lintFiles(changes: readonly Pick<Change, "status" | "path">[], prefix: string): { old: string[]; now: string[]; unsafe: number } {
  const dir = slashes(prefix).replace(/^\/+|\/+$/g, "");
  const here = (p: string): string | null => (!dir ? p : p.startsWith(`${dir}/`) ? p.slice(dir.length + 1) : null);
  const picked = changes
    .map((c) => ({ status: c.status, rel: here(slashes(c.path)) }))
    .filter((c): c is { status: Change["status"]; rel: string } => c.rel !== null && LINTABLE.test(c.rel))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const safe = picked.filter((c) => SAFE_PATH.test(c.rel));
  const cut = safe.slice(0, MAX_LINT_FILES);
  return {
    old: cut.filter((c) => c.status !== "A").map((c) => c.rel),
    now: cut.filter((c) => c.status !== "D").map((c) => c.rel),
    unsafe: picked.length - safe.length,
  };
}

/**
 * `head` followed by files, split into as many commands as it takes to keep each under `max`
 * characters (the longest line Faro runs). A file that can't fit by itself, or isn't a safe word, is left out.
 */
export function chunkCommand(head: string, files: readonly string[], max = 400): string[] {
  const out: string[] = [];
  let line = head;
  let n = 0;
  for (const f of files) {
    if (!SAFE_PATH.test(f) || head.length + 1 + f.length > max) continue;
    if (line.length + 1 + f.length > max) {
      out.push(line);
      line = head;
      n = 0;
    }
    line += ` ${f}`;
    n++;
  }
  if (n) out.push(line);
  return out;
}
