/**
 * Data at risk (Faro 1.17): the migrations and schema changes a branch adds that drop, truncate or
 * rewrite data. Faro already asks before an agent runs a destructive command; this reads what the
 * agent writes, which runs later in CI or at deploy, when nobody is looking. Read from the lines the
 * diff adds, with no model and no network, and held the way a leaked key is until you remove it or
 * keep it with a reason.
 *
 * What it reads: plain SQL (a `.sql` file, anywhere), the code of migrations (Django, Rails, Alembic,
 * Knex, TypeORM, Sequelize, Entity Framework, Laravel, and the SQL they pass to `execute`), Prisma and
 * Drizzle schemas, and reset commands added to scripts and CI files. The down half of a migration is
 * skipped: it only runs when someone rolls back. Pure parsing; the daemon feeds it (server/hardchecks.ts).
 *
 * Decisions that keep the noise down: code outside migration and seed folders is never read (a
 * `drop_table` in a test is a fixture); anything in a seed, fixture, dump or test file warns and never
 * holds; a table the same file created holds no data anyone has, so reshaping or dropping it is not a
 * finding; a reset aimed at localhost or a test database is routine and only warns.
 */
import { isTestFile, type FileDiff, type Kept } from "./hardchecks";
import { redactSecrets } from "./redact";
import { fnv } from "./safety";

// ── What a finding is ──────────────────────────────────────────────────────────────────────────

export type DataKind =
  | "drop-table"
  | "drop-database"
  | "drop-column"
  | "truncate"
  | "delete-all"
  | "update-all"
  | "type-change"
  | "not-null"
  | "rename"
  | "drop-index"
  | "drop-constraint"
  | "unique"
  | "reset";

export type DataFinding = {
  path: string;
  /** Where it is in the file as it is now. For something the diff removed (a Prisma model, a Drizzle column) it is the line it had before. */
  line: number;
  kind: DataKind;
  /** What it is aimed at, as written: `users.email`, `User`, `terraform destroy`. */
  target: string;
  /** The statement, redacted and cut to 160 characters. */
  text: string;
  /** `holds` stops Merge when ready until you remove it or keep it with a reason; `warn` is listed and never holds. */
  severity: "holds" | "warn";
  /** In plain words, in English: the screens build it again in the reader's language from `kind` and `target`. */
  why: string;
  key: string;
};

/** What a kept decision's key starts with, as secrets' and hidden characters' do (`secret:`, `hidden:`). */
export const KEY_DATA = "data:";
export const isDataKey = (key: string): boolean => key.startsWith(KEY_DATA);

/** The sentence for each kind, `{target}` filled in. The client translates these exact texts. */
export const DATA_WORDS: Readonly<Record<DataKind, string>> = {
  "drop-table": "Drops the table {target}: all its rows are gone once this runs",
  "drop-database": "Drops the database or schema {target}: everything in it is gone once this runs",
  "drop-column": "Drops the column {target}: its data is gone once this runs",
  truncate: "Empties the table {target}: every row is gone once this runs",
  "delete-all": "Deletes every row of {target}: nothing limits it",
  "update-all": "Rewrites every row of {target}: nothing limits it",
  "type-change": "Changes the type of {target}: values that do not fit are cut, or the change fails",
  "not-null": "Makes {target} required with no default or backfill: it fails if any row is empty",
  rename: "Renames {target}: code that uses the old name breaks while this deploys",
  "drop-index": "Drops the index {target}: queries may slow down, no rows are lost",
  "drop-constraint": "Drops the constraint {target}: the rule it kept is gone",
  unique: "Adds a unique rule on {target}: it fails if rows already hold duplicates",
  reset: "Runs {target}: it wipes what it runs against, data included",
};

/** What a reset adds, by where it sits: the second sentence of its words. */
export const RESET_WHERE = {
  holds: "It is in a CI or deploy file, so it runs without anyone choosing to.",
  warn: "It is in a script: it only runs when someone runs it.",
} as const;

export const dataWords = (kind: DataKind, target: string): string => DATA_WORDS[kind].replace("{target}", () => target);

// ── Text ───────────────────────────────────────────────────────────────────────────────────────

