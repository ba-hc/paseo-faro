/**
 * Collision radar's logic without git or the daemon (1.13): reading what `git merge-tree` says,
 * choosing which branches to compare, who should merge first, and the note two agents get. Pure,
 * so the daemon, the screens and the tests share one answer. `server/radar.ts` asks git.
 *
 * 1.15: "Update from main" asks a branch's agent to bring main in, with the regions that clash
 * (`updateText`); `shared/conflicts.ts` reads those regions out of the merged files.
 */
import { regionText, type FileHunks } from "./conflicts";

// ── What git says: `git merge-tree --write-tree` ──────────────────────────────────────────────

/** How two branches clash: both edit, one deletes what the other edits, both add, a rename, or something else. */
export type ConflictKind = "content" | "modify-delete" | "add-add" | "rename" | "other";
export type Conflict = { path: string; kind: ConflictKind };
/** The answer for one pair: `clean`, or the files that clash. `error` when git could not say. */
export type Merge = { clean: boolean; tree: string | null; conflicts: Conflict[]; error: string | null };

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

/** The kind of a conflict from git's own label: "CONFLICT (contents)" in -z output, "CONFLICT (content): ..." in text. */
export function kindOf(label: string): ConflictKind {
  const inner = /CONFLICT \(([^)]*)\)/.exec(label)?.[1]?.toLowerCase().trim() ?? "";
  if (/^contents?$/.test(inner) || inner === "binary") return "content";
  if (inner.includes("modify/delete")) return "modify-delete";
  if (inner.includes("add/add")) return "add-add";
  if (inner.startsWith("rename") || inner.includes("directory rename")) return "rename";
  return "other";
}

type Note = { paths: string[]; type: string; text: string };

/**
 * git's own label for a conflict: the message's ("CONFLICT (add/add): ..."), which is more exact than
 * the -z type (add/add comes as "CONFLICT (contents)" there). Null for a note that is no conflict.
 */
