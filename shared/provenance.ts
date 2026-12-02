/**
 * Provenance (Faro 1.14 C): which thread made a commit, so that six months later "why is this line
 * here?" has more than a hash for an answer. Pure: the daemon notes HEAD when a turn starts, lists the
 * commits the turn made when it ends and stores one record per commit (server/provenance.ts); the
 * agent tool and the "Why" screen read them back (server/why-tool.ts). This file is the record, the
 * parsing of git's output, the lookup and the words of the answer. No model, no network.
 */
import { redactSecrets } from "./redact";
import { clipText, type MemoryRecord } from "./memory";

// ── The record ────────────────────────────────────────────────────────────────────────────────

/** The agent metadata key that holds where HEAD was when a turn began, so a restart mid-turn loses nothing. */
export const PROV_META = "faro.prov.head";
/** The notes ref Faro writes when "Write a git note" is on: `refs/notes/faro`. Never pushed by Faro. */
export const NOTES_REF = "faro";
export const MAX_PROV = 20_000;
/** The most commits one turn is credited with. */
export const MAX_COMMITS = 50;
export const CAPS = { ask: 300, title: 100, answer: 3000, noteAsk: 160 } as const;

export type ProvRecord = {
  v: 1;
  /** The full hash of the commit. */
  sha: string;
  /** `git patch-id --stable` of it, so a rebased or cherry-picked copy can still be found; empty for a merge or an empty commit. */
  patch: string;
  agentId: string;
  title: string;
  provider: string;
  /** Empty when the daemon could not say. */
  model: string;
  /** What kind of task it was: plan, build, debug, review, ui, explore or quick. */
  kind: string;
  turnId: string | null;
  /** The first words of what the turn was asked, secrets masked. */
  ask: string;
  /** When the turn ended. */
  at: string;
  /** The work tree the commit was made in. */
  repo: string;
  /** The repository's identity shared by all its worktrees (the same key project memory uses). */
  project: string;
  /** Another thread was working in the same folder during that turn, so the commit might be its. */
  shared?: true;
};

const HEX = /^[0-9a-f]{7,64}$/;
const PATCH = /^[0-9a-f]{8,64}$/;
const text = (v: unknown, max: number): string => clipText(v, max);

/** One record with every text masked and capped, or null when it can't stand for a commit. Never throws. */
export function cleanProv(input: Partial<ProvRecord>): ProvRecord | null {
  const sha = typeof input.sha === "string" ? input.sha.trim().toLowerCase() : "";
  const agentId = typeof input.agentId === "string" ? input.agentId.slice(0, 200) : "";
  if (!HEX.test(sha) || !agentId) return null;
  const at = typeof input.at === "string" && Number.isFinite(Date.parse(input.at)) ? input.at : new Date().toISOString();
  const patch = typeof input.patch === "string" && PATCH.test(input.patch.trim().toLowerCase()) ? input.patch.trim().toLowerCase() : "";
  const record: ProvRecord = {
    v: 1,
    sha,
    patch,
    agentId,
    title: text(input.title, CAPS.title),
    provider: text(input.provider, 80),
    model: text(input.model, 120),
    kind: text(input.kind, 20),
    turnId: typeof input.turnId === "string" && input.turnId ? input.turnId.slice(0, 200) : null,
    ask: text(input.ask, CAPS.ask),
    at,
    repo: typeof input.repo === "string" ? input.repo.slice(0, 500) : "",
    project: typeof input.project === "string" ? input.project.slice(0, 500) : "",
  };
  if (input.shared) record.shared = true;
  return record;
}

/** A commit and the thread that made it: one record each (two threads may be credited with one commit). */
export const provKey = (r: Pick<ProvRecord, "sha" | "agentId">): string => `${r.sha}:${r.agentId}`;

export const provLine = (r: ProvRecord): string => JSON.stringify(r);

/** One stored line back into a record, or null when it isn't one. Tolerates a file edited by hand. */
export function parseProv(line: string): ProvRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || (raw as { v?: unknown }).v !== 1) return null;
  return cleanProv(raw as Partial<ProvRecord>);
}

/** A JSONL file into records, oldest first, the last copy of a key winning. */
export function parseProvs(content: string): ProvRecord[] {
  const byKey = new Map<string, ProvRecord>();
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const r = parseProv(line);
    if (!r) continue;
    byKey.delete(provKey(r));
    byKey.set(provKey(r), r);
  }
  return [...byKey.values()];
}

