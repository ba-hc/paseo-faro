/**
 * What Mission Control keeps on disk (1.12 C): the event log of who told whom what and what Faro
 * answered for you, and each project's `.faro/CREW.md`, the plain rules every thread reads.
 *
 * The log lives in Faro's own folder (`~/.paseo/faro-events.jsonl`), not in a repo: Mission spans
 * projects, and message text doesn't belong next to the code. CREW.md does live in the repo, so a
 * pull or a stranger's commit can change it; since its lines go into agents' system prompts, a
 * rule is only read once its file matches what you last saved here (the same stance as
 * `.faro/config.json` in trust.ts). Anything else waits for you to look at it and save.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { PaseoApi } from "./paseo";
import { writeFileAtomic } from "./atomic";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import { redactSecrets } from "../shared/redact";
import { CREW_FILE, CREW_MAX_BYTES, TALK_TEXT_MAX, cleanEvent, cleanRules, decisionEvent, eventToLine, formatCrew, parseCrew, parseEvents, type Decision, type TalkEvent, type TalkKind } from "../shared/mission";

// ── The event log ─────────────────────────────────────────────────────────────────────────────

const RING = 600;
const FILE_MAX_BYTES = 1_000_000;
const KEEP_LINES = 500;
/** The same line twice inside this is one event: a hook that fires twice must not draw two arrows. */
const DUP_MS = 2_000;

export type NewEvent = { kind: TalkKind; from: string; to: string; text?: string; fn?: string | null; tn?: string | null; rule?: string | null; proj?: string | null; cwd?: string | null; at?: string };

export class EventLog {
  private file: string | null = null;
  private ring: TalkEvent[] = [];
  private size = 0;
  private writing: Promise<void> = Promise.resolve();
  loaded: Promise<void> = Promise.resolve();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Keep the log in `file`; until then (tests) it is memory only. */
  enable(file: string): Promise<void> {
    this.file = file;
    this.loaded = (async () => {
      try {
        const text = await readFile(file, "utf8");
        this.size = Buffer.byteLength(text);
        const old = parseEvents(text);
        this.ring = [...old, ...this.ring].slice(-RING);
      } catch {
        // No log yet.
      }
    })();
    return this.loaded;
  }

  get path(): string {
    return this.file ?? "";
  }

  /** Records one event. Secrets are masked first; an empty or repeated one is dropped. Returns what was kept. */
  add(input: NewEvent): TalkEvent | null {
    const at = input.at ?? new Date(this.now()).toISOString();
    const mask = (s: string | null | undefined) => (s ? redactSecrets(s) : undefined);
    const event = cleanEvent({ at, kind: input.kind, from: input.from, to: input.to, text: mask(input.text)?.slice(0, TALK_TEXT_MAX * 2), fn: mask(input.fn), tn: mask(input.tn), rule: mask(input.rule), proj: input.proj, cwd: input.cwd });
    if (!event) return null;
    const last = this.ring[this.ring.length - 1];
    if (last && last.kind === event.kind && last.from === event.from && last.to === event.to && last.text === event.text && Date.parse(event.at) - Date.parse(last.at) < DUP_MS) return null;
    this.ring.push(event);
    if (this.ring.length > RING) this.ring.splice(0, this.ring.length - RING);
    this.persist(event);
    return event;
  }

  /** What Faro answered without you. */
  decide(d: Decision): TalkEvent | null {
    const e = decisionEvent(d, new Date(this.now()).toISOString());
    return e.text ? this.add({ kind: "decision", from: e.from, to: e.to, text: e.text, tn: e.tn ?? null, rule: e.rule ?? null, proj: e.proj ?? null, cwd: e.cwd ?? null }) : null;
  }

  /** The newest `limit` events, oldest first. */
  recent(limit: number, kind: "all" | "decision" = "all"): TalkEvent[] {
    const list = kind === "decision" ? this.ring.filter((e) => e.kind === "decision") : this.ring;
    return list.slice(-Math.max(1, limit));
  }

  /** Waits for what was queued to reach the disk (tests, shutdown). */
  flush(): Promise<void> {
    return this.writing;
  }

  private persist(event: TalkEvent): void {
    const file = this.file;
    if (!file) return;
    const line = `${eventToLine(event)}\n`;
    this.writing = this.writing
      .then(async () => {
        await mkdir(join(file, ".."), { recursive: true });
        await appendFile(file, line, "utf8");
        this.size += Buffer.byteLength(line);
        if (this.size > FILE_MAX_BYTES) {
          // Rewritten from memory: the newest lines, which are the ring's tail.
          const keep = this.ring.slice(-KEEP_LINES);
          const text = `${keep.map(eventToLine).join("\n")}\n`;
          await writeFileAtomic(file, text);
          this.size = Buffer.byteLength(text);
        }
      })
      .catch((error) => console.error("Faro: event log:", error));
  }
}

