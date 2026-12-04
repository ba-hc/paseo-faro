/**
 * Check output and long tool observations, made small before a model reads them (Faro 1.24).
 *
 * `compressCheckOutput` reads what a test runner or type checker printed and keeps what a lead acts
 * on: the pass/fail/skip counts, the failing tests' names, their `file:line`, and the assertion or
 * error line of each. Output from a runner it doesn't know becomes a head + error lines + tail
 * digest. Either way the text stays inside `maxChars`.
 *
 * `maskObservation` is observation masking: an output past a threshold is replaced by its first and
 * last lines, the lines that look like errors, and a pointer to where the whole of it lives.
 *
 * `compressToolOutput` (1.26) is the general condenser for any tool or worker answer: noise out
 * (ANSI, progress banners, dependency stack frames, git diff boilerplate, passing-test chatter,
 * repeats), every error line, assertion, `file:line`, exit code and summary count kept verbatim.
 *
 * Pure: `shared/*` is bundled for the browser too, so nothing here touches the file system. Writing
 * the full observation somewhere is the server's job; this file only builds the pointer.
 */

import { estimateTokens } from "./token-pack";

export type CheckRunner = "node" | "vitest" | "jest" | "pytest" | "tsc" | "cargo" | "go";

export type CheckFailure = {
  name: string;
  /** `file:line` (or `file:line:col`) where it failed, when the output says. */
  location: string | null;
  /** The assertion or error line(s), already short. */
  message: string | null;
};

export type CompressedCheck = {
  runner: CheckRunner | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  failures: CheckFailure[];
  /** The text to hand on: always within `maxChars`. */
  text: string;
  /** Whether `text` is shorter or structured compared with the cleaned input. */
  compressed: boolean;
};

export type CompressOptions = { maxLines?: number; maxChars?: number; runner?: string };

const DEFAULT_MAX_CHARS = 1600;
const DEFAULT_MAX_LINES = 40;
const MAX_FAILURES = 12;
const MESSAGE_MAX = 220;

// ── Cleaning ──────────────────────────────────────────────────────────────────────────────────

// CSI sequences (colours, cursor moves) and OSC sequences (titles, hyperlinks).
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export const stripAnsi = (text: string): string => text.replace(ANSI, "");

/** A stack frame from a dependency or Node's own internals: noise for whoever fixes the code. */
const NOISE_FRAME = /^\s*at\s.*(?:[\\/]node_modules[\\/]|\(node:|\bnode:internal|\bnode:(?:test|async_hooks|events|process)\b|<anonymous>\)?\s*$)/;
const ANY_FRAME = /^\s*at\s/;

/** ANSI off, `\r` redraws folded to the last one, dependency stack frames dropped, repeats collapsed. */
export function cleanLines(raw: string): string[] {
  const lines = stripAnsi(raw.replace(/\r\n/g, "\n"))
    .split("\n")
    .map((l) => {
      const parts = l.split("\r");
      // trimEnd strips the same characters as /\s+$/ without rescanning a long run of tabs from each start.
      return (parts[parts.length - 1] ?? "").trimEnd();
    });
  const out: string[] = [];
  let last: string | null = null;
  let repeats = 0;
  const flush = () => {
    if (repeats > 0 && out.length) out[out.length - 1] = `${out[out.length - 1]} (×${repeats + 1})`;
    repeats = 0;
  };
  for (const line of lines) {
    if (NOISE_FRAME.test(line)) continue;
    if (line === last && line.trim()) {
      repeats++;
      continue;
    }
    flush();
    // One blank line where there were several.
    if (!line.trim() && (!out.length || !out[out.length - 1]!.trim())) {
      last = line;
      continue;
    }
    out.push(line);
    last = line;
  }
  flush();
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out;
}

const oneLine = (text: string, max = MESSAGE_MAX): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/** A location without the `file://` scheme. */
const tidyPath = (p: string): string => p.replace(/^file:\/\/\/?/, "").replace(/^\/([A-Za-z]:\/)/, "$1");

/** The first stack frame of the project's own code: `file:line[:col]`. */
function firstOwnFrame(lines: readonly string[]): string | null {
  for (const line of lines) {
    if (!ANY_FRAME.test(line) || NOISE_FRAME.test(line)) continue;
    const m = /\(?((?:file:\/\/)?[^\s()]+?):(\d+)(?::(\d+))?\)?\s*$/.exec(line);
    if (m) return `${tidyPath(m[1]!)}:${m[2]}${m[3] ? `:${m[3]}` : ""}`;
  }
  return null;
}

const num = (v: string | undefined): number => (v ? Number.parseInt(v, 10) || 0 : 0);

// ── Runners ───────────────────────────────────────────────────────────────────────────────────

