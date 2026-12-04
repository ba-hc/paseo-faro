/**
 * What Faro keeps of each project's threads (1.13 M), on disk and nowhere else: one JSON line per
 * finished turn, note, decision or correction in `~/.paseo/faro-memory.jsonl`. It is loaded the
 * first time something asks for it, appended to as records come, and kept to the newest 5,000
 * records or 4 MB: once the file runs a tenth past that, it is rewritten whole (atomically) from
 * the newest. Nothing here calls a model or leaves the machine; the words are masked first.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdir, open, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  CAPS,
  cleanRecord,
  MAX_BYTES,
  MAX_RECORDS,
  compactRecords,
  lineBytes,
  noteRecord,
  parseRecords,
  projectFromCommonDir,
  projectKey,
  projectName,
  recallText,
  searchMemory,
  toLine,
  type Hit,
  type MemoryKind,
  type MemoryRecord,
} from "../shared/memory";
import { annotateStaleNotes, filesToVerify, type CurrentHashes } from "../shared/memguard";
import { normPath } from "../shared/path";
import { writeFileAtomic } from "./atomic";
import { git } from "./git";

/** The file may run this far past its limits before it is rewritten, so a full store isn't rewritten on every turn. */
const SLACK = 1.1;

export type StoreStats = {
  total: number;
  bytes: number;
  kinds: Record<MemoryKind, number>;
  projects: Array<{ project: string; root: string; name: string; count: number; notes: number; last: string }>;
};

export class MemoryStore {
  private file: string | null = null;
  private list: MemoryRecord[] = [];
  private byId = new Map<string, MemoryRecord>();
  private bytes = 0;
  private fileLines = 0;
  private fileBytes = 0;
  private seq = 0;
  /** The newest record the file holds, so a queued append whose record a rewrite already wrote is skipped. */
  private persisted = 0;
  private loading: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly maxRecords: number;
  private readonly maxBytes: number;

  constructor(opts: { maxRecords?: number; maxBytes?: number } = {}) {
    this.maxRecords = opts.maxRecords ?? MAX_RECORDS;
    this.maxBytes = opts.maxBytes ?? MAX_BYTES;
  }

  /** Keep the records in `file`. Until this is called (tests) they are memory only. */
  enable(file: string): void {
    this.file = file;
    this.loading = null;
    this.list = [];
    this.byId.clear();
    this.bytes = 0;
  }

  get path(): string {
    return this.file ?? "";
  }

  /** Loaded on first use; every call waits for the same read. */
  ready(): Promise<void> {
    if (!this.loading) this.loading = this.load();
    return this.loading;
  }

  private async load(): Promise<void> {
    if (!this.file) return;
    let text = "";
    try {
      text = await readFile(this.file, "utf8");
    } catch {
      return;
    }
    const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
    const kept = compactRecords(parseRecords(text), this.maxRecords, this.maxBytes);
    this.list = kept.keep;
    this.byId = new Map(kept.keep.map((r) => [r.id, r]));
    this.bytes = kept.bytes;
    this.fileLines = lines;
    this.fileBytes = Buffer.byteLength(text);
    // Over the limits, a hand-edited line, a repeated id: the file is rewritten to what was kept.
    if (kept.keep.length !== lines) this.rewrite();
  }

  /** Every record, oldest first. */
  async records(): Promise<readonly MemoryRecord[]> {
    await this.ready();
    return this.list;
  }

  /** Waits for what is queued to reach the disk. */
  async flush(): Promise<void> {
    // A write can queue another (an append that finds the file a tenth too long): wait for those too.
    for (let last = null; last !== this.writing; ) {
      last = this.writing;
      await last;
    }
  }

  private chain(step: () => Promise<void>): void {
    this.writing = this.writing.then(step).catch((error) => console.error("Faro: memory:", error));
  }

  /** The whole store, written to a temp file and renamed over the old one. */
  private rewrite(): void {
    if (!this.file) return;
    const file = this.file;
    this.chain(async () => {
      // Only what the rewrite has actually put on disk may be skipped by a later append. Setting this
      // before the write would lose a record for good when the write fails (a full disk, a locked file).
      const folded = this.seq;
      const snapshot = this.list;
      await writeFileAtomic(file, snapshot.length ? `${snapshot.map(toLine).join("\n")}\n` : "");
      this.persisted = Math.max(this.persisted, folded);
      this.fileLines = snapshot.length;
      this.fileBytes = snapshot.reduce((sum, r) => sum + lineBytes(r), 0);
    });
  }

