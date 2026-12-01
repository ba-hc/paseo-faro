/**
 * The Changes list in reading order: what to read first, the rest, and tests and generated files
 * folded away; a risk dot per file; which files you marked viewed and which arrived since. All of it
 * from the paths and line counts, with no model. When a guided review exists its order wins.
 */
import { isTestFile } from "./hardchecks";

export type FileGroup = "start" | "then" | "folded";
export type FileKind = "generated" | "test" | "doc" | "source";

/** Lockfiles, build output, snapshots, minified and generated code: never worth reading line by line. */
const GENERATED =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|composer\.lock|Gemfile\.lock)$|(?:^|\/)(?:dist|build|out|coverage|\.next|\.nuxt|vendor|node_modules|__generated__|generated)\/|\.(?:snap|min\.[cm]?js|min\.css|map|pb\.go|generated\.\w+)$/i;
/** Prose, config, strings and assets: read after the code. */
const DOC = /\.(?:md|mdx|txt|json|ya?ml|toml|ini|svg|png|jpe?g|gif|webp|css|scss|lock)$|(?:^|\/)(?:docs?|i18n|locales?|assets|public|\.github)\//i;

export function kindOf(path: string): FileKind {
  const p = path.replace(/\\/g, "/");
  if (GENERATED.test(p)) return "generated";
  if (isTestFile(p)) return "test";
  if (DOC.test(p)) return "doc";
  return "source";
}

/** Paths that call for a closer look without any model: schemas, auth, secrets, money, CI, build files. Never "risky": only a model says that. */
const LOOK_CLOSELY = /(?:^|\/)(?:migrations?|schema|auth|security|permissions?|payments?|billing|secrets?|crypto)[\w./-]*|\.(?:sql|prisma)$|(?:^|\/)(?:Dockerfile|docker-compose[\w.]*\.ya?ml|\.github\/workflows\/[\w./-]+|package\.json|Makefile|\.env[\w.]*)$/i;

/** 0 routine, 1 look closely. A model's review can raise it to 2. */
export function riskHint(path: string, changed: number): 0 | 1 {
  return LOOK_CLOSELY.test(path.replace(/\\/g, "/")) || changed >= 400 ? 1 : 0;
}

export type FileItem = { path: string; status: string; additions: number; deletions: number };
export type Placed<T extends FileItem> = T & { group: FileGroup; risk: 0 | 1 | 2 };

/** How many source files lead as "Start here" when no review says which matter. */
const START_MAX = 5;

/**
 * Splits the files into the three groups, each in the order to read it. `order` is a guided
 * review's (path → group, in reading order); `risk` its per-file verdict. Without them: the
 * largest source files first, then docs and config, then tests and generated files folded.
 */
export function groupFiles<T extends FileItem>(files: readonly T[], review?: { order?: ReadonlyArray<{ path: string; group: FileGroup }>; risk?: ReadonlyMap<string, 0 | 1 | 2> } | null): { start: Placed<T>[]; then: Placed<T>[]; folded: Placed<T>[] } {
  const size = (f: FileItem) => f.additions + f.deletions;
  const riskOf = (f: T): 0 | 1 | 2 => review?.risk?.get(f.path) ?? riskHint(f.path, size(f));
  const out = { start: [] as Placed<T>[], then: [] as Placed<T>[], folded: [] as Placed<T>[] };
  const placed = new Map<string, FileGroup>();
  if (review?.order?.length) for (const o of review.order) placed.set(o.path, o.group);
  const byReview = (f: T): number => (review?.order ? review.order.findIndex((o) => o.path === f.path) : -1);
  let leaders = 0;
  const sorted = [...files].sort((a, b) => size(b) - size(a) || a.path.localeCompare(b.path));
  for (const f of sorted) {
    const kind = kindOf(f.path);
    let group: FileGroup;
    const told = placed.get(f.path);
    if (told) group = told;
    else if (kind === "generated" || kind === "test") group = "folded";
    else if (kind === "doc") group = "then";
    else if (leaders < START_MAX) {
      group = "start";
      leaders++;
    } else group = "then";
    out[group].push({ ...f, group, risk: riskOf(f) });
  }
  // A review puts its files in its own reading order; the rest keep their size order after them.
  if (review?.order?.length) {
    for (const g of ["start", "then", "folded"] as const) out[g].sort((a, b) => {
      const ia = byReview(a);
      const ib = byReview(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      return ia >= 0 ? -1 : ib >= 0 ? 1 : 0;
    });
  }
  return out;
}

export type Mark = { viewed: boolean; changed: boolean; opened: boolean };

/** "n of N viewed": over the files that matter (tests and generated files fold away and don't count). */
export function viewedProgress(groups: { start: ReadonlyArray<{ path: string }>; then: ReadonlyArray<{ path: string }> }, marks: Readonly<Record<string, Mark | undefined>>): { seen: number; total: number } {
  const all = [...groups.start, ...groups.then];
  return { seen: all.filter((f) => marks[f.path]?.viewed).length, total: all.length };
}

/** A file's identity for "did it change since I started reading": its counts and status. */
export const sigOf = (f: FileItem): string => `${f.status}:${f.additions}:${f.deletions}`;

/**
 * What arrived since the list was frozen: files that are new, and files whose changes grew or
 * shrank. The list keeps its order and shows "n new changes · Show" instead of shuffling under you.
 */
export function arrivals(frozen: Readonly<Record<string, string>>, live: readonly FileItem[]): string[] {
  return live.filter((f) => frozen[f.path] !== sigOf(f)).map((f) => f.path);
}

/** Files that left the diff (reverted) since the list was frozen. */
export const gone = (frozen: Readonly<Record<string, string>>, live: readonly FileItem[]): string[] => {
  const now = new Set(live.map((f) => f.path));
  return Object.keys(frozen).filter((p) => !now.has(p));
};

/** Files you saw but never opened, and files folded away you never opened: "not looked at closely" (8.5b). */
export function notLookedAt(groups: { start: ReadonlyArray<{ path: string }>; then: ReadonlyArray<{ path: string }>; folded: ReadonlyArray<{ path: string }> }, marks: Readonly<Record<string, Mark | undefined>>): Array<{ path: string; why: "folded" | "viewed-unopened" }> {
  const out: Array<{ path: string; why: "folded" | "viewed-unopened" }> = [];
  for (const f of groups.folded) if (!marks[f.path]?.opened) out.push({ path: f.path, why: "folded" });
  for (const f of [...groups.start, ...groups.then]) {
    const m = marks[f.path];
    if (m?.viewed && !m.opened) out.push({ path: f.path, why: "viewed-unopened" });
  }
  return out;
}