/** Line breaks, control and bidirectional characters out: what is shown is one plain line. */
const NOISE = /[\u0000-\u001f\u007f\u0085\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u2028\u2029]+/g;
const flat = (text: string): string => text.replace(NOISE, " ").replace(/\s+/g, " ").trim();
const norm = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A statement as shown: redacted first, so a cut can't leave half of a key unmasked, then cut. */
function shown(text: string, max = 160): string {
  const s = redactSecrets(flat(text));
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// ── Which files, and what for ──────────────────────────────────────────────────────────────────

const MAX_CHARS = 300_000;
const MAX_FINDINGS = 40;
const MAX_PER_FILE = 15;

const slashed = (path: string): string => path.replace(/\\/g, "/");
const MIGRATION_DIR = /(?:^|\/)(?:migrations?|migrate|alembic\/versions|flyway|liquibase|drizzle)\//i;
const FLYWAY_NAME = /(?:^|\/)(?:V\d[\w.]*|R)__[^/]*\.sql$/i;
const TEST_DIR = /(?:^|\/)(?:tests?|__tests__|specs?|e2e|cypress|playwright)\//i;
const SEED_DIR = /(?:^|\/)(?:seeds?|seeders?|fixtures?|testdata|test-data|mocks?|samples?|examples?|demo|dumps?|backups?|snapshots?|sandbox)\//i;
const SEED_NAME = /(?:^|\/)[\d._-]*(?:seeds?|seeders?|fixtures?|dumps?|backups?|snapshots?|samples?|demo)(?:[._-][^/]*)?\.[A-Za-z]+$/i;
/** The down half of a migration kept in its own file: `x.down.sql`, `down.sql`, a `down/` folder, Flyway's `U1__x.sql`. */
const DOWN_FILE = /(?:^|\/)(?:down|rollback|undo|revert)s?\/|(?:^|[/._-])(?:down|rollback|undo|revert)\.sql$|(?:^|\/)U\d[\w.]*__[^/]*\.sql$/i;
const VENDORED = /(?:^|\/)(?:node_modules|vendor|dist|build|\.venv|venv)\//i;

type Role = "migration" | "seed" | "test" | "other";

function roleOf(path: string): Role {
  // A migration folder under tests/ is a test's; a migration whose name ends in _test.rb is still a migration.
  if (MIGRATION_DIR.test(path) || FLYWAY_NAME.test(path)) return TEST_DIR.test(path) ? "test" : "migration";
  if (isTestFile(path)) return "test";
  if (SEED_DIR.test(path) || SEED_NAME.test(path)) return "seed";
  return "other";
}

type Family = "sql" | "prisma" | "py" | "rb" | "brace" | "php" | "script" | null;
type CodeFamily = "py" | "rb" | "brace" | "php";

const EXT_FAMILY: ReadonlyArray<[RegExp, Family]> = [
  [/\.sql$/i, "sql"],
  [/\.prisma$/i, "prisma"],
  [/\.py$/i, "py"],
  [/\.rb$/i, "rb"],
  [/\.php$/i, "php"],
  [/\.(?:[cm]?[jt]sx?|cs|go|java|kt|scala)$/i, "brace"],
];
const SCRIPT_FILE =
  /(?:^|\/)(?:package\.json|Makefile|makefile|GNUmakefile|[^/]+\.mk|[Jj]ustfile|Taskfile\.ya?ml|Rakefile|[^/]+\.rake|Procfile|Dockerfile[^/]*|[^/]*docker-compose[^/]*\.ya?ml|compose\.ya?ml|[^/]+\.(?:sh|bash|zsh|ps1|bat|cmd|ya?ml))$/i;
/** CI and deploy: what runs on its own. */
const CI_DEPLOY =
  /^\.github\/(?:workflows|actions)\/|^\.gitlab-ci\.ya?ml$|^\.circleci\/|(?:^|\/)azure-pipelines[^/]*\.ya?ml$|(?:^|\/)Jenkinsfile|bitbucket-pipelines\.ya?ml$|^\.buildkite\/|^\.travis\.ya?ml$|cloudbuild[^/]*\.ya?ml$|buildspec[^/]*\.ya?ml$|appspec\.ya?ml$|(?:^|\/)Procfile$|(?:^|\/)Dockerfile[^/]*$|(?:^|\/)(?:fly\.toml|render\.ya?ml|netlify\.toml|vercel\.json|app\.json)$|(?:^|\/)(?:deploy|deploys|deployment|deployments|release|releases|cd|k8s|kubernetes|helm|charts?|infra|infrastructure|ops|devops|\.platform|\.ebextensions)\/|(?:^|[/._-])(?:deploy|deployment|release|prod|production|entrypoint|postdeploy|predeploy|start)(?:[._-][^/]*)?\.(?:sh|bash|ya?ml|ps1)$/i;
/** The package.json scripts that run without a person choosing to. */
const AUTO_SCRIPT = /^(?:pre|post)?(?:deploy|release|start|build|install|publish|ci|vercel-build|heroku-postbuild|prepare)(?::[\w:-]+)?$/i;
const DRIZZLE_TABLE = /\b(?:pg|mysql|sqlite|singlestore)Table\s*\(/;

function familyOf(path: string): Family {
  for (const [re, fam] of EXT_FAMILY) if (re.test(path)) return fam;
  return SCRIPT_FILE.test(path) ? "script" : null;
}

const isCode = (fam: Family): fam is CodeFamily => fam === "py" || fam === "rb" || fam === "brace" || fam === "php";

/**
 * True when reading the whole file, not only the lines the diff added, would make the answer
 * better (a down function, a comment that began above the hunk, a WHERE on the next line): the
 * daemon reads those few files from the working tree and hands them to `findData`.
 */
export function wantsContents(f: Pick<FileDiff, "path" | "status">): boolean {
  if (f.status === "D" || f.status === "A") return false;
  const path = slashed(f.path);
  if (VENDORED.test(path)) return false;
  const fam = familyOf(path);
  if (fam === "sql" || fam === "prisma") return true;
  if (!isCode(fam)) return false;
  const role = roleOf(path);
  if (role === "migration" || role === "seed") return true;
  return fam === "brace" && /(?:^|\/)(?:schema|schemas|db|database|models?|drizzle)[^/]*\.[cm]?[jt]s$|\/(?:schema|db)\/[^/]+\.[cm]?[jt]s$/i.test(path);
}

// ── The lines of a file, whole or as the diff added them ───────────────────────────────────────

type Ln = { no: number; text: string; added: boolean };
type Doc = { lines: Ln[]; text: string; starts: number[]; down: Set<number> };

function makeDoc(lines: Ln[]): Doc {
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.text.length + 1;
  }
  return { lines, text: lines.map((l) => l.text).join("\n"), starts, down: new Set() };
}

/** The index of the line an offset of `doc.text` falls on. */
function lineIdx(doc: Doc, offset: number): number {
  let lo = 0;
  let hi = doc.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (doc.starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function markDown(doc: Doc, from: number, to: number): void {
  const a = lineIdx(doc, from);
  const b = lineIdx(doc, Math.max(from, to - 1));
  for (let i = a; i <= b; i++) doc.down.add(i);
}

/**
 * The text to read: the whole file when the daemon handed it over and it still says what the diff
 * added, else each run of added lines alone (a statement can span the lines of a run, not a gap).
 */
function docsOf(f: FileDiff, contents: string | undefined): Doc[] {
  const added = new Map(f.added.map((l) => [l.line, l.text] as const));
  if (contents !== undefined && contents.length <= MAX_CHARS) {
    const lines = contents.split(/\r?\n/);
    let same = true;
    for (const [no, text] of added) {
      if ((lines[no - 1] ?? "").trimEnd() !== text.trimEnd()) {
        same = false;
        break;
      }
    }
    if (same) return [makeDoc(lines.map((text, i) => ({ no: i + 1, text, added: added.has(i + 1) })))];
  }
  const runs: Ln[][] = [];
  let run: Ln[] = [];
  for (const l of f.added) {
    if (run.length && l.line !== run[run.length - 1]!.no + 1) {
      runs.push(run);
      run = [];
    }
    run.push({ no: l.line, text: l.text, added: true });
  }
  if (run.length) runs.push(run);
  return runs.map(makeDoc);
}

/** What a reader found, before it is placed on a line: offsets into `doc.text`, and the statement as it reads. */
type Hit = { at: number; kind: DataKind; target: string; stmt: string; warn?: boolean };
/** The same, placed: the line it is on (`line` is that line's number in the file). */
type Raw = { line: number; kind: DataKind; target: string; stmt: string; warn?: boolean };

// ── SQL ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The text with comments, and unless `keep` the contents of '...' strings, blanked to spaces (same
 * length, newlines kept), so a DROP in a comment or a string is not a DROP. A "quoted" or `quoted`
 * identifier is left alone. `keep` is for SQL found inside a string of another language.
 */
function blankSql(text: string, keep: boolean): string {
  const out = text.split("");
  const n = text.length;
  const blank = (a: number, b: number) => {
    for (let k = a; k < b; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    const d = text[i + 1];
    if (c === "-" && d === "-") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      blank(i, j);
      i = j;
    } else if (c === "/" && d === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (text[j] === "/" && text[j + 1] === "*") {
          depth++;
          j += 2;
        } else if (text[j] === "*" && text[j + 1] === "/") {
          depth--;
          j += 2;
        } else j++;
      }
      blank(i, Math.min(j, n));
      i = j;
    } else if (c === "'" && !keep) {
      let j = i + 1;
      while (j < n) {
        if (text[j] === "'") {
          if (text[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      blank(i + 1, Math.min(j, n));
      i = j + 1;
    } else if (c === '"' || c === "`") {
      const j = text.indexOf(c, i + 1);
      i = j < 0 ? i + 1 : j + 1;
    } else i++;
  }
  return out.join("");
}

/** The statement up to the parenthesis that closes the group it sits in, with every nested group blanked. */
function topLevel(text: string): string {
  let depth = 0;
  let out = "";
  for (const ch of text) {
    if (ch === "(") {
      depth++;
      out += " ";
    } else if (ch === ")") {
      if (depth === 0) break;
      depth--;
      out += " ";
    } else out += depth ? " " : ch;
  }
  return out;
}

const ID = '(?:"[^"\\n]+"|`[^`\\n]+`|\\[[^\\]\\n]+\\]|[A-Za-z_][\\w$]*)';
const QN = `${ID}(?:\\s*\\.\\s*${ID}){0,2}`;
const rx = (src: string, flags = "gi"): RegExp => new RegExp(src, flags);

const S = {
  create: rx(`\\bCREATE\\s+(?:(?:GLOBAL|LOCAL)\\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${QN})`),
  selectInto: rx(`^\\s*SELECT\\b[^;]*?\\bINTO\\s+(?:(?:TEMP|TEMPORARY)\\s+)?(?:TABLE\\s+)?(${QN})`, "i"),
  alterTable: rx(`\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${QN})`, "i"),
  dropTable: rx(`\\bDROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(${QN}(?:\\s*,\\s*${QN})*)`),
  dropDb: rx(`\\bDROP\\s+(?:SCHEMA|DATABASE)\\s+(?:IF\\s+EXISTS\\s+)?(${QN})`),
  truncate: rx(`(?<!(?:\\b(?:AFTER|BEFORE|OF|OR|GRANT|REVOKE)|[,(])\\s*)\\bTRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?(?!ON\\b|OR\\b)(${QN}(?:\\s*,\\s*${QN})*)`),
  deleteFrom: rx(`\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?(${QN})`),
  update: rx(`\\bUPDATE\\s+(?:(?:ONLY|LOW_PRIORITY|IGNORE)\\s+)*(${QN})(?:\\s+(?:AS\\s+)?(?!SET\\b)${ID})?\\s+SET\\b`),
  dropColumn: rx(`\\bDROP\\s+COLUMN\\s+(?:IF\\s+EXISTS\\s+)?(${ID})`),
  alterType: rx(`\\bALTER\\s+(?:COLUMN\\s+)?(${ID})\\s+(?:SET\\s+DATA\\s+)?TYPE\\b`),
  alterTsql: rx(`\\bALTER\\s+COLUMN\\s+(${ID})\\s+(?!SET\\b|DROP\\b|ADD\\b|TYPE\\b|RESTART\\b|RENAME\\b|RESET\\b)${ID}`),
  modify: rx(`\\bMODIFY\\s+(?:COLUMN\\s+)?(${ID})\\s+\\S`),
  change: rx(`\\bCHANGE\\s+(?:COLUMN\\s+)?(${ID})\\s+(${ID})\\s+\\S`),
  setNotNull: rx(`\\bALTER\\s+(?:COLUMN\\s+)?(${ID})\\s+SET\\s+NOT\\s+NULL\\b`),
  setDefault: rx(`\\bALTER\\s+(?:COLUMN\\s+)?(${ID})\\s+SET\\s+DEFAULT\\b`),
  addDefault: rx(`\\bADD\\s+(?:COLUMN\\s+)?(?:IF\\s+NOT\\s+EXISTS\\s+)?(?!CONSTRAINT\\b|PRIMARY\\b|FOREIGN\\b|UNIQUE\\b|CHECK\\b|INDEX\\b|KEY\\b)(${ID})\\s+[^,;]*?\\bDEFAULT\\b`),
  renameColumn: rx(`\\bRENAME\\s+(?:COLUMN\\s+)?(?!TO\\b|COLUMN\\b|CONSTRAINT\\b)(${ID})\\s+TO\\s+(${ID})`),
  renameTo: rx(`\\bRENAME\\s+TO\\s+(${QN})`),
  renameTable: rx(`^\\s*RENAME\\s+TABLE\\s+(${QN})\\s+TO\\s+(${QN})`, "i"),
  dropIndex: rx(`\\bDROP\\s+(?:INDEX|KEY)\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+EXISTS\\s+)?(${QN})`),
  dropConstraint: rx(`\\bDROP\\s+(?:CONSTRAINT|FOREIGN\\s+KEY|PRIMARY\\s+KEY|CHECK)\\b(?:\\s+IF\\s+EXISTS)?(?:\\s+(${ID}))?`),
  assigned: rx(`^\\s*(${ID})\\s*=`, "i"),
};

/** What the SQL read so far in one file has made, defaulted or filled: a table made here holds no data anyone has. */
type Ctx = { created: Set<string>; defaults: Set<string>; filled: Set<string> };
const newCtx = (seed: ReadonlySet<string> | readonly string[] = []): Ctx => ({ created: new Set(seed), defaults: new Set(), filled: new Set() });

const clean = (name: string): string => name.replace(/\s*\.\s*/g, ".").replace(/["`[\]]/g, "").replace(/^public\./i, "");
const ck = (name: string | undefined): string => clean(name ?? "").toLowerCase();

/** One statement: `s` with comments and strings blanked, `d` the same offsets with only the comments blanked, for showing. */
function statement(s: string, d: string, at: number, ctx: Ctx, out: Hit[]): void {
  const push = (idx: number, kind: DataKind, target: string, from = idx, warn?: boolean) => out.push({ at: at + idx, kind, target, stmt: d.slice(from), warn });
  const made = (name: string) => ctx.created.has(ck(name));
  for (const m of s.matchAll(S.create)) ctx.created.add(ck(m[1]));
  const into = S.selectInto.exec(s);
  if (into) ctx.created.add(ck(into[1]));

  // Every UPDATE teaches what is filled; one with no WHERE is also a finding.
  for (const m of s.matchAll(S.update)) {
    const table = clean(m[1]!);
    const rest = topLevel(s.slice(m.index!));
    const set = /\bSET\b([\s\S]*)/i.exec(rest);
    const upto = set ? /^([\s\S]*?)(?:\bWHERE\b|\bFROM\b|\bRETURNING\b|$)/i.exec(set[1]!)?.[1] ?? "" : "";
    for (const a of upto.split(",")) {
      const col = S.assigned.exec(a);
      if (col) ctx.filled.add(`${ck(table)}.${ck(col[1])}`);
    }
    if (!/\bWHERE\b/i.test(rest) && !made(table)) push(m.index!, "update-all", table);
  }

  const alter = S.alterTable.exec(s);
  const table = alter ? clean(alter[1]!) : "";
  const tc = (col: string) => (table ? `${table}.${clean(col)}` : clean(col));
  const newHere = !!table && made(table);
  const from = alter?.index ?? 0;
  if (table) {
    for (const m of s.matchAll(S.addDefault)) ctx.defaults.add(`${ck(table)}.${ck(m[1])}`);
    for (const m of s.matchAll(S.setDefault)) ctx.defaults.add(`${ck(table)}.${ck(m[1])}`);
  }

  for (const m of s.matchAll(S.dropTable)) {
    const live = m[1]!.split(",").map((n) => n.trim()).filter((n) => n && !made(n));
    if (live.length) push(m.index!, "drop-table", live.map(clean).join(", "));
  }
  for (const m of s.matchAll(S.dropDb)) push(m.index!, "drop-database", clean(m[1]!));
  if (!/^\s*(?:CREATE|GRANT|REVOKE|COMMENT)\b/i.test(s) || /\bBEGIN\b/i.test(s)) {
    for (const m of s.matchAll(S.truncate)) {
      const live = m[1]!.split(",").map((n) => n.trim()).filter((n) => n && !made(n));
      if (live.length) push(m.index!, "truncate", live.map(clean).join(", "));
    }
  }
  for (const m of s.matchAll(S.deleteFrom)) {
    if (/\bWHERE\b|\bCURRENT\s+OF\b/i.test(topLevel(s.slice(m.index!))) || made(m[1]!)) continue;
    push(m.index!, "delete-all", clean(m[1]!));
  }

  if (alter && !newHere) {
    for (const m of s.matchAll(S.dropColumn)) push(m.index!, "drop-column", tc(m[1]!), from);
    for (const m of s.matchAll(S.alterType)) push(m.index!, "type-change", tc(m[1]!), from);
    for (const m of s.matchAll(S.alterTsql)) push(m.index!, "type-change", tc(m[1]!), from);
    for (const m of s.matchAll(S.modify)) push(m.index!, "type-change", tc(m[1]!), from);
    for (const m of s.matchAll(S.change)) {
      const same = ck(m[1]) === ck(m[2]);
      push(m.index!, same ? "type-change" : "rename", same ? tc(m[1]!) : `${tc(m[1]!)} to ${clean(m[2]!)}`, from);
    }
    for (const m of s.matchAll(S.setNotNull)) {
      const id = `${ck(table)}.${ck(m[1])}`;
      if (!ctx.defaults.has(id) && !ctx.filled.has(id)) push(m.index!, "not-null", tc(m[1]!), from);
    }
    for (const m of s.matchAll(S.renameColumn)) push(m.index!, "rename", `${tc(m[1]!)} to ${clean(m[2]!)}`, from);
    for (const m of s.matchAll(S.renameTo)) push(m.index!, "rename", `${table} to ${clean(m[1]!)}`, from);
  }
  const rt = S.renameTable.exec(s);
  if (rt && !made(rt[1]!)) push(rt.index + (rt[0].length - rt[0].trimStart().length), "rename", `${clean(rt[1]!)} to ${clean(rt[2]!)}`);
  if (!newHere) {
    for (const m of s.matchAll(S.dropIndex)) push(m.index!, "drop-index", clean(m[1]!), alter ? from : m.index!, true);
    for (const m of s.matchAll(S.dropConstraint)) push(m.index!, "drop-constraint", m[1] ? clean(m[1]) : table ? `on ${table}` : "(unnamed)", alter ? from : m.index!, true);
  }
}

/** Every statement of already blanked SQL, in order, so a table made on one line is known to the next. */
function sqlHits(sql: string, display: string, base: number, ctx: Ctx): Hit[] {
  const out: Hit[] = [];
  let start = 0;
  for (let i = 0; i <= sql.length; i++) {
    if (i < sql.length && sql[i] !== ";") continue;
    const s = sql.slice(start, i);
    if (s.trim()) statement(s, display.slice(start, i), base + start, ctx, out);
    start = i + 1;
  }
  return out;
}

/** `-- +goose Down`, `-- migrate:down` and their kin: the lines of a .sql file that only run on a rollback. */
function sqlDownLines(doc: Doc): void {
  let down = false;
  doc.lines.forEach((l, i) => {
    const m = /^\s*--\s*(?:\+goose|\+migrate|migrate:|\+micrate)\s*(up|down)\b/i.exec(l.text);
    if (m) down = m[1]!.toLowerCase() === "down";
    if (down) doc.down.add(i);
  });
}

// ── Migration code: Django, Rails, Alembic, Knex, TypeORM, Sequelize, Entity Framework, Laravel ──

type Lex = { code: string; nc: string };

/**
 * Two copies of the source, the same length as it: `nc` with the comments blanked, and `code` with
 * the strings blanked too (their quotes stay). Calls are found in `code`, so a name in a string or a
 * comment is nothing; what they were given is read from `nc`.
 */
function lex(text: string, fam: CodeFamily): Lex {
  const n = text.length;
  const nc = text.split("");
  const code = text.split("");
  const blank = (arr: string[], a: number, b: number) => {
    for (let k = a; k < b; k++) if (arr[k] !== "\n" && arr[k] !== "\r") arr[k] = " ";
  };
  const hash = fam === "py" || fam === "rb" || fam === "php";
  const slashes = fam === "brace" || fam === "php";
  const pending: string[] = [];
  const HEREDOC = /^<<[~-]?(["'`]?)([A-Za-z_]\w*)\1/;
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    const d = text[i + 1];
    if ((hash && c === "#") || (slashes && c === "/" && d === "/")) {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      blank(nc, i, j);
      blank(code, i, j);
      i = j;
    } else if (slashes && c === "/" && d === "*") {
      let j = text.indexOf("*/", i + 2);
      j = j < 0 ? n : j + 2;
      blank(nc, i, j);
      blank(code, i, j);
      i = j;
    } else if (fam === "rb" && c === "=" && text.startsWith("=begin", i) && (i === 0 || text[i - 1] === "\n")) {
      let j = text.indexOf("\n=end", i);
      j = j < 0 ? n : j + 5;
      blank(nc, i, j);
      blank(code, i, j);
      i = j;
    } else if (fam === "rb" && c === "<" && d === "<" && !/[\w)\]]/.test(text[i - 1] ?? " ") && HEREDOC.test(text.slice(i, i + 60))) {
      const m = HEREDOC.exec(text.slice(i, i + 60))!;
      pending.push(m[2]!);
      i += m[0].length;
    } else if (c === "\n" && pending.length) {
      i++;
      // A heredoc's text begins on the next line and ends on the line that holds only its tag.
      for (const tag of pending.splice(0)) {
        const from = i;
        while (i < n) {
          let j = text.indexOf("\n", i);
          if (j < 0) j = n;
          const done = text.slice(i, j).trim() === tag;
          i = Math.min(j + 1, n);
          if (done) break;
        }
        blank(code, from, i);
      }
    } else if (c === '"' || c === "'" || (c === "`" && fam !== "py")) {
      const triple = fam !== "rb" && fam !== "php" && text.startsWith(c.repeat(3), i);
      const q = triple ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < n) {
        if (text[j] === "\\" && q.length === 1) j += 2;
        else if (text.startsWith(q, j)) break;
        else j++;
      }
      blank(code, i + q.length, Math.min(j, n));
      i = Math.min(j + q.length, n);
    } else i++;
  }
  return { code: code.join(""), nc: nc.join("") };
}

/** The index of the bracket that closes the one at `open`, in text where strings and comments are blank. */
function closer(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return Math.min(code.length, open + 6000);
}

/** The ranges of the arguments between `open` and `close`, split at the commas that are not inside another bracket. */
function splitArgs(code: string, open: number, close: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let from = open + 1;
  for (let i = open + 1; i < close; i++) {
    const ch = code[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      out.push([from, i]);
      from = i + 1;
    }
  }
  if (code.slice(from, close).trim()) out.push([from, close]);
  return out;
}

type Call = { kw: Record<string, string>; pos: string[]; raw: string };

const STR = /(["'`])((?:\\.|(?!\1)[^\\])*)\1|(?<![\w:]):([A-Za-z_]\w*)/gs;
const strings = (text: string): string[] => [...text.matchAll(STR)].map((m) => m[2] ?? m[3] ?? "");

/**
 * What a call was given: its named arguments, and the strings and symbols of the others, one entry
 * per argument (empty when it held none) so a position still means a position. A Ruby call written
 * without parentheses (`open` null) runs to the end of its line.
 */
function callArgs(lx: Lex, open: number | null, from: number): Call {
  const kw: Record<string, string> = {};
  const pos: string[] = [];
  let raw: string;
  let ranges: Array<[number, number]>;
  if (open !== null) {
    const close = closer(lx.code, open);
    raw = lx.nc.slice(open + 1, close);
    ranges = splitArgs(lx.code, open, close);
  } else {
    let e = lx.nc.indexOf("\n", from);
    if (e < 0) e = lx.nc.length;
    raw = lx.nc.slice(from, e);
    ranges = splitArgs(lx.code, from - 1, e + 1).map(([a, b]) => [a, Math.min(b, e)] as [number, number]);
  }
  for (const [a, b] of ranges) {
    const text = lx.nc.slice(a, b);
    const named = /^\s*([A-Za-z_]\w*)\s*[:=](?![:=>])\s*([\s\S]*)$/.exec(text);
    const value = strings(named ? named[2]! : text);
    if (named) {
      if (value.length) kw[named[1]!.toLowerCase()] = value.join(", ");
    } else pos.push(value.join(", "));
  }
  return { kw, pos, raw };
}

const first = (...v: Array<string | undefined>): string | undefined => v.find((x) => !!x);

type Pattern = { re: RegExp; kind: DataKind; warn?: boolean };

/** Calls that change the shape of a table, in any of the migration tools (their names differ by case and underscores only). */
const CODE: readonly Pattern[] = [
  { re: /\b(?:drop_?tables?|drop_?table_?if_?exists|drop_?if_?exists|drop_?join_?table|delete_?model)\b|\bSchema\s*::\s*drop\b/gi, kind: "drop-table" },
  { re: /\b(?:drop_?columns?|remove_?columns?|remove_?field|remove_?references?|remove_?belongs_?to)\b/gi, kind: "drop-column" },
  { re: /\b(?:change_?column|alter_?field|alter_?column)\b/gi, kind: "type-change" },
  { re: /\b(?:rename_?column|rename_?table|rename_?field|rename_?model)\b/gi, kind: "rename" },
  { re: /\bchange_?column_?null\b/gi, kind: "not-null" },
  { re: /\b(?:remove_?index|drop_?index)\b/gi, kind: "drop-index", warn: true },
  { re: /\b(?:remove_?(?:foreign_?key|check_?constraint|constraint)|drop_?(?:constraint|foreign|primary|unique|check|foreign_?key))\b/gi, kind: "drop-constraint", warn: true },
];
const SQL_CALL = /\b(?:execute(?:_?raw)?(?:_?unsafe)?|exec_?\w*|query(?:_?raw)?|raw|run_?sql|sql|statement|unprepared)\b/gi;
const RECEIVER_IS_GLOBAL = /^(?:queryRunner|queryInterface|op|migrationBuilder|migrations|schema|connection|conn|db|knex|self|this)$/i;
const ENCLOSING = /(?:alterTable|\.table|batch_alter_table|Schema\s*::\s*table|change_table|createTable|create_table)\s*\(?\s*(?::|["'`])?(\w+)/gi;
const NOT_A_CALL = /(?:\b(?:function|def|class)\s+)$/;

const CREATED = /\b(?:create_?table|create_?model)\s*(?:<[^>]*>)?\s*\(?\s*(?:name\s*[:=]\s*)?(?::|["'`])?(\w+)/gi;

/** The names a `create_table` made in this file, and where: dropping one of them later is not dropping data. */
function createdAt(nc: string): Map<string, number> {
  const made = new Map<string, number>();
  for (const m of nc.matchAll(CREATED)) {
    const k = m[1]!.toLowerCase();
    if (!made.has(k)) made.set(k, m.index!);
  }
  return made;
}

/** Where the end of a function's body is: past its parameters and its braces, or an expression body to its semicolon. */
function bodyEnd(code: string, from: number): number {
  let i = from;
  const ws = () => {
    while (i < code.length && /\s/.test(code[i]!)) i++;
  };
  ws();
  if (code.startsWith("async", i)) {
    i += 5;
    ws();
  }
  if (code.startsWith("function", i)) {
    i += 8;
    ws();
    if (code[i] === "*") i++;
    ws();
    while (/\w/.test(code[i] ?? "")) i++;
    ws();
  }
  if (code[i] === "(") {
    i = closer(code, i) + 1;
    ws();
  } else if (/\w/.test(code[i] ?? "")) {
    while (/\w/.test(code[i] ?? "")) i++;
    ws();
  }
  if (code[i] === ":") while (i < code.length && code[i] !== "{" && !(code[i] === "=" && code[i + 1] === ">")) i++;
  if (code[i] === "=" && code[i + 1] === ">") {
    i += 2;
    ws();
  }
  if (code[i] === "{") return closer(code, i) + 1;
  let depth = 0;
  for (; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) return i;
      depth--;
    } else if ((ch === ";" || ch === ",") && depth === 0) return i;
  }
  return code.length;
}

/** Where the down half of the migration is, as ranges of `code`: what only runs when someone rolls back. */
function downRanges(code: string, fam: CodeFamily): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (fam === "py" || fam === "rb") {
    const lines = code.split("\n");
    const starts: number[] = [];
    let at = 0;
    for (const l of lines) {
      starts.push(at);
      at += l.length + 1;
    }
    const open =
      fam === "py" ? /^(\s*)(?:async\s+)?def\s+(?:downgrade|down|rollback|reverse\w*|backwards?|revert\w*|undo\w*)\w*\s*\(/ : /^(\s*)(?:def\s+down\b|.*\bdir\.down\b)/;
    for (let i = 0; i < lines.length; i++) {
      const m = open.exec(lines[i]!);
      if (!m) continue;
      // `dir.down { ... }` on one line is that line; anything else runs to the next line that is no deeper than its opener.
      if (fam === "rb" && /\bdir\.down\b[^\n]*\{[^}\n]*\}\s*$/.test(lines[i]!)) {
        out.push([starts[i]!, starts[i]! + lines[i]!.length]);
        continue;
      }
      const indent = m[1]!.length;
      let j = i + 1;
      while (j < lines.length) {
        const t = lines[j]!;
        if (t.trim() && t.length - t.trimStart().length <= indent) break;
        j++;
      }
      const stop = fam === "rb" && j < lines.length && /^\s*end\b/.test(lines[j]!) ? j + 1 : j;
      out.push([starts[i]!, stop < lines.length ? starts[stop]! : code.length]);
      i = Math.max(i, stop - 1);
    }
    return out;
  }
  // Knex, Sequelize, TypeORM, Laravel, Entity Framework, goose: a function or method called down.
  for (const re of [/\bexports\s*\.\s*down\s*=/g, /\bfunction\s+down\b/g, /\b(?:const|let|var)\s+down\s*=/g, /(?<![.\w])down\s*[:=]/g]) {
    for (const m of code.matchAll(re)) out.push([m.index!, bodyEnd(code, m.index! + m[0].length)]);
  }
  for (const m of code.matchAll(/(?<![.\w])[Dd]own\s*(?=\()|\bfunc\s+(?:\([^)]*\)\s*)?\w*[Dd]own\w*\s*(?=\()/g)) {
    const open = code.indexOf("(", m.index!);
    let j = closer(code, open) + 1;
    while (j < code.length && /[\s\w:<>[\],.?|]/.test(code[j]!) && code[j] !== "{") j++;
    // A definition has a body in braces after its parameters; a call does not.
    if (code[j] === "{") out.push([m.index!, closer(code, j) + 1]);
  }
  return out;
}

/** Blanks the arguments Django keeps for the rollback (`reverse_sql=`, `reverse_code=`), in both copies. */
function blankReverse(lx: Lex): Lex {
  const code = lx.code.split("");
  const nc = lx.nc.split("");
  for (const m of lx.code.matchAll(/\b(?:reverse_sql|reverse_code)\s*=\s*/g)) {
    const a = m.index! + m[0].length;
    let depth = 0;
    let e = a;
    for (; e < lx.code.length; e++) {
      const ch = lx.code[e]!;
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") {
        if (depth === 0) break;
        depth--;
      } else if (ch === "," && depth === 0) break;
    }
    for (let k = a; k < e; k++) {
      if (code[k] !== "\n") code[k] = " ";
      if (nc[k] !== "\n") nc[k] = " ";
    }
  }
  return { code: code.join(""), nc: nc.join("") };
}

function codeHits(doc: Doc, fam: CodeFamily, ctx: Ctx): Hit[] {
  const lx0 = lex(doc.text, fam);
  const lx = fam === "py" ? blankReverse(lx0) : lx0;
  const hits: Hit[] = [];
  const made = createdAt(lx.nc);
  const madeHere = (name: string | undefined, at: number): boolean => !!name && (ctx.created.has(ck(name)) || (made.get(name.toLowerCase()) ?? Infinity) < at);
  const lineOf = (at: number): string => {
    const a = lx.nc.lastIndexOf("\n", at - 1) + 1;
    let b = lx.nc.indexOf("\n", at);
    if (b < 0) b = lx.nc.length;
    return lx.nc.slice(a, b);
  };
  for (const [a, b] of downRanges(lx.code, fam)) markDown(doc, a, b);

  /** The `alterTable('users', …)` a call sits in, for `table.dropColumn('email')`. */
  let openers: Array<[number, string]> | null = null;
  const enclosing = (at: number): string | undefined => {
    openers ??= [...lx.nc.matchAll(ENCLOSING)].map((m) => [m.index!, m[1]!] as [number, string]);
    let last: string | undefined;
    for (const [i, name] of openers) {
      if (i >= at) break;
      last = name;
    }
    return last;
  };
  /** The statement before `at` (to the last `;` or brace), for what a chained call is chained to. */
  const chain = (at: number): string => lx.code.slice(Math.max(lx.code.lastIndexOf(";", at), lx.code.lastIndexOf("{", at), lx.code.lastIndexOf("}", at)) + 1, at);
  const knexTable = (at: number): string | undefined => /\b(?:knex|trx|db)\s*\(\s*(["'`])(\w+)\1|\bDB\s*::\s*table\s*\(\s*(["'`])(\w+)\3/.exec(lx.nc.slice(at - chain(at).length, at))?.slice(1).filter(Boolean)[1];

  /** A name's call: its parentheses, or in Ruby the rest of the line. */
  const callOf = (end: number): Call | null => {
    let i = end;
    while (lx.code[i] === " " || lx.code[i] === "\t") i++;
    if (lx.code[i] === "<") {
      const j = lx.code.indexOf(">", i);
      if (j >= 0 && j - i < 40) i = j + 1;
    }
    if (lx.code[i] === "(") return callArgs(lx, i, i);
    if (fam === "rb" && i > end && /[:"'A-Za-z<]/.test(lx.code[i] ?? "")) return callArgs(lx, null, i);
    return null;
  };

  // SQL handed to execute-like calls. It goes first, so what it fills or defaults is known to the NOT NULL after it.
  const region = (a: number, b: number): void => {
    let end = b;
    // A Ruby heredoc's text follows the line that opens it.
    const open = /<<[~-]?(["'`]?)([A-Za-z_]\w*)\1/.exec(lx.nc.slice(a, Math.min(b + 1, a + 400)));
    if (open && fam === "rb") {
      let i = lx.nc.indexOf("\n", a + open.index) + 1;
      while (i > 0 && i < lx.nc.length) {
        let j = lx.nc.indexOf("\n", i);
        if (j < 0) j = lx.nc.length;
        const done = lx.nc.slice(i, j).trim() === open[2];
        i = Math.min(j + 1, lx.nc.length);
        end = i;
        if (done) break;
      }
    }
    // The host language's comments are already blank; SQL's own are blanked here, and its strings stay: the quotes are the host's.
    const sql = blankSql(lx.nc.slice(a, end), true);
    hits.push(...sqlHits(sql, sql, a, ctx));
  };
  // Django's RunSQL takes its first argument only: the others are the rollback and its bookkeeping.
  for (const m of lx.code.matchAll(/\bRunSQL\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const args = splitArgs(lx.code, open, closer(lx.code, open));
    const arg = args.find(([a, b]) => /^\s*sql\s*=/.test(lx.code.slice(a, b))) ?? args.find(([a, b]) => !/^\s*\w+\s*=/.test(lx.code.slice(a, b)));
    if (arg) region(arg[0], arg[1]);
  }
  for (const m of lx.code.matchAll(SQL_CALL)) {
    const at = m.index!;
    if (/run_?sql/i.test(m[0]) || NOT_A_CALL.test(lx.code.slice(Math.max(0, at - 12), at))) continue;
    let i = at + m[0].length;
    while (lx.code[i] === " " || lx.code[i] === "\t") i++;
    const c = lx.code[i];
    if (c === "(") region(i + 1, closer(lx.code, i));
    else if (c === "`" && fam === "brace") region(i, lx.code.indexOf("`", i + 1) + 1 || lx.code.length);
    else if (fam === "rb" && /["'<%]/.test(c ?? "")) {
      let e = lx.nc.indexOf("\n", i);
      if (e < 0) e = lx.nc.length;
      region(i, e);
    }
  }
  // A column added with a default is not left empty by the NOT NULL that follows.
  for (const m of lx.code.matchAll(/\badd_?column\b/gi)) {
    const call = callOf(m.index! + m[0].length);
    if (call && /\b(?:server_default|default|defaultValue)\b\s*[:=>]/.test(call.raw)) ctx.defaults.add(`${ck(call.pos[0])}.${ck(call.pos[1])}`);
  }

  for (const p of CODE) {
    for (const m of lx.code.matchAll(p.re)) {
      const at = m.index!;
      if (NOT_A_CALL.test(lx.code.slice(Math.max(0, at - 12), at))) continue;
      const call = callOf(at + m[0].length);
      if (!call) continue;
      const recv = /(\w+)\s*(?:\.|->|::)\s*$/.exec(lx.code.slice(Math.max(0, at - 40), at))?.[1] ?? "";
      const builder = !!recv && !RECEIVER_IS_GLOBAL.test(recv);
      const name = m[0].replace(/[\s:_]/g, "").toLowerCase();
      let kind = p.kind;
      let target: string;
      let table: string | undefined;
      let col: string | undefined;
      let renamed: string | undefined;
      if (kind === "drop-table" || (kind === "rename" && /table|model/.test(name))) {
        table = first(call.kw.table_name, call.kw.table, call.kw.name, call.kw.model_name, call.kw.old_name, call.pos[0]);
        renamed = first(call.kw.new_name, call.kw.new_table_name, call.pos[1]);
        target = kind === "rename" ? `${table ?? "a table"} to ${renamed ?? "a new name"}` : table ?? "a table";
      } else {
        const own = builder ? 0 : 1;
        table = builder ? enclosing(at) : first(call.kw.table_name, call.kw.table, call.kw.model_name, call.kw.tablename, call.pos[0]);
        col = first(call.kw.column_name, call.kw.column, call.kw.name, call.kw.old_name, call.kw.columnname);
        if (kind === "drop-column") col ??= call.pos.slice(own).filter(Boolean).join(", ");
        else col ??= call.pos[own];
        renamed = first(call.kw.new_column_name, call.kw.new_name, call.pos[own + 1]);
        const label = [table, col].filter(Boolean).join(".") || "a column";
        target = kind === "rename" ? `${label} to ${renamed ?? "a new name"}` : label;
        if (kind === "drop-constraint" || kind === "drop-index") target = first(call.kw.name, call.kw.index_name, call.kw.constraint_name, fam === "py" ? call.pos[0] : call.pos[own]) ?? target;
      }
      if (name === "altercolumn" && fam === "py") {
        // Alembic's alter_column carries the change as an argument: a type, a NOT NULL, a new name. Nothing else touches data.
        if (/\btype_\s*=/.test(call.raw)) kind = "type-change";
        else if (/\bnullable\s*=\s*False/.test(call.raw) && !/\bserver_default\s*=/.test(call.raw)) kind = "not-null";
        else if (/\bnew_column_name\s*=/.test(call.raw)) {
          kind = "rename";
          target = `${[table, col].filter(Boolean).join(".") || "a column"} to ${call.kw.new_column_name ?? "a new name"}`;
        } else continue;
      }
      if (name === "changecolumnnull") {
        // Rails: change_column_null :users, :email, false. A fourth argument is the value the empty rows get.
        const args = call.raw.split(",").map((a) => a.trim());
        if (!(args.length === 3 && /^false\b/.test(args[2]!))) continue;
        target = [call.pos[0], call.pos[1]].filter(Boolean).join(".") || "a column";
        table = call.pos[0];
        col = call.pos[1];
      }
      if (kind === "not-null" && (ctx.filled.has(`${ck(table)}.${ck(col)}`) || ctx.defaults.has(`${ck(table)}.${ck(col)}`))) continue;
      if (madeHere(table, at)) continue;
      hits.push({ at, kind, target, stmt: lineOf(at), warn: p.warn });
    }
  }

  // Calls that empty a table or delete rows with nothing to limit them.
  for (const m of lx.code.matchAll(/(?:\.|->|::)\s*truncate\s*\(\s*\)/gi)) {
    hits.push({ at: m.index!, kind: "truncate", target: knexTable(m.index!) ?? enclosing(m.index!) ?? "a table", stmt: lineOf(m.index!) });
  }
  for (const m of lx.code.matchAll(/(?<![\w])[A-Z]\w*(?:::\w+)*\s*\.\s*(?:delete_all|destroy_all)\b(?!\s*\()/g)) {
    hits.push({ at: m.index!, kind: "delete-all", target: m[0].split(/[\s.]/)[0]!, stmt: lineOf(m.index!) });
  }
  for (const m of lx.code.matchAll(/\b(\w+)\s*\.\s*objects\s*\.\s*all\s*\(\s*\)\s*\.\s*delete\s*\(\s*\)/g)) {
    hits.push({ at: m.index!, kind: "delete-all", target: m[1]!, stmt: lineOf(m.index!) });
  }
  for (const m of lx.code.matchAll(/\bbulk_?delete\s*\(/gi)) {
    const open = m.index! + m[0].length - 1;
    const args = splitArgs(lx.code, open, closer(lx.code, open)).map(([a, b]) => lx.code.slice(a, b).trim());
    // bulkDelete('users') and bulkDelete('users', null) take every row; a condition is a second argument with something in it.
    if (args.length <= 1 || /^(?:null|undefined|\{\s*\}|)$/.test(args[1]!)) hits.push({ at: m.index!, kind: "delete-all", target: callArgs(lx, open, open).pos[0] || "a table", stmt: lineOf(m.index!) });
  }
  for (const m of lx.code.matchAll(/\.\s*(?:del|delete)\s*\(\s*\)/g)) {
    const head = chain(m.index!);
    if (/\b(?:knex|trx|db)\s*[.(]/.test(head) && !/\.(?:where|andWhere|orWhere|whereIn|whereRaw|whereNot|whereNull|whereBetween|first)\w*\s*\(/.test(head)) {
      hits.push({ at: m.index!, kind: "delete-all", target: knexTable(m.index!) ?? "a table", stmt: lineOf(m.index!) });
    }
  }
  // `table.string('name', 10).alter()` (Knex) and `$table->string('name', 10)->change()` (Laravel) change a column's type in place.
  for (const m of lx.code.matchAll(/(?:\.\s*alter|->\s*change)\s*\(\s*\)/g)) {
    const line = lineOf(m.index!);
    const col = [...line.matchAll(/(?:\.|->)\s*\w+\s*\(\s*(["'`])(\w+)\1/g)].pop()?.[2];
    hits.push({ at: m.index!, kind: "type-change", target: [enclosing(m.index!), col].filter(Boolean).join(".") || "a column", stmt: line });
  }
  return hits;
}

// ── Prisma and Drizzle schemas ─────────────────────────────────────────────────────────────────

const MODEL = /^\s*model\s+(\w+)\s*\{/;
const BLOCK_OTHER = /^\s*(?:enum|type|view|datasource|generator)\s+\w+\s*\{/;
const FIELD = /^\s*(\w+)\s+([A-Za-z_]\w*(?:\([^)]*\))?)(\[\])?(\?)?(\s.*)?$/;
const SCALARS = new Set(["String", "Int", "BigInt", "Float", "Decimal", "Boolean", "DateTime", "Json", "Bytes"]);

/** A field that is a column: a scalar, or one that says so with an attribute. A relation to another model is not. */
const isColumn = (type: string, rest: string): boolean => SCALARS.has(type) || /^Unsupported\(/.test(type) || /@(?:default|id|unique|map|db\.|updatedAt)\b/.test(rest);
const atMap = (rest: string): string | null => /@map\(\s*"([^"]+)"/.exec(rest)?.[1] ?? null;

function field(text: string) {
  if (/^\s*(?:@@|\/\/)/.test(text) || MODEL.test(text) || BLOCK_OTHER.test(text)) return null;
  const m = FIELD.exec(text);
  return m ? { name: m[1]!, type: m[2]!, list: !!m[3], opt: !!m[4], rest: m[5] ?? "" } : null;
}

/**
 * Prisma: a model or field removed, a field's type or optionality changed, a column renamed with
 * @map, and a unique rule added where rows already exist. A changed field is read from the block of
 * changed lines it is in, so a `name` removed here is not paired with a `name` added to another model.
 */
function prismaRaw(f: FileDiff, docs: Doc[]): Raw[] {
  const out: Raw[] = [];
  const addedNorm = new Set(f.added.map((l) => norm(l.text)));
  const addedModels = new Set<string>();
  for (const l of f.added) {
    const mm = MODEL.exec(l.text);
    if (mm) addedModels.add(mm[1]!);
  }
  for (const block of f.blocks) {
    const now = new Map<string, { line: number; text: string; f: NonNullable<ReturnType<typeof field>> }>();
    for (const l of block.added) {
      const fl = field(l.text);
      if (fl) now.set(fl.name, { line: l.line, text: l.text, f: fl });
    }
    let inBlock: "model" | "other" | null = null;
    for (const l of block.removed) {
      const mm = MODEL.exec(l.text);
      if (mm) {
        inBlock = "model";
        if (!addedModels.has(mm[1]!)) out.push({ line: l.line, kind: "drop-table", target: mm[1]!, stmt: l.text });
        continue;
      }
      if (BLOCK_OTHER.test(l.text)) {
        inBlock = "other";
        continue;
      }
      // Everything in a removed model goes with it, and an enum's members are not columns.
      if (inBlock) {
        if (/^\s*\}/.test(l.text)) inBlock = null;
        continue;
      }
      const old = field(l.text);
      if (!old || addedNorm.has(norm(l.text))) continue;
      const to = now.get(old.name);
      if (!to) {
        if (isColumn(old.type, old.rest)) out.push({ line: l.line, kind: "drop-column", target: old.name, stmt: l.text });
        continue;
      }
      const was = `${old.type}${old.list ? "[]" : ""}`;
      const is = `${to.f.type}${to.f.list ? "[]" : ""}`;
      const column = isColumn(old.type, old.rest) || isColumn(to.f.type, to.f.rest);
      if (was !== is && column) out.push({ line: to.line, kind: "type-change", target: `${old.name} (${was} to ${is})`, stmt: to.text });
      else if (old.opt && !to.f.opt && !/@default\b/.test(to.f.rest) && column) out.push({ line: to.line, kind: "not-null", target: old.name, stmt: to.text });
      else if (atMap(old.rest) !== atMap(to.f.rest) && (atMap(old.rest) || atMap(to.f.rest))) {
        out.push({ line: to.line, kind: "rename", target: `${old.name} (${atMap(old.rest) ?? old.name} to ${atMap(to.f.rest) ?? old.name})`, stmt: to.text });
      } else if (/@unique\b/.test(to.f.rest) && !/@unique\b/.test(old.rest)) out.push({ line: to.line, kind: "unique", target: old.name, stmt: to.text, warn: true });
    }
  }
  // A unique rule across several fields, added inside a model that was already there.
  for (const doc of docs) {
    doc.lines.forEach((l, i) => {
      if (!l.added || !/^\s*@@unique\s*\(/.test(l.text)) return;
      for (let j = i - 1; j >= 0; j--) {
        const t = doc.lines[j]!.text;
        if (/^\s*\}/.test(t)) break;
        const mm = MODEL.exec(t);
        if (!mm) continue;
        if (!doc.lines[j]!.added) out.push({ line: l.no, kind: "unique", target: `${mm[1]} (${/\[([^\]]*)\]/.exec(l.text)?.[1]?.trim() ?? "several fields"})`, stmt: l.text, warn: true });
        break;
      }
    });
  }
  return out;
}

const DRIZZLE_TYPES = new Set([
  "text", "varchar", "char", "integer", "int", "bigint", "smallint", "serial", "bigserial", "smallserial", "boolean", "timestamp", "date", "time", "real", "numeric", "decimal",
  "doublePrecision", "double", "float", "json", "jsonb", "uuid", "blob", "tinyint", "mediumint", "bytea", "interval", "vector", "point", "inet", "cidr", "macaddr", "varbinary", "binary",
]);
const DRIZZLE_TABLE_LINE = /^\s*(?:export\s+)?const\s+\w+\s*=\s*(?:pg|mysql|sqlite|singlestore)Table\s*\(\s*(["'`])([^"'`]+)\1/;
const DRIZZLE_COLUMN = /^\s*(\w+)\s*:\s*(\w+)\s*\(/;

/** A column or a table dropped from a Drizzle schema. The migration Drizzle writes for it is read as SQL; this is the earlier warning. */
function drizzleRaw(f: FileDiff, contents: string | undefined): Raw[] {
  const seen = DRIZZLE_TABLE.test(contents ?? "") || f.added.some((l) => DRIZZLE_TABLE.test(l.text)) || f.removed.some((l) => DRIZZLE_TABLE.test(l.text));
  if (!seen) return [];
  const out: Raw[] = [];
  const addedNorm = new Set(f.added.map((l) => norm(l.text)));
  const addedTables = new Set(f.added.map((l) => DRIZZLE_TABLE_LINE.exec(l.text)?.[2]).filter(Boolean));
  for (const block of f.blocks) {
    const addedCols = new Set(block.added.map((l) => DRIZZLE_COLUMN.exec(l.text)?.[1]).filter(Boolean));
    let inTable = false;
    for (const l of block.removed) {
      const tab = DRIZZLE_TABLE_LINE.exec(l.text);
      if (tab) {
        inTable = true;
        if (!addedTables.has(tab[2])) out.push({ line: l.line, kind: "drop-table", target: tab[2]!, stmt: l.text, warn: true });
        continue;
      }
      if (inTable || addedNorm.has(norm(l.text))) continue;
      const col = DRIZZLE_COLUMN.exec(l.text);
      if (col && DRIZZLE_TYPES.has(col[2]!) && !addedCols.has(col[1])) out.push({ line: l.line, kind: "drop-column", target: col[1]!, stmt: l.text, warn: true });
    }
  }
  return out;
}

// ── Reset commands in scripts ──────────────────────────────────────────────────────────────────

/** A target that is a throwaway: localhost, a test environment, a `_test` database. A reset there is routine. */
const LOCAL_TARGET = /\blocalhost\b|127\.0\.0\.1|\[::1\]|--local\b|\b(?:RAILS_ENV|NODE_ENV|APP_ENV|RACK_ENV|STAGE|ENV)=(?:test|testing|development|dev|local)\b|\b\w+_test\b|\btest_\w+\b/i;

type Reset = { re: RegExp; db: boolean; only?: (line: string) => boolean };
const RESETS: readonly Reset[] = [
  { re: /\bprisma\s+migrate\s+reset\b/i, db: true },
  { re: /\bprisma\s+db\s+push\b[^|;&\n]*?--(?:accept-data-loss|force-reset)\b/i, db: true },
  { re: /\b(?:rails|rake)\b[^|;&\n]*?\bdb:(?:drop(?::all)?|reset|migrate:reset|purge(?::all)?)\b/i, db: true },
  { re: /\bdropdb\b/i, db: true },
  { re: /\bmysqladmin\b[^|;&\n]*?\bdrop\b/i, db: true },
  { re: /\bDROP\s+DATABASE\b/i, db: true },
  { re: /\bflyway\b[^|;&\n]*?\bclean\b/i, db: true },
  { re: /\bliquibase\b[^|;&\n]*?\bdrop-?all\b/i, db: true },
  // `supabase db reset` alone resets the local copy. Aimed at a linked project or another database it is the real one.
  { re: /\bsupabase\s+db\s+reset\b[^|;&\n]*?--(?:linked|db-url)\b/i, db: false, only: (l) => /--linked\b/i.test(l) || !/--db-url[=\s]+\S*(?:localhost|127\.0\.0\.1|\[::1\])/i.test(l) },
  { re: /\b(?:terraform|tofu)\s+destroy\b|\b(?:terraform|tofu)\s+apply\b[^|;&\n]*?-destroy\b|\b(?:pulumi|cdk)\s+destroy\b/i, db: false },
  { re: /\bkubectl\s+delete\s+(?:namespaces?|ns|pvc|persistentvolumeclaims?|pvs?|persistentvolumes?)\b/i, db: false },
  { re: /\bartisan\s+(?:migrate:(?:fresh|reset)|db:wipe)\b/i, db: true },
  { re: /\bmix\s+ecto\.(?:reset|drop)\b/i, db: true },
  { re: /\bmanage\.py\s+(?:flush|reset_db|sqlflush)\b/i, db: true },
  { re: /\bsequelize(?:-cli)?\s+db:(?:drop|migrate:undo:all)\b/i, db: true },
  { re: /\btypeorm\b[^|;&\n]*?\bschema:drop\b/i, db: true },
  { re: /\b(?:diesel|sqlx)\s+database\s+(?:reset|drop)\b/i, db: true },
  { re: /\bgoose\b[^|;&\n]*?\breset\b/i, db: true },
  { re: /\bdbmate\s+(?:-\S+\s+)*drop\b/i, db: true },
  { re: /\balembic\s+downgrade\s+base\b/i, db: true },
  { re: /\bredis-cli\b[^|;&\n]*?\b(?:flushall|flushdb)\b/i, db: true },
  { re: /\bdb\.dropDatabase\s*\(/, db: true },
];

function resetRaw(f: FileDiff, path: string, role: Role): Raw[] {
  const out: Raw[] = [];
  const pkg = /(?:^|\/)package\.json$/i.test(path);
  const deploy = CI_DEPLOY.test(path) && role !== "test";
  const before = new Set(f.removed.map((l) => norm(l.text)));
  for (const l of f.added) {
    const t = l.text.trim();
    if (!t || before.has(norm(l.text))) continue;
    let command = t;
    let auto = deploy;
    if (pkg) {
      const m = /^"([^"]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(t);
      if (!m) continue;
      command = m[2]!.replace(/\\"/g, '"');
      auto = role !== "test" && AUTO_SCRIPT.test(m[1]!);
    } else if (/^(?:#|\/\/|REM\b|::)/i.test(t)) continue;
    // A line that only prints the command is not running it.
    if (/^(?:echo|printf|Write-(?:Host|Output))\b/i.test(command) && !/[|]|&&|;/.test(command)) continue;
    for (const r of RESETS) {
      const m = r.re.exec(command);
      if (!m || (r.only && !r.only(command))) continue;
      out.push({ line: l.line, kind: "reset", target: flat(m[0]).slice(0, 80), stmt: t, warn: !auto || (r.db && LOCAL_TARGET.test(command)) });
      break;
    }
  }
  return out;
}

// ── The read ───────────────────────────────────────────────────────────────────────────────────

/**
 * The tables a new migration file makes. A table made earlier in the same branch was never in a
 * database anyone uses, so a later migration of the branch that reshapes or drops it loses nothing.
 */
function tablesMadeBy(f: FileDiff, fam: Family): string[] {
  const text = f.added.map((l) => l.text).join("\n");
  if (text.length > MAX_CHARS) return [];
  if (fam === "sql") return [...blankSql(text, false).matchAll(S.create)].map((m) => ck(m[1]));
  if (!isCode(fam)) return [];
  const nc = lex(text, fam).nc;
  return [...createdAt(nc).keys(), ...[...blankSql(nc, true).matchAll(S.create)].map((m) => ck(m[1]))];
}

function finding(path: string, raw: Raw, severity: "holds" | "warn"): DataFinding {
  const target = shown(raw.target, 80);
  const why = `${dataWords(raw.kind, target)}${raw.kind === "reset" ? `. ${RESET_WHERE[severity]}` : ""}`;
  return { path, line: raw.line, kind: raw.kind, target, text: shown(raw.stmt), severity, why, key: `${KEY_DATA}${path}\u0000${raw.kind}\u0000${fnv(norm(`${raw.target}\u0000${raw.stmt}`))}` };
}

/**
 * What the lines the diff adds put at risk. `contents` is the files as they are on disk, for the
 * few that are worth reading whole (see `wantsContents`); without one a file is read as the runs of
 * lines the diff added. Never throws, and never returns more than a few dozen findings.
 */
export function findData(files: readonly FileDiff[], opts: { contents?: ReadonlyMap<string, string>; max?: number } = {}): DataFinding[] {
  const max = opts.max ?? MAX_FINDINGS;
  const out: DataFinding[] = [];
  const seen = new Set<string>();
  const madeIn = new Map<string, string[]>();
  for (const f of files) {
    const path = slashed(f.path);
    if (f.status !== "A" || VENDORED.test(path) || roleOf(path) !== "migration") continue;
    try {
      for (const name of tablesMadeBy(f, familyOf(path))) madeIn.set(name, [...(madeIn.get(name) ?? []), path]);
    } catch {
      // A file that can't be read for its tables just makes none.
    }
  }
  for (const f of files) {
    if (out.length >= max) break;
    if (f.status === "D") continue;
    const path = slashed(f.path);
    if (VENDORED.test(path)) continue;
    const fam = familyOf(path);
    if (!fam) continue;
    const role = roleOf(path);
    // Where a file is decides what its findings may do: a seed or a test never holds the merge.
    const base: "holds" | "warn" = role === "migration" || role === "other" ? "holds" : "warn";
    const contents = opts.contents?.get(f.path);
    const raws: Raw[] = [];
    try {
      if (fam === "script") raws.push(...resetRaw(f, path, role));
      else if (fam === "prisma") raws.push(...prismaRaw(f, docsOf(f, contents)));
      else {
        if (fam === "brace") raws.push(...drizzleRaw(f, contents));
        if (fam === "sql" ? !DOWN_FILE.test(path) : isCode(fam) && (role === "migration" || role === "seed") && !DOWN_FILE.test(path)) {
          const before = new Set(f.removed.map((l) => norm(l.text)));
          for (const doc of docsOf(f, contents)) {
            // What an earlier new migration of this branch made is as good as made in this file.
            const ctx = newCtx([...madeIn].filter(([, paths]) => paths.some((p) => p < path)).map(([name]) => name));
            let hits: Hit[];
            if (fam === "sql") {
              sqlDownLines(doc);
              hits = sqlHits(blankSql(doc.text, false), blankSql(doc.text, true), 0, ctx);
            } else hits = codeHits(doc, fam as CodeFamily, ctx);
            for (const h of hits) {
              const i = lineIdx(doc, h.at);
              const ln = doc.lines[i]!;
              if (!ln.added || doc.down.has(i) || before.has(norm(ln.text))) continue;
              raws.push({ line: ln.no, kind: h.kind, target: h.target, stmt: h.stmt, warn: h.warn });
            }
          }
        }
      }
    } catch {
      // A file this reader can't make sense of is no finding: it must never stop a review.
      continue;
    }
    let n = 0;
    for (const raw of raws.sort((a, b) => a.line - b.line)) {
      const fnd = finding(path, raw, raw.warn || (raw.kind !== "reset" && base === "warn") ? "warn" : "holds");
      // The same statement twice in a file is one decision.
      if (seen.has(fnd.key)) continue;
      seen.add(fnd.key);
      out.push(fnd);
      if (++n >= MAX_PER_FILE || out.length >= max) break;
    }
  }
  return out;
}

// ── Checked by Faro ────────────────────────────────────────────────────────────────────────────

export type DataEntry = Pick<DataFinding, "path" | "line" | "kind" | "target" | "severity"> & { kept: Kept | null };

const VERB: Readonly<Record<DataKind, string>> = {
  "drop-table": "drops",
  "drop-database": "drops",
  "drop-column": "drops",
  truncate: "empties",
  "delete-all": "deletes every row of",
  "update-all": "rewrites every row of",
  "type-change": "changes the type of",
  "not-null": "makes required",
  rename: "renames",
  "drop-index": "drops the index",
  "drop-constraint": "drops the constraint",
  unique: "adds a unique rule on",
  reset: "runs",
};

/** What a finding does, in a few words, for a sentence that already has its own subject: "drops users.legacy_id". */
export const dataAction = (f: Pick<DataFinding, "kind" | "target">): string => `${VERB[f.kind]} ${f.target}`;

/** One line of the block, with nothing in it that is a tag or a line break. */
const safe = (text: string, max: number): string => flat(text).slice(0, max).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The "Data at risk" line of Checked by Faro: what a reviewer would want to know before approving.
 * `null` when the read has no data findings at all (an older daemon), so nothing is claimed;
 * "Data at risk: none" when it looked and found none.
 */
export function dataLine(findings: readonly DataEntry[] | null | undefined): string | null {
  if (!findings) return null;
  if (!findings.length) return "Data at risk: none";
  const what = (f: DataEntry): string => dataAction({ kind: f.kind, target: safe(f.target, 60) });
  const list = (items: string[]): string => `${items.slice(0, 2).join("; ")}${items.length > 2 ? ` and ${items.length - 2} more` : ""}`;
  const kept = findings.filter((f) => f.kept);
  const open = findings.filter((f) => !f.kept && f.severity === "holds");
  const warn = findings.filter((f) => !f.kept && f.severity === "warn");
  const parts: string[] = [];
  if (kept.length) parts.push(`${kept.length} kept with a reason (${list(kept.map((f) => `${what(f)}: '${safe(f.kept!.reason, 120).replace(/'/g, '"')}'`))})`);
  if (open.length) parts.push(`${open.length} nobody decided about (${list(open.map((f) => `${what(f)} at ${safe(`${f.path}:${f.line}`, 80)}`))})`);
  if (warn.length) parts.push(`${warn.length} to look at (${list(warn.map((f) => `${what(f)} at ${safe(`${f.path}:${f.line}`, 80)}`))})`);
  return redactSecrets(`Data at risk: ${parts.join("; ")}`);
}
