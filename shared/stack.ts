/**
 * Faro 1.18 D, "Split into a stack": an agent's big branch is hard to review as one piece. This plans a stack of
 * small branches out of it: each one reviewable alone, each one built on the one before, ordered so that no piece
 * uses code that only arrives in a later one. Pure functions shared by the daemon and the client: nothing here runs
 * git, a shell or a model (server/stack.ts reads the branch and does the running).
 *
 * The plan uses what the branch committed (the files that differ between where it forked and HEAD), never what is
 * still uncommitted. It goes in four steps.
 *
 * 1. Units: files that must travel together. A rename's old and new path, a manifest and its lockfile, a generated
 *    file and its source, a test and the source it tests, a file that became a folder (or the reverse), and every
 *    group of files that import each other, since none of those can come first.
 * 2. Order: if a file in one unit imports a file in another, that other unit comes first. Where nothing says which
 *    goes first, configuration and manifests do, then files by folder, then docs.
 * 3. Pieces: consecutive units are packed into pieces of up to `TARGET_LINES` changed lines. A unit that is bigger
 *    than that stays whole and is marked large; Faro never cuts a file or a cycle in two.
 * 4. Words: a name from the pieces' common folder and main file, and the reasons for what is in a piece and where.
 *
 * Lockfiles, minified and generated files and snapshots are shown, but their lines don't count towards how big a
 * piece is: a one-line change to package.json is not a 3,000 line change because the lockfile moved.
 *
 * A branch whose own commits already form clean groups (each file in one commit only, nothing uses a later commit,
 * no commit too big) is offered as it is: "Your commits already split it".
 */

// ── Limits ─────────────────────────────────────────────────────────────────────────────────────

/** Changed lines a piece is packed up to. A single unit over this stays whole. */
export const TARGET_LINES = 400;
/** A branch is big, and gets the card, over this many changed lines or over this many files. */
export const BIG_LINES = 600;
export const BIG_FILES = 20;
/** More pieces than this and the target grows, so a stack stays something a person can follow. */
export const MAX_PIECES = 20;
/** More changed files than this aren't planned: too many to read the imports of. */
export const MAX_FILES = 1500;
/** The branch's own commits are offered as the pieces only when there are no more than this many. */
export const MAX_COMMITS = 12;

// ── What the plan is made from ─────────────────────────────────────────────────────────────────

export type FileStatus = "A" | "M" | "D" | "R";

/** One file of `base..HEAD`. `path` is where it is now (or was, when deleted); `was` is the old path of a rename. */
export type Change = { path: string; was: string | null; status: FileStatus; additions: number; deletions: number };

/** `path` uses `needs`, so `needs` must come first. `removal`: `path` is a deleted file that `needs` used to use. */
export type Dep = { path: string; needs: string; kind: "import" | "removal" };

export type TestPair = { test: string; source: string };

/** A commit of the branch and the changed files it touched. */
export type CommitGroup = { sha: string; subject: string; paths: readonly string[] };

export type PlanInput = {
  changes: readonly Change[];
  deps?: readonly Dep[];
  tests?: readonly TestPair[];
  commits?: readonly CommitGroup[] | null;
  target?: number;
};

const slash = (p: string): string => p.replace(/\\/g, "/");
const dirOf = (path: string): string => {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
};
const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

/**
 * `git diff --name-status -z -M` and `git diff --numstat -z -M` of the same two commits, as changes, in path order.
 * A copy counts as an addition; a type change as a modification; a binary file has no line counts.
 */
