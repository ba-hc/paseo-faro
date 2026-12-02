import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Collision radar (Faro 1.13): the calls Mission Control and the Overview panel make to the daemon.
 * The daemon measures with git and nothing else (no model, no network): it makes a throwaway commit
 * of each workspace's files without touching its index or tree, and asks `git merge-tree` whether
 * two of them would merge. The logic is in `shared/radar.ts`.
 */

export const conflictKind = z.enum(["content", "modify-delete", "add-add", "rename", "other"]);

/** One side of a collision: a workspace's thread, or the default branch ("main"). */
export const radarSide = z.object({
  /** The workspace id, or `main:<repo>` for the default branch. */
  key: z.string(),
  workspaceId: z.string().nullable(),
  main: z.boolean(),
  /** The lead thread's title, else the workspace's. "main" for the default branch. */
  title: z.string(),
  branch: z.string().nullable(),
  /** The lead agent: what a tap on the title opens, and who gets the note. Null for main. */
  agentId: z.string().nullable(),
  running: z.boolean(),
  /** Lines this side changed since the two forked. */
  lines: z.number(),
});

export const radarCollision = z.object({
  id: z.string(),
  a: radarSide,
  b: radarSide,
  files: z.array(z.object({ path: z.string(), kind: conflictKind })).max(40),
  total: z.number(),
  kind: z.union([conflictKind, z.literal("mixed")]),
  /** When the two first collided, ISO. Kept while they keep colliding; gone once they merge cleanly. */
  since: z.string(),
  first: z.enum(["a", "b"]),
  why: z.enum(["main", "finished", "smaller", "tie"]),
  /** Both sides were told about this state of the pair (by a tap, or by the setting). */
  told: z.boolean(),
  /** How big the clash is, read from the markers of the merged files: "2 regions, 14 lines" (1.15). Null when git couldn't say. */
  size: z.object({ regions: z.number(), lines: z.number(), /** Files with no lines to count: deleted on one side, binary, a rename. */ other: z.number() }).nullable().optional(),
  /** Which state of the two this is: `faro.radar.hunks` refuses an answer about older files when it is given back (1.15). */
  rev: z.string().max(80).optional(),
  /** The branch was asked to bring main in (`faro.radar.update`) for these files (1.15). */
  updated: z.boolean().optional(),
});

/**
 * What the project's check said about the merge of two branches that git merges cleanly (1.14): the
 * daemon builds the merge in a throwaway copy and runs the check there. `breaks` is the one worth
 * a note: each side passes alone, the merged files fail.
 */
export const togetherResult = z.object({
  verdict: z.enum(["breaks", "fails-alone", "passes", "not-checked"]),
  /** `fails-alone`: which side fails by itself. A `not-checked` about one side: that side. */
  side: z.enum(["a", "b", "both"]).nullable(),
  /** Why it was not checked (a key of `NOT_CHECKED` in shared/together.ts). */
  code: z.string().nullable(),
  /** What went wrong when a copy or the merge could not be made, first line. */
  detail: z.string().max(300),
  command: z.string().max(300),
  /** The end of the failing output, 120 lines at most, secrets masked. */
  tail: z.string().max(4000),
  at: z.string(),
  runs: z.number(),
});

/** Two sides that merge cleanly and both changed something: what could be checked together, and what was. */
export const radarTogether = z.object({
  id: z.string(),
  a: radarSide,
  b: radarSide,
  /** Epoch ms of each workspace side's latest activity (0 for main): which others the Overview tries first. */
  aAt: z.number(),
  bAt: z.number(),
  /** What a tap would run (the project's check); null when there is none Faro may run here. */
  command: z.string().nullable(),
  state: z.enum(["idle", "queued", "running"]),
  result: togetherResult.nullable(),
  /** The result is about files one side has changed since: "Checked before the last changes". */
  stale: z.boolean(),
  /** Both sides were told about this result. */
  told: z.boolean(),
});

/**
 * Which branches will conflict when they are merged, read with git on the daemon. `cwd` (optional)
 * is the workspace whose panel is open: its own state is read again if it is a minute old. A read
 * never waits for a slow repo: what is not known yet comes back as `computing`; ask again in a few seconds.
 */
export const radarRead = defineRpc({
  name: "faro.radar.read",
  input: z.object({ cwd: z.string().max(500).optional() }),
  output: z.object({
    /** Faro's `radar` setting. */
    enabled: z.boolean(),
    /** Set when git is too old for `merge-tree --write-tree` (2.38). */
    needsGit: z.string().nullable(),
    /** Branches that were compared with at least one other (the default branch counts). */
    checked: z.number(),
    collisions: z.array(radarCollision).max(60),
    at: z.string().nullable(),
    computing: z.boolean(),
    /** Workspaces whose files could not be read quickly (a huge tree) and so were left out. */
    skipped: z.number(),
    /** Pairs that merge cleanly, with what "Check together" found for them (1.14). */
    together: z.array(radarTogether).max(80),
  }),
});

