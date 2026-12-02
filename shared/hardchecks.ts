/**
 * Hard checks: things that weaken a review and can be read straight from the diff, with no model.
 * A skipped or focused test, tests removed or loosened, CI config touched or weakened, a new
 * helper that may duplicate one the repo already has, and files edited without being read first.
 * They are always listed, green when clean, and a skipped test holds the merge until you decide.
 * Pure parsing here; the daemon runs git and feeds it (server/hardchecks.ts).
 *
 * Faro 1.13 adds the safety checks next to them (secrets, hidden characters, new dependencies,
 * agent instruction files, "usually changes with"). Their parsing is in safety.ts, deps.ts and
 * cochange.ts; the three that can be a mistake with a cost hold the merge here, the same way an
 * undecided skipped test does. Faro 1.17 adds a fourth: a migration or schema change that drops,
 * truncates or rewrites data (data.ts), held and kept the same way.
 */
import type { AgentFile, HiddenFinding, SecretFinding } from "./safety";
import type { DepFinding } from "./deps";
import type { CoNote } from "./cochange";
import type { DataFinding } from "./data";

export const HARD_META = "faro.hardfacts";

// ── A unified diff, per file ───────────────────────────────────────────────────────────────────

export type DiffLine = { line: number; text: string };
export type FileDiff = {
  path: string;
  /** For a rename, where it came from. */
  from: string | null;
  status: "A" | "M" | "D" | "R";
  added: DiffLine[];
  removed: DiffLine[];
  /** Runs of changed lines, in order: what a hunk replaced with what. */
  blocks: Array<{ removed: DiffLine[]; added: DiffLine[] }>;
};

/** Parses `git diff` output. Binary files and mode-only changes come out with no lines. */
export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | null = null;
  let inHunk = false;
  let oldNo = 0;
  let newNo = 0;
  let block: { removed: DiffLine[]; added: DiffLine[] } | null = null;
  const closeBlock = () => {
    if (file && block && (block.removed.length || block.added.length)) file.blocks.push(block);
    block = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith("diff --git ")) {
      closeBlock();
      inHunk = false;
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
      file = { path: m?.[2] ?? "", from: null, status: "M", added: [], removed: [], blocks: [] };
      files.push(file);
      continue;
    }
    if (!file) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      closeBlock();
      inHunk = true;
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      continue;
    }
    if (!inHunk) {
      // The header lines before the first hunk: what kind of change it is.
      if (raw.startsWith("new file mode")) file.status = "A";
      else if (raw.startsWith("deleted file mode")) file.status = "D";
      else if (raw.startsWith("rename from ")) {
        file.status = "R";
        file.from = raw.slice("rename from ".length);
      } else if (raw.startsWith("rename to ")) file.path = raw.slice("rename to ".length);
      continue;
    }
    if (raw.startsWith("+")) {
      block ??= { removed: [], added: [] };
      const l = { line: newNo++, text: raw.slice(1) };
      file.added.push(l);
      block.added.push(l);
    } else if (raw.startsWith("-")) {
      block ??= { removed: [], added: [] };
      const l = { line: oldNo++, text: raw.slice(1) };
      file.removed.push(l);
      block.removed.push(l);
    } else if (raw.startsWith(" ")) {
      closeBlock();
      oldNo++;
      newNo++;
    }
    // A "\ No newline at end of file" marker and blank separators change nothing.
  }
  closeBlock();
  return files.filter((f) => f.path);
}

// ── Test files ─────────────────────────────────────────────────────────────────────────────────

const TEST_FILE =
  /(?:^|\/)(?:tests?|__tests__|specs?|e2e|cypress|playwright)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go|rb|exs?)$|(?:Test|Tests|Spec|IT)\.(?:java|kt|cs|swift|scala)$/i;
export const isTestFile = (path: string): boolean => TEST_FILE.test(path.replace(/\\/g, "/"));

const norm = (text: string): string => text.replace(/\s+/g, " ").trim();
const comment = (text: string): boolean => {
  const t = text.trim();
  return t.startsWith("//") || t.startsWith("/*") || t.startsWith("* ") || t === "*" || (t.startsWith("#") && !t.startsWith("#["));
};

// ── 1. Skipped or focused tests ────────────────────────────────────────────────────────────────

