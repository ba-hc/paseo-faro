/**
 * The ring of turn checkpoints behind "Restore files" for any turn, "Branch from here", and the
 * undo after a restore. Each turn already leaves a silent checkpoint (HEAD and, when the tree was
 * dirty, a dangling stash commit; see `guard.ts`); this keeps the last ten on the agent, pinned
 * under refs/faro/ so git's gc can't take them, with what you asked.
 *
 * Restoring puts the tracked files back as they were before that turn (what is there now is saved
 * as a stash, so it can come back) and hands your prompt back to the composer. Files the turn
 * created stay put unless you ask for them to go (`removeCreated`): then they are moved into a
 * trash folder inside .git, and Undo puts them back (see created.ts). Nothing here calls a model,
 * and nothing runs unless you tap it.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import { CHECKPOINT_META, DELEGATED_BY, ROUTE_META, type FaroValues } from "../shared/contracts";
import { normPath } from "../shared/path";
import {
  BRANCH_KIND,
  BRANCH_META,
  RESTORED_KIND,
  RING_META,
  checkpointBelongs,
  clearRestored,
  markRestored,
  nextTurnNumber,
  pushRing,
  readRing,
  type RingEntry,
} from "../shared/turns";
import { REMOVE_MAX, createdSince, moveToTrash, putBack, seeing, summary, untrackedNow, type Seen, type Trash } from "./created";
import { PartialRewind, changedSince, checkpointAlive, commitsSince, currentBranch, pinCheckpoint, readCheckpoint, rewindTo, rewindWithUndo, unpinCheckpoint, type Checkpoint } from "./guard";
import { git } from "./git";
import { invalidateCheck } from "./check";
import { contextOf } from "./limits";
import { turnEntries, type TurnEntry } from "./turns";

type RingAgent = {
  id: string;
  cwd: string;
  title?: string | null;
  background?: boolean;
  parentAgentId?: string | null;
  workspaceId?: string | null;
  metadata?: Readonly<Record<string, unknown>> | null;
};

type Snap = RingAgent & { status?: string; provider?: string; model?: string | null; thinkingOptionId?: string | null; currentModeId?: string | null };

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The name of a turn's pin: unique per agent and checkpoint. */
const pinName = (agentId: string, at: string) => `${agentId.slice(0, 8)}/${at.replace(/[^0-9]/g, "").slice(0, 17)}`;

/** Metadata values must be plain JSON. */
const plain = <T>(v: T): never => JSON.parse(JSON.stringify(v)) as never;

export type TurnRow = { id: string; n: number; at: string; prompt: string; files: number; commits: number; restored: boolean; elsewhere: boolean; created: { count: number; paths: string[] } | null };

export class Rewinds {
  private chains = new Map<string, Promise<unknown>>();
  /** What you asked in the turn that just began, per agent: read once at its start, used when it ends. */
  private asks = new Map<string, { turnId: string | null; text: string }>();
  /**
   * What an undo needs, per agent: the tree before the last restore, and the created files it moved
   * to the trash. In memory, with the stash and the trash folder as the lasting fallback.
   */
  private undos = new Map<string, { cp: Checkpoint | null; at: string; trash: Trash | null }>();

  private chain<T>(id: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(id) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    const settled = next.catch(() => undefined);
    this.chains.set(id, settled);
    void settled.then(() => {
      if (this.chains.get(id) === settled) this.chains.delete(id);
    });
    return next;
  }

  /** A turn Faro keeps a checkpoint for: the agent you talk to, not a thread, helper or seat. */
  topLevel(agent: RingAgent): boolean {
    return !agent.background && !agent.parentAgentId && typeof agent.metadata?.[DELEGATED_BY] !== "string";
  }

  /**
   * A turn began: remembers what you asked, from the newest entry of the chat (one small read). The
   * user's message is the last thing in the chat when a turn starts; if it isn't there yet, nothing
   * is kept and the end of the turn reads the turn instead.
   */
  async began(paseo: PaseoApi, agent: RingAgent, turnId: string | null): Promise<void> {
    if (!this.topLevel(agent)) return;
    try {
      const page = await paseo.agents.ref(agent.id).timeline.refetch({ direction: "tail", limit: 1 });
      const last = (page.entries as unknown as TurnEntry[]).at(-1);
      if (last?.item.type === "user_message" && last.item.text?.trim()) this.asks.set(agent.id, { turnId, text: last.item.text });
      else this.asks.delete(agent.id);
    } catch {
      this.asks.delete(agent.id);
    }
  }

