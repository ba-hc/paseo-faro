/**
 * Files that usually change together, read from the repository's own history with no model: when
 * you touch `src/api/schema.ts`, `src/api/types.ts` has changed with it in 8 of the 10 commits
 * that touched the schema. Pure math over a list of commits; the daemon asks git for them
 * (server/cochange.ts). Used in two places: the hard checks ("Usually changes with…") and the
 * `faro_context` tool agents call before they edit a file they don't know.
 */
import { isTestFile } from "./hardchecks";

export type CoCommit = { files: string[]; /** Commit time, Unix seconds. */ t: number };

export type CoIndex = {
  /** Commits kept (those that touched few enough files). */
  total: number;
  commits: CoCommit[];
  /** Which commits touched each file, as indexes into `commits`. */
  byFile: Map<string, number[]>;
};

/** A commit that touches more files than this is a rename, a format run or a merge: it says nothing about what goes together. */
export const MAX_FILES_PER_COMMIT = 30;
export const MIN_COMMITS = 4;
export const MIN_SHARE = 0.6;
export const SEP = "@@FARO@@";

/** Parses `git log --name-only --format=@@FARO@@%H@@FARO@@%ct`. */
export function parseLog(text: string): CoCommit[] {
  const out: CoCommit[] = [];
  const parts = text.split(SEP);
  // ["", hash, "<ct>\nfile\nfile\n\n", hash, ...]
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const lines = parts[i + 1]!.split(/\r?\n/);
    const t = Number(lines[0]);
    if (!Number.isFinite(t)) continue;
    out.push({ t, files: lines.slice(1).map((l) => l.trim()).filter(Boolean) });
  }
  return out;
}

export function buildIndex(commits: readonly CoCommit[], maxFiles = MAX_FILES_PER_COMMIT): CoIndex {
  const kept = commits.filter((c) => c.files.length > 0 && c.files.length <= maxFiles);
  const byFile = new Map<string, number[]>();
  kept.forEach((c, i) => {
    for (const f of new Set(c.files)) {
      const list = byFile.get(f);
      if (list) list.push(i);
      else byFile.set(f, [i]);
    }
  });
  return { total: kept.length, commits: kept, byFile };
}

// ── What is noise ──────────────────────────────────────────────────────────────────────────────

const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum|flake\.lock)$/;
const GENERATED = /(?:^|\/)(?:dist|build|out|coverage|node_modules|vendor|target|__snapshots__|generated|\.next|\.nuxt|\.turbo|\.cache)\/|\.min\.(?:js|css)$|\.map$|\.snap$|\.generated\.|\.lock$/;

/** A lockfile or generated output: it changes with everything and means nothing. */
export const isNoise = (path: string): boolean => LOCKFILE.test(path) || GENERATED.test(path);

/** A file that is in more than 30 % of all commits (a changelog, a version file), once there are enough commits to say. */
export function ubiquitous(index: CoIndex, file: string): boolean {
  const n = index.byFile.get(file)?.length ?? 0;
  return n > Math.max(0.3 * index.total, 12);
}

// ── Partners ───────────────────────────────────────────────────────────────────────────────────

export type Partner = {
  file: string;
  partner: string;
  /** Commits that touched both. */
  n: number;
  /** Commits that touched `file`. */
  of: number;
  share: number;
};

export type PartnerOptions = {
  /** Files the partners must be among (tracked and still there). Everything exists when this is left out. */
  exists?: (path: string) => boolean;
  /** Files to leave out: the ones the diff already touches. */
  skip?: ReadonlySet<string>;
  minCommits?: number;
  minShare?: number;
  /** Only these partners (the tests that cover a file, say). */
  only?: (path: string) => boolean;
  /** Recent history counts more: the weight of a commit halves every this many days. Leave out for none. */
  halfLifeDays?: number;
  /** Now, in Unix seconds, for the weighting. */
  now?: number;
  max?: number;
};

/**
 * The files that changed with `file` in at least `minCommits` commits and `minShare` of its own,
 * best first. With a half-life, the order follows recent history, while the numbers shown stay
 * plain counts. A lockfile, generated output or a file in most commits never counts, and a changed
 * file that is one of those has no partners either.
 */
export function partnersOf(index: CoIndex, file: string, opts: PartnerOptions = {}): Partner[] {
  const mine = index.byFile.get(file);
  const minCommits = opts.minCommits ?? MIN_COMMITS;
  const minShare = opts.minShare ?? MIN_SHARE;
  if (!mine || mine.length < minCommits || isNoise(file) || ubiquitous(index, file)) return [];
  const weight = (i: number): number => {
    if (!opts.halfLifeDays || opts.now === undefined) return 1;
    const days = Math.max(0, (opts.now - index.commits[i]!.t) / 86_400);
    return 0.5 ** (days / opts.halfLifeDays);
  };
  let all = 0;
  const tally = new Map<string, { n: number; w: number }>();
  for (const i of mine) {
    const w = weight(i);
    all += w;
    for (const f of new Set(index.commits[i]!.files)) {
      if (f === file) continue;
      const e = tally.get(f);
      if (e) {
        e.n++;
        e.w += w;
      } else tally.set(f, { n: 1, w });
    }
  }
  const out: Array<Partner & { score: number }> = [];
  for (const [partner, e] of tally) {
    if (e.n < minCommits || e.n / mine.length < minShare) continue;
    if (isNoise(partner) || ubiquitous(index, partner) || opts.skip?.has(partner) || (opts.only && !opts.only(partner)) || (opts.exists && !opts.exists(partner))) continue;
    out.push({ file, partner, n: e.n, of: mine.length, share: e.n / mine.length, score: e.w / all });
  }
  out.sort((a, b) => b.score - a.score || b.n - a.n || a.partner.localeCompare(b.partner));
  return out.slice(0, opts.max ?? 8).map(({ score: _score, ...p }) => p);
}