type Parsed = Omit<CompressedCheck, "text" | "compressed">;

/** Which runner printed this, from its tell-tale lines. */
export function detectRunner(text: string): CheckRunner | null {
  if (/^test result: (?:ok|FAILED)\.|^running \d+ tests?$|^---- \S+ stdout ----$/m.test(text)) return "cargo";
  if (/^(?:--- (?:FAIL|PASS|SKIP): \w|(?:ok|FAIL)\s+\S+\s+[\d.]+s$|=== RUN\s)/m.test(text)) return "go";
  if (/^=+ .*\b(?:passed|failed|error|errors|skipped)\b.* in [\d.]+s.* =+$|^FAILED \S+::|^collected \d+ items?/m.test(text)) return "pytest";
  if (/(?:^|\s)[^\s(]+\(\d+,\d+\): error TS\d+:|^[^\s:]+:\d+:\d+ - error TS\d+:|^Found \d+ errors?\b/m.test(text)) return "tsc";
  if (/^\s*Tests\s+.*\(\d+\)\s*$|^\s*Test Files\s+|\bvitest\b|^\s*❯ .+\.(?:[cm]?[jt]sx?):\d+/m.test(text)) return "vitest";
  if (/^Tests:\s+.*\btotal\b|^\s*●\s.+›|^(?:PASS|FAIL)\s+\S+\.(?:[cm]?[jt]sx?)\b/m.test(text)) return "jest";
  if (/^TAP version \d+|^# (?:pass|fail|tests) \d+$|^ℹ (?:pass|fail|tests) \d+$|^not ok \d+ - |^✖ failing tests:/m.test(text)) return "node";
  return null;
}

function pushFailure(list: CheckFailure[], f: CheckFailure): void {
  if (list.length >= MAX_FAILURES * 2) return;
  const prior = list.find((x) => x.name === f.name && x.location === f.location);
  if (prior) {
    prior.message ??= f.message;
    return;
  }
  list.push(f);
}

const ASSERTION = /^\s*(?:AssertionError|Error|TypeError|ReferenceError|RangeError|SyntaxError|\w+Error)\b.*|^\s*(?:Expected|Received|expected|actual|left|right)\s*[:=]/;

function parseNode(lines: readonly string[]): Parsed {
  const failures: CheckFailure[] = [];
  let passed: number | null = null;
  let failed: number | null = null;
  let skipped: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const count = /^(?:#|ℹ)\s+(pass|fail|skipped|skip|todo|tests)\s+(\d+)\s*$/.exec(line.trim());
    if (count) {
      const n = num(count[2]);
      if (count[1] === "pass") passed = n;
      else if (count[1] === "fail") failed = n;
      else if (count[1] === "skipped" || count[1] === "skip") skipped = (skipped ?? 0) + n;
      continue;
    }
    // TAP: `not ok 3 - name` followed by a YAML block with location and error.
    const tap = /^(\s*)not ok \d+ - (.+?)(?:\s+#\s*(?:TODO|SKIP).*)?$/.exec(line);
    // Spec reporter: `✖ name (1.2ms)`.
    const spec = tap ? null : /^\s*✖ (.+?)(?:\s+\([\d.]+m?s\))?$/.exec(line);
    if (!tap && !spec) continue;
    const name = (tap ? tap[2] : spec![1])!.trim();
    if (spec && /^failing tests:?$/.test(name)) continue;
    const block: string[] = [];
    for (let j = i + 1; j < lines.length && j < i + 40; j++) {
      const next = lines[j]!;
      if (/^\s*(?:not )?ok \d+ - |^\s*[✖✔▶] |^# (?:Subtest|pass|fail|tests)/.test(next)) break;
      block.push(next);
    }
    const loc = block.map((l) => /^\s*location:\s*'?([^']+?)'?\s*$/.exec(l)?.[1]).find(Boolean);
    let message: string | null = null;
    const errAt = block.findIndex((l) => /^\s*error:\s*/.test(l));
    if (errAt >= 0) {
      const inline = block[errAt]!.replace(/^\s*error:\s*/, "").replace(/^['"|>-]+\s*$/, "").replace(/^['"]|['"]$/g, "");
      const body = inline.trim() ? [inline] : block.slice(errAt + 1, errAt + 4).filter((l) => l.trim() && !/^\s*\w+:\s/.test(l) && !ANY_FRAME.test(l));
      message = body.length ? oneLine(body.join(" ")) : null;
    }
    if (!message) {
      const hit = block.find((l) => ASSERTION.test(l));
      if (hit) message = oneLine(hit);
    }
    const extra = block.filter((l) => /^\s*(?:expected|actual):\s*\S/.test(l)).map((l) => l.trim());
    if (message && extra.length) message = oneLine(`${message} (${extra.slice(0, 2).join(", ")})`);
    pushFailure(failures, { name, location: loc ? tidyPath(loc) : firstOwnFrame(block), message });
  }
  // A parent `describe` is reported failing with its failing children: keep the leaves.
  const leaves = failures.filter((f) => f.message || !failures.some((g) => g !== f && g.message));
  return { runner: "node", passed, failed: failed ?? (leaves.length || null), skipped, failures: leaves };
}

function parseVitestJest(lines: readonly string[], runner: "vitest" | "jest"): Parsed {
  const failures: CheckFailure[] = [];
  let passed: number | null = null;
  let failed: number | null = null;
  let skipped: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const summary = /^\s*Tests:?\s+(.*)$/.exec(line);
    if (summary && /\d+\s+(?:passed|failed|skipped|total|todo)/.test(summary[1]!)) {
      const s = summary[1]!;
      passed = num(/(\d+)\s+passed/.exec(s)?.[1]);
      failed = num(/(\d+)\s+failed/.exec(s)?.[1]);
      skipped = num(/(\d+)\s+(?:skipped|todo)/.exec(s)?.[1]) || null;
      continue;
    }
    // jest: `● Suite › name`; vitest: ` FAIL  file > suite > name` or `× name`.
    const header = /^\s*●\s+(.+›.+|[^●].*)$/.exec(line) ?? /^\s*FAIL\s+(\S+\s+>\s+.+)$/.exec(line) ?? /^\s*[×✕]\s+(.+?)(?:\s+\d+m?s)?$/.exec(line);
    if (!header) continue;
    const name = header[1]!.trim();
    if (/^Console$|^Test suite failed to run$/.test(name) && !lines[i + 1]) continue;
    const block: string[] = [];
    for (let j = i + 1; j < lines.length && j < i + 40; j++) {
      const next = lines[j]!;
      if (/^\s*●\s|^\s*FAIL\s|^\s*[×✕✓]\s|^\s*Tests?:?\s|^\s*Test Files\s|^⎯/.test(next)) break;
      block.push(next);
    }
    const msgs = block.filter((l) => ASSERTION.test(l) || /^\s*expect\(/.test(l)).map((l) => l.trim());
    const arrow = block.map((l) => /^\s*❯\s+(\S+:\d+(?::\d+)?)/.exec(l)?.[1]).find(Boolean);
    const location = arrow ? tidyPath(arrow) : firstOwnFrame(block);
    pushFailure(failures, { name, location, message: msgs.length ? oneLine([...new Set(msgs)].slice(0, 3).join(" | ")) : null });
  }
  // Vitest lists a failing test as `×` in the run and again under FAIL with details: keep the detailed one.
  const kept = failures.filter((f) => f.message || f.location || !failures.some((g) => g !== f && (g.message || g.location) && g.name.endsWith(f.name)));
  return { runner, passed, failed: failed ?? (kept.length || null), skipped, failures: kept };
}

function parsePytest(lines: readonly string[]): Parsed {
  const failures: CheckFailure[] = [];
  let passed: number | null = null;
  let failed: number | null = null;
  let skipped: number | null = null;
  const located = new Map<string, { location: string | null; message: string | null }>();
  // Detail sections: `____ test_name ____`, then `E   assert ...`, then `path.py:12: AssertionError`.
  for (let i = 0; i < lines.length; i++) {
    const head = /^_{3,}\s+(.+?)\s+_{3,}$/.exec(lines[i]!);
    if (!head) continue;
    const name = head[1]!.trim();
    let location: string | null = null;
    const errs: string[] = [];
    for (let j = i + 1; j < lines.length && j < i + 80; j++) {
      const next = lines[j]!;
      if (/^_{3,}\s|^=+ /.test(next)) break;
      if (/^E\s/.test(next)) errs.push(next.replace(/^E\s+/, "").trim());
      const loc = /^(\S+\.py):(\d+):\s/.exec(next);
      if (loc) location = `${loc[1]}:${loc[2]}`;
    }
    located.set(name, { location, message: errs.length ? oneLine(errs.slice(0, 3).join(" | ")) : null });
  }
  for (const line of lines) {
    const short = /^(FAILED|ERROR)\s+(\S+?)(?:\s+-\s+(.*))?$/.exec(line.trim());
    if (short) {
      const id = short[2]!;
      const leaf = id.split("::").pop() ?? id;
      const detail = located.get(leaf) ?? located.get(id.replace(/^.*::/, "").replace(/::/g, ".")) ?? null;
      pushFailure(failures, { name: id, location: detail?.location ?? id.split("::")[0] ?? null, message: detail?.message ?? (short[3] ? oneLine(short[3]) : null) });
      continue;
    }
    const summary = /^=+\s+(.*\b(?:passed|failed|error|errors|skipped|deselected)\b.*?)\s+in\s+[\d.]+s.*=+$/.exec(line.trim());
    if (summary) {
      const s = summary[1]!;
      passed = num(/(\d+)\s+passed/.exec(s)?.[1]);
      failed = num(/(\d+)\s+failed/.exec(s)?.[1]) + num(/(\d+)\s+errors?/.exec(s)?.[1]);
      skipped = num(/(\d+)\s+skipped/.exec(s)?.[1]) || null;
    }
  }
  // No short summary (`-rf` off): the detail sections are the failures.
  if (!failures.length) for (const [name, d] of located) pushFailure(failures, { name, location: d.location, message: d.message });
  return { runner: "pytest", passed, failed: failed ?? (failures.length || null), skipped, failures };
}

function parseTsc(lines: readonly string[]): Parsed {
  const failures: CheckFailure[] = [];
  let total: number | null = null;
  for (const line of lines) {
    const a = /^\s*([^\s(]+)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);
    const b = a ? null : /^\s*([^\s:]+):(\d+):(\d+) - error (TS\d+): (.*)$/.exec(line);
    const m = a ?? b;
    if (m) {
      pushFailure(failures, { name: m[4]!, location: `${m[1]}:${m[2]}:${m[3]}`, message: oneLine(m[5]!) });
      continue;
    }
    const found = /^Found (\d+) errors?\b/.exec(line.trim());
    if (found) total = num(found[1]);
  }
  return { runner: "tsc", passed: null, failed: total ?? failures.length, skipped: null, failures };
}

function parseCargo(lines: readonly string[]): Parsed {
  const failures: CheckFailure[] = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let sawSummary = false;
  const panics = new Map<string, { location: string | null; message: string | null }>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // `thread 'tests::x' panicked at src/lib.rs:10:9:` then the message (newer), or `... at 'msg', src/lib.rs:10:9` (older).
    const panic = /^thread '([^']+)' panicked at (?:'(.*)', )?(\S+?:\d+:\d+):?$/.exec(line.trim());
    if (panic) {
      const msg: string[] = panic[2] ? [panic[2]] : [];
      for (let j = i + 1; j < lines.length && j < i + 6; j++) {
        const next = lines[j]!.trim();
        if (!next || /^note:|^stack backtrace|^thread '|^----|^failures:/.test(next)) break;
        msg.push(next);
      }
      panics.set(panic[1]!, { location: panic[3]!, message: msg.length ? oneLine(msg.join(" | ")) : null });
      continue;
    }
    const summary = /^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/.exec(line.trim());
    if (summary) {
      sawSummary = true;
      passed += num(summary[1]);
      failed += num(summary[2]);
      skipped += num(summary[3]);
    }
  }
  for (const line of lines) {
    const t = /^test (\S+) \.\.\. FAILED$/.exec(line.trim());
    if (!t) continue;
    const p = panics.get(t[1]!);
    pushFailure(failures, { name: t[1]!, location: p?.location ?? null, message: p?.message ?? null });
  }
  if (!failures.length) for (const [name, p] of panics) pushFailure(failures, { name, location: p.location, message: p.message });
  return { runner: "cargo", passed: sawSummary ? passed : null, failed: sawSummary ? failed : failures.length, skipped: sawSummary ? skipped : null, failures };
}

function parseGo(lines: readonly string[]): Parsed {
  const failures: CheckFailure[] = [];
  let passed = 0;
  let skipped = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = /^\s*--- (FAIL|PASS|SKIP): (\S+)/.exec(line);
    if (!m) continue;
    if (m[1] === "PASS") passed++;
    else if (m[1] === "SKIP") skipped++;
    else {
      let location: string | null = null;
      const msgs: string[] = [];
      // Go prints a failing test's log lines before (verbose) or after the `--- FAIL` line, indented.
      const near = [...lines.slice(Math.max(0, i - 6), i), ...lines.slice(i + 1, i + 8)];
      for (const l of near) {
        const at = /^\s+(\S+_test\.go):(\d+):\s*(.*)$/.exec(l);
        if (!at) continue;
        location ??= `${at[1]}:${at[2]}`;
        if (at[3]) msgs.push(at[3]);
      }
      pushFailure(failures, { name: m[2]!, location, message: msgs.length ? oneLine([...new Set(msgs)].slice(0, 2).join(" | ")) : null });
    }
  }
  // Subtests fail their parent too: `TestA/case` and `TestA` both say FAIL; keep the leaves.
  const leaves = failures.filter((f) => !failures.some((g) => g !== f && g.name.startsWith(`${f.name}/`)));
  return { runner: "go", passed, failed: leaves.length, skipped: skipped || null, failures: leaves };
}