export function parseChanges(nameStatus: string, numstat: string): Change[] {
  const counts = new Map<string, { a: number; d: number }>();
  const nf = numstat.split("\0");
  for (let i = 0; i < nf.length; i++) {
    const field = nf[i]!;
    if (!field) continue;
    const parts = field.split("\t");
    if (parts.length < 3) continue;
    let path = parts.slice(2).join("\t");
    // A rename: the counts, then the old and the new path as fields of their own.
    if (!path) {
      path = nf[i + 2] ?? "";
      i += 2;
    }
    if (path) counts.set(path, { a: Number(parts[0]) || 0, d: Number(parts[1]) || 0 });
  }
  const out: Change[] = [];
  const add = (path: string, was: string | null, status: FileStatus): void => {
    const n = counts.get(path);
    out.push({ path, was, status, additions: n?.a ?? 0, deletions: n?.d ?? 0 });
  };
  const sf = nameStatus.split("\0");
  for (let i = 0; i < sf.length; i++) {
    const code = sf[i]!;
    if (!code) continue;
    const kind = code[0]!;
    if (kind === "R" || kind === "C") {
      const from = sf[i + 1] ?? "";
      const to = sf[i + 2] ?? "";
      i += 2;
      if (!to) continue;
      if (kind === "R") add(to, from, "R");
      else add(to, null, "A");
      continue;
    }
    const path = sf[++i] ?? "";
    if (!path) continue;
    if (kind === "A") add(path, null, "A");
    else if (kind === "D") add(path, null, "D");
    else if (kind === "M" || kind === "T") add(path, null, "M");
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// ── What kind of file ──────────────────────────────────────────────────────────────────────────

const LOCK_NAMES =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|pdm\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|pubspec\.lock|Podfile\.lock|flake\.lock|packages\.lock\.json)$/;
const GENERATED_NAMES = /\.(?:min\.(?:js|css)|map|snap|pb\.go|pb\.cc|pb\.h|pb\.swift)$|_pb2(?:_grpc)?\.pyi?$|(?:^|\/)__snapshots__\//;
const VENDORED = /(?:^|\/)(?:node_modules|vendor|third_party)\//;

/** Files shown in a piece but not counted in its size: lockfiles, minified and generated output, snapshots, vendored code. */
export const isBulk = (path: string): boolean => LOCK_NAMES.test(path) || GENERATED_NAMES.test(path) || VENDORED.test(path);

const CONFIG_NAMES = /(?:^|\/)(?:package\.json|requirements[^/]*\.(?:txt|in)|tsconfig[^/]*\.json|jsconfig[^/]*\.json|Cargo\.toml|go\.mod|pyproject\.toml|setup\.(?:py|cfg)|Pipfile|Gemfile|composer\.json|pubspec\.yaml|Makefile|Dockerfile|CMakeLists\.txt|pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|[^/]+\.(?:csproj|sln)|Package\.swift|Rakefile|[Jj]ustfile|Taskfile\.ya?ml|docker-compose[^/]*\.ya?ml|\.gitignore|\.gitattributes|\.editorconfig|\.nvmrc|\.node-version|\.npmrc|\.prettier[^/]*|\.eslint[^/]*|eslint\.config\.[cm]?[jt]s|[^/]+\.config\.[cm]?[jt]s|\.[^/]*rc(?:\.[a-z]+)?)$|^\.github\//;
const DOC_PATH = /\.(?:md|mdx|rst|adoc|txt)$|(?:^|\/)docs?\/|(?:^|\/)(?:README|CHANGELOG|LICENSE|CONTRIBUTING|NOTICE)[^/]*$/i;

/** 0 configuration and manifests, 1 everything else, 2 docs. The order among units that don't depend on each other. */
export function rankOf(path: string): 0 | 1 | 2 {
  if (LOCK_NAMES.test(path)) return 0;
  if (CONFIG_NAMES.test(path)) return 0;
  if (DOC_PATH.test(path)) return 2;
  return 1;
}

/** A manifest and the lockfiles that go with it. */
const FAMILIES: ReadonlyArray<{ manifest: string; locks: readonly string[] }> = [
  { manifest: "package.json", locks: ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"] },
  { manifest: "Cargo.toml", locks: ["Cargo.lock"] },
  { manifest: "go.mod", locks: ["go.sum"] },
  { manifest: "pyproject.toml", locks: ["poetry.lock", "uv.lock", "pdm.lock"] },
  { manifest: "Pipfile", locks: ["Pipfile.lock"] },
  { manifest: "Gemfile", locks: ["Gemfile.lock"] },
  { manifest: "composer.json", locks: ["composer.lock"] },
  { manifest: "pubspec.yaml", locks: ["pubspec.lock"] },
  { manifest: "Podfile", locks: ["Podfile.lock"] },
  { manifest: "requirements.in", locks: ["requirements.txt"] },
];

/**
 * The paths a generated file is made from, when its name says so: a map beside its script, a minified file beside the
 * full one, protobuf output beside the `.proto`, a snapshot beside its test. Only a hint: the plan joins the two when
 * both changed.
 */
export function generatedSources(path: string): string[] {
  const dir = dirOf(path);
  const name = baseOf(path);
  const out: string[] = [];
  let m: RegExpExecArray | null;
  if ((m = /^(.+)\.(js|css|mjs|cjs)\.map$/.exec(name))) out.push(join(dir, `${m[1]}.${m[2]}`), join(dir, `${m[1]}.min.${m[2]}`));
  if ((m = /^(.+)\.min\.(js|css)$/.exec(name))) out.push(join(dir, `${m[1]}.${m[2]}`));
  if ((m = /^(.+)\.snap$/.exec(name))) {
    out.push(join(dir, m[1]!));
    if (baseOf(dir) === "__snapshots__") out.push(join(dirOf(dir), m[1]!));
  }
  if ((m = /^(.+?)(?:\.pb(?:\.validate)?\.go|\.pb\.(?:cc|h|swift)|_pb2(?:_grpc)?\.pyi?|_pb\.(?:js|ts|d\.ts)|_grpc_pb\.(?:js|ts|d\.ts)|_grpc\.pb\.go)$/.exec(name))) out.push(join(dir, `${m[1]}.proto`));
  if ((m = /^(.+)\.(?:generated|gen|g|freezed)\.(ts|tsx|js|dart|go|rs)$/.exec(name))) out.push(join(dir, `${m[1]}.${m[2]}`));
  if ((m = /^(.+)\.(graphql|gql)\.(?:ts|js)$/.exec(name))) out.push(join(dir, `${m[1]}.${m[2]}`));
  if ((m = /^(.+\.css)\.d\.ts$/.exec(name))) out.push(join(dir, m[1]!));
  return out;
}

// ── Test and source ────────────────────────────────────────────────────────────────────────────

/** `foo.test.ts`, `foo_test.go`, `test_foo.py`, `FooTest.java` and `foo.spec.js` are about `foo`. */
function stemOf(path: string, test: boolean): string {
  let name = baseOf(path).replace(/\.[^.]+$/, "").replace(/\.d$/, "");
  if (test) {
    name = name.replace(/\.(?:test|spec)$/i, "").replace(/[-_](?:test|spec)$/i, "").replace(/^test[-_]/i, "");
    name = name.replace(/([a-z0-9])(?:Tests?|Spec|IT)$/, "$1");
  }
  return name.toLowerCase();
}

/**
 * Which changed source a changed test is about: the one with its name (`tests/ledger.test.ts` and `src/ledger.ts`),
 * and when several have it, the one the test imports, else the one beside it. Without a name to go by, a test that
 * imports exactly one changed source is about that one. A test that tests several is paired with none: the order
 * already puts it after all of them.
 */
export function pairTests(changes: readonly Change[], deps: readonly Dep[], isTest: (path: string) => boolean): TestPair[] {
  const live = changes.filter((c) => c.status !== "D");
  const sources = live.filter((c) => !isTest(c.path));
  const sourcePaths = new Set(sources.map((s) => s.path));
  const used = new Map<string, string[]>();
  for (const d of deps) if (d.kind === "import" && sourcePaths.has(d.needs)) used.set(d.path, [...(used.get(d.path) ?? []), d.needs]);
  const out: TestPair[] = [];
  for (const t of live.filter((c) => isTest(c.path))) {
    const stem = stemOf(t.path, true);
    let pick = sources.filter((s) => stemOf(s.path, false) === stem).map((s) => s.path);
    if (pick.length > 1) {
      const imported = pick.filter((p) => used.get(t.path)?.includes(p));
      if (imported.length) pick = imported;
    }
    if (pick.length > 1) {
      const near = pick.filter((p) => dirOf(p) === dirOf(t.path) || dirOf(p) === dirOf(dirOf(t.path)));
      if (near.length) pick = near;
    }
    if (!pick.length) pick = [...new Set(used.get(t.path) ?? [])];
    if (pick.length === 1) out.push({ test: t.path, source: pick[0]! });
  }
  return out;
}

// ── Reasons ────────────────────────────────────────────────────────────────────────────────────

/** The reasons a piece holds what it holds, in English with `{name}` places; the client says them in the reader's language. */
export const REASON = {
  rename: "Renamed together: {files}",
  lock: "Manifest and lockfile together: {files}",
  generated: "Generated file with its source: {files}",
  test: "Test with its source: {files}",
  folder: "A file and a folder swapped places: {files}",
  cycle: "They import each other: {files}",
  uses: "Uses {files} from piece {n}",
  removes: "Removes {files}, which piece {n} stopped using",
  largeFile: "One file of {lines} changed lines, kept whole",
  largeGroup: "One group of files that depend on each other, {lines} changed lines, kept whole",
  configFirst: "Configuration and manifests come first",
  docsLast: "Docs come last",
  commit: "Your commit {sha}",
} as const;

/** Sentences the card and the daemon say, in English: the keys the client translates. */
export const stackWhy = {
  fits: "This branch touches many files but few lines: one piece is small enough to review as it is.",
  tangled: "This branch is big, but its files depend on each other, so there is no smaller piece that stands on its own.",
  noBranch: "Not on a branch.",
  noBase: "There is no default branch to compare this branch with.",
  nothing: "This branch has no commits of its own yet.",
  tooBig: "Too many files changed to plan a stack: {n}.",
  notRepo: "This folder isn't in a git repository.",
  off: "Split into a stack is turned off in Faro's settings.",
  noCheck: "Faro found no check command to run on each piece. Add one line with the command to .faro/check.",
  untrusted: "The .faro files here aren't trusted yet, so Faro has no check command to run. Trust them on the repo's card in Faro's panel.",
  noImports: "Faro couldn't read how these files import each other, so the order is by folder only. Check each piece to see which ones build.",
  moved: "The branch changed since you looked. Look at the card again.",
  missed: "The plan missed a file, so Faro made no branches.",
  exists: "The branch {name} already exists. Faro doesn't overwrite branches, so it made none.",
  raced: "A branch with one of these names appeared while Faro worked, so it made none.",
  badName: "{name} isn't a name git accepts for a branch, so Faro made none.",
  noIdentity: "Git doesn't know who you are yet. Set user.name and user.email, then try again.",
  busy: "Faro is already working on a stack here.",
  stopped: "Stopped.",
  made: "Made {n} branches. Your files, index and HEAD are as they were.",
  nopush: "Faro doesn't push them. Push and open the PRs in order: each one's base is the one before.",
} as const;

export type Vars = Record<string, string | number>;
export type Reason = { key: string; vars: Vars };

/** A reason's sentence in English. */
export function reasonText(r: Reason): string {
  return r.key.replace(/\{(\w+)\}/g, (all, name: string) => (name in r.vars ? String(r.vars[name]) : all));
}

/** `a, b +3`: the first few names and how many more. */
function listOf(items: readonly string[], max = 2): string {
  const unique = [...new Set(items)];
  const shown = unique.slice(0, max).join(", ");
  return unique.length > max ? `${shown} +${unique.length - max}` : shown;
}

// ── The plan ───────────────────────────────────────────────────────────────────────────────────

export type PieceFile = { path: string; was: string | null; status: FileStatus; additions: number; deletions: number; bulk: boolean };

export type Piece = {
  /** From 1. */
  n: number;
  /** "server/auth: token refresh". */
  title: string;
  files: PieceFile[];
  /** Changed lines in the files that count (not lockfiles and generated files). */
  additions: number;
  deletions: number;
  lines: number;
  /** Changed lines in lockfiles and generated files, shown but not counted. */
  bulk: number;
  /** One unit that is over the target: Faro doesn't cut it. */
  large: boolean;
  reasons: Reason[];
  /** The earlier pieces this one builds on. */
  uses: number[];
  /** The commit this piece is, when the branch's own commits already split it. */
  commit: string | null;
};

export type PlanStatus = "small" | "whole" | "stack";

export type Plan = {
  status: PlanStatus;
  /** Why there is no stack when the branch is big but `status` is "whole". */
  why: string | null;
  files: number;
  /** Changed lines that count. */
  lines: number;
  additions: number;
  deletions: number;
  /** The target the pieces were packed to: `TARGET_LINES`, or more when that made too many pieces. */
  target: number;
  /** The branch's own commits are the pieces. */
  fromCommits: boolean;
  pieces: Piece[];
};

const lineOf = (c: Pick<Change, "path" | "additions" | "deletions">): number => (isBulk(c.path) ? 0 : c.additions + c.deletions);

export const isBig = (files: number, lines: number): boolean => lines > BIG_LINES || files > BIG_FILES;

type Kind = "rename" | "lock" | "generated" | "test" | "folder" | "cycle";
type Event = { kind: Kind; items: string[]; paths: string[] };
type Unit = { files: Change[]; lines: number; rank: number; events: Event[]; needs: Set<number>; dir: string; first: string };

const KIND_ORDER: readonly Kind[] = ["rename", "lock", "generated", "test", "folder", "cycle"];

/** The units, in an order where whatever a unit uses comes before it. */
function buildUnits(changes: readonly Change[], deps: readonly Dep[], tests: readonly TestPair[]): Unit[] {
  const n = changes.length;
  const at = new Map<string, number>();
  changes.forEach((c, i) => at.set(c.path, i));
  // Old names too: a file that became a folder is found by the name it had.
  const alias = new Map(at);
  changes.forEach((c, i) => {
    if (c.was && !alias.has(c.was)) alias.set(c.was, i);
  });

  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  const merge = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const events: Event[] = [];
  const together = (a: number, b: number, kind: Kind, item: string): void => {
    merge(a, b);
    events.push({ kind, items: [item], paths: [changes[a]!.path, changes[b]!.path] });
  };

  for (const c of changes) if (c.was) events.push({ kind: "rename", items: [`${c.was} → ${c.path}`], paths: [c.path] });

  // A path that was a file and is now a folder (or the reverse): a tree can't hold both, so they move together.
  for (const [p, i] of alias) {
    for (let d = dirOf(p); d; d = dirOf(d)) {
      const j = alias.get(d);
      if (j !== undefined && j !== i) together(i, j, "folder", `${d} + ${p}`);
    }
  }

  // A manifest and its lockfile: in the same folder, else the only changed manifest below the lockfile's folder.
  changes.forEach((c, i) => {
    const name = baseOf(c.path);
    const family = FAMILIES.find((f) => f.locks.includes(name));
    if (!family) return;
    const dir = dirOf(c.path);
    let mate = at.get(join(dir, family.manifest));
    if (mate === undefined) {
      const below = changes.map((x, k) => ({ x, k })).filter(({ x }) => baseOf(x.path) === family.manifest && (dir === "" || x.path.startsWith(`${dir}/`)));
      if (below.length === 1) mate = below[0]!.k;
    }
    if (mate !== undefined && mate !== i) together(i, mate, "lock", `${changes[mate]!.path} + ${c.path}`);
  });

  // A generated file and its source.
  changes.forEach((c, i) => {
    for (const source of generatedSources(c.path)) {
      const j = alias.get(source);
      if (j !== undefined && j !== i) together(i, j, "generated", `${source} + ${c.path}`);
    }
  });

  for (const t of tests) {
    const a = at.get(t.test);
    const b = at.get(t.source);
    if (a !== undefined && b !== undefined && a !== b) together(a, b, "test", `${t.source} + ${t.test}`);
  }

  // The units so far, by the first file of each.
  const unitOf = new Map<number, number>();
  const groups: number[][] = [];
  for (let i = 0; i < n; i++) {
    const root = find(i);
    let u = unitOf.get(root);
    if (u === undefined) {
      u = groups.length;
      unitOf.set(root, u);
      groups.push([]);
    }
    groups[u]!.push(i);
  }
  const uid = (i: number): number => unitOf.get(find(i))!;

  // What each unit uses: an edge from the unit that uses to the unit that has to come first.
  const out: Set<number>[] = groups.map(() => new Set<number>());
  for (const d of deps) {
    const a = at.get(d.path);
    const b = at.get(d.needs);
    if (a === undefined || b === undefined) continue;
    const u = uid(a);
    const v = uid(b);
    if (u !== v) out[u]!.add(v);
  }

  // Strongly connected groups of units import each other: they are one unit.
  const comp = components(out);
  const count = comp.reduce((m, c) => Math.max(m, c + 1), 0);
  const members: number[][] = Array.from({ length: count }, () => []);
  comp.forEach((c, u) => members[c]!.push(u));

  const units: Unit[] = members.map((us, c) => {
    const files = us.flatMap((u) => groups[u]!.map((i) => changes[i]!)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const ev = events.filter((e) => us.includes(uid(at.get(e.paths[0]!)!)));
    if (us.length > 1) ev.push({ kind: "cycle", items: files.map((f) => f.path), paths: files.map((f) => f.path) });
    const needs = new Set<number>();
    for (const u of us) for (const v of out[u]!) if (comp[v] !== c) needs.add(comp[v]!);
    return {
      files,
      lines: files.reduce((sum, f) => sum + lineOf(f), 0),
      rank: Math.min(...files.map((f) => rankOf(f.path))),
      events: ev,
      needs,
      dir: dirOf(files[0]!.path),
      first: files[0]!.path,
    };
  });
  return topological(units);
}

/** Tarjan: the component of each node. Components come out with the ones that use nothing first. */
function components(out: readonly Set<number>[]): number[] {
  const n = out.length;
  const index = new Array<number>(n).fill(-1);
  const low = new Array<number>(n).fill(0);
  const onStack = new Array<boolean>(n).fill(false);
  const comp = new Array<number>(n).fill(-1);
  const stack: number[] = [];
  let counter = 0;
  let found = 0;
  // Iterative, so a long chain of units can't run out of stack.
  for (let root = 0; root < n; root++) {
    if (index[root] !== -1) continue;
    const work: Array<{ v: number; next: number[]; at: number }> = [{ v: root, next: [...out[root]!], at: 0 }];
    index[root] = low[root] = counter++;
    stack.push(root);
    onStack[root] = true;
    while (work.length) {
      const top = work[work.length - 1]!;
      if (top.at < top.next.length) {
        const w = top.next[top.at++]!;
        if (index[w] === -1) {
          index[w] = low[w] = counter++;
          stack.push(w);
          onStack[w] = true;
          work.push({ v: w, next: [...out[w]!], at: 0 });
        } else if (onStack[w]) low[top.v] = Math.min(low[top.v]!, index[w]!);
      } else {
        if (low[top.v] === index[top.v]) {
          for (;;) {
            const w = stack.pop()!;
            onStack[w] = false;
            comp[w] = found;
            if (w === top.v) break;
          }
          found++;
        }
        work.pop();
        const up = work[work.length - 1];
        if (up) low[up.v] = Math.min(low[up.v]!, low[top.v]!);
      }
    }
  }
  return comp;
}

const compareUnits = (a: Unit, b: Unit): number => a.rank - b.rank || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) || (a.first < b.first ? -1 : a.first > b.first ? 1 : 0);

/** Kahn's algorithm, taking among the units that are free to go the one that configuration, then folder, then docs say. */
function topological(units: Unit[]): Unit[] {
  const left = units.map((u) => u.needs.size);
  const users: number[][] = units.map(() => []);
  units.forEach((u, i) => {
    for (const v of u.needs) users[v]!.push(i);
  });
  const ready: number[] = [];
  left.forEach((k, i) => {
    if (k === 0) ready.push(i);
  });
  const out: Unit[] = [];
  while (ready.length) {
    ready.sort((a, b) => compareUnits(units[a]!, units[b]!));
    const i = ready.shift()!;
    out.push(units[i]!);
    for (const w of users[i]!) if (--left[w]! === 0) ready.push(w);
  }
  return out;
}

type Group = { files: Change[]; events: Event[]; large: boolean; commit: { sha: string; subject: string } | null };

/** Consecutive units into pieces of up to `target` lines; a unit over it is a piece of its own. */
function pack(units: readonly Unit[], target: number): Group[] {
  type Open = { units: Unit[]; lines: number; large: boolean };
  const open: Open[] = [];
  let cur: Open | null = null;
  for (const u of units) {
    if (u.lines > target) {
      open.push({ units: [u], lines: u.lines, large: true });
      cur = null;
    } else if (cur && cur.lines + u.lines <= target) {
      cur.units.push(u);
      cur.lines += u.lines;
    } else {
      cur = { units: [u], lines: u.lines, large: false };
      open.push(cur);
    }
  }
  return open.map((g) => ({ files: g.units.flatMap((u) => u.files), events: g.units.flatMap((u) => u.events), large: g.large, commit: null }));
}

// ── Names ──────────────────────────────────────────────────────────────────────────────────────

/** Folder, shared by all of these paths. */
function commonDir(paths: readonly string[]): string {
  if (!paths.length) return "";
  let common = dirOf(paths[0]!).split("/").filter(Boolean);
  for (const p of paths.slice(1)) {
    const parts = dirOf(p).split("/").filter(Boolean);
    let k = 0;
    while (k < common.length && k < parts.length && common[k] === parts[k]) k++;
    common = common.slice(0, k);
  }
  return common.join("/");
}

/** `token-refresh.ts` is "token refresh"; `package.json` stays as it is. */
function wordsOf(base: string): string {
  if (/\.(?:json|ya?ml|toml|lock|xml|ini|cfg|gradle|properties|mod|sum)$/i.test(base) || base.startsWith(".")) return base;
  const name = base
    .replace(/\.[^.]+$/, "")
    .replace(/\.(?:test|spec|d|stories|config)$/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_.\s]+/g, " ")
    .trim()
    .toLowerCase();
  return name || base;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

const TEST_NAME = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go|rb|exs?)$|(?:^|\/)(?:tests?|__tests__)\//;

/** "server/auth: token refresh": the folder the files share and what the biggest of them is called. */
export function titleOf(files: readonly PieceFile[]): string {
  const real = files.filter((f) => !f.bulk);
  const pool = real.length ? real : files;
  const code = pool.filter((f) => !TEST_NAME.test(f.path) && !DOC_PATH.test(f.path));
  const mains = code.length ? code : pool;
  const main = [...mains].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions) || (a.path < b.path ? -1 : 1))[0];
  if (!main) return "";
  const dir = commonDir(mains.map((f) => f.path)) || commonDir(pool.map((f) => f.path)) || dirOf(main.path);
  const what = wordsOf(baseOf(main.path));
  return clip(dir ? `${dir}: ${what}` : what, 80);
}