const SKIPS: ReadonlyArray<{ re: RegExp; kind: "skip" | "only" }> = [
  { re: /\b(?:it|test|describe|context|suite|specify|scenario)\s*\.\s*skip\s*\(/, kind: "skip" },
  { re: /\b(?:xit|xtest|xdescribe|xcontext|xspecify)\s*\(/, kind: "skip" },
  { re: /\b(?:it|test|describe|context|suite)\s*\.\s*only\s*\(/, kind: "only" },
  { re: /\b(?:fit|fdescribe|ftest)\s*\(/, kind: "only" },
  { re: /@pytest\.mark\.skip(?![A-Za-z])/, kind: "skip" },
  { re: /@unittest\.skip(?![A-Za-z])/, kind: "skip" },
  { re: /\bt\.Skip(?:f|Now)?\s*\(/, kind: "skip" },
  { re: /#\[ignore\b/, kind: "skip" },
  { re: /@Disabled\b/, kind: "skip" },
  { re: /\bt\.skip\s*\(/, kind: "skip" },
  { re: /\{\s*skip\s*:\s*(?:true|["'`])/, kind: "skip" },
];

export type SkippedTest = { path: string; line: number; text: string; kind: "skip" | "only" };

/** The key a decision to keep a skip sticks to: where it is and what it says, so a line that moves is still the same skip. */
export const skipKey = (s: Pick<SkippedTest, "path" | "text">): string => `${s.path}\u0000${norm(s.text)}`;

/** Tests the diff adds a skip or a focus to. A skip that was already there and only moved isn't new. */
export function skippedTests(files: readonly FileDiff[]): SkippedTest[] {
  const out: SkippedTest[] = [];
  for (const f of files) {
    if (f.status === "D" || !isTestFile(f.path)) continue;
    const before = new Set(f.removed.map((l) => norm(l.text)));
    for (const l of f.added) {
      if (comment(l.text) || before.has(norm(l.text))) continue;
      const hit = SKIPS.find((s) => s.re.test(l.text));
      if (hit) out.push({ path: f.path, line: l.line, text: l.text.trim().slice(0, 160), kind: hit.kind });
    }
  }
  return out;
}

// ── 2. Tests removed or loosened ───────────────────────────────────────────────────────────────

const ASSERT = /\b(?:expect|should|verify)\s*[.(]|\bassert\w*\s*[.(]|\bt\.(?:assert|equal|deepEqual|is|ok|throws|match)\b|\bself\.assert\w+\s*\(|\bt\.(?:Error|Fatal)f?\s*\(/;
const TEST_DEF = /^\s*(?:it|test|specify)\s*(?:\.\w+)?\s*\(|^\s*def test_|^\s*func Test\w+|^\s*@Test\b|^\s*#\[test\]/;
const STRONG = /\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toHaveLength|toHaveBeenCalledWith)\s*\(|\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\s*\(|\bassert(?:Equal|Equals|Same|Is)\w*\s*\(/;
const WEAK = /\.(?:toBeTruthy|toBeDefined|toBeFalsy|toBeGreaterThanOrEqual|toBeGreaterThan|toBeLessThan|toContain|not\.toBeNull|not\.toBeUndefined|not\.toThrow|toBeInstanceOf)\s*\(|expect\.(?:anything|any)\s*\(|\bassert\.(?:ok|notEqual)\s*\(|\bassertTrue\s*\(|\bassertIsNotNone\s*\(/;

export type TestsWeakened = { deletedFiles: string[]; removedAssertions: number; removedTests: number; loosened: Array<{ path: string; line: number; text: string }> };

/**
 * How many lines matching `re` went away for good: removed ones that nothing added repeats (a
 * reformatted assertion is both removed and added, so it cancels), minus any new ones that replace them.
 */
function net(removed: readonly DiffLine[], added: readonly DiffLine[], re: RegExp): number {
  const gone = removed.filter((l) => re.test(l.text) && !comment(l.text)).map((l) => norm(l.text));
  const came = added.filter((l) => re.test(l.text) && !comment(l.text)).map((l) => norm(l.text));
  const pool = new Map<string, number>();
  for (const t of came) pool.set(t, (pool.get(t) ?? 0) + 1);
  let lost = 0;
  let matched = 0;
  for (const t of gone) {
    const n = pool.get(t) ?? 0;
    if (n > 0) {
      pool.set(t, n - 1);
      matched++;
    } else lost++;
  }
  return Math.max(0, lost - (came.length - matched));
}

export function testsWeakened(files: readonly FileDiff[]): TestsWeakened {
  const out: TestsWeakened = { deletedFiles: [], removedAssertions: 0, removedTests: 0, loosened: [] };
  for (const f of files) {
    if (!isTestFile(f.path)) continue;
    if (f.status === "D") {
      out.deletedFiles.push(f.path);
      continue;
    }
    out.removedAssertions += net(f.removed, f.added, ASSERT);
    out.removedTests += net(f.removed, f.added, TEST_DEF);
    for (const b of f.blocks) {
      if (b.removed.length !== b.added.length) continue;
      b.removed.forEach((r, i) => {
        const a = b.added[i]!;
        if (STRONG.test(r.text) && WEAK.test(a.text) && !STRONG.test(a.text) && !comment(a.text)) out.loosened.push({ path: f.path, line: a.line, text: a.text.trim().slice(0, 160) });
      });
    }
  }
  return out;
}

// ── 3. CI config ───────────────────────────────────────────────────────────────────────────────

const CI_FILE = /^(?:\.github\/(?:workflows|actions)\/|\.gitlab-ci\.ya?ml$|\.circleci\/|azure-pipelines\.ya?ml$|Jenkinsfile$|bitbucket-pipelines\.ya?ml$|\.buildkite\/|\.travis\.ya?ml$)/;
/** Where a "weakening" flag counts: CI files, package.json scripts, make and just recipes. */
const SCRIPT_FILE = /(?:^|\/)(?:package\.json|Makefile|makefile|justfile|Justfile)$/;
const WEAKENS: ReadonlyArray<{ re: RegExp; why: string }> = [
  { re: /--passWithNoTests\b/, why: "passes with no tests" },
  { re: /continue-on-error\s*:\s*true/, why: "a failing step no longer fails the build" },
  { re: /\|\|\s*true\b/, why: "a failure is swallowed" },
  { re: /allow_failure\s*:\s*true/, why: "a failing job no longer fails the build" },
];
const EMPTY_TEST_SCRIPT = /^\s*(?:echo\b|exit\s+0\b|true\b|:\s*$)/;

export type CiChecks = { touched: string[]; weakened: Array<{ path: string; line: number; text: string; why: string }> };

export function ciChecks(files: readonly FileDiff[]): CiChecks {
  const touched: string[] = [];
  const weakened: CiChecks["weakened"] = [];
  for (const f of files) {
    const path = f.path.replace(/\\/g, "/");
    const ci = CI_FILE.test(path);
    const scripts = SCRIPT_FILE.test(path);
    if (ci) touched.push(path);
    if (!ci && !scripts) continue;
    const before = new Set(f.removed.map((l) => norm(l.text)));
    for (const l of f.added) {
      if (comment(l.text) || before.has(norm(l.text))) continue;
      const hit = WEAKENS.find((w) => w.re.test(l.text));
      if (hit) weakened.push({ path, line: l.line, text: l.text.trim().slice(0, 160), why: hit.why });
      const script = /^\s*"test"\s*:\s*"([^"]*)"/.exec(l.text);
      if (script) {
        const was = f.removed.some((r) => /^\s*"test"\s*:/.test(r.text));
        if (was && !touched.includes(path)) touched.push(path);
        if (EMPTY_TEST_SCRIPT.test(script[1]!)) weakened.push({ path, line: l.line, text: l.text.trim().slice(0, 160), why: "the test script runs nothing" });
      }
    }
  }
  return { touched, weakened };
}

// ── 4. A new helper that may already exist ─────────────────────────────────────────────────────

const EXPORTED: ReadonlyArray<RegExp> = [
  /^\s*export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
  /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
  /^def\s+([A-Za-z_]\w*)\s*\(/,
  /^func\s+([A-Za-z_]\w*)\s*\(/,
  /^\s*pub\s+(?:async\s+)?fn\s+([A-Za-z_]\w*)/,
];
const COMMON = new Set(["default", "handler", "helper", "helpers", "render", "setup", "config", "index", "format", "parse", "create", "update", "remove", "delete", "init", "build"]);

/** "readGlassLevel" and "read_glass_level" are the same name. */
export const normalName = (name: string): string => name.replace(/[_\-$]/g, "").toLowerCase();

/** Functions the diff adds and exports from non-test files: the names worth looking for elsewhere. */
export function newHelpers(files: readonly FileDiff[], max = 8): Array<{ name: string; path: string; line: number }> {
  const out: Array<{ name: string; path: string; line: number }> = [];
  for (const f of files) {
    if (f.status === "D" || isTestFile(f.path) || !/\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(f.path)) continue;
    const before = new Set(f.removed.map((l) => norm(l.text)));
    for (const l of f.added) {
      if (before.has(norm(l.text))) continue;
      for (const re of EXPORTED) {
        const name = re.exec(l.text)?.[1];
        if (name && name.length >= 6 && !COMMON.has(name.toLowerCase())) {
          out.push({ name, path: f.path, line: l.line });
          break;
        }
      }
    }
  }
  return out.slice(0, max);
}

// ── 5. Edited without reading first ────────────────────────────────────────────────────────────

type Detail = { type?: string; filePath?: string };
type Entry = { item: { type: string; status?: string; detail?: Detail | Record<string, unknown> } };

/** A path as the repo knows it: relative to `cwd` when inside it, forward slashes. */
export function relPath(path: string, cwd: string): string {
  const n = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const p = n(path);
  const base = n(cwd);
  const win = /^[a-z]:\//i.test(base);
  const inside = win ? p.toLowerCase().startsWith(`${base.toLowerCase()}/`) : p.startsWith(`${base}/`);
  return inside ? p.slice(base.length + 1) : p;
}

/**
 * Files the turn edited that neither it nor an earlier turn of the same thread had read. `known`
 * is what earlier turns read; the second result is that set grown by this turn. Only edits of an
 * existing file count: a file the agent wrote from scratch has nothing to read.
 */
export function blindEdits(entries: readonly Entry[], known: ReadonlySet<string>, cwd: string, cap = 300): { blind: string[]; reads: string[] } {
  const reads = new Set(known);
  const blind: string[] = [];
  for (const { item } of entries) {
    if (item.type !== "tool_call" || !item.detail || item.status === "failed") continue;
    const d = item.detail as Detail;
    if (typeof d.filePath !== "string") continue;
    const path = relPath(d.filePath, cwd);
    if (d.type === "read" || d.type === "write") reads.add(path);
    else if (d.type === "edit" && !reads.has(path) && !blind.includes(path)) {
      blind.push(path);
      reads.add(path);
    }
  }
  return { blind, reads: [...reads].slice(-cap) };
}

/** What the daemon keeps on the agent between turns. Tolerates anything. */
export type HardFacts = { reads: string[]; blind: string[]; at: string | null };

export function readHardFacts(metadata: Readonly<Record<string, unknown>> | null | undefined): HardFacts {
  const raw = metadata?.[HARD_META] as Partial<HardFacts> | null | undefined;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 300) : []);
  return { reads: list(raw?.reads), blind: list(raw?.blind), at: typeof raw?.at === "string" ? raw.at : null };
}

// ── What the panel shows ───────────────────────────────────────────────────────────────────────

export type Kept = { reason: string; at: string };

export type HardChecks = {
  /** The commit the branch forked from, or null when there is none (a plain folder: HEAD is the base). */
  base: string | null;
  files: number;
  skipped: Array<SkippedTest & { kept: Kept | null }>;
  tests: TestsWeakened;
  ci: CiChecks;
  duplicates: Array<{ name: string; path: string; other: string }>;
  blind: string[];
  at: string;
  // 1.13. All optional: an answer from an older daemon has none of them.
  /** False when the setting turned the safety holds off: the findings are listed and nothing holds the merge. */
  safetyHolds?: boolean;
  secrets?: Array<SecretFinding & { kept: Kept | null }>;
  hidden?: Array<HiddenFinding & { kept: Kept | null }>;
  deps?: Array<DepFinding & { kept: Kept | null }>;
  agentFiles?: AgentFile[];
  coChange?: CoNote[];
  // 1.17. Optional, like the above.
  /** False when the setting turned the data holds off: data findings are listed and nothing holds the merge. */
  dataHolds?: boolean;
  /** Migrations and schema changes the branch adds that put data at risk. Only the ones marked `holds` hold the merge. */
  data?: Array<DataFinding & { kept: Kept | null }>;
};

/** Skipped tests nobody decided about: they hold the merge. */
export const heldSkips = (h: Pick<HardChecks, "skipped">): number => h.skipped.filter((s) => !s.kept).length;

/**
 * What is holding the merge, by kind. `data` (1.17) is absent from an answer of an older daemon and
 * from `heldCounts` when nothing of that kind holds, so a count that never had one reads as it always did.
 */
export type HeldCounts = { secrets: number; hidden: number; deps: number; skipped: number; data?: number };

type HeldInput = Pick<HardChecks, "skipped"> & Partial<Pick<HardChecks, "secrets" | "hidden" | "deps" | "safetyHolds" | "data" | "dataHolds">>;

/** Data findings that hold the merge: a `warn` one (an index dropped, a unique rule added) never does, and the setting can turn them all off. */
const heldData = (h: HeldInput): NonNullable<HardChecks["data"]> => (h.dataHolds === false ? [] : (h.data ?? []).filter((d) => d.severity === "holds" && !d.kept));

/**
 * Undecided skipped tests, and, unless the setting turned them off, secrets, hidden characters
 * and lookalike packages nobody kept. A new dependency that is merely odd (not in the lockfile, an
 * install script, a git source) is shown but never holds. Since 1.17, a data risk nobody kept holds too,
 * unless `dataHolds` says it doesn't.
 */
export function heldCounts(h: HeldInput): HeldCounts {
  const safety = h.safetyHolds !== false;
  const data = heldData(h).length;
  return {
    skipped: heldSkips(h),
    secrets: safety ? (h.secrets ?? []).filter((s) => !s.kept).length : 0,
    hidden: safety ? (h.hidden ?? []).filter((s) => !s.kept).length : 0,
    deps: safety ? (h.deps ?? []).filter((d) => d.lookalike && !d.kept).length : 0,
    ...(data ? { data } : {}),
  };
}

export const heldTotal = (c: Partial<HeldCounts>): number => (c.secrets ?? 0) + (c.hidden ?? 0) + (c.deps ?? 0) + (c.data ?? 0) + (c.skipped ?? 0);

/** Where each hold is, for the refusal's message: `path:line`, or the package for a dependency. In the order of heldPhrase. */
export function heldItems(h: HeldInput): string[] {
  const safety = h.safetyHolds !== false;
  return [
    ...(safety ? (h.secrets ?? []).filter((s) => !s.kept).map((s) => `${s.path}:${s.line}`) : []),
    ...(safety ? (h.hidden ?? []).filter((s) => !s.kept).map((s) => `${s.path}:${s.line}`) : []),
    ...(safety ? (h.deps ?? []).filter((d) => d.lookalike && !d.kept).map((d) => `${d.name} (looks like ${d.lookalike})`) : []),
    ...heldData(h).map((d) => `${d.path}:${d.line}`),
    ...h.skipped.filter((s) => !s.kept).map((s) => `${s.path}:${s.line}`),
  ];
}

const count = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** "1 secret · 1 skipped test": what holds, without the "Held:" in front. */
export function heldPhrase(c: Partial<HeldCounts>): string {
  const parts = [
    c.secrets ? count(c.secrets, "secret", "secrets") : "",
    c.hidden ? count(c.hidden, "line with hidden characters", "lines with hidden characters") : "",
    c.deps ? count(c.deps, "lookalike package", "lookalike packages") : "",
    c.data ? count(c.data, "data risk", "data risks") : "",
    c.skipped ? count(c.skipped, "skipped test", "skipped tests") : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "0 skipped tests";
}

/**
 * The line a held merge shows in place of "Merges when ready". A number counts skipped tests, as
 * in 1.12; pass `heldCounts(...)` to say secrets and the rest too ("Held: 1 secret · 1 skipped test").
 */
export function heldWords(n: number | Partial<HeldCounts>): string {
  return `${HELD_PREFIX} ${heldPhrase(typeof n === "number" ? { skipped: n } : n)}`;
}
export const HELD_PREFIX = "Held:";

/** True when a failed merge's message is a hold (a skipped test), not another refusal. */
export const isHold = (message: string): boolean => message.startsWith(HELD_PREFIX);