export type CoNote = { file: string; partner: string; n: number; of: number };

/**
 * For the files a branch changed: the partners it did not touch, as lines to show ("A usually
 * changes with B (8 of 10 times)"). One line per partner, the best match first, at most `max`.
 * New and deleted files have no history to speak of; pass only the ones that existed.
 */
export function coChange(index: CoIndex, changed: readonly string[], opts: PartnerOptions = {}): CoNote[] {
  // The diff's other files (new, deleted, renamed) count as touched too: they are not "missing".
  const touched = new Set([...changed, ...(opts.skip ?? [])]);
  const best = new Map<string, Partner>();
  for (const file of changed) {
    for (const p of partnersOf(index, file, { ...opts, skip: touched, max: 8 })) {
      const have = best.get(p.partner);
      if (!have || p.share > have.share || (p.share === have.share && p.n > have.n)) best.set(p.partner, p);
    }
  }
  return [...best.values()]
    .sort((a, b) => b.share - a.share || b.n - a.n || a.partner.localeCompare(b.partner))
    .slice(0, opts.max ?? 6)
    .map((p) => ({ file: p.file, partner: p.partner, n: p.n, of: p.of }));
}

/** The line a note becomes in the panel and in a message to an agent. */
export const coChangeLine = (n: CoNote): string => `${n.file} usually changes with ${n.partner} (${n.n} of ${n.of} times)`;

// ── Tests that likely cover a file ─────────────────────────────────────────────────────────────

/** `schema` for `src/api/schema.ts`, `schema.test.ts`, `test_schema.py`, `schema_test.go`, `SchemaTest.java`: what a test file is named after. */
export function stemOf(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const noExt = base.replace(/\.[^.]+$/, "");
  return noExt
    .replace(/\.(?:test|spec)$/i, "")
    .replace(/^test[_-]/i, "")
    .replace(/[_-]test$/i, "")
    .replace(/(?:Tests?|Spec|IT)$/, "")
    .replace(/[-_.]/g, "")
    .toLowerCase();
}

/** Test files named after `file`, among `tracked` (every file git knows). */
export function sameStemTests(file: string, tracked: readonly string[], max = 4): string[] {
  const stem = stemOf(file);
  if (stem.length < 3 || isTestFile(file)) return [];
  const out: string[] = [];
  for (const t of tracked) {
    if (isTestFile(t) && stemOf(t) === stem) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

// ── What the faro_context tool says ────────────────────────────────────────────────────────────

export type ContextEntry = {
  path: string;
  /** False when the repository has no history for it (a new file, a path that isn't there). */
  known: boolean;
  partners: Array<{ partner: string; n: number; of: number }>;
  tests: string[];
  commits: Array<{ subject: string; ago: string }>;
  recent: number | null;
};

export const CONTEXT_MAX = 2500;

/** "3 days ago", "2 months ago". */
export function ago(thenSec: number, nowSec: number): string {
  const s = Math.max(0, nowSec - thenSec);
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (s < 3600) return "just now";
  if (s < 86_400) return unit(Math.floor(s / 3600), "hour");
  if (s < 86_400 * 30) return unit(Math.floor(s / 86_400), "day");
  if (s < 86_400 * 365) return unit(Math.floor(s / (86_400 * 30)), "month");
  return unit(Math.floor(s / (86_400 * 365)), "year");
}

/** Plain text for an agent: partners with their share, likely tests, the last commits. At most `CONTEXT_MAX` characters. */
export function contextText(entries: readonly ContextEntry[], max = CONTEXT_MAX): string {
  const blocks = entries.map((e) => {
    const lines = [e.path];
    if (!e.known) lines.push("  No history for this path in the repository (a new file, or a path that isn't tracked).");
    const partners = e.partners.slice(0, 5).map((p) => `${p.partner} (${Math.round((p.n / p.of) * 100)}%, ${p.n} of ${p.of})`);
    lines.push(partners.length ? `  Usually changes with: ${partners.join(", ")}` : "  Usually changes with: nothing in particular.");
    // A test file has no tests of its own to name.
    if (!isTestFile(e.path)) lines.push(e.tests.length ? `  Tests that likely cover it: ${e.tests.slice(0, 4).join(", ")}` : "  Tests that likely cover it: none found.");
    if (e.commits.length) lines.push(`  Last commits: ${e.commits.slice(0, 3).map((c) => `"${c.subject.slice(0, 70)}" (${c.ago})`).join("; ")}`);
    if (e.recent !== null) lines.push(`  Commits in the last 90 days: ${e.recent}`);
    return lines.join("\n");
  });
  const text = blocks.join("\n\n");
  if (text.length <= max) return text;
  // Over the cap: cut at a line and say so.
  const cut = text.slice(0, max - 20);
  return `${cut.slice(0, cut.lastIndexOf("\n"))}\n(cut to fit)`;
}