  /**
   * After a turn: files this turn's checkpoint (taken when it began) in the ring, with what you
   * asked. Skipped when the turn left none, or when a newer turn already began and replaced it.
   */
  async capture(paseo: PaseoApi, agent: RingAgent, turnId: string | null, startedAt: number | null, values: FaroValues | null, endedAt = Date.now(), given?: readonly TurnEntry[]): Promise<RingEntry | null> {
    if (values?.guardTurns === false || !this.topLevel(agent) || !agent.cwd) return null;
    return this.chain(agent.id, async () => {
      const ref = paseo.agents.ref(agent.id);
      const snap = (await ref.refresh().catch(() => null))?.agent as Snap | undefined;
      const cp = readCheckpoint(snap?.metadata?.[CHECKPOINT_META]);
      if (!snap || !cp || cp.branch === undefined || !checkpointBelongs(cp.at, startedAt, endedAt)) return null;
      // What you asked comes from the read made when the turn began (one tiny entry); the whole
      // turn is read only when that found nothing. How many files it changed comes from git.
      const began = this.asks.get(agent.id);
      this.asks.delete(agent.id);
      let ask = given ? (given.find((e) => e.item.type === "user_message" && e.item.text?.trim())?.item.text ?? "") : began && began.turnId === turnId ? began.text : "";
      if (!ask && !given) ask = (await turnEntries(paseo, agent.id, turnId).catch(() => [] as TurnEntry[])).find((e) => e.item.type === "user_message" && e.item.text?.trim())?.item.text ?? "";
      const files = await changedSince(cp);
      const ring = readRing(snap.metadata);
      const entry: RingEntry = {
        id: turnId ?? cp.at,
        n: nextTurnNumber(ring),
        at: cp.at,
        p: clip(oneLine(ask), 160),
        head: cp.head,
        stash: cp.stash,
        branch: cp.branch,
        cwd: cp.cwd,
        files,
        ...(cp.untracked ? { u: cp.untracked } : {}),
      };
      try {
        await pinCheckpoint(cp, pinName(agent.id, cp.at));
      } catch (error) {
        // Without the pin the entry still works until git's gc runs; say so and carry on.
        console.error("Faro: pin checkpoint:", error);
      }
      const next = pushRing(ring, entry);
      // Save the ring first: if this write fails, the old ring still names the pins that a retry needs.
      await ref.setMetadata({ [RING_META]: plain(next.ring) });
      for (const d of next.dropped) await unpinCheckpoint(d.cwd, pinName(agent.id, d.at)).catch((error) => console.error("Faro: unpin checkpoint:", error));
      return entry;
    });
  }