function parseAs(runner: CheckRunner, lines: readonly string[]): Parsed {
  switch (runner) {
    case "node":
      return parseNode(lines);
    case "vitest":
    case "jest":
      return parseVitestJest(lines, runner);
    case "pytest":
      return parsePytest(lines);
    case "tsc":
      return parseTsc(lines);
    case "cargo":
      return parseCargo(lines);
    case "go":
      return parseGo(lines);
  }
}

/** A runner named by the caller (`"node --test"`, `"npx vitest run"`, `"cargo test"`), when it names one. */
function runnerOf(hint: string | undefined): CheckRunner | null {
  if (!hint) return null;
  const h = hint.toLowerCase();
  if (/\bvitest\b/.test(h)) return "vitest";
  if (/\bjest\b/.test(h)) return "jest";
  if (/\bpytest\b/.test(h)) return "pytest";
  if (/\btsc\b|typescript/.test(h)) return "tsc";
  if (/\bcargo\b/.test(h)) return "cargo";
  if (/\bgo\s+test\b|^go$/.test(h)) return "go";
  if (/\bnode\b.*--test|^node$|node --test/.test(h)) return "node";
  return null;
}

// ── The digest ────────────────────────────────────────────────────────────────────────────────

const SIGNAL = /\b(?:error|errors|fail|failed|failure|failing|exception|panic|panicked|assert|assertion|cannot|undefined|not found|denied|refused|timed? ?out|traceback)\b|✖|×|✕|\bE\s{2,}/i;

