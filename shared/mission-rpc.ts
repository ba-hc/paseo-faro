/**
 * Faro 1.12 C: the calls Mission Control makes to the daemon (Ola 4). Pull requests on cards, who
 * shares files with whom, the event log and its graph, the live steps of a working thread, CREW.md,
 * and tasks linked to a thread that is still working. The logic is in `shared/mission.ts`.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// ── Pull requests on cards (4.1) ──────────────────────────────────────────────────────────────

const label = z.object({ text: z.string(), vars: z.record(z.string(), z.union([z.string(), z.number()])).optional() });

export const prChipSchema = z.object({ n: z.number(), tone: z.enum(["waiting", "ready", "merged"]), why: label, auto: z.boolean() });

/**
 * The pull request of each folder's branch, read with `gh` at most once every minute or two per
 * folder and never for main. What is not known yet comes back as missing and `pending` says how
 * many are still being read: ask again in a few seconds. No model, no write.
 */
export const missionPrs = defineRpc({
  name: "faro.mission.prs",
  input: z.object({ items: z.array(z.object({ cwd: z.string().max(500), branch: z.string().max(200).nullable().optional() })).max(60) }),
  output: z.object({ prs: z.record(z.string(), prChipSchema.nullable()), pending: z.number() }),
});

// ── The same files (4.12) ─────────────────────────────────────────────────────────────────────

export const pairSchema = z.object({ a: z.string(), b: z.string(), files: z.array(z.string()), at: z.string(), co: z.boolean() });

/** Threads that edited the same files in the same folder in the last half hour. */
export const missionOverlaps = defineRpc({
  name: "faro.mission.overlaps",
  input: z.object({}),
  output: z.object({ pairs: z.array(pairSchema) }),
});

/** Both threads get a note with the other's files, from your tap. */
export const missionCoordinate = defineRpc({
  name: "faro.mission.coordinate",
  input: z.object({ a: z.string(), b: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

// ── The event log: what Faro did for you, and who told whom (4.6, 4.13) ───────────────────────

export const talkEventSchema = z.object({
  v: z.literal(1),
  at: z.string(),
  kind: z.enum(["start", "report", "say", "decision", "coordinate"]),
  from: z.string(),
  to: z.string(),
  text: z.string(),
  fn: z.string().optional(),
  tn: z.string().optional(),
  rule: z.string().optional(),
  proj: z.string().optional(),
  cwd: z.string().optional(),
});

/** The newest events, oldest first. `decision`: only what Faro did without you. */
export const missionEvents = defineRpc({
  name: "faro.mission.events",
  input: z.object({ limit: z.number().int().min(1).max(500).default(200), kind: z.enum(["all", "decision"]).default("all") }),
  output: z.object({ events: z.array(talkEventSchema), path: z.string() }),
});

/** A message you sent from Mission (to the captain or a thread), for the log. Best effort: it never blocks the send. */
export const missionNote = defineRpc({
  name: "faro.mission.note",
  input: z.object({ to: z.string().max(80), text: z.string().max(2000), tn: z.string().max(80).optional() }),
  output: z.object({ ok: z.boolean() }),
});

// ── The live steps of a thread (4.3) ──────────────────────────────────────────────────────────

export const tailLineSchema = z.object({
  at: z.string().nullable(),
  kind: z.enum(["read", "edit", "search", "run", "fetch", "agent", "plan", "note"]),
  text: z.string(),
  state: z.enum(["running", "done", "failed"]),
});

/** What the thread did this turn: what you asked and its last steps, with times. Read only, secrets masked. */
export const missionTail = defineRpc({
  name: "faro.mission.tail",
  input: z.object({ agentId: z.string().min(1).max(200), max: z.number().int().min(1).max(12).default(8) }),
  output: z.object({ ask: z.string().nullable(), lines: z.array(tailLineSchema) }),
});

// ── CREW.md (4.7) ─────────────────────────────────────────────────────────────────────────────

/**
 * The rules of a project's `.faro/CREW.md`. `changed`: the file differs from what you last saved
 * here (a pull, an edit by hand), so agents don't read it until you save it again.
 */
export const crewRead = defineRpc({
  name: "faro.crew.read",
  input: z.object({ root: z.string().max(500) }),
  output: z.object({ path: z.string(), exists: z.boolean(), rules: z.array(z.string()), changed: z.boolean() }),
});

/** Saves the rules to the file and marks them as yours: from then on new and resumed threads read them. */
export const crewWrite = defineRpc({
  name: "faro.crew.write",
  input: z.object({ root: z.string().max(500), rules: z.array(z.string().max(1000)).max(200) }),
  output: z.object({ ok: z.boolean(), count: z.number(), message: z.string() }),
});

/** Reopens the idle threads of the project so they read the file now. A thread at work is never reloaded. */
export const crewReread = defineRpc({
  name: "faro.crew.reread",
  input: z.object({ root: z.string().max(500) }),
  output: z.object({ reloaded: z.number(), working: z.number() }),
});

// ── Linked cards (4.11) ───────────────────────────────────────────────────────────────────────

export const linkSchema = z.object({ id: z.string(), after: z.string(), prompt: z.string(), cwd: z.string(), workspaceId: z.string(), at: z.string() });

export const linkList = defineRpc({ name: "faro.link.list", input: z.object({}), output: z.object({ links: z.array(linkSchema) }) });

/** "Then…": start this task when that thread finishes. It waits in the daemon; nothing starts before then or before you press Start now. */
export const linkAdd = defineRpc({
  name: "faro.link.add",
  input: z.object({ after: z.string().min(1).max(200), prompt: z.string().min(1).max(4000), cwd: z.string().max(500), workspaceId: z.string().max(200), id: z.string().max(80).optional() }),
  output: z.object({ link: linkSchema }),
});

export const linkRemove = defineRpc({ name: "faro.link.remove", input: z.object({ id: z.string().max(80) }), output: z.object({ ok: z.boolean() }) });

/** Starts the linked task now, from your tap. */
export const linkStart = defineRpc({
  name: "faro.link.start",
  input: z.object({ id: z.string().max(80) }),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), message: z.string() }),
});