function labelOf(note: Note): string | null {
  if (/^CONFLICT \(/.test(note.text)) return note.text;
  return /^CONFLICT \(/.test(note.type) ? note.type : null;
}

/** The path a conflict is about: a rename names the old path first, a file/directory clash names the directory last. */
function mainPath(note: Note, label: string): string | null {
  const { paths } = note;
  if (!paths.length) return null;
  return /file\/directory/i.test(label) ? paths[paths.length - 1]! : paths[0]!;
}

/** Text output: the OID, the conflicted names, a blank line, then one message per line. */
function textNotes(lines: string[], names: string[]): Note[] {
  const notes: Note[] = [];
  for (const line of lines) {
    const m = /^(CONFLICT \([^)]*\)): (.*)$/.exec(line);
    if (!m) continue;
    const label = m[1]!;
    const rest = m[2]!;
    const path =
      /^Merge conflict in (.+)$/.exec(rest)?.[1] ??
      /^(.+?) renamed to /.exec(rest)?.[1] ??
      /^(.+?) deleted in /.exec(rest)?.[1] ??
      /^directory in the way of (.+?) from /.exec(rest)?.[1] ??
      names.filter((n) => rest.includes(n)).sort((a, b) => b.length - a.length)[0] ??
      null;
    if (path) notes.push({ paths: [path], type: label, text: line });
  }
  return notes;
}

/** -z output: OID NUL, names NUL each, NUL, then per message: count NUL, paths NUL each, type NUL, text NUL. */
function zNotes(fields: string[], from: number): Note[] {
  const notes: Note[] = [];
  let i = from;
  while (i < fields.length) {
    const count = Number(fields[i]);
    if (!Number.isInteger(count) || count < 0 || fields[i] === "") break;
    const paths = fields.slice(i + 1, i + 1 + count);
    const type = fields[i + 1 + count] ?? "";
    const text = fields[i + 2 + count] ?? "";
    notes.push({ paths, type, text });
    i += count + 3;
  }
  return notes;
}

/**
 * Reads `git merge-tree --write-tree --name-only` (plain, or with -z, which Faro uses so a path with
 * a space or an accent needs no unquoting). Exit 0 is a clean merge, 1 is conflicts; any other exit,
 * or output that does not start with a tree id (git also uses 1 for a bad ref), is an error.
 */
export function parseMergeTree(raw: string, exit: number | null): Merge {
  const zed = raw.includes("\0");
  const fields = zed ? raw.split("\0") : raw.split(/\r?\n/);
  const tree = (fields[0] ?? "").trim();
  if (exit !== 0 && exit !== 1) return { clean: false, tree: null, conflicts: [], error: raw.trim().split(/\r?\n/)[0]?.slice(0, 200) || "git could not merge them" };
  if (!OID.test(tree)) return { clean: false, tree: null, conflicts: [], error: (raw.trim().split(/\r?\n/)[0] ?? "").slice(0, 200) || "git gave no answer" };
  if (exit === 0) return { clean: true, tree, conflicts: [], error: null };

  // The names git listed (every stage of every conflicted path), up to the blank separator.
  const blank = fields.indexOf("", 1);
  const names = fields.slice(1, blank < 0 ? fields.length : blank).filter(Boolean);
  const notes = zed ? zNotes(fields, blank < 0 ? fields.length : blank + 1) : textNotes(fields.slice(blank < 0 ? fields.length : blank + 1), names);

  const seen = new Set<string>();
  const conflicts: Conflict[] = [];
  for (const note of notes) {
    const label = labelOf(note);
    if (!label) continue;
    const path = mainPath(note, label);
    if (!path) continue;
    const kind = kindOf(label);
    const key = `${kind}\0${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    conflicts.push({ path, kind });
  }
  // A git that gave no messages still named the files: they clash in some way we can't tell.
  if (!conflicts.length) for (const name of names) conflicts.push({ path: name, kind: "content" });
  // A path that was named for one kind and again for a binary clash is one file.
  const unique = new Map<string, Conflict>();
  for (const c of conflicts) if (!unique.has(c.path)) unique.set(c.path, c);
  return { clean: false, tree, conflicts: [...unique.values()], error: null };
}

/** True when `git version 2.56.1.windows.1` (or just "2.38") is at least `major.minor`: merge-tree --write-tree needs 2.38. */
export function gitAtLeast(version: string, major = 2, minor = 38): boolean {
  const m = /(\d+)\.(\d+)/.exec(version);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a > major || (a === major && b >= minor);
}

/** Lines added and removed in `git diff --numstat` output. Binary files ("-") count 0. */
export function numstatLines(raw: string): number {
  let n = 0;
  for (const line of raw.split(/\r?\n/)) {
    const [add, del] = line.split("\t");
    n += (Number(add) || 0) + (Number(del) || 0);
  }
  return n;
}

// ── Choosing who to compare ───────────────────────────────────────────────────────────────────

/** Workspaces compared per repository: the most recently active ones. */
export const MAX_PER_REPO = 8;

/** The most recently active first, a stable order for ties; at most `max`. */
export function recentFirst<T extends { id: string; activityAt: number }>(list: readonly T[], max = MAX_PER_REPO): T[] {
  return [...list].sort((a, b) => b.activityAt - a.activityAt || a.id.localeCompare(b.id)).slice(0, max);
}

/** One key for two sides, whichever way round. */
export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

export type Part = { key: string; repo: string; sha: string | null };

/**
 * The pairs worth asking git about: two sides of the same repository, both with a readable state,
 * and not the same commit (the same state can't conflict with itself). Each pair once, in list order.
 */
export function pickPairs<T extends Part>(parts: readonly T[]): Array<[T, T]> {
  const out: Array<[T, T]> = [];
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i]!;
      const b = parts[j]!;
      if (a.repo !== b.repo || !a.sha || !b.sha || a.sha === b.sha) continue;
      out.push([a, b]);
    }
  }
  return out;
}

/**
 * Both sides changed something since they forked: a side whose tree is the merge base's has nothing
 * to add, so there is nothing to conflict (and merging it is a fast-forward).
 */
export function bothChanged(trees: { base: string; a: string; b: string }): boolean {
  return trees.a !== trees.base && trees.b !== trees.base;
}

// ── Who merges first ──────────────────────────────────────────────────────────────────────────

export type OrderSide = { main: boolean; running: boolean; lines: number };
export type Order = { first: "a" | "b"; why: "main" | "finished" | "smaller" | "tie" };

/**
 * Who merges first. The default branch is never asked to move, so it is first and the branch adapts;
 * otherwise a finished side goes before one still working (it will not change under you), then the one
 * with fewer changed lines (the smaller change is the easier one to resolve against). A tie goes to `a`.
 */
export function mergeOrder(a: OrderSide, b: OrderSide): Order {
  if (a.main) return { first: "a", why: "main" };
  if (b.main) return { first: "b", why: "main" };
  if (a.running !== b.running) return { first: a.running ? "b" : "a", why: "finished" };
  if (a.lines !== b.lines) return { first: a.lines < b.lines ? "a" : "b", why: "smaller" };
  return { first: "a", why: "tie" };
}

/** The kind that stands for a whole pair: the one kind they share, or "mixed". */
export function pairKind(conflicts: readonly Conflict[]): ConflictKind | "mixed" {
  const kinds = new Set(conflicts.map((c) => c.kind));
  if (kinds.size === 1) return [...kinds][0]!;
  return kinds.size === 0 ? "content" : "mixed";
}

/** Merge-tree lists a path once per kind; the files of a pair, each once, in git's order. */
export function pairFiles(conflicts: readonly Conflict[]): Conflict[] {
  const seen = new Set<string>();
  return conflicts.filter((c) => (seen.has(c.path) ? false : (seen.add(c.path), true)));
}

/** "both edit", "one deletes what the other edits": what the two did, for a card. English; the screen translates. */
export const KIND_WORDS: Readonly<Record<ConflictKind | "mixed", string>> = {
  content: "both edit",
  "modify-delete": "one deletes what the other edits",
  "add-add": "both add it",
  rename: "one renames what the other changes",
  other: "they clash in the folder layout",
  mixed: "they clash in several ways",
};

/** Whole minutes between an ISO time and now; 0 for a time in the future or one that does not parse. */
export function minutesSince(iso: string, now: number): number {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 60_000)) : 0;
}

/** "12 min", "3 h", "2 d": the age of a collision for "since 12 min". Null under a minute. */
export function ageWords(minutes: number): { n: number; unit: "min" | "h" | "d" } | null {
  if (minutes < 1) return null;
  if (minutes < 60) return { n: minutes, unit: "min" };
  if (minutes < 60 * 24) return { n: Math.floor(minutes / 60), unit: "h" };
  return { n: Math.floor(minutes / (60 * 24)), unit: "d" };
}

// ── The note two agents get ───────────────────────────────────────────────────────────────────

export const TELL_DIFF_LINES = 120;
const TELL_LINE_CHARS = 300;
const TELL_FILES = 8;

/** The first `max` lines of a diff, each line cut at 300 characters, and a note of how much is left out. */
export function trimDiff(diff: string, max = TELL_DIFF_LINES): string {
  const lines = diff.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  if (lines.length === 1 && lines[0] === "") return "";
  const cut = (l: string) => (l.length > TELL_LINE_CHARS ? `${l.slice(0, TELL_LINE_CHARS)}…` : l);
  const shown = lines.slice(0, max).map(cut);
  return lines.length > max ? [...shown, `… ${lines.length - max} more lines not shown.`].join("\n") : shown.join("\n");
}

export type TellSide = { title: string; branch: string | null; main: boolean };

/** What a file's clash says, for the list in the note. */
export const KIND_LINE: Readonly<Record<ConflictKind, string>> = {
  content: "both edit",
  "modify-delete": "one deletes it, the other edits it",
  "add-add": "both add it, differently",
  rename: "one renames it, the other changes it",
  other: "they clash in the folder layout",
};

const named = (s: TellSide): string => {
  if (s.main) return "main";
  const title = s.title.replace(/\s+/g, " ").trim().slice(0, 80);
  return s.branch ? (title ? `${s.branch} (“${title}”)` : s.branch) : title ? `“${title}”` : "the other branch";
};

/** How a note names a side: "feature/cache (“Add cache”)", or "main". Shared with the together note. */
export const sideName = named;

/**
 * A conflict path as one line of a note. A native git repository may hold a path with a newline or a
 * tab in it; left as it is, that path would add a line the note never meant to write.
 */
const oneLine = (path: string): string => path.replace(/[\r\n\t]+/g, " ").slice(0, 300);

/**
 * The message an agent gets when its branch will conflict with another. `other` is the side it is
 * about; `diff` is what that side changed in the clashing files, already trimmed and with secrets
 * masked. For `main` the branch is the one to move: main is never asked to. Plain text: it is the
 * agent's next message, and nothing in it asks for a push or a merge.
 */
export function tellText(input: { other: TellSide; files: readonly Conflict[]; diff: string; mergeFirst: "mine" | "other" | "main" | null }): string {
  const { other, files, diff } = input;
  const list = files.slice(0, TELL_FILES).map((f) => `- ${oneLine(f.path)} (${KIND_LINE[f.kind]})`);
  const more = files.length > TELL_FILES ? [`- … and ${files.length - TELL_FILES} more`] : [];
  const head = other.main
    ? "Faro's collision radar: main moved, and your branch will conflict with it when you merge."
    : `Faro's collision radar: your branch will conflict with ${named(other)} when the two are merged. Nothing is wrong yet: this is a heads-up.`;
  const order =
    input.mergeFirst === "other" ? `Faro suggests ${named(other)} merges first.` : input.mergeFirst === "mine" ? "Faro suggests your branch merges first." : "";
  const what = other.main ? "What main changed in those files" : `What ${named(other)} changed in those files`;
  const ask = other.main
    ? "Rebase onto main or adapt your change so it fits, then check it still works. Don't push because of this note."
    : "Keep your change compatible with it, or tell me who should change what. Don't merge, rebase or push because of this note.";
  return [
    head,
    "",
    "Files that clash:",
    ...list,
    ...more,
    ...(order ? ["", order] : []),
    ...(diff.trim() ? ["", `${what} (cut to ${TELL_DIFF_LINES} lines):`, "```diff", diff.replace(/```/g, "ʼʼʼ"), "```"] : []),
    "",
    ask,
  ].join("\n");
}

// ── "Update from main" (1.15) ─────────────────────────────────────────────────────────────────

/** The regions in an "Update from main" note: 120 lines at most, headings and markers included. */
export const UPDATE_LINES = 120;

/** One conflicting file as the update note sees it: `a` is the branch that is asked, `b` is main. */
export type UpdateItem = { path: string; kind: ConflictKind; hunks: FileHunks };

/** Why a file has no lines in the note, in the words an agent reads. `a` is its own branch. */
function noLines(h: FileHunks): string {
  switch (h.status) {
    case "binary":
      return "binary file, no lines to show.";
    case "deleted":
      return h.deletedBy === "a" ? "your branch deleted it and main changed it." : "main deleted it and your branch changed it.";
    case "secret":
      return "it looks like it holds secrets, so no lines are shown.";
    case "large":
      return "too big to show here.";
    case "unclear":
      return "its conflict markers are too tangled to show here.";
    default:
      return "the clash is in names or folders, not in lines.";
  }
}

/**
 * The message a branch's agent gets from "Update from main" (a tap, never on its own): its branch will
 * conflict with main, the regions where they clash as git's own merge leaves them (masked, cut to 120
 * lines), and what to do about it: bring main in the way the repo usually does, resolve keeping both
 * intents, run the project's check, and never push. `items` are oriented so `a` is the branch and `b`
 * is main; `total` is how many files clash, the ones not in `items` included.
 */
export function updateText(input: { items: readonly UpdateItem[]; total: number }): string {
  const { items, total } = input;
  const list = items.slice(0, TELL_FILES).map((f) => `- ${oneLine(f.path)} (${KIND_LINE[f.kind]})`);
  const more = total > list.length ? [`- … and ${total - list.length} more`] : [];
  const body: string[] = [];
  for (const f of items) {
    const h = f.hunks;
    if (h.status === "regions") {
      for (const r of h.regions) body.push(`${oneLine(f.path)}, lines ${r.start}-${r.end}`, ...regionText(r, { a: "your branch", b: "main" }));
      if (h.more) body.push(`${oneLine(f.path)}: … ${h.more} more ${h.more === 1 ? "region" : "regions"} not shown.`);
    } else body.push(`${oneLine(f.path)}: ${noLines(h)}`);
  }
  const text = trimDiff(body.join("\n"), UPDATE_LINES);
  return [
    "Faro's collision radar: main moved, and your branch will conflict with it when you merge. This is a request to deal with it now, while the conflict is small.",
    "",
    "Files that clash:",
    ...list,
    ...more,
    ...(text ? ["", `Where they clash, as git's own merge of your branch and main leaves them (cut to ${UPDATE_LINES} lines):`, "```text", text.replace(/```/g, "ʼʼʼ"), "```"] : []),
    "",
    "Please:",
    "- Bring main into your branch the way this repo usually does it (a merge or a rebase).",
    "- Resolve these regions keeping both intents: what your change does and what main's does.",
    "- Run the project's check on the result.",
    "Never push, whatever the check says.",
  ].join("\n");
}