/** Lines that look like an error, without repeats, in order. */
export function signalLines(lines: readonly string[], max = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (!SIGNAL.test(line)) continue;
    const key = line.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(oneLine(line, 240));
    if (out.length >= max) break;
  }
  return out;
}

/** Cut to `max` characters at a line, saying so. */
function clamp(text: string, max: number): string {
  if (text.length <= max) return text;
  const mark = "\n… (cut)";
  const room = Math.max(0, max - mark.length);
  const cut = text.slice(0, room);
  const nl = cut.lastIndexOf("\n");
  return `${nl > room * 0.5 ? cut.slice(0, nl) : cut}${mark}`.slice(0, max);
}

function counts(p: Parsed): string {
  const parts: string[] = [];
  if (p.runner === "tsc") return `${p.failed ?? 0} error${p.failed === 1 ? "" : "s"}`;
  if (p.failed !== null) parts.push(`${p.failed} failed`);
  if (p.passed !== null) parts.push(`${p.passed} passed`);
  if (p.skipped) parts.push(`${p.skipped} skipped`);
  return parts.join(", ") || "no summary";
}

function structured(p: Parsed, maxChars: number, maxLines: number): string {
  const head = `[${p.runner}] ${counts(p)}`;
  const out = [head];
  const shown = p.failures.slice(0, MAX_FAILURES);
  for (const f of shown) {
    const tag = p.runner === "tsc" ? f.name : "FAIL";
    const title = p.runner === "tsc" ? `${tag} ${f.location ?? ""}`.trim() : `${tag} ${f.name}${f.location ? ` — ${f.location}` : ""}`;
    out.push(title);
    if (f.message) out.push(`  ${f.message}`);
  }
  if (p.failures.length > shown.length) out.push(`… and ${p.failures.length - shown.length} more failing`);
  return clamp(out.slice(0, Math.max(2, maxLines)).join("\n"), maxChars);
}