  private append(record: MemoryRecord, seq: number): void {
    if (!this.file) return;
    const file = this.file;
    this.chain(async () => {
      if (seq <= this.persisted) return;
      await mkdir(dirname(file), { recursive: true });
      await appendFile(file, `${toLine(record)}\n`, "utf8");
      this.fileLines += 1;
      this.fileBytes += lineBytes(record);
      if (this.fileLines > this.maxRecords * SLACK || this.fileBytes > this.maxBytes * SLACK) this.rewrite();
    });
  }

  /**
   * Keeps a record. One with an id already held is left as it is, unless `replace` says the new one
   * stands in for it (a council's decision gets its ADR's file). Returns whether anything changed.
   */
  async add(record: MemoryRecord, opts: { replace?: boolean } = {}): Promise<boolean> {
    await this.ready();
    const prior = this.byId.get(record.id);
    if (prior && !opts.replace) return false;
    if (prior) {
      this.list = this.list.filter((r) => r !== prior);
      this.bytes -= lineBytes(prior);
    }
    this.list.push(record);
    this.byId.set(record.id, record);
    this.bytes += lineBytes(record);
    while (this.list.length > this.maxRecords || (this.bytes > this.maxBytes && this.list.length > 1)) {
      const old = this.list.shift()!;
      this.byId.delete(old.id);
      this.bytes -= lineBytes(old);
    }
    const seq = ++this.seq;
    if (prior) this.rewrite();
    else this.append(record, seq);
    return true;
  }

  async forget(id: string): Promise<boolean> {
    await this.ready();
    const hit = this.byId.get(id);
    if (!hit) return false;
    this.list = this.list.filter((r) => r !== hit);
    this.byId.delete(id);
    this.bytes -= lineBytes(hit);
    this.seq++;
    this.rewrite();
    return true;
  }

  /** Everything of one project. Returns how many records went. */
  async forgetProject(project: string): Promise<number> {
    await this.ready();
    const keep = this.list.filter((r) => r.project !== project);
    const removed = this.list.length - keep.length;
    if (!removed) return 0;
    this.list = keep;
    this.byId = new Map(keep.map((r) => [r.id, r]));
    this.bytes = keep.reduce((sum, r) => sum + lineBytes(r), 0);
    this.seq++;
    this.rewrite();
    return removed;
  }

  async stats(): Promise<StoreStats> {
    await this.ready();
    const kinds: Record<MemoryKind, number> = { turn: 0, note: 0, decision: 0, rule: 0 };
    const projects = new Map<string, StoreStats["projects"][number]>();
    for (const r of this.list) {
      kinds[r.kind]++;
      const root = r.root ?? r.cwd;
      const p = projects.get(r.project) ?? { project: r.project, root, name: projectName(root), count: 0, notes: 0, last: "" };
      p.count++;
      if (r.kind === "note" || r.kind === "decision") p.notes++;
      if (r.at > p.last) {
        p.last = r.at;
        p.root = root;
        p.name = projectName(root);
      }
      projects.set(r.project, p);
    }
    return { total: this.list.length, bytes: this.bytes, kinds, projects: [...projects.values()].sort((a, b) => b.last.localeCompare(a.last)) };
  }
}

export const memory = new MemoryStore();

// ── Which project a folder belongs to ─────────────────────────────────────────────────────────

export type ProjectId = { project: string; root: string };

const PROJECT_TTL_MS = 5 * 60_000;
const projectCache = new Map<string, { id: ProjectId; at: number }>();

/**
 * The repository a folder belongs to, the same for every worktree of it: the parent of git's
 * common directory. A folder outside git is its own project.
 */