  /** The folders other agents are working in, and by whom: a restore here could take their edits with it. */
  private async others(paseo: PaseoApi, agent: Snap): Promise<string[]> {
    const out: string[] = [];
    try {
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const e of page.entries) {
          const a = e.agent as Snap;
          if (a.id !== agent.id && a.status === "running" && a.cwd && normPath(a.cwd) === normPath(agent.cwd)) out.push(a.title?.trim() || a.id.slice(0, 8));
        }
        cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor);
    } catch (error) {
      console.error("Faro: other agents:", error);
    }
    return out;
  }

  /** The turns Faro kept, newest last, with what a restore to each would move. */
  async list(paseo: PaseoApi, agentId: string): Promise<{ turns: TurnRow[]; shared: string[]; busy: boolean }> {
    const snap = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as Snap | undefined;
    if (!snap) return { turns: [], shared: [], busy: false };
    const ring = readRing(snap.metadata);
    const here = ring.length ? await currentBranch(ring.at(-1)!.cwd).catch(() => null) : null;
    // What is untracked now is read once per folder, and each file's time once: ten turns share them.
    const reads = new Map<string, { now: Promise<string[] | null>; seen: Seen }>();
    const created = (e: RingEntry) => {
      if (!e.u) return Promise.resolve(null);
      const r = reads.get(e.cwd) ?? { now: untrackedNow(e.cwd), seen: seeing(e.cwd) };
      reads.set(e.cwd, r);
      return r.now.then((now) => createdSince(e.cwd, e.at, e.u, now, r.seen)).then(summary, () => null);
    };
    const turns = await Promise.all(
      ring.map(
        async (e): Promise<TurnRow> => ({ id: e.id, n: e.n, at: e.at, prompt: e.p, files: e.files, commits: await commitsSince(e.cwd, e.head), restored: !!e.r, elsewhere: here !== e.branch, created: await created(e) }),
      ),
    );
    return { turns, shared: turns.length ? await this.others(paseo, snap) : [], busy: snap.status === "running" || snap.status === "initializing" };
  }

  /** Your prompt for a turn, in full: from the chat when it is still there, the shortened one otherwise. */
  private async promptOf(paseo: PaseoApi, agentId: string, e: RingEntry): Promise<string | null> {
    try {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 40, wholeTurns: true });
      const hit = (page.entries as unknown as TurnEntry[]).find((x) => x.turnId === e.id && x.item.type === "user_message" && x.item.text?.trim());
      if (hit?.item.text) return hit.item.text.trim();
    } catch {
      // The short one still helps.
    }
    return e.p || null;
  }

  /**
   * Moves the files a turn created out of the folder, into the trash (see created.ts). Never throws:
   * what it did not do, it says. Run after the tracked files are back, so what a commit of the turn
   * added is gone already and only what is still untracked is left to move.
   */
  private async takeOut(entry: RingEntry): Promise<{ removed: number; note: string; trash: Trash | null }> {
    const files = (n: number) => (n === 1 ? "1 file" : `${n} files`);
    try {
      const created = await createdSince(entry.cwd, entry.at, entry.u);
      if (created === null) return { removed: 0, note: "Faro can't tell which files that turn created, so it left them.", trash: null };
      if (!created.length) return { removed: 0, note: "", trash: null };
      if (created.length > REMOVE_MAX) return { removed: 0, note: `That turn created ${files(created.length)}. Faro moves at most ${REMOVE_MAX} at a time, so it left them.`, trash: null };
      const r = await moveToTrash(entry.cwd, created, `turn${entry.n}`);
      const kept = r.failed.length ? ` ${files(r.failed.length)} couldn't be moved and stayed.` : "";
      if (!r.trash) return { removed: 0, note: `None of the ${files(created.length)} the turn created could be moved: they stayed.`, trash: null };
      return { removed: r.moved.length, note: `Moved ${files(r.moved.length)} the turn created to ${r.trash.dir}; Undo puts ${r.moved.length === 1 ? "it" : "them"} back.${kept}`, trash: r.trash };
    } catch (error) {
      return { removed: 0, note: `Couldn't move the files the turn created: ${error instanceof Error ? error.message : String(error)}`, trash: null };
    }
  }

  /**
   * Puts the tracked files back as they were before a turn, or undoes the last restore. A turn
   * that began on another branch than the one checked out now is refused (see `rewindTo`), and so
   * is a restore while another agent works in the same folder, unless `force`. With
   * `removeCreated` the files the turn created go too (to the trash, and Undo brings them back);
   * a turn Faro kept no list of untracked files for has none to remove.
   */
  async restore(paseo: PaseoApi, agentId: string, turnId: string, action: "restore" | "undo", force = false, removeCreated = false): Promise<{ ok: boolean; message: string; prompt: string | null; undo: boolean; needsForce?: boolean; removed?: number }> {
    return this.chain(agentId, async () => {
      const ref = paseo.agents.ref(agentId);
      const snap = (await ref.refresh().catch(() => null))?.agent as Snap | undefined;
      if (!snap) return { ok: false, message: "That agent is gone.", prompt: null, undo: false };
      if (snap.status === "running" || snap.status === "initializing") return { ok: false, message: "It's working. Wait for the turn to end, or stop it first.", prompt: null, undo: this.undos.has(agentId) };
      const ring = readRing(snap.metadata);
      if (action === "undo") {
        const u = this.undos.get(agentId);
        if (!u) return { ok: false, message: "Nothing to undo. The tree before the restore is in git stash list, as \"Faro: before rewind\".", prompt: null, undo: false };
        try {
          const message = u.cp ? (await rewindTo(u.cp)).replace("Rewound to before the turn.", "Back as it was before the restore.") : "Back as it was before the restore.";
          // The files are back already: a failed mark is a stale badge, not a failed undo.
          await ref.setMetadata({ [RING_META]: plain(clearRestored(ring, u.at)) }).catch((error: unknown) => console.error("Faro: undo mark:", error));
          this.undos.delete(agentId);
          await ref.timeline.append({ type: "plugin", id: `restored-${Date.now()}`, kind: RESTORED_KIND, version: 1, data: { at: new Date().toISOString(), turn: null, files: 0, undone: true } }).catch(() => undefined);
          const folder = u.cp?.cwd ?? u.trash?.cwd;
          if (folder) invalidateCheck(folder);
          // The created files the restore moved out come back too, never over a file that is there now.
          let again = "";
          if (u.trash) {
            const n = u.trash.files.length;
            const back = await putBack(u.trash).catch(() => ({ back: 0, left: u.trash!.files }));
            again = ` Put back ${back.back === 1 ? "1 file" : `${back.back} files`} the turn created.`;
            if (back.left.length) again += ` ${back.left.length} of ${n} couldn't come back (a file is there now, or the trash was cleared): they are in ${u.trash.dir}.`;
          }
          return { ok: true, message: `${message}${again}`, prompt: null, undo: false };
        } catch (error) {
          return { ok: false, message: `Undo failed: ${error instanceof Error ? error.message : String(error)}`, prompt: null, undo: true };
        }
      }
      const entry = ring.find((e) => e.id === turnId);
      if (!entry) return { ok: false, message: "That turn is no longer kept.", prompt: null, undo: this.undos.has(agentId) };
      const cp: Checkpoint = { at: entry.at, head: entry.head, stash: entry.stash, cwd: entry.cwd, branch: entry.branch };
      const shared = await this.others(paseo, snap);
      if (shared.length && !force) return { ok: false, needsForce: true, message: `${shared.map((s) => `"${s}"`).join(", ")} is working in this folder. Restoring could take its edits with it.`, prompt: null, undo: this.undos.has(agentId) };
      if (!(await checkpointAlive(cp))) return { ok: false, message: "Git no longer has that checkpoint.", prompt: null, undo: this.undos.has(agentId) };
      const at = new Date().toISOString();
      try {
        const done = await rewindWithUndo(cp);
        // A partial restore (below) never reaches the removal: the tree isn't what the turn began with.
        const out = removeCreated ? await this.takeOut(entry) : null;
        if (done.undo || out?.trash) this.undos.set(agentId, { cp: done.undo, at, trash: out?.trash ?? null });
        else this.undos.delete(agentId);
        // The files moved already: losing the mark only leaves them looking unrestored, so never
        // report the restore itself as failed for it (the undo below stays available).
        await ref.setMetadata({ [RING_META]: plain(markRestored(ring, turnId, at)) }).catch((e: unknown) => console.error("Faro: restored mark:", e));
        await ref.timeline.append({ type: "plugin", id: `restored-${at}`, kind: RESTORED_KIND, version: 1, data: { at, turn: entry.n, files: entry.files } }).catch((e: unknown) => console.error("Faro: restored mark:", e));
        invalidateCheck(cp.cwd);
        return {
          ok: true,
          message: out?.note ? `${done.message} ${out.note}` : done.message,
          prompt: await this.promptOf(paseo, agentId, entry),
          undo: !!done.undo || !!out?.trash,
          ...(out ? { removed: out.removed } : {}),
        };
      } catch (error) {
        if (error instanceof PartialRewind) {
          invalidateCheck(cp.cwd);
          return { ok: false, message: `Restored only partly. ${error.message}`, prompt: null, undo: false };
        }
        return { ok: false, message: `Restore failed: ${error instanceof Error ? error.message : String(error)}`, prompt: null, undo: this.undos.has(agentId) };
      }
    });
  }

  // ── Branch from here ──

  /**
   * A new thread from a turn: its own worktree, with the tree as it was before that turn, and the
   * same model. It gets a note of what was asked so far, not the real context (the label says so),
   * and starts no turn: you write its first message. The old thread is untouched.
   */
  async branch(paseo: PaseoApi, agentId: string, turnId: string): Promise<{ ok: boolean; message: string; agentId: string | null }> {
    const ref = paseo.agents.ref(agentId);
    const snap = (await ref.refresh().catch(() => null))?.agent as Snap | undefined;
    if (!snap) return { ok: false, message: "That agent is gone.", agentId: null };
    const ring = readRing(snap.metadata);
    const i = ring.findIndex((e) => e.id === turnId);
    const entry = ring[i];
    if (!entry) return { ok: false, message: "That turn is no longer kept.", agentId: null };
    const cp: Checkpoint = { at: entry.at, head: entry.head, stash: entry.stash, cwd: entry.cwd, branch: entry.branch };
    if (!(await checkpointAlive(cp))) return { ok: false, message: "Git no longer has that checkpoint.", agentId: null };
    const projectId = await projectFor(paseo, snap.cwd);
    if (!projectId) return { ok: false, message: `${snap.cwd} isn't a Paseo project yet: open it once in Paseo.`, agentId: null };
    const title = snap.title?.trim() || agentId.slice(0, 8);
    const ws = (await paseo.workspaces.create({ source: { kind: "worktree", cwd: snap.cwd, projectId, action: "branch-off" }, title: `Branch · ${title}`.slice(0, 70) } as never)) as unknown as {
      id: string;
      directory?: string | null;
      current?: () => { directory?: string | null } | null;
      agents: { create(o: unknown): Promise<{ id: string }> };
    };
    const dir = ws.directory ?? ws.current?.()?.directory ?? null;
    try {
      if (!dir) throw new Error("Paseo made the worktree but didn't say where.");
      // The new worktree starts on the current branch's tip; bring it to the tree before that turn.
      await git(dir, ["reset", "--hard", "--quiet", entry.head]);
      if (entry.stash) await git(dir, ["stash", "apply", "--quiet", entry.stash]);
      const ctx = await contextOf(paseo, agentId);
      const asked = ring.slice(0, i).map((e) => `- Turn ${e.n}: ${e.p || "(no text)"}`);
      await mkdir(join(dir, ".faro"), { recursive: true });
      await writeFile(join(dir, ".faro", "branch.md"), branchNote(title, entry.n, ctx.goal, asked), "utf8");
      const provider = !snap.provider ? "claude" : snap.provider.includes("/") || !snap.model ? snap.provider : `${snap.provider}/${snap.model}`;
      const carried: Record<string, string> = {};
      for (const key of [ROUTE_META.lane, ROUTE_META.kind, ROUTE_META.why]) {
        const v = snap.metadata?.[key];
        if (typeof v === "string") carried[key] = v;
      }
      const child = await ws.agents.create({
        config: { provider, ...(snap.thinkingOptionId ? { thinkingOptionId: snap.thinkingOptionId } : {}), ...(snap.currentModeId ? { modeId: snap.currentModeId } : {}) },
        title: `${title} · b${entry.n}`.slice(0, 70),
        metadata: { ...carried, [BRANCH_META]: { fromId: agentId, title, turn: entry.n } },
      });
      const branch = await currentBranch(dir).catch(() => null);
      await paseo.agents.ref(child.id).timeline.append({ type: "plugin", id: `branch-from-${child.id}`, kind: BRANCH_KIND, version: 1, data: { dir: "from", otherId: agentId, title, turn: entry.n, branch } }).catch((e: unknown) => console.error("Faro: branch card:", e));
      await ref.timeline.append({ type: "plugin", id: `branch-to-${child.id}`, kind: BRANCH_KIND, version: 1, data: { dir: "to", otherId: child.id, title: `${title} · b${entry.n}`, turn: entry.n, branch } }).catch((e: unknown) => console.error("Faro: branch card:", e));
      return { ok: true, message: `A new thread on its own worktree${branch ? ` (${branch})` : ""}, from before turn ${entry.n}.`, agentId: child.id };
    } catch (error) {
      // No thread, no use for the worktree: a retry makes a fresh one instead of piling them up.
      await paseo.workspaces.archive(ws.id).catch((e: unknown) => console.error("Faro: branch cleanup:", e));
      return { ok: false, message: `Couldn't branch: ${error instanceof Error ? error.message : String(error)}`, agentId: null };
    }
  }

  forget(agentId: string): void {
    this.undos.delete(agentId);
    this.asks.delete(agentId);
  }
}