function digest(lines: readonly string[], maxChars: number, maxLines: number): string {
  const all = lines.join("\n");
  if (all.length <= maxChars && lines.length <= maxLines) return all;
  const build = (headN: number, tailN: number, lineMax: number): string => {
    const head = lines.slice(0, headN);
    const tail = lines.slice(Math.max(headN, lines.length - tailN));
    const middle = lines.slice(headN, Math.max(headN, lines.length - tailN));
    const errs = signalLines(middle, Math.max(3, maxLines - headN - tailN - 2));
    const omitted = middle.length - errs.length;
    const parts = [...head];
    if (errs.length) parts.push(`… error lines:`, ...errs.map((l) => `  ${l.trim()}`));
    if (omitted > 0) parts.push(`… ${omitted} line${omitted === 1 ? "" : "s"} omitted …`);
    parts.push(...tail);
    return parts.map((l) => oneLine(l, lineMax)).join("\n");
  };
  // Fewer lines from each end, then shorter lines, until the error lines and the gap fit.
  let headN = Math.max(2, Math.floor(maxLines / 5));
  let tailN = Math.max(3, Math.floor(maxLines / 4));
  let text = build(headN, tailN, 300);
  while (text.length > maxChars && (headN > 1 || tailN > 2)) {
    if (headN > 1) headN--;
    if (tailN > 2 && (tailN > headN || headN === 1)) tailN--;
    text = build(headN, tailN, 300);
  }
  if (text.length > maxChars) text = build(headN, tailN, 120);
  if (text.length > maxChars) {
    // Keep both ends: the start says what ran, the end usually holds the summary.
    const half = Math.max(40, Math.floor((maxChars - 20) / 2));
    text = `${text.slice(0, half)}\n… (cut) …\n${text.slice(-half)}`.slice(0, maxChars);
  }
  return text;
}