/** The newest `max` records, in their order. */
export const newest = (records: readonly ProvRecord[], max = MAX_PROV): ProvRecord[] => (records.length > max ? records.slice(records.length - max) : records.slice());

// ── Git's words ───────────────────────────────────────────────────────────────────────────────

/** The hashes in `git rev-list` output, newest first, at most `max`. */
export function parseRevList(out: string, max = MAX_COMMITS): string[] {
  const shas: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    const sha = line.trim().toLowerCase();
    if (/^[0-9a-f]{40,64}$/.test(sha) && !shas.includes(sha)) shas.push(sha);
    if (shas.length >= max) break;
  }
  return shas;
}

/** `git patch-id` output ("<patch-id> <commit>" per line) into commit → patch-id. */
export function parsePatchIds(out: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^([0-9a-f]{8,64})\s+([0-9a-f]{40,64})\s*$/i.exec(line.trim());
    if (m && !map.has(m[2]!.toLowerCase())) map.set(m[2]!.toLowerCase(), m[1]!.toLowerCase());
  }
  return map;
}

export type Blamed = {
  sha: string;
  /** Not committed yet: git blames it on the all-zero hash. */
  uncommitted: boolean;
  subject: string;
  /** Epoch seconds the commit was authored. */
  time: number;
  author: string;
};

/** The first line group of `git blame --porcelain`: who last changed that line, or null for nothing readable. */
export function parseBlame(out: string): Blamed | null {
  const lines = out.split(/\r?\n/);
  const first = /^([0-9a-f]{40,64}) \d+ \d+/.exec(lines[0] ?? "");
  if (!first) return null;
  const sha = first[1]!;
  const out2: Blamed = { sha, uncommitted: /^0+$/.test(sha), subject: "", time: 0, author: "" };
  for (const line of lines.slice(1)) {
    // The header ends at the tab that starts the source line.
    if (line.startsWith("\t")) break;
    if (line.startsWith("summary ")) out2.subject = line.slice(8).trim();
    else if (line.startsWith("author-time ")) out2.time = Number(line.slice(12)) || 0;
    else if (line.startsWith("author ")) out2.author = line.slice(7).trim();
  }
  return out2;
}

/** `%H<TAB>%at<TAB>%s` lines into commits. */
export function parseLog(out: string): Array<{ sha: string; time: number; subject: string }> {
  const commits: Array<{ sha: string; time: number; subject: string }> = [];
  for (const line of out.split(/\r?\n/)) {
    const [sha, time, ...subject] = line.split("\t");
    if (sha && /^[0-9a-f]{40,64}$/i.test(sha)) commits.push({ sha: sha.toLowerCase(), time: Number(time) || 0, subject: subject.join("\t").trim() });
  }
  return commits;
}

// ── Finding the thread ────────────────────────────────────────────────────────────────────────

export type Found = {
  /** The records that stand for the commit, newest first. */
  records: ProvRecord[];
  /** `sha` when the commit itself was recorded; `patch` when only a commit with the same change was (a rebase or cherry-pick). */
  how: "sha" | "patch" | null;
};

/**
 * The records for a commit in one project. `sha` may be a full hash or the start of one (at least 4
 * characters); a record matched by the same change (`patch`) is used only when none matched by hash.
 */
export function findProv(records: readonly ProvRecord[], q: { sha: string; patch?: string; project?: string | null }): Found {
  const sha = q.sha.trim().toLowerCase();
  const scoped = (r: ProvRecord) => !q.project || r.project === q.project;
  if (sha.length >= 4) {
    const bySha = records.filter((r) => scoped(r) && r.sha.startsWith(sha)).reverse();
    if (bySha.length) return { records: bySha, how: "sha" };
  }
  if (q.patch) {
    const byPatch = records.filter((r) => scoped(r) && r.patch === q.patch && !r.sha.startsWith(sha)).reverse();
    if (byPatch.length) return { records: byPatch, how: "patch" };
  }
  return { records: [], how: null };
}

/** The model as people say it: the model's name, else the provider's. */
export const modelOf = (r: Pick<ProvRecord, "model" | "provider">): string => r.model || r.provider || "";

/** A thread as the screen and the commit row show it. Several records of one commit mean more than one candidate. */
export type ThreadView = { title: string; agentId: string; model: string; kind: string; at: string; shared: boolean };