export async function projectOf(cwd: string, now: () => number = Date.now): Promise<ProjectId> {
  const key = projectKey(cwd);
  const hit = projectCache.get(key);
  if (hit && now() - hit.at < PROJECT_TTL_MS) return hit.id;
  let root: string | null = null;
  try {
    let out: string;
    try {
      out = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { timeout: 5000 });
    } catch (error) {
      // Git before 2.31 has no --path-format; its answer is relative to the folder.
      if (!String(error).includes("path-format")) throw error;
      out = resolve(cwd, (await git(cwd, ["rev-parse", "--git-common-dir"], { timeout: 5000 })).trim());
    }
    root = projectFromCommonDir(out);
    if (!root) {
      // A bare repository or a submodule: its work tree is the project.
      const top = (await git(cwd, ["rev-parse", "--show-toplevel"], { timeout: 5000 })).trim();
      root = top || null;
    }
  } catch {
    root = null;
  }
  const id: ProjectId = { project: projectKey(root ?? cwd), root: root ?? cwd };
  projectCache.set(key, { id, at: now() });
  if (projectCache.size > 200) projectCache.delete(projectCache.keys().next().value as string);
  return id;
}

/** For tests: forget what was learned about folders. */
export function resetProjects(): void {
  projectCache.clear();
}

// ── MemGuard: the files a note is about, hashed ──────────────────────────────────────────────

/** A file past this is not hashed: a note about a 50 MB fixture is not worth reading it twice. */
export const HASH_MAX_BYTES = 2 * 1024 * 1024;
/** Files hashed at once on a recall. */
const HASH_CONCURRENCY = 6;

/**
 * The sha256 of a file inside `cwd`, or null when it is missing, too large, not a file, or (through
 * `..`, an absolute path or a symlink) outside `cwd`. Never throws.
 */