/**
 * Check or test output made small: counts, failing tests with `file:line` and their assertion,
 * from `node --test`, vitest, jest, pytest, tsc, `cargo test` and `go test`; anything else a
 * head + error lines + tail digest. Never longer than `maxChars` (default 1,600).
 */
export function compressCheckOutput(raw: string, opts: CompressOptions = {}): CompressedCheck {
  const maxChars = Math.max(80, opts.maxChars ?? DEFAULT_MAX_CHARS);
  const maxLines = Math.max(4, opts.maxLines ?? DEFAULT_MAX_LINES);
  const lines = cleanLines(typeof raw === "string" ? raw : "");
  const cleaned = lines.join("\n");
  const runner = runnerOf(opts.runner) ?? detectRunner(cleaned);
  if (runner) {
    const p = parseAs(runner, lines);
    const informative = p.failures.length > 0 || p.passed !== null || p.failed !== null;
    if (informative) {
      // A failing run whose failures couldn't be named still needs its error lines.
      let text = structured(p, maxChars, maxLines);
      if ((p.failed ?? 0) > 0 && !p.failures.length) {
        const errs = signalLines(lines, 8);
        if (errs.length) text = clamp(`${text}\n${errs.map((l) => `  ${l.trim()}`).join("\n")}`, maxChars);
      }
      return { ...p, text, compressed: true };
    }
  }
  const text = digest(lines, maxChars, maxLines);
  return { runner, passed: null, failed: null, skipped: null, failures: [], text, compressed: text.length < cleaned.length };
}

// ── Observation masking ───────────────────────────────────────────────────────────────────────

export type MaskOptions = { thresholdChars?: number; label: string; offloadPath?: string };
export type Masked = { masked: false; text: string } | { masked: true; text: string; lines: number; chars: number };

const DEFAULT_THRESHOLD = 4000;

/**
 * An observation (tool output, a log) past `thresholdChars` (default 4,000) becomes its first and
 * last lines, the error lines between, and a pointer to the full text; one within it is unchanged.
 */
export function maskObservation(raw: string, opts: MaskOptions): Masked {
  const text = typeof raw === "string" ? raw : "";
  const threshold = Math.max(200, opts.thresholdChars ?? DEFAULT_THRESHOLD);
  if (text.length <= threshold) return { masked: false, text };
  const all = text.replace(/\r\n/g, "\n").split("\n");
  const lines = cleanLines(text);
  const budget = Math.max(120, Math.floor(threshold * 0.6));
  const pick = (from: readonly string[], room: number): string[] => {
    const out: string[] = [];
    let used = 0;
    for (const l of from) {
      const line = oneLine(l, 200);
      if (used + line.length + 1 > room) break;
      out.push(line);
      used += line.length + 1;
    }
    return out;
  };
  const head = pick(lines.slice(0, 6), Math.floor(budget * 0.35));
  const tail = pick(lines.slice(-6).reverse(), Math.floor(budget * 0.35)).reverse();
  const middle = lines.slice(head.length, Math.max(head.length, lines.length - tail.length));
  const errs = pick(signalLines(middle, 6), Math.floor(budget * 0.3));
  const pointer = `[masked: ${all.length} lines (${text.length} chars) -> ${opts.offloadPath ?? opts.label}]`;
  const parts = [...head];
  if (errs.length) parts.push("… error lines:", ...errs.map((l) => `  ${l.trim()}`));
  parts.push("…", ...tail, pointer);
  return { masked: true, text: parts.join("\n"), lines: all.length, chars: text.length };
}

// ── Tool output (1.26) ────────────────────────────────────────────────────────────────────────

export type CompressedTool = { text: string; rawTokens: number; compressedTokens: number; savedPct: number };

