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

export type RadarView = z.output<typeof radarRead.output>;
export type RadarCollision = z.output<typeof radarCollision>;
export type RadarSide = z.output<typeof radarSide>;