const MINUS = "−";

/** "server/auth: token refresh (3 files, +210 −40)". */
export function headline(p: Pick<Piece, "title" | "files" | "additions" | "deletions">): string {
  return `${p.title} (${p.files.length === 1 ? "1 file" : `${p.files.length} files`}, +${p.additions} ${MINUS}${p.deletions})`;
}

/** A slug for a branch name: lower case letters, digits and dashes, at most 40 characters. */
export function refSlug(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

/** The longest branch name Faro makes; a long branch name leaves less for the words. */
const NAME_MAX = 100;

/** `<branch>-<k>-<slug>` for each piece: made of what `git check-ref-format` accepts, given a valid current branch name. */
export function branchNames(branch: string, pieces: ReadonlyArray<Pick<Piece, "n" | "title">>): string[] {
  return pieces.map((p) => {
    const lead = `${branch}-${p.n}`;
    const room = NAME_MAX - lead.length - 1;
    const slug = room > 3 ? refSlug(p.title).slice(0, room).replace(/-+$/g, "") : "";
    return slug ? `${lead}-${slug}` : lead;
  });
}

/** The commit message of piece k: its title, a blank line, and where it comes from. */
export function commitMessage(title: string, n: number, total: number, branch: string): string {
  return `${title}\n\nPart ${n} of ${total} of ${branch}, split by Faro.`;
}

// ── The pieces ─────────────────────────────────────────────────────────────────────────────────

const byPath = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

function describe(groups: readonly Group[], deps: readonly Dep[]): Piece[] {
  const pieceOf = new Map<string, number>();
  groups.forEach((g, i) => g.files.forEach((f) => pieceOf.set(f.path, i + 1)));
  return groups.map((g, i): Piece => {
    const n = i + 1;
    const files: PieceFile[] = g.files.map((f) => ({ path: f.path, was: f.was, status: f.status, additions: f.additions, deletions: f.deletions, bulk: isBulk(f.path) })).sort(byPath);
    const additions = files.reduce((s, f) => s + (f.bulk ? 0 : f.additions), 0);
    const deletions = files.reduce((s, f) => s + (f.bulk ? 0 : f.deletions), 0);
    const bulk = files.reduce((s, f) => s + (f.bulk ? f.additions + f.deletions : 0), 0);
    const reasons: Reason[] = [];
    for (const kind of KIND_ORDER) {
      const items = g.events.filter((e) => e.kind === kind).flatMap((e) => e.items);
      if (items.length) reasons.push({ key: REASON[kind], vars: { files: listOf(items, kind === "cycle" ? 3 : 2) } });
    }
    if (g.large) reasons.push({ key: g.files.length > 1 ? REASON.largeGroup : REASON.largeFile, vars: { lines: additions + deletions } });
    const uses = new Map<number, string[]>();
    const removes = new Map<number, string[]>();
    for (const d of deps) {
      if (pieceOf.get(d.path) !== n) continue;
      const q = pieceOf.get(d.needs);
      if (q === undefined || q >= n) continue;
      const into = d.kind === "import" ? uses : removes;
      into.set(q, [...(into.get(q) ?? []), d.kind === "import" ? d.needs : d.path]);
    }
    for (const [q, list] of [...uses].sort((a, b) => a[0] - b[0])) reasons.push({ key: REASON.uses, vars: { files: listOf(list), n: q } });
    for (const [q, list] of [...removes].sort((a, b) => a[0] - b[0])) reasons.push({ key: REASON.removes, vars: { files: listOf(list), n: q } });
    if (files.every((f) => rankOf(f.path) === 0)) reasons.push({ key: REASON.configFirst, vars: {} });
    else if (files.every((f) => rankOf(f.path) === 2)) reasons.push({ key: REASON.docsLast, vars: {} });
    if (g.commit) reasons.unshift({ key: REASON.commit, vars: { sha: g.commit.sha.slice(0, 7) } });
    return {
      n,
      title: g.commit ? clip(g.commit.subject.trim(), 80) || titleOf(files) : titleOf(files),
      files,
      additions,
      deletions,
      lines: additions + deletions,
      bulk,
      large: g.large,
      reasons,
      uses: [...new Set([...uses.keys(), ...removes.keys()])].sort((a, b) => a - b),
      commit: g.commit?.sha ?? null,
    };
  });
}

/**
 * The branch's own commits as the pieces, when they already form clean ordered groups: every changed file in exactly
 * one commit, every unit of files inside one commit, nothing using a file of a later commit, and no commit over twice
 * the target. Null when they don't.
 */
function fromCommits(changes: readonly Change[], commits: readonly CommitGroup[], units: readonly Unit[], deps: readonly Dep[], target: number): Group[] | null {
  const any = new Map<string, Change>();
  for (const c of changes) {
    any.set(c.path, c);
    if (c.was) any.set(c.was, c);
  }
  const owner = new Map<string, number>();
  for (let ci = 0; ci < commits.length; ci++) {
    for (const p of commits[ci]!.paths) {
      const c = any.get(p);
      if (!c) continue;
      const had = owner.get(c.path);
      if (had !== undefined && had !== ci) return null;
      owner.set(c.path, ci);
    }
  }
  if (owner.size !== changes.length) return null;
  const used = [...new Set(owner.values())].sort((a, b) => a - b);
  if (used.length < 2 || used.length > MAX_PIECES) return null;
  const groups = new Map<number, Group>();
  for (const ci of used) groups.set(ci, { files: [], events: [], large: false, commit: { sha: commits[ci]!.sha, subject: commits[ci]!.subject } });
  for (const u of units) {
    const owners = new Set(u.files.map((f) => owner.get(f.path)));
    if (owners.size !== 1) return null;
    const g = groups.get([...owners][0]!)!;
    g.files.push(...u.files);
    g.events.push(...u.events);
  }
  for (const d of deps) {
    const a = owner.get(d.path);
    const b = owner.get(d.needs);
    if (a !== undefined && b !== undefined && a < b) return null;
  }
  const out = used.map((ci) => groups.get(ci)!);
  for (const g of out) {
    const lines = g.files.reduce((s, f) => s + lineOf(f), 0);
    if (lines > target * 2) return null;
    g.large = lines > target;
  }
  return out;
}

/** The stack for a branch: `small` when it isn't big, `whole` when it can't be split, else `stack` with its pieces. */
export function planStack(input: PlanInput): Plan {
  const target = input.target ?? TARGET_LINES;
  const seen = new Map<string, Change>();
  for (const c of input.changes) seen.set(c.path, c);
  const changes = [...seen.values()].sort(byPath);
  const additions = changes.reduce((s, c) => s + (isBulk(c.path) ? 0 : c.additions), 0);
  const deletions = changes.reduce((s, c) => s + (isBulk(c.path) ? 0 : c.deletions), 0);
  const lines = additions + deletions;
  const plan: Plan = { status: "small", why: null, files: changes.length, lines, additions, deletions, target, fromCommits: false, pieces: [] };
  if (!isBig(changes.length, lines)) return plan;

  const deps = (input.deps ?? []).filter((d) => d.path !== d.needs);
  const units = buildUnits(changes, deps, input.tests ?? []);
  const own = input.commits ? fromCommits(changes, input.commits, units, deps, target) : null;
  let groups = own;
  let used = target;
  if (!groups) {
    groups = pack(units, used);
    // A branch with a great many small units would make a stack nobody follows: the target grows instead.
    for (let k = 0; groups.length > MAX_PIECES && k < 8; k++) {
      used = Math.ceil(used * 1.5);
      groups = pack(units, used);
    }
  }
  const pieces = describe(groups, deps);
  if (pieces.length < 2) return { ...plan, status: "whole", why: lines <= target ? stackWhy.fits : stackWhy.tangled, target: used, pieces };
  return { ...plan, status: "stack", target: used, fromCommits: !!own, pieces };
}

/** A short id of a plan's pieces: a stored result is about these files in these pieces. */
export function planKey(plan: Pick<Plan, "pieces">): string {
  let h = 0x811c9dc5;
  const feed = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (const p of plan.pieces) {
    feed(`#${p.n}\n`);
    for (const f of p.files) feed(`${f.status}${f.path}\0${f.was ?? ""}\n`);
  }
  return h.toString(16).padStart(8, "0");
}

/** How much of the biggest piece's bar a piece fills, from 0 to 1. */
export function share(piece: Pick<Piece, "lines">, pieces: ReadonlyArray<Pick<Piece, "lines">>): number {
  const most = pieces.reduce((m, p) => Math.max(m, p.lines), 0);
  return most > 0 ? Math.max(0.04, piece.lines / most) : 0.04;
}

// ── Checking each piece ────────────────────────────────────────────────────────────────────────

export type Verdict = "builds" | "fails" | "slow" | "none";

/** Piece k doesn't build but piece k+1 does: the two belong together. */
export type Advice = { from: number; into: number };

export function mergeAdvice(results: ReadonlyArray<{ n: number; verdict: Verdict }>): Advice[] {
  const out: Advice[] = [];
  const by = new Map(results.map((r) => [r.n, r.verdict]));
  for (const r of results) if (r.verdict === "fails" && by.get(r.n + 1) === "builds") out.push({ from: r.n, into: r.n + 1 });
  return out;
}

export const ADVICE = "Piece {from} doesn't build on its own, but piece {into} does: merge piece {from} into piece {into}.";

/** The verdicts in words, in English. */
export const verdictWords: Readonly<Record<Verdict, string>> = {
  builds: "Builds",
  fails: "Doesn't build",
  slow: "Ran out of time",
  none: "No check command",
};

/** A line for "Checked by Faro": "Stack: 4 pieces, each builds". */
export function stackSummary(r: { results: ReadonlyArray<{ verdict: Verdict }> }): string | null {
  const n = r.results.length;
  if (!n) return null;
  const bad = r.results.filter((x) => x.verdict === "fails" || x.verdict === "slow").length;
  if (r.results.every((x) => x.verdict === "none")) return null;
  return bad === 0 ? `Stack: ${n} pieces, each builds` : `Stack: ${bad} of ${n} pieces don't build on their own`;
}

/** A path as shown in a chip or a row: long ones lose their front. */
export function shortPath(path: string, max = 48): string {
  const p = slash(path);
  return p.length > max ? `…${p.slice(p.length - (max - 1))}` : p;
}