/** Package-manager, compiler and bundler progress chatter: carries no fact a lead acts on. */
const PROGRESS = new RegExp(
  [
    "^\\s*[\\u2801-\\u28ff\\u25d0-\\u25d3]\\s", // spinners
    "^\\s*\\[?\\s*\\d{1,3}\\s*%\\s*\\]?", // 42% … / [ 42%]
    "^\\s*\\[\\d+/\\d+\\]\\s", // [3/12] step
    "[\\u2588\\u2593\\u2592\\u2591\\u25a0\\u25a1#=>-]{8,}", // progress bars
    "^\\s*(?:Compiling|Downloading|Downloaded|Fetching|Resolving|Resolved|Building|Bundling|Updating|Installing|Collecting|Unpacking|Preparing|Linking|Locking|Checking|Blocking|Generating|Transforming|Waiting|Progress|Requirement already satisfied)\\b",
    "^\\s*(?:transforming|rendering chunks|computing gzip size|\\d+ modules transformed|vite v\\d|webpack \\d|webpack compiled successfully|asset \\S+ \\d)",
    "^\\s*(?:npm|pnpm|yarn)\\s+(?:WARN|notice|info|http|timing|sill|verb)\\b",
    "^\\s*(?:added|removed|changed|audited) \\d+ packages?\\b",
    "^\\s*\\d+ packages? (?:are|is) looking for funding",
    "^\\s*run `npm (?:fund|audit fix)`",
    "^\\s*found 0 vulnerabilities",
    "\\[[#=>.\\s-]{10,}\\]", // [####      ] bars padded with spaces
    "\\b\\d+/\\d+\\s+modules\\b|\\bbuilding modules\\b",
    "^\\s*\\S+\\.(?:js|mjs|cjs|css|map|html|wasm|json)\\s+[\\d.,]+\\s*(?:B|kB|KB|KiB|MB|MiB)\\b", // asset size tables
  ].join("|"),
  "i",
);