export function threadView(found: Found): ThreadView | null {
  const first = found.records[0];
  if (!first) return null;
  const agents = new Set(found.records.map((r) => r.agentId));
  return { title: first.title || "Untitled", agentId: first.agentId, model: modelOf(first), kind: first.kind, at: first.at, shared: found.records.some((r) => r.shared) || agents.size > 1 };
}

// ── The note on a commit ──────────────────────────────────────────────────────────────────────

/** The few lines Faro writes as a git note on a commit it credits to a thread. */
export function noteText(r: ProvRecord): string {
  const lines = [`Made in a Faro thread: "${r.title || "Untitled"}"${modelOf(r) ? ` (${modelOf(r)})` : ""}${r.kind ? `, ${r.kind}` : ""}.`];
  if (r.ask) lines.push(`Asked: ${clipText(r.ask, CAPS.noteAsk)}`);
  lines.push(`Thread: ${r.agentId}`);
  lines.push(`Turn ended: ${r.at}`);
  if (r.shared) lines.push("Other threads were working in this folder at the time.");
  return redactSecrets(lines.join("\n"));
}

// ── What a person types: /why path[:line] ─────────────────────────────────────────────────────

/** `src/a.ts`, `src/a.ts:42`, `src/a.ts:42:7`, `src/a.ts#L42`, `C:\work\a.ts:42`, with or without quotes. */
export function parseWhyArg(raw: string): { path: string; line: number | null } {
  let s = raw.trim();
  const quoted = /^(["'`])(.*)\1$/.exec(s);
  if (quoted) s = quoted[2]!.trim();
  const take = (n: string): number | null => {
    const v = Number(n);
    return Number.isInteger(v) && v >= 1 && v <= 10_000_000 ? v : null;
  };
  const hash = /^(.+?)#L(\d+)(?:-L?\d+)?$/i.exec(s);
  if (hash && take(hash[2]!)) return { path: hash[1]!.trim(), line: take(hash[2]!) };
  const colon = /^(.+?):(\d+)(?::\d+)?$/.exec(s);
  // "C:12" is a drive and a name, not a file and a line.
  if (colon && colon[1]!.length > 1 && take(colon[2]!)) return { path: colon[1]!.trim(), line: take(colon[2]!) };
  return { path: s, line: null };
}

// ── Batching: the Overview asks for its commits one row at a time ─────────────────────────────

/**
 * Collects the keys asked for within `delayMs` into one `load`, and answers each asker from the
 * result. A key the loader doesn't return resolves to null; a failing loader fails every asker.
 */
export type Batcher<T> = (key: string, load: (keys: string[]) => Promise<ReadonlyMap<string, T>>) => Promise<T | null>;

export function createBatcher<T>(delayMs = 25): Batcher<T> {
  let waiting = new Map<string, Array<{ ok: (v: T | null) => void; fail: (e: unknown) => void }>>();
  let loader: ((keys: string[]) => Promise<ReadonlyMap<string, T>>) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    const batch = waiting;
    const load = loader;
    waiting = new Map();
    loader = null;
    timer = null;
    if (!load) return;
    load([...batch.keys()]).then(
      (result) => {
        for (const [key, askers] of batch) for (const a of askers) a.ok(result.get(key) ?? null);
      },
      (error) => {
        for (const askers of batch.values()) for (const a of askers) a.fail(error);
      },
    );
  };
  return (key, load) =>
    new Promise((ok, fail) => {
      loader ??= load;
      const list = waiting.get(key) ?? [];
      list.push({ ok, fail });
      waiting.set(key, list);
      timer ??= setTimeout(flush, delayMs);
    });
}

// ── The answer ────────────────────────────────────────────────────────────────────────────────

/** `2026-11-30` from epoch seconds. */
export const dayOfSeconds = (seconds: number): string => (seconds > 0 ? new Date(seconds * 1000).toISOString().slice(0, 10) : "unknown date");

/** The short hash people read. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** What project memory holds about the turn: what it found and what it suggested next. */
export type TurnNote = Pick<MemoryRecord, "said" | "next" | "title" | "at">;

/** The memory record of the turn a provenance record stands for: by turn id, else the closest turn of that thread in time. */
export function turnOf(memory: readonly MemoryRecord[], r: Pick<ProvRecord, "agentId" | "turnId" | "at">, idOf: (agentId: string, turnId: string) => string): TurnNote | null {
  if (r.turnId) {
    const id = idOf(r.agentId, r.turnId);
    const hit = memory.find((m) => m.id === id);
    if (hit) return hit;
  }
  const at = Date.parse(r.at);
  let best: MemoryRecord | null = null;
  let gap = 10 * 60_000;
  for (const m of memory) {
    if (m.kind !== "turn" || m.agentId !== r.agentId) continue;
    const d = Math.abs(Date.parse(m.at) - at);
    if (d <= gap) {
      best = m;
      gap = d;
    }
  }
  return best;
}

/** Cuts a text to `max` at a line and says so. */
export function fit(body: string, max = CAPS.answer): string {
  if (body.length <= max) return body;
  const cut = body.slice(0, max - 20);
  const at = cut.lastIndexOf("\n");
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).trimEnd()}\n(cut to fit)`;
}

const quote = (s: string, max: number): string => `"${clipText(s, max)}"`;

/** Who made it, in one or two sentences, for a commit with its records. */
function whoLines(found: Found): string[] {
  const view = threadView(found);
  if (!view) return ["Not made in a Faro thread: Faro has no record of it. It may have been made by hand, by another tool, or before Faro recorded commits."];
  const [first] = found.records;
  const lines: string[] = [];
  if (view.shared) {
    const names = [...new Map(found.records.map((r) => [r.agentId, r.title || "Untitled"])).values()].slice(0, 4).map((t) => quote(t, 50));
    lines.push(`Several threads were working in this folder at the time, so Faro can't say which one made it: ${names.join(", ")}.`);
  } else {
    lines.push(`Made in the thread ${quote(view.title, 80)}${view.model ? ` by ${view.model}` : ""}${view.kind ? `, as a ${view.kind} task` : ""} (${view.at.slice(0, 10)}).`);
  }
  if (found.how === "patch") lines.push("It was matched by its change, not its hash: the commit was rebased or cherry-picked after the thread made it.");
  if (first?.ask && !view.shared) lines.push(`That turn was asked: ${quote(first.ask, 300)}`);
  return lines;
}