/** What the branched thread reads first: where it came from and what was asked, honestly not the real context. */
export function branchNote(title: string, n: number, goal: string | null, asked: readonly string[]): string {
  return [
    `# Branched from "${title}" at turn ${n}`,
    "",
    "This thread starts from the files as they were before that turn. It does not have the original conversation: only this note.",
    "",
    "## The goal",
    goal ? clip(goal, 3000) : "(unreadable)",
    ...(asked.length ? ["", "## What was asked before the branch", ...asked] : []),
    "",
    "The next message you get continues from here. If the files disagree with this note, the files win.",
    "",
  ].join(String.fromCharCode(10));
}

/** What a branched thread's system prompt says: where its note is. */
export const BRANCH_PROMPT = "## Branched thread\nThis thread was branched from another conversation at an earlier turn. Read .faro/branch.md first: it says where the files stand and what was asked. You don't have the original conversation.";

type WorkspaceEntry = { id: string; projectId?: string; projectRootPath?: string; directory?: string; cwd?: string };

async function projectFor(paseo: PaseoApi, cwd: string): Promise<string | null> {
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const ws of page.entries as unknown as WorkspaceEntry[]) {
      const dirs = [ws.projectRootPath, ws.directory, ws.cwd].filter((d): d is string => !!d).map(normPath);
      if (ws.projectId && dirs.includes(normPath(cwd))) return ws.projectId;
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return null;
}