export const eventLog = new EventLog();

// ── CREW.md ───────────────────────────────────────────────────────────────────────────────────

const TRUST = "crewTrust";

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

function trusted(): Record<string, string> {
  return { ...((faroState.get(TRUST) as unknown as Record<string, string> | undefined) ?? {}) };
}

const fileOf = (root: string): string => join(root, CREW_FILE);

export type CrewFile = { exists: boolean; text: string; rules: string[]; /** Over the size limit: not read at all. */ big: boolean };

/** The file as it is now; absent reads as no rules. */
export async function readCrewFile(root: string): Promise<CrewFile> {
  if (!root || !isAbsolute(root)) return { exists: false, text: "", rules: [], big: false };
  const path = fileOf(root);
  try {
    const info = await stat(path);
    if (!info.isFile()) return { exists: false, text: "", rules: [], big: false };
    if (info.size > CREW_MAX_BYTES) return { exists: true, text: "", rules: [], big: true };
    const text = await readFile(path, "utf8");
    return { exists: true, text, rules: parseCrew(text), big: false };
  } catch {
    return { exists: false, text: "", rules: [], big: false };
  }
}

export type CrewView = { path: string; exists: boolean; rules: string[]; /** It differs from what you last saved here. */ changed: boolean };

export async function crewView(root: string): Promise<CrewView> {
  const f = await readCrewFile(root);
  const saved = trusted()[normPath(root)];
  return { path: root ? fileOf(root) : CREW_FILE, exists: f.exists, rules: f.rules, changed: f.exists && (f.big || !saved || saved !== digest(f.text)) };
}

/** Writes the rules and marks the file as yours. Returns how many rules it holds. */
export async function saveCrew(root: string, rules: readonly string[]): Promise<number> {
  if (!root || !isAbsolute(root)) throw new Error("The project folder must be an absolute path.");
  const list = cleanRules(rules);
  const text = formatCrew(list);
  if (Buffer.byteLength(text) > CREW_MAX_BYTES) throw new Error("That is too long for CREW.md. Shorten the rules.");
  await mkdir(join(root, ".faro"), { recursive: true });
  await writeFileAtomic(fileOf(root), text);
  const all = trusted();
  all[normPath(root)] = digest(text);
  faroState.set(TRUST, all);
  return list.length;
}

/** The rules agents may read: only a file that is exactly what you last saved. */
export async function trustedRules(root: string): Promise<string[]> {
  const f = await readCrewFile(root);
  if (!f.exists || f.big || !f.rules.length) return [];
  return trusted()[normPath(root)] === digest(f.text) ? f.rules : [];
}

// ── Which project a thread belongs to ─────────────────────────────────────────────────────────

const ROOT_TTL_MS = 10 * 60_000;

/** A workspace's project root, cached a few minutes: a worktree reads the rules of its repo. */
export class Roots {
  private cache = new Map<string, { root: string; at: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  async of(paseo: PaseoApi, workspaceId: string | null | undefined, cwd: string): Promise<string> {
    if (!workspaceId) return cwd;
    const hit = this.cache.get(workspaceId);
    if (hit && this.now() - hit.at < ROOT_TTL_MS) return hit.root;
    let root = hit?.root ?? cwd;
    try {
      const ws = (await paseo.workspaces.ref(workspaceId).refresh()) as { projectRootPath?: string } | null;
      if (ws?.projectRootPath) root = ws.projectRootPath;
    } catch {
      // Keep what is known; the folder itself is the fallback.
    }
    this.cache.set(workspaceId, { root, at: this.now() });
    if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value as string);
    return root;
  }
}

const RELOAD_MAX = 40;

/**
 * Reopens the idle threads of a project so they read CREW.md now. A thread at work is left alone
 * (reloading interrupts its turn), and so is one waiting on a permission. Only from your tap.
 */
export async function rereadIdle(paseo: PaseoApi, roots: Roots, root: string): Promise<{ reloaded: number; working: number }> {
  let reloaded = 0;
  let working = 0;
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries as Array<Record<string, unknown>>) {
      const a = (entry.agent ?? entry) as { id: string; cwd?: string; workspaceId?: string | null; background?: boolean; status?: string; pendingPermissions?: unknown[] };
      if (a.background || !a.cwd) continue;
      if (normPath(await roots.of(paseo, a.workspaceId, a.cwd)) !== normPath(root)) continue;
      if (a.status === "running" || a.status === "initializing" || (a.pendingPermissions?.length ?? 0) > 0) {
        working++;
        continue;
      }
      if (reloaded >= RELOAD_MAX) continue;
      try {
        await paseo.agents.ref(a.id).reload();
        reloaded++;
      } catch (error) {
        console.error("Faro: reread CREW.md:", error instanceof Error ? error.message : error);
      }
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return { reloaded, working };
}