export type CommitFacts = { sha: string; subject: string; time: number };

/** The answer for one line of a file. */
export function lineAnswer(input: { path: string; line: number; commit: CommitFacts | null; found: Found; turn: TurnNote | null }): string {
  const where = `${input.path}:${input.line}`;
  if (!input.commit) return fit(redactSecrets(`${where} isn't committed yet: it is in your working tree and no commit explains it.`));
  const { commit, found, turn } = input;
  const lines = [`${where} was last changed by ${shortSha(commit.sha)} ${quote(commit.subject, 100)} (${dayOfSeconds(commit.time)}).`];
  lines.push(...whoLines(found));
  if (found.records.length && !threadView(found)?.shared) {
    if (turn?.said) lines.push(`That turn found: ${clipText(turn.said, 600)}`);
    else lines.push("Faro kept no summary of that turn (project memory was off or didn't keep it).");
    if (turn?.next) lines.push(`It suggested next: ${clipText(turn.next, 160)}`);
  }
  return fit(redactSecrets(lines.join("\n")));
}

/** One file's last commits, each with its thread when known. */
export function historyAnswer(input: { path: string; entries: Array<{ commit: CommitFacts; found: Found }> }): string {
  if (!input.entries.length) return fit(redactSecrets(`${input.path} has no history in this repository (a new file, or one git doesn't track).`));
  const lines = [`Last ${input.entries.length} commit${input.entries.length === 1 ? "" : "s"} of ${input.path}:`];
  for (const { commit, found } of input.entries) {
    const view = threadView(found);
    const who = !view
      ? "not made in a Faro thread"
      : view.shared
        ? "made by one of several threads working there at once"
        : `thread ${quote(view.title, 60)}${view.model ? ` (${view.model})` : ""}${found.records[0]?.ask ? `, asked ${quote(found.records[0].ask, 90)}` : ""}`;
    lines.push(`- ${shortSha(commit.sha)} ${quote(commit.subject, 80)} (${dayOfSeconds(commit.time)}): ${who}`);
  }
  lines.push("Ask again with a line number to see what that turn found.");
  return fit(redactSecrets(lines.join("\n")));
}
