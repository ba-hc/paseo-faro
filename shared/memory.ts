/**
 * Project memory (Faro 1.13 M): what earlier threads in a project asked, found and decided, so a
 * new agent can look it up instead of re-deriving it. Pure: the daemon stores the records
 * (server/memory.ts) and this file does everything else, with no model and no network. Search is
 * BM25 over the words of each record; the same words, in the same project, find the same thing.
 *
 * A record is one finished turn, a note an agent or you left, a decision (a council's, an ADR) or a
 * standing correction you made ("never push to main"). The corrections are mined from your own
 * messages and, said in two threads of one project, become a suggestion for CREW.md.
 */
import { redactSecrets, isSecretPath } from "./redact";
import { normPath } from "./path";
import { relPath } from "./hardchecks";
import { STALE_TAG, cleanHashes, combinedHash } from "./memguard";
import { stripAccents } from "./util";

// ── The record ────────────────────────────────────────────────────────────────────────────────

export const MEMORY_KINDS = ["turn", "note", "decision", "rule"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export type MemoryRecord = {
  v: 1;
  id: string;
  kind: MemoryKind;
  /** The repository's identity shared by all its worktrees (normalised), or the folder itself outside git. */
  project: string;
  /** The folder the thread worked in. */
  cwd: string;
  /** The same project's folder as written (not lower-cased), for labels and for CREW.md. */
  root?: string;
  agentId: string;
  title: string;
  ask: string;
  said: string;
  next: string;
  files: string[];
  at: string;
  /** MemGuard (1.24): each named file's content hash when the note was written. Older records have none. */
  hashes?: Record<string, string>;
  /** One fingerprint over `hashes`. */
  hash?: string;
  /** When `hashes` were taken (epoch ms). */
  verifiedAt?: number;
};

/** The room each text gets. Longer text is cut at a word with an ellipsis. */
export const CAPS = { title: 120, ask: 400, said: 600, next: 160, files: 12, file: 200, note: 500, rule: 200 } as const;
export const MAX_RECORDS = 5000;
export const MAX_BYTES = 4 * 1024 * 1024;

const isKind = (v: unknown): v is MemoryKind => typeof v === "string" && (MEMORY_KINDS as readonly string[]).includes(v);

/** One line, secrets masked, at most `max` characters (cut at a word). */
export function clipText(text: unknown, max: number): string {
  if (typeof text !== "string") return "";
  // A record is cleaned again every time it is read back, so this must be idempotent. One pass is
  // not: a "…" after a secret-named value ("TOKEN: [redacted]…") is eaten by the next redaction, and
  // a cut can leave exactly the 40 characters an AWS secret is. A few more passes settle it.
  let out = clipOnce(text, max);
  for (let i = 0; i < 4; i++) {
    const again = clipOnce(out, max);
    if (again === out) break;
    out = again;
  }
  return out;
}

function clipOnce(text: string, max: number): string {
  const flat = redactSecrets(text).replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, Math.max(1, max - 1));
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.—-]+$/, "")}…`;
}

/** A short, stable id from some strings (a 53-bit hash in base 36): the same turn always gets the same one. */
export function hashId(...parts: readonly string[]): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const text = parts.join("\u0001");
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function cleanFiles(files: unknown): string[] {
  if (!Array.isArray(files)) return [];
  const out: string[] = [];
  for (const f of files) {
    if (typeof f !== "string") continue;
    // One line each: a path with a newline would otherwise add a line to what an agent reads back.
    const path = f.trim().replace(/\\/g, "/").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, CAPS.file).trim();
    // A key or an env file's name says little, but there is no reason to keep it here.
    if (!path || isSecretPath(path) || isSecretPath(path.trim()) || out.includes(path)) continue;
    out.push(path);
    if (out.length >= CAPS.files) break;
  }
  return out;
}

/** A record with every text masked and capped, whatever went in. Never throws. */
export function cleanRecord(input: Partial<MemoryRecord> & { kind: MemoryKind }): MemoryRecord {
  const at = typeof input.at === "string" && Number.isFinite(Date.parse(input.at)) ? input.at : new Date().toISOString();
  const kind = input.kind;
  const cap = kind === "note" ? CAPS.note : CAPS.said;
  const record: MemoryRecord = {
    v: 1,
    id: "",
    kind,
    project: typeof input.project === "string" ? input.project : "",
    cwd: typeof input.cwd === "string" ? input.cwd.slice(0, 500) : "",
    agentId: typeof input.agentId === "string" ? input.agentId.slice(0, 200) : "",
    title: clipText(input.title, CAPS.title),
    ask: clipText(input.ask, kind === "rule" ? CAPS.rule : CAPS.ask),
    said: clipText(input.said, cap),
    next: clipText(input.next, CAPS.next),
    files: cleanFiles(input.files),
    at,
  };
  if (typeof input.root === "string" && input.root) record.root = input.root.slice(0, 500);
  // Only hashes of files the record names survive; a record without them is as it always was.
  const hashes = cleanHashes(input.hashes, record.files);
  if (hashes) {
    record.hashes = hashes;
    record.hash = combinedHash(hashes);
    if (typeof input.verifiedAt === "number" && Number.isFinite(input.verifiedAt) && input.verifiedAt > 0) record.verifiedAt = Math.floor(input.verifiedAt);
  }
  record.id = typeof input.id === "string" && input.id ? input.id.slice(0, 80) : hashId(kind, record.agentId, record.at, record.ask, record.said);
  return record;
}

/** One stored line back into a record, or null when it isn't one. Tolerates a file edited by hand. */
export function parseRecord(line: string): MemoryRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || !isKind(r.kind) || typeof r.id !== "string" || !r.id || typeof r.project !== "string" || !r.project) return null;
  return cleanRecord({ ...(r as Partial<MemoryRecord>), kind: r.kind });
}

/** A JSONL file into records, oldest first, the last copy of an id winning. */
export function parseRecords(text: string): MemoryRecord[] {
  const byId = new Map<string, MemoryRecord>();
  // A file saved once by a Windows editor may start with a byte-order mark; the first record is still
  // a record, and dropping it would also make the store rewrite the whole file without it.
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const r = parseRecord(line);
    if (!r) continue;
    // Moved to the end: a replaced record counts as written when it was replaced.
    byId.delete(r.id);
    byId.set(r.id, r);
  }
  return [...byId.values()];
}

export const toLine = (r: MemoryRecord): string => JSON.stringify(r);
export const lineBytes = (r: MemoryRecord): number => new TextEncoder().encode(toLine(r)).length + 1;

/** The newest records that fit `maxRecords` and `maxBytes`, in their order. `dropped` is how many went. */
export function compactRecords(records: readonly MemoryRecord[], maxRecords = MAX_RECORDS, maxBytes = MAX_BYTES): { keep: MemoryRecord[]; dropped: number; bytes: number } {
  let bytes = 0;
  let from = records.length;
  for (let i = records.length - 1; i >= 0 && records.length - i <= maxRecords; i--) {
    const size = lineBytes(records[i]!);
    if (bytes + size > maxBytes) break;
    bytes += size;
    from = i;
  }
  return { keep: records.slice(from), dropped: from, bytes };
}

// ── Which project ─────────────────────────────────────────────────────────────────────────────

/**
 * The folder a repository's `.git` directory sits in, from `git rev-parse --git-common-dir`
 * (absolute): all worktrees of a repository share it. Null when that path is not a `.git`
 * directory (a bare repository, a submodule's), and the caller falls back to the work tree itself.
 */
export function projectFromCommonDir(commonDir: string): string | null {
  const dir = commonDir.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!dir || !/(?:^|\/)\.git$/.test(dir)) return null;
  const parent = dir.slice(0, -".git".length).replace(/\/+$/, "");
  // "/.git" is the root's own; "C:/.git" keeps its slash (a bare "C:" is drive-relative on Windows).
  if (parent) return /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent;
  return dir.startsWith("/") ? "/" : null;
}

/** The key a project goes by: its folder, normalised the way Faro keys folders everywhere. */
export const projectKey = (root: string): string => normPath(root);

/** The last part of a folder's path, for a label. */
export function projectName(root: string): string {
  const parts = root.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || root;
}

// ── Words ─────────────────────────────────────────────────────────────────────────────────────

// Compared after accents come off, so "qué" and "que" are one word.
const STOP_EN =
  "a about above after again against all also am an and any are aren as at be because been before being below between both but by can cannot could couldn did didn do does doesn doing don down during each few for from further had hadn has hasn have haven having he her here hers herself him himself his how i if in into is isn it its itself just let lets ll me more most mustn my myself no nor not now of off on once only or other our ours ourselves out over own re same shan she should shouldn so some such than that the their theirs them themselves then there these they this those through to too under until up ve very was wasn we were weren what when where which while who whom why will with won would wouldn you your yours yourself yourselves please pls thanks thank ok okay yes hi hello hey etc via";
const STOP_ES =
  "a al algo algun alguna algunas alguno algunos ante antes aqui asi aun bueno cada como con contra cosa cosas cual cuando de del desde donde dos durante e el ella ellas ellos en entre era eran eras eres es esa esas ese eso esos esta estaba estaban estado estan estar estas este esto estos estoy favor fue fueron fui gracias ha habia han has hasta hay hola la las le les lo los mas me mi mis mucho muchos muy nada ni no nos nosotros nuestra nuestras nuestro nuestros o os otra otras otro otros para pero poco por porque pues que quien quienes se sea ser si sido sin sobre sois solo somos son soy su sus tambien tan tanto te tenemos tengo tiene tienen todo todos tu tus un una uno unos vale vosotros y ya yo";

const STOP: ReadonlySet<string> = new Set([...STOP_EN.split(" "), ...STOP_ES.split(" ")]);

/**
 * The words of a text for search: accents off, camelCase, snake_case, kebab-case, dotted names and
 * path segments split into their parts, lower case, English and Spanish stopwords and single
 * letters dropped. "src/auth/fixRedirect.ts" gives src, auth, fix, redirect, ts.
 */
export function tokenize(text: string): string[] {
  const plain = stripAccents(text)
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2");
  const out: string[] = [];
  for (const raw of plain.split(/[^\p{L}\p{N}]+/u)) {
    const word = raw.toLowerCase();
    if (word.length < 2) continue;
    if (STOP.has(word)) continue;
    out.push(word);
  }
  return out;
}

/** The text split in words with where each sits, for marking the ones a search matched. */
function wordSpans(text: string): Array<{ start: number; end: number; word: string }> {
  const out: Array<{ start: number; end: number; word: string }> = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) out.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, word: m[0] });
  return out;
}

/** The text in pieces, marking those whose words a search matched: `hit` ones are shown in bold. */
export function highlight(text: string, terms: readonly string[]): Array<{ text: string; hit: boolean }> {
  if (!text) return [];
  const want = new Set(terms);
  if (!want.size) return [{ text, hit: false }];
  const out: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (const span of wordSpans(text)) {
    if (!tokenize(span.word).some((w) => want.has(w))) continue;
    if (span.start > at) out.push({ text: text.slice(at, span.start), hit: false });
    out.push({ text: text.slice(span.start, span.end), hit: true });
    at = span.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

/**
 * The sentence of `text` that says most about `terms`, cut to `max` characters around the first
 * match. With no match it is the first sentence.
 */
export function bestSentence(text: string, terms: readonly string[], max = 200): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const want = new Set(terms);
  const sentences = flat.split(/(?<=[.!?…])\s+/).filter(Boolean);
  let best = sentences[0] ?? flat;
  let bestHits = -1;
  for (const s of sentences) {
    const hits = new Set(tokenize(s).filter((w) => want.has(w))).size;
    if (hits > bestHits) {
      best = s;
      bestHits = hits;
    }
  }
  if (best.length <= max) return best;
  const first = wordSpans(best).find((span) => tokenize(span.word).some((w) => want.has(w)));
  const start = Math.max(0, (first?.start ?? 0) - Math.floor(max / 4));
  let cut = best.slice(start, start + max);
  if (start > 0) cut = `…${cut.slice(cut.indexOf(" ") + 1)}`;
  if (start + max < best.length) cut = `${cut.slice(0, cut.lastIndexOf(" ") > max * 0.6 ? cut.lastIndexOf(" ") : cut.length).replace(/[\s,;:.—-]+$/, "")}…`;
  return cut;
}

// ── Search ────────────────────────────────────────────────────────────────────────────────────

const K1 = 1.2;
const B = 0.75;
/** Files name what a turn touched, so a match on one counts a little more than a word of prose. */
const FILE_WEIGHT = 1.5;
/** A note or a decision was written to be found. */
const KEPT_WEIGHT = 1.3;
const HALF_LIFE_DAYS = 30;
const DAY_MS = 86_400_000;

type Doc = { terms: Map<string, number>; len: number };
const docs = new WeakMap<MemoryRecord, Doc>();

function docOf(r: MemoryRecord): Doc {
  const hit = docs.get(r);
  if (hit) return hit;
  const terms = new Map<string, number>();
  let len = 0;
  const add = (words: readonly string[], weight: number) => {
    for (const w of words) {
      terms.set(w, (terms.get(w) ?? 0) + weight);
      len += weight;
    }
  };
  add(tokenize(`${r.title} ${r.ask} ${r.said} ${r.next}`), 1);
  add(tokenize(r.files.join(" ")), FILE_WEIGHT);
  const doc = { terms, len };
  docs.set(r, doc);
  return doc;
}

export type SearchOptions = {
  /** Only this project; null or left out searches every project. */
  project?: string | null;
  /** The kinds to look in. Corrections are left out unless asked for: they are what the turn's own words already say. */
  kinds?: readonly MemoryKind[];
  limit?: number;
  now?: number;
};

export type Hit = {
  record: MemoryRecord;
  score: number;
  /** The words of the query this record has, in the query's order. */
  terms: string[];
  /** The best sentence, wherever it was said. */
  snippet: string;
  /** MemGuard: a file the record names changed since it was written. */
  stale?: boolean;
};

const DEFAULT_KINDS: readonly MemoryKind[] = ["turn", "note", "decision"];

function pool(records: readonly MemoryRecord[], opts: SearchOptions): MemoryRecord[] {
  const kinds = new Set(opts.kinds ?? DEFAULT_KINDS);
  return records.filter((r) => kinds.has(r.kind) && (!opts.project || r.project === opts.project));
}

/** The best sentence of a record for some words, wherever in it that sentence is. */
function snippetOf(r: MemoryRecord, terms: readonly string[]): string {
  const fields = [r.said, r.ask, r.next, r.title].filter(Boolean);
  const want = new Set(terms);
  let best = "";
  let bestHits = -1;
  for (const f of fields) {
    const s = bestSentence(f, terms, 160);
    const hits = new Set(tokenize(s).filter((w) => want.has(w))).size;
    if (hits > bestHits) {
      best = s;
      bestHits = hits;
    }
  }
  return best;
}

/**
 * BM25 (k1 1.2, b 0.75) over the words of each record's title, ask, found and next, with the
 * files counting 1.5 times. A note or a decision weighs 1.3 times, and a newer record a little more
 * (it halves every 30 days, at most a fifth). Records with none of the words are not results.
 */
export function searchMemory(records: readonly MemoryRecord[], query: string, opts: SearchOptions = {}): Hit[] {
  const want = [...new Set(tokenize(query))];
  if (!want.length) return [];
  const list = pool(records, opts);
  if (!list.length) return [];
  const n = list.length;
  const sizes = list.map((r) => docOf(r));
  const avg = sizes.reduce((s, d) => s + d.len, 0) / n || 1;
  const df = new Map<string, number>();
  for (const w of want) df.set(w, sizes.reduce((s, d) => s + (d.terms.has(w) ? 1 : 0), 0));
  const now = opts.now ?? Date.now();
  const hits: Hit[] = [];
  list.forEach((record, i) => {
    const d = sizes[i]!;
    let score = 0;
    const matched: string[] = [];
    for (const w of want) {
      const tf = d.terms.get(w);
      if (!tf) continue;
      matched.push(w);
      const idf = Math.log(1 + (n - df.get(w)! + 0.5) / (df.get(w)! + 0.5));
      score += (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.len) / avg));
    }
    if (!matched.length) return;
    const age = Math.max(0, now - Date.parse(record.at)) / DAY_MS;
    const fresh = Number.isFinite(age) ? 1 + 0.2 * Math.pow(0.5, age / HALF_LIFE_DAYS) : 1;
    score *= (record.kind === "note" || record.kind === "decision" ? KEPT_WEIGHT : 1) * fresh;
    hits.push({ record, score, terms: matched, snippet: "" });
  });
  hits.sort((a, b) => b.score - a.score || b.record.at.localeCompare(a.record.at));
  // The sentence is worked out for the few that are shown, not for every record that matched.
  return hits.slice(0, Math.max(1, opts.limit ?? 8)).map((h) => ({ ...h, snippet: snippetOf(h.record, h.terms) }));
}

/** The newest records, for a search field that is still empty. */
export function recentRecords(records: readonly MemoryRecord[], opts: SearchOptions = {}): MemoryRecord[] {
  return pool(records, opts)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, Math.max(1, opts.limit ?? 12));
}

// ── What an agent reads back ──────────────────────────────────────────────────────────────────

const RECALL_MAX = 2500;

const dateOf = (iso: string): string => (iso.length >= 10 ? iso.slice(0, 10) : iso);
const shortThread = (agentId: string): string => agentId.slice(0, 6);

/** One result as a line: date, title, thread, then what was asked, found and next, and the files. */
export function recallLine(n: number, hit: Hit, opts: { everywhere?: boolean } = {}): string {
  const r = hit.record;
  const part = (label: string, text: string, max: number) => (text ? ` — ${label}: ${bestSentence(text, hit.terms, max)}` : "");
  const where = opts.everywhere && r.root ? ` [${projectName(r.root)}]` : "";
  const files = r.files.length ? ` — files: ${r.files.slice(0, 6).join(", ")}` : "";
  const thread = `(thread ${shortThread(r.agentId)})`;
  const stale = hit.stale ? `${STALE_TAG} ` : "";
  if (r.kind === "note") return `${n}. ${stale}${dateOf(r.at)} · note ${thread}${where}${part("found", r.said, 260)}${files}`;
  if (r.kind === "decision") return `${n}. ${stale}${dateOf(r.at)} · decision «${r.title}» ${thread}${where}${part("asked", r.ask, 160)}${part("decided", r.said, 260)}${files}`;
  return `${n}. ${stale}${dateOf(r.at)} · «${r.title}» ${thread}${where}${part("asked", r.ask, 160)}${part("found", r.said, 260)}${part("next", r.next, 120)}${files}`;
}

/** The text `faro_recall` returns: the lines that fit in 2,500 characters. */
export function recallText(hits: readonly Hit[], opts: { everywhere?: boolean } = {}): string {
  if (!hits.length) return opts.everywhere ? "Nothing in memory matches." : "Nothing in this project's memory matches.";
  const lines: string[] = [];
  let used = 0;
  for (const [i, hit] of hits.entries()) {
    const line = recallLine(i + 1, hit, opts);
    if (used + line.length + 1 > RECALL_MAX) {
      // At least one result, even when it alone is long.
      if (!lines.length) lines.push(`${line.slice(0, RECALL_MAX - 1)}…`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

// ── Building records ──────────────────────────────────────────────────────────────────────────

type Entry = { item: { type: string; text?: string; status?: string; detail?: unknown } };

/** What you asked this turn: the first message of it. */
export function askOf(entries: readonly Entry[]): string {
  for (const { item } of entries) if (item?.type === "user_message" && item.text?.trim()) return item.text;
  return "";
}

/** Everything you sent in this turn: its first message, and what you added while it ran. */
export function userMessages(entries: readonly Entry[]): string[] {
  const out: string[] = [];
  for (const { item } of entries) if (item?.type === "user_message" && item.text?.trim()) out.push(item.text);
  return out;
}

/** The files this turn edited or wrote, as the repo knows them, in the order it touched them. */
export function editedFiles(entries: readonly Entry[], cwd: string): string[] {
  const out: string[] = [];
  for (const { item } of entries) {
    if (item?.type !== "tool_call" || item.status === "failed") continue;
    const d = item.detail as { type?: string; filePath?: unknown } | undefined;
    if (!d || (d.type !== "edit" && d.type !== "write") || typeof d.filePath !== "string") continue;
    const path = relPath(d.filePath, cwd);
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

export type TurnInput = {
  entries: readonly Entry[];
  recap: { gist: string | null; next: string | null; at: string } | null;
  agent: { id: string; title: string | null; cwd: string };
  project: { project: string; root: string };
  turnId?: string | null;
};

/** The record for a finished turn, or null when there is nothing to remember (no gist to say what it found). */
export function turnRecord(input: TurnInput): MemoryRecord | null {
  const { recap, agent, project } = input;
  if (!recap?.gist?.trim() || !agent.cwd) return null;
  const ask = askOf(input.entries);
  const title = agent.title?.trim() || ask.trim().split(/\r?\n/)[0] || "Untitled";
  return cleanRecord({
    kind: "turn",
    id: `t-${hashId(agent.id, input.turnId ?? recap.at)}`,
    project: project.project,
    root: project.root,
    cwd: agent.cwd,
    agentId: agent.id,
    title,
    ask,
    said: recap.gist,
    next: recap.next ?? "",
    files: editedFiles(input.entries, agent.cwd),
    at: recap.at,
  });
}

/** A note an agent or you left for the next one. */
export function noteRecord(input: { text: string; files?: readonly string[]; agent: { id: string; title: string | null; cwd: string }; project: { project: string; root: string }; at?: string }): MemoryRecord | null {
  const said = clipText(input.text, CAPS.note);
  if (said.length < 3) return null;
  const at = input.at ?? new Date().toISOString();
  return cleanRecord({
    kind: "note",
    id: `n-${hashId(input.agent.id, said)}`,
    project: input.project.project,
    root: input.project.root,
    cwd: input.agent.cwd,
    agentId: input.agent.id,
    title: input.agent.title?.trim() || "Note",
    said,
    files: (input.files ?? []).map((f) => relPath(f, input.agent.cwd)),
    at,
  });
}

/** A decision: a council's question and what the chair settled, or an ADR Faro saved. */
export function decisionRecord(input: { question: string; decision: string; title: string; files?: readonly string[]; agent: { id: string; cwd: string }; project: { project: string; root: string }; at?: string }): MemoryRecord | null {
  if (!input.question.trim() && !input.decision.trim()) return null;
  return cleanRecord({
    kind: "decision",
    // One per council: the ADR saved later replaces it, with the file on it.
    id: `d-${hashId(input.agent.id)}`,
    project: input.project.project,
    root: input.project.root,
    cwd: input.agent.cwd,
    agentId: input.agent.id,
    title: input.title,
    ask: input.question,
    said: input.decision,
    files: [...(input.files ?? [])],
    at: input.at ?? new Date().toISOString(),
  });
}

// ── Said more than once ───────────────────────────────────────────────────────────────────────

/**
 * Messages Faro wrote itself arrive in a thread like yours. They carry "don't push" and the like,
 * and must never count as something you said, so what they start with is known here.
 */
const CANNED: readonly RegExp[] = [
  /^faro\b/i,
  /^stop[.:]/i,
  /^stop (?:here|patching)\b/i,
  /^pause here\b/i,
  /^continue exactly\b/i,
  /^your quota reset\b/i,
  /^budget reached\b/i,
  /^run the tests, typecheck/i,
  /^commit the current changes/i,
  /^i edited the code by hand/i,
  /^ci failed on pr\b/i,
  /^pr #?\d+/i,
  /^this chat restarts/i,
  /^a council of\b/i,
  /^questions sent\b/i,
  /^another agent in this folder/i,
  /^a reviewer from another vendor/i,
  /^do only this\b/i,
  /^don'?t delete it\. move/i,
];

/** Faro's own prompt, or a paste, and not something you typed. */
export function machineMade(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 800) return true;
  if (/^#{1,4}\s/m.test(t) || t.includes("```")) return true;
  return CANNED.some((re) => re.test(t));
}

