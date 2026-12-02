/**
 * What the attention surfaces share between the daemon and the app (1.12 B): this device's choices
 * for motion, sound and the status island, and the two subscriptions behind the sidebar's peek and
 * its glyphs. Kept apart from contracts.ts so the settings and the wire shapes stay in one place.
 */
import { defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

// ── This device's choices ─────────────────────────────────────────────────────────────────────

export const MOTION_MODES = ["full", "calm", "reduced"] as const;
export const NEEDS_SOUNDS = ["chime", "knock", "off"] as const;
export const DONE_SOUNDS = ["bell", "drop", "off"] as const;
export const MUTE_CHOICES = ["off", "1h", "2h", "morning"] as const;
export const ISLAND_MODES = ["always", "needed", "off"] as const;

/**
 * Per device, because a desk and a phone want different things: sounds that fit the room, an island
 * only where there is a header to hold it. Absent fields (a store written by an older Faro) read as
 * the defaults, which keep today's behaviour.
 */
export const faroAttention = defineSettings({
  id: "faro-attention",
  scope: "device",
  version: 1,
  schema: z.object({
    /** Full: every effect. Calm: no loops. Reduced: fades only. */
    motion: z.enum(MOTION_MODES).default("full"),
    /** The sound for "needs you" and for "finished". Off silences that kind. */
    soundNeeds: z.enum(NEEDS_SOUNDS).default("chime"),
    soundDone: z.enum(DONE_SOUNDS).default("bell"),
    /** Sounds also play while Paseo has focus (otherwise only while it doesn't). */
    soundFocused: z.boolean().default(false),
    /** While focused: stay quiet for the thread you are looking at. */
    soundHere: z.boolean().default(true),
    /** Which timed mute is on, and when it ends (epoch ms). A mute that ran out reads as off. */
    muteChoice: z.enum(MUTE_CHOICES).default("off"),
    muteUntil: z.number().default(0),
    /** Rows stay put while the pointer is over the list; the new order waits behind a pill. */
    holdList: z.boolean().default(true),
    /** The status island in the workspace header: always, only when something needs you, or off. */
    island: z.enum(ISLAND_MODES).default("needed"),
    /** Home offers to hold a new task once you owe this many lines of review (0 turns it off). */
    brake: z.number().int().min(0).max(5000).default(600),
    /** Tasks held until the review load drops: the text, and Home's setup kept as JSON. */
    queue: z
      .array(z.object({ id: z.string().max(80), text: z.string().max(8000), at: z.string().max(40), setup: z.record(z.string(), z.unknown()).optional() }))
      .max(12)
      .default([]),
  }),
});
export type AttentionValues = z.output<typeof faroAttention.schema>;
export type MotionMode = (typeof MOTION_MODES)[number];
export type NeedsSound = (typeof NEEDS_SOUNDS)[number];
export type DoneSound = (typeof DONE_SOUNDS)[number];
export type MuteChoice = (typeof MUTE_CHOICES)[number];
export type IslandMode = (typeof ISLAND_MODES)[number];

// ── Peek and pulse ────────────────────────────────────────────────────────────────────────────

/** What a working thread is doing now, in the four looks its glyph has. */
export const PHASES = ["think", "run", "compact", "idle"] as const;
export type Phase = (typeof PHASES)[number];

export const peekStep = z.object({
  kind: z.enum(["read", "edit", "run", "search", "fetch", "agent", "plan", "note"]),
  /** A path, a command or a query, cut and with secrets masked. */
  text: z.string(),
  state: z.enum(["running", "done", "failed"]),
});
export type PeekStep = z.output<typeof peekStep>;

/** What it is doing, as a verb the app translates and the thing it acts on ("run", "npm test"). */
export const NOW_KINDS = ["run", "read", "edit", "search", "fetch", "agent", "think", "write", "plan", "compact", "start", "work"] as const;
export type NowKind = (typeof NOW_KINDS)[number];
export const peekNow = z.object({ kind: z.enum(NOW_KINDS), text: z.string() });
export type PeekNow = z.output<typeof peekNow>;

export const peekState = z.object({
  phase: z.enum(PHASES),
  now: peekNow.nullable(),
  /** The running tool's own text, when one runs, and since when. */
  tool: z.string().nullable(),
  toolSince: z.string().nullable(),
  /** When the thread last wrote anything to its timeline. */
  lastOutputAt: z.string().nullable(),
  /** The last three steps of this turn, oldest first. */
  steps: z.array(peekStep).max(3),
});
export type PeekState = z.output<typeof peekState>;

/** The peek's feed: one state when it opens, then another each time the thread moves (at most twice a second). */
export const watchPeek = defineSubscription({
  name: "faro.peek",
  input: z.object({ agentId: z.string().min(1).max(200) }),
  event: peekState,
});

export const pulseAgent = z.object({
  phase: z.enum(PHASES),
  tool: z.string().nullable(),
  toolSince: z.string().nullable(),
  lastOutputAt: z.string().nullable(),
});
export type PulseAgent = z.output<typeof pulseAgent>;

/** What every working thread is doing, for the sidebar's glyphs and the stall line. Sent whole when anything changes. */
export const watchPulse = defineSubscription({
  name: "faro.pulse",
  input: z.object({}),
  event: z.object({ agents: z.record(z.string(), pulseAgent) }),
});