/** A test that passed, in the shapes node --test, TAP, vitest, jest, mocha, pytest and cargo print. */
const PASSING = /^\s*(?:✔|✓|√|ok \d+\b|PASS\b|PASSED\b|test \S+ \.\.\. ok$)|\sPASSED\s*(?:\[\s*\d+%\])?$/;
/** TAP's per-test YAML that only says how long a passing test took. */
const TAP_CHATTER = /^\s*(?:duration_ms: [\d.]+|type: '(?:test|suite)'|---|\.\.\.|# Subtest: .*)$/;
/** Git diff headers that repeat what the `diff --git` line already says. */
const DIFF_BOILER = /^(?:index [0-9a-f]+\.\.[0-9a-f]+(?: \d+)?|similarity index \d+%|dissimilarity index \d+%|(?:old|new|deleted file|new file) mode \d+)$/;
const DIFF_GIT = /^diff --git a\/(\S+) b\/(\S+)$/;
const DIFF_FILE = /^(?:---|\+\+\+) (?:a\/|b\/|\/dev\/null)/;
const FRAME = /^\s*at\s/;
const DEP_FRAME = /[\\/]node_modules[\\/]|\(node:|\bnode:internal|\bnode:[a-z_]+[:)]|<anonymous>|\(internal\//;
/** `file:line` (or `file:line:col`, `file(line,col)`) anywhere in a line. */
const FILE_LINE = /[\w@~.\\/-]+\.[A-Za-z]{1,6}(?::\d+(?::\d+)?|\(\d+,\d+\))/;
const EXIT_CODE = /\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*-?\d+\b|\bcode\s+-?\d+\b|ELIFECYCLE|\bCommand failed\b/i;
const SUMMARY = /^\s*(?:#\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+\d|ℹ (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) \d|Tests?:|Test Files|Test Suites:|Snapshots:|test result:|Found \d+ errors?|=+ .*\b(?:passed|failed|error)|\d+ (?:passing|failing|pending|passed|failed|skipped|errors?|warnings?)\b)/i;
/** `AssertionError`, `TypeError [ERR_X]`, `npm ERR!`: SIGNAL's word boundaries miss these. */
const ERROR_NAME = /\b[A-Z]\w*(?:Error|Exception)\b|\bERR[_!]/;
const EXPECTED = /^\s*(?:[-+]\s*)?(?:expected|actual|received)\b|\s!==?\s|\s===?\s/i;

/**
 * How much a line must survive: 3 an error, assertion or exit code; 2 a summary count; 1 a
 * `file:line` or a diff hunk header; 0 context that may go.
 */
function keepRank(line: string): number {
  if (SIGNAL.test(line) || ERROR_NAME.test(line) || EXPECTED.test(line) || EXIT_CODE.test(line)) return 3;
  if (SUMMARY.test(line)) return 2;
  if (FILE_LINE.test(line) || line.startsWith("@@ ")) return 1;
  return 0;
}

/** A line no compression may drop: an error, an assertion, a `file:line`, an exit code or a summary. */
const mustKeep = (line: string): boolean => keepRank(line) > 0;

const tok = (text: string): number => (text ? estimateTokens(text).tokens : 0);

/**
 * Any tool or worker output condensed for a model to read: ANSI and `\r` redraws off, progress
 * banners and passing-test chatter dropped, a stack keeps its first 3 frames and the project's own
 * (dependency and Node-internal frames go), git diff headers fold into one `diff <path>` line, and
 * repeats and blank runs collapse. Every error line, assertion, `file:line`, exit code and summary
 * count stays verbatim; when the rest still overflows `maxChars`, context lines between them go
 * first. Token counts are `estimateTokens` estimates.
 */
export function compressToolOutput(text: string, maxChars = 4000): CompressedTool {
  const raw = typeof text === "string" ? text : "";
  const max = Math.max(200, maxChars);
  const lines = stripAnsi(raw.replace(/\r\n/g, "\n"))
    .split("\n")
    .map((l) => {
      const parts = l.split("\r");
      return (parts[parts.length - 1] ?? "").trimEnd();
    });

  const kept: string[] = [];
  let passing = 0;
  let frames = 0;
  let droppedFrames = 0;
  let inDiffHeader = false;
  const endStack = () => {
    if (droppedFrames > 0) kept.push(`    … ${droppedFrames} dependency frame${droppedFrames === 1 ? "" : "s"}`);
    droppedFrames = 0;
    frames = 0;
  };
  for (const line of lines) {
    if (FRAME.test(line)) {
      frames++;
      if (frames <= 3 || !DEP_FRAME.test(line)) kept.push(line);
      else droppedFrames++;
      continue;
    }
    if (frames) endStack();
    const git = DIFF_GIT.exec(line);
    if (git) {
      kept.push(git[1] === git[2] ? `diff ${git[2]}` : `diff ${git[1]} -> ${git[2]}`);
      inDiffHeader = true;
      continue;
    }
    if (inDiffHeader && (DIFF_BOILER.test(line) || DIFF_FILE.test(line))) continue;
    inDiffHeader = false;
    if (!mustKeep(line)) {
      if (PROGRESS.test(line) || TAP_CHATTER.test(line)) continue;
      if (PASSING.test(line)) {
        passing++;
        continue;
      }
    }
    kept.push(line);
  }
  if (frames) endStack();

  // Repeats as one line with a count; one blank line where there were several.
  const out: string[] = [];
  let last: string | null = null;
  let repeats = 0;
  const closeRepeat = () => {
    if (repeats > 0 && out.length) out[out.length - 1] = `${out[out.length - 1]} (×${repeats + 1})`;
    repeats = 0;
  };
  for (const line of kept) {
    if (line.trim() && line === last) {
      repeats++;
      continue;
    }
    closeRepeat();
    last = line;
    if (!line.trim() && (!out.length || !out[out.length - 1]!.trim())) continue;
    out.push(line);
  }
  closeRepeat();
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  if (passing > 0) out.push(`(${passing} passing line${passing === 1 ? "" : "s"} omitted)`);

  let body = out.join("\n");
  if (body.length > max) body = fitAround(out, max);
  const rawTokens = tok(raw);
  const compressedTokens = Math.min(tok(body), rawTokens);
  const savedPct = rawTokens > 0 ? Math.round(((rawTokens - compressedTokens) / rawTokens) * 1000) / 10 : 0;
  return { text: body, rawTokens, compressedTokens, savedPct };
}

/**
 * Within `max`: the must-keep lines first, errors before summaries before `file:line`s (all of
 * them while they fit), then context from the head and the tail.
 */
function fitAround(lines: readonly string[], max: number): string {
  const ranked: Array<[number, number]> = [];
  lines.forEach((l, i) => {
    const rank = keepRank(l);
    if (rank > 0) ranked.push([rank, i]);
  });
  const must = ranked.sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, i]) => i);
  const pick = new Set<number>();
  // Room for the closing "… N lines omitted …" marker.
  let used = 24;
  const take = (i: number): boolean => {
    if (pick.has(i)) return true;
    const cost = lines[i]!.length + 24;
    if (used + cost > max) return false;
    pick.add(i);
    used += cost;
    return true;
  };
  for (const i of must) take(i);
  for (let a = 0, b = lines.length - 1; a <= b; a++, b--) {
    const headOk = take(a);
    const tailOk = take(b);
    if (!headOk && !tailOk) break;
  }
  const out: string[] = [];
  let gap = 0;
  for (let i = 0; i < lines.length; i++) {
    if (pick.has(i)) {
      if (gap) out.push(`… ${gap} line${gap === 1 ? "" : "s"} omitted …`);
      gap = 0;
      out.push(lines[i]!);
    } else gap++;
  }
  if (gap) out.push(`… ${gap} line${gap === 1 ? "" : "s"} omitted …`);
  return out.join("\n");
}