// Accents off one letter for one, so a position in the plain text is a position in the original.
const PLAIN_FROM = "áàâäãéèêëíìîïóòôöõúùûüñÁÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑ";
const PLAIN_TO = "aaaaaeeeeiiiiooooouuuunAAAAAEEEEIIIIOOOOOUUUUN";
const flat = (s: string): string => {
  let out = "";
  for (const ch of s) {
    const i = PLAIN_FROM.indexOf(ch);
    out += i >= 0 ? PLAIN_TO[i] : ch;
  }
  return out.toLowerCase();
};

/** Words that open a clause without being the instruction. */
const LEAD = /^(?:(?:(?:please|pls|also|and|but|ok|okay|so|now|hey|again|actually|just|listen|look|oh|then|por favor|porfa|oye|vale|bueno|pero|y|ademas|tambien|entonces)\b|(?:no|nope|yes|yeah|si),)\s*[,:;]?\s*)+/;
/** Where a new clause can start inside a sentence: "fix it but don't touch the tests". */
const CLAUSE = /(?:[,;:]\s+|\s[–—-]\s+|\b(?:but|and|then|so|also|please|pero|y|ademas|tambien|entonces)\s+)/g;

/** What follows an English "don't", "never" or "always" that makes it a remark, not an instruction. */
const EN_NOT = String.raw`(?!\s+(?:mind|worry|know|understand|care|panic|bother|forget|get|see|think|have|had|been|seen|heard|worked|did|done|used|got|saw|is|was|has|does|works|happens|happened|fails|failed|seems|looks|takes|breaks|will|would|be|can|could|should|ever|again|really|quite|going|gonna)\b)`;
const EN_START = new RegExp(String.raw`^(?:(?:don'?t|do not|never|always)\b${EN_NOT}\s*\w|stop\s+(?!it\b|that\b|this\b|the\b|now\b)\w+ing\b|quit\s+\w+ing\b)`);
const EN_YOU = /\byou\s+(?:should|must|need to|have to|ought to|are to|will)\s+(?:always|never)\b|\byou\s+(?:should not|must not|shouldn'?t|mustn'?t|are not (?:to|supposed to)|aren'?t (?:to|supposed to))\b|\bi\s+(?:already |have already |just )?(?:told|asked) you (?:not )?to\b/;
/** "make sure to never…", "remember to always…": the instruction is a few words in. */
const EN_SURE = /\b(?:make sure|be sure|ensure|remember)\s*(?:that\s+|:\s*)?(?:you\s+)?(?:to\s+)?(?:always|never|don'?t|do not)\b/;
const EN_PHRASE = /\bfrom now on\b|\bfrom here on(?: out)?\b|^going forward\b(?!,?\s+(?:we|i|it|they)\s+(?:will|plan|are going|'ll|might|may)\b)|^for future reference\b|\bhenceforth\b/;

/** A second-person verb after "no" that is a statement of fact ("no tienes"), not an order ("no toques"). */
const ES_FACT = new Set(["tienes", "eres", "estas", "puedes", "sabes", "entiendes", "ves", "quieres", "haces", "dices", "vienes", "vas", "das", "necesitas", "crees", "preocupes", "olvides", "pases", "ocurres", "es", "fuiste", "seas"]);
const ES_NEVER = String.raw`(?!(?:me|te|se|lo|la|le|nos|he|has|ha|hemos|han|habia|fue|funcion\w*|vi|vimos|pase|paso|pasa|falla|sirve|llega|termina|sale|compila|ocurr\w*|sucedi\w*)\b)`;
const ES_ALWAYS = String.raw`(?!(?:es|esta|fue|ha|he|hemos|han|habia|me|te|se|lo|la|le|nos|pasa|ocurre|falla|funciona|sale|da|hay|tiene|queda|termina|y|que|quise|quiero|queria|pense|pienso|digo|dije|dijo)\b)`;
const ES_START = new RegExp(String.raw`^(?:(?:nunca|jamas)\s+${ES_NEVER}\w{3,}|siempre\s+${ES_ALWAYS}\w{3,}|(?:deja|dejen|dejad|para)(?:s)?\s+de\s+\w+|no\s+(?:(?:me|te|se|lo|la|los|las|le|les|nos)\s+)?\w+(?:es|as)\b)`);
const ES_YOU = /\b(?:debes|tienes que|deberias|hay que)\s+(?:siempre|nunca)\b|\bno\s+(?:debes|deberias)\b|\b(?:ya\s+)?te\s+(?:dije|pedi|avise|repeti)\s+que\b/;
const ES_PHRASE = /\ba partir de ahora\b|\bde ahora en adelante\b|\bde aqui en adelante\b|\bdesde ahora\b|\bde ahora en mas\b/;

/** The text without code blocks and quotes; inline code keeps its words, so "never use `any`" still says what not to use. */
function prose(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/^\s*>.*$/gm, " ")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/[’‘´]/g, "'");
}

/**
 * The one rule a sentence holds, as written from where the instruction starts, or null. An
 * instruction opens the sentence or a clause after a comma or a "but"; one in the middle of a clause
 * ("the tests don't pass") is a remark.
 */
function ruleIn(sentence: string): string | null {
  const text = sentence.trim();
  if (!text || /[?¿]/.test(text)) return null;
  const plain = flat(text);
  // A phrase that says "from now on" makes the whole sentence the rule.
  if (EN_PHRASE.test(plain) || ES_PHRASE.test(plain)) return text;
  if (EN_YOU.test(plain)) return text.slice(plain.search(EN_YOU));
  if (EN_SURE.test(plain)) return text.slice(plain.search(EN_SURE));
  if (ES_YOU.test(plain)) return text.slice(plain.search(ES_YOU));
  const starts = [0];
  for (const m of text.matchAll(CLAUSE)) starts.push((m.index ?? 0) + m[0].length);
  for (const at of starts) {
    const lead = LEAD.exec(flat(text.slice(at)));
    const from = at + (lead ? lead[0].length : 0);
    const rest = text.slice(from);
    // Inside a sentence a clause needs a few words, or "and never will" counts.
    if (at > 0 && rest.split(" ").length < 3) continue;
    const p = flat(rest);
    if (EN_START.test(p)) return rest;
    if (ES_START.test(p)) {
      const verb = /^no\s+(?:(?:me|te|se|lo|la|los|las|le|les|nos)\s+)?(\w+)/.exec(p)?.[1];
      if (verb && ES_FACT.has(verb)) continue;
      return rest;
    }
  }
  return null;
}

/**
 * The standing corrections in something you typed: "don't use emojis", "never push to main",
 * "always run the tests", "stop adding comments", "from now on use pnpm", and the same in Spanish
 * ("no hagas…", "nunca…", "siempre…", "deja de…", "a partir de ahora"). One instruction per
 * sentence, as written from where it starts. Questions, remarks ("I don't know why") and what
 * Faro itself sent are not corrections.
 */
export function standingRules(text: string): string[] {
  if (machineMade(text)) return [];
  const out: string[] = [];
  for (const raw of prose(text).split(/(?<=[.!?;])\s+|\r?\n+/)) {
    const sentence = raw.replace(/^[\s>*•-]+|^\d+[.)]\s+/g, "").replace(/\s+/g, " ").trim().replace(/[.;]+$/, "");
    const rule = ruleIn(sentence);
    if (!rule) continue;
    const clean = rule.charAt(0).toUpperCase() + rule.slice(1);
    if (clean.length < 8 || clean.length > CAPS.rule || clean.split(" ").length < 2) continue;
    if (!out.some((r) => r.toLowerCase() === clean.toLowerCase())) out.push(clean);
    if (out.length >= 3) break;
  }
  return out;
}

/** The record for one correction. Its words are the `ask`, since it is what you said. */
export function ruleRecord(input: { sentence: string; agent: { id: string; title: string | null; cwd: string }; project: { project: string; root: string }; at: string }): MemoryRecord {
  return cleanRecord({
    kind: "rule",
    id: `r-${hashId(input.agent.id, input.sentence.toLowerCase())}`,
    project: input.project.project,
    root: input.project.root,
    cwd: input.agent.cwd,
    agentId: input.agent.id,
    title: input.agent.title?.trim() || "Untitled",
    ask: input.sentence,
    at: input.at,
  });
}

/** A word reduced for comparing sentences: "adding", "added", "adds" and "add" are one. Not for search. */
export function fold(word: string): string {
  let w = word;
  if (w.endsWith("es") && w.length - 2 >= 2) w = w.slice(0, -2);
  else if (w.endsWith("s") && !w.endsWith("ss") && w.length - 1 >= 2) w = w.slice(0, -1);
  if (w.endsWith("ing") && w.length - 3 >= 2) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length - 2 >= 2) w = w.slice(0, -2);
  if (w.endsWith("e") && w.length > 2) w = w.slice(0, -1);
  if (w.length > 2 && w[w.length - 1] === w[w.length - 2]) w = w.slice(0, -1);
  return w;
}