export async function hashFileIn(cwd: string, file: string, maxBytes = HASH_MAX_BYTES): Promise<string | null> {
  if (!cwd || !file || isAbsolute(file) || /^[A-Za-z]:/.test(file)) return null;
  try {
    const root = await realpath(cwd);
    const real = await realpath(resolve(root, file));
    const rootKey = normPath(root);
    const realKey = normPath(real);
    if (realKey !== rootKey && !realKey.startsWith(`${rootKey}/`)) return null;
    const handle = await open(real, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > maxBytes) return null;
      const data = await handle.readFile();
      return createHash("sha256").update(data).digest("hex");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** The current hash of each file (null when gone or out of reach), a few at a time. */
export async function hashFiles(cwd: string, files: readonly string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const queue = [...new Set(files)].slice(0, 64);
  const work = async () => {
    for (let f = queue.shift(); f !== undefined; f = queue.shift()) out[f] = await hashFileIn(cwd, f);
  };
  await Promise.all(Array.from({ length: Math.min(HASH_CONCURRENCY, queue.length) }, work));
  return out;
}

/** A record with the hash of each of its files that can be read now; one with none comes back as it was. */
export async function withFileHashes(record: MemoryRecord, cwd: string, now: () => number = Date.now): Promise<MemoryRecord> {
  if (!record.files.length) return record;
  const found = await hashFiles(cwd, record.files);
  const hashes: Record<string, string> = {};
  for (const [f, h] of Object.entries(found)) if (h) hashes[f] = h;
  if (!Object.keys(hashes).length) return record;
  return cleanRecord({ ...record, hashes, verifiedAt: now() });
}

/**
 * Search hits checked against the files as they are now: a hit whose file changed is marked stale and
 * placed after the fresh ones, or dropped with `freshOnly`. Only records of `project` are checked,
 * in `cwd` (the recalling agent's folder); others pass as they are.
 */
export async function guardHits(hits: readonly Hit[], cwd: string, opts: { project: string | null; freshOnly?: boolean }): Promise<Hit[]> {
  const mine = hits.filter((h) => h.record.hashes && (!opts.project || h.record.project === opts.project));
  if (!mine.length) return [...hits];
  const current: CurrentHashes = await hashFiles(cwd, filesToVerify(mine.map((h) => h.record)));
  const checked = new Set(mine);
  return annotateStaleNotes(hits, current, { freshOnly: opts.freshOnly, meta: (h) => (checked.has(h) ? h.record : {}) }).map((g) =>
    g.stale ? { ...g.entry, stale: true, score: g.entry.score * 0.5 } : g.entry,
  );
}

// ── Agent tools ───────────────────────────────────────────────────────────────────────────────

/** The one line in an agent's instructions: static, so the prompt cache stays warm. */
export const MEMORY_NOTE = "- `faro_recall` searches what earlier threads in this project asked, found and decided; use it before re-deriving something. `faro_note` leaves a finding for the next agent.";

/** One thread may leave this many notes: a runaway agent must not push the project's real history out. */
export const NOTES_PER_THREAD = 10;
/** Threads whose note count is remembered. Past this the oldest is forgotten (a thread may then leave ten more). */
const NOTES_THREADS = 2000;

export type MemoryToolDeps = {
  store: MemoryStore;
  /** Whether the setting is still on: an agent opened before it was turned off keeps its tools until it reopens. */
  enabled: () => Promise<boolean>;
  project?: (cwd: string) => Promise<ProjectId>;
};

/** `faro_recall` and `faro_note`, for the lead and for delegated threads. */
export function memoryTools(deps: MemoryToolDeps): AgentToolDefinition[] {
  const projectFor = deps.project ?? projectOf;
  const notes = new Map<string, number>();
  return [
    defineAgentTool({
      name: "faro_recall",
      title: "Recall earlier threads",
      description:
        "Searches what earlier threads in this project asked, found and decided (and the notes they left). Use it before re-deriving something: a fix, a decision, why a file is the way it is. Words in the question are matched, not meaning, so use the names a thread would have used. What it returns is from earlier threads and may be out of date: check it against the code before relying on it.",
      input: z.object({
        query: z.string().min(1).max(300).describe("Words to look for: a file, a function, an error, a decision"),
        limit: z.number().int().min(1).max(8).optional().describe("How many results, 1 to 8 (default 5)"),
        everywhere: z.boolean().optional().describe("Search every project, not only this one"),
        freshOnly: z.boolean().optional().describe("Leave out notes about files that changed since they were written"),
      }),
      async execute({ query, limit, everywhere, freshOnly }, { agent }) {
        if (!(await deps.enabled())) return { text: "Project memory is turned off in Faro's settings." };
        const here = (await projectFor(agent.cwd)).project;
        const project = everywhere ? null : here;
        const want = limit ?? 5;
        // A few more than shown, so a fresh one can take the place of a stale one.
        const found = searchMemory(await deps.store.records(), query, { project, limit: Math.min(16, want * 2) });
        const hits = (await guardHits(found, agent.cwd, { project: here, freshOnly: !!freshOnly })).slice(0, want);
        return { text: recallText(hits, { everywhere: !!everywhere }) };
      },
    }),
    defineAgentTool({
      name: "faro_note",
      title: "Leave a note for the next agent",
      description:
        "Leaves a short finding the next agent in this project should know: a trap, a decision and why, where something lives, what you ruled out. One or two sentences, up to 500 characters; leave nothing the code or git history already says.",
      input: z.object({
        text: z.string().min(3).max(CAPS.note).describe("The finding"),
        files: z.array(z.string().min(1).max(CAPS.file)).max(CAPS.files).optional().describe("Files it is about, relative to the repo"),
      }),
      async execute({ text, files }, { agent }) {
        if (!(await deps.enabled())) return { text: "Project memory is turned off in Faro's settings." };
        const left = notes.get(agent.id) ?? 0;
        if (left >= NOTES_PER_THREAD) return { text: `This thread already left ${NOTES_PER_THREAD} notes. Keep the ones that matter.`, isError: true };
        const project = await projectFor(agent.cwd);
        const made = noteRecord({ text, ...(files ? { files } : {}), agent, project });
        if (!made) return { text: "Nothing to note.", isError: true };
        // MemGuard: the content of each file it names, so a later recall can tell when the note went stale.
        const record = await withFileHashes(made, agent.cwd);
        if (await deps.store.add(record)) {
          // The count is per thread, and a daemon may see thousands: keep the map bounded.
          if (!notes.has(agent.id) && notes.size >= NOTES_THREADS) notes.delete(notes.keys().next().value as string);
          notes.set(agent.id, left + 1);
        }
        return { text: "Noted for the next agent in this project." };
      },
    }),
  ];
}