/**
 * Tell both sides of a collision (only the branch side, when the other is main): one message to
 * each lead agent naming the other branch, the files and what the other side changed in them. An
 * agent in the middle of a turn gets it queued for the end of the turn. Sent only from your tap, or
 * by Faro when the `radarTell` setting is "tell".
 */
export const radarTell = defineRpc({
  name: "faro.radar.tell",
  input: z.object({ id: z.string().max(600) }),
  output: z.object({ message: z.string(), told: z.number(), queued: z.number() }),
});

/**
 * "Check together" (1.14): build the merge of two branches that git merges cleanly, in a throwaway
 * copy, and run the project's check on it; when it fails, run each side alone so the blame is honest.
 * Give `id` for one pair (Mission's strip) or `workspaceId` for what the Overview tries: the default
 * branch and up to three other workspaces that merge cleanly with it. The check is the one Faro
 * detected on the daemon, never one sent from here. It runs in the background, one pair at a time;
 * read the answer with `faro.radar.read`. A note about a pair that breaks goes through `faro.radar.tell`.
 */
export const radarCheckTogether = defineRpc({
  name: "faro.radar.together",
  input: z.object({ id: z.string().max(600).optional(), workspaceId: z.string().max(200).optional() }),
  output: z.object({ ok: z.boolean(), message: z.string(), /** How many pairs were queued. */ started: z.number() }),
});

export type RadarView = z.output<typeof radarRead.output>;
export type RadarCollision = z.output<typeof radarCollision>;
export type RadarSide = z.output<typeof radarSide>;
export type RadarTogether = z.output<typeof radarTogether>;
export type TogetherResultView = z.output<typeof togetherResult>;

// ── See the conflict, and Update from main (1.15) ──────────────────────────────────────────────

/** One line of a merged file: its number there, its text (masked), and whether the other side lacks it. */
const hunkLine = z.object({ n: z.number(), text: z.string().max(400), diff: z.boolean() });

/** One conflict in a file: the two sides, the common ancestor when the markers carry one, and a few lines of context. */
export const hunkRegion = z.object({
  start: z.number(),
  end: z.number(),
  before: z.array(hunkLine).max(3),
  after: z.array(hunkLine).max(3),
  a: z.array(hunkLine).max(60),
  aMore: z.number(),
  base: z.array(hunkLine).max(60).nullable(),
  baseMore: z.number(),
  b: z.array(hunkLine).max(60),
  bMore: z.number(),
});

/**
 * "See the conflict": one conflicting file of a collision, opened. The daemon reads the tree git wrote
 * for the merge of the two states (kept from the look, or made again) and parses its conflict markers;
 * nothing is read for a file until it is asked for. `a` and `b` are the collision's sides. Give the
 * collision's `rev` to have an answer about older files refused ("changed since"); a collision that is
 * gone, or a file that no longer clashes, is refused too. At most 6 regions, 60 lines a side, secrets
 * masked; a binary file, a deleted one or one with no markers comes back with its status and no lines.
 */
export const radarHunks = defineRpc({
  name: "faro.radar.hunks",
  input: z.object({ id: z.string().max(600), path: z.string().max(1000), rev: z.string().max(80).optional() }),
  output: z.object({
    status: z.enum(["regions", "deleted", "binary", "none", "secret", "large", "unclear"]),
    /** `deleted`: the side that deleted the file (the other changed it). */
    deletedBy: z.enum(["a", "b"]).nullable(),
    regions: z.array(hunkRegion).max(6),
    /** Regions in the file, the ones past the cap included. */
    total: z.number(),
    /** Lines in all the regions, both sides. */
    lines: z.number(),
    /** Regions past the cap, not sent. */
    more: z.number(),
    /** The markers carry the common ancestor (diff3 style). */
    hasBase: z.boolean(),
  }),
});

/**
 * "Update from main": when one side of a collision is the default branch, one message to the other
 * side's lead agent (queued behind a working turn, like "Tell both"): its branch will conflict with
 * main in these files, the regions that clash (masked, 120 lines at most), and to bring main into its
 * branch the way the repo usually does, resolve them keeping both intents, run the project's check and
 * never push. Sent only from your tap.
 */
export const radarUpdate = defineRpc({
  name: "faro.radar.update",
  input: z.object({ id: z.string().max(600), rev: z.string().max(80).optional() }),
  output: z.object({ message: z.string(), /** 1 when the agent is mid-turn and reads it at the end of the turn. */ queued: z.number() }),
});

export type RadarHunks = z.output<typeof radarHunks.output>;
export type HunkRegion = z.output<typeof hunkRegion>;