const foldedSet = (text: string): Set<string> => new Set(tokenize(text).map(fold));

/** How alike two sentences are, 0–1: the share of their (folded) words they have in common; 0 for fewer than two shared. */
export function likeness(a: string, b: string): number {
  const x = foldedSet(a);
  const y = foldedSet(b);
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  if (shared < 2) return 0;
  return shared / (x.size + y.size - shared);
}

export const SAME_RULE = 0.5;

export type Suggestion = {
  /** Stable for the same words, for a list key. */
  key: string;
  project: string;
  root: string;
  /** The sentence that stands for the group: the one most like the others. */
  text: string;
  /** In how many threads you said it. */
  threads: number;
  last: string;
  /** The titles of those threads. */
  titles: string[];
};

export type Dismissed = { project: string; text: string };

/**
 * Corrections said in two or more threads of one project: a sentence of one that is alike enough to a
 * sentence of another (half their words, at least two) joins them. Groups you dismissed, or that
 * CREW.md already holds (`covered`), are left out. Newest first.
 */
export function suggestRules(rules: readonly MemoryRecord[], opts: { dismissed?: readonly Dismissed[]; covered?: ReadonlyArray<{ project: string; text: string }>; minThreads?: number } = {}): Suggestion[] {
  const min = opts.minThreads ?? 2;
  const byProject = new Map<string, MemoryRecord[]>();
  for (const r of rules) {
    if (r.kind !== "rule" || !r.ask) continue;
    const list = byProject.get(r.project);
    if (list) list.push(r);
    else byProject.set(r.project, [r]);
  }
  const out: Suggestion[] = [];
  for (const [project, list] of byProject) {
    const groups: MemoryRecord[][] = [];
    for (const r of [...list].sort((a, b) => a.at.localeCompare(b.at))) {
      const home = groups.find((g) => g.some((m) => likeness(m.ask, r.ask) >= SAME_RULE));
      if (home) home.push(r);
      else groups.push([r]);
    }
    for (const g of groups) {
      const threads = new Set(g.map((r) => r.agentId));
      if (threads.size < min) continue;
      // The sentence most like the others stands for them; the newest wins a tie.
      const medoid = [...g].sort((a, b) => a.at.localeCompare(b.at)).reduce((best, r) => {
        const sum = (x: MemoryRecord) => g.reduce((s, o) => s + (o === x ? 0 : likeness(x.ask, o.ask)), 0);
        return sum(r) >= sum(best) ? r : best;
      });
      const known = [...(opts.dismissed ?? []), ...(opts.covered ?? [])].filter((d) => d.project === project || d.project === "");
      if (known.some((d) => g.some((r) => likeness(d.text, r.ask) >= SAME_RULE))) continue;
      const last = g.reduce((l, r) => (r.at > l ? r.at : l), "");
      out.push({
        key: `${project}#${hashId(...[...foldedSet(medoid.ask)].sort())}`,
        project,
        root: medoid.root ?? medoid.cwd,
        text: medoid.ask,
        threads: threads.size,
        last,
        titles: [...new Set(g.map((r) => r.title))].slice(0, 4),
      });
    }
  }
  return out.sort((a, b) => b.last.localeCompare(a.last));
}
