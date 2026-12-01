/**
 * The wire shapes for pins on the before/after card (1.12 G): what the card keeps on the agent,
 * the three RPCs it calls, and the line Faro adds to the chat when pins are sent.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { NOTE_MAX } from "./pins";

export const visualPin = z.object({
  id: z.string().min(1).max(40),
  frame: z.enum(["before", "after", "live"]),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1).optional(),
  h: z.number().min(0).max(1).optional(),
  text: z.string().max(NOTE_MAX),
});
export type VisualPin = z.output<typeof visualPin>;
/** A pin with the number it carries in the message and on the marked frame. */
export const numberedPin = visualPin.extend({ n: z.number().int().min(1).max(99) });

/** `{ [card id]: Pin[] }` on the agent, so a phone and the desktop see the same pins. */
export const VISUAL_PINS_META = "faro.visual.pins";
/** `{ [card id]: "<id>-live.png" }`: the fresh screenshot taken for a card, a third frame to pin on. */
export const VISUAL_LIVE_META = "faro.visual.live";

/** Keeps the pins of one card on the agent (the whole list, replacing what was there). */
export const visualPinsSet = defineRpc({
  name: "faro.visual-pins",
  input: z.object({ agentId: z.string(), id: z.string().regex(/^[\w.-]+$/), pins: z.array(visualPin).max(24) }),
  output: z.object({ ok: z.boolean() }),
});

/** Sends the card's pins to the agent now, with the marked frames and each note. */
export const visualPinsSend = defineRpc({
  name: "faro.visual-pins-send",
  input: z.object({ agentId: z.string(), id: z.string().regex(/^[\w.-]+$/), note: z.string().max(1000).optional() }),
  output: z.object({ message: z.string(), sent: z.number() }),
});

/** Takes a screenshot of the running page now, as the "Live" frame of a card. */
export const visualFresh = defineRpc({
  name: "faro.visual-fresh",
  input: z.object({ agentId: z.string(), id: z.string().regex(/^[\w.-]+$/) }),
  output: z.object({ file: z.string().nullable(), error: z.string().nullable() }),
});

/** The marked frames of a message that carried pins, drawn in the thread after it. */
export const PINS_KIND = "faro-pins";
export const pinsCard = z.object({
  id: z.string(),
  cwd: z.string(),
  /** What the message said, in English or as the user wrote it. */
  text: z.string(),
  frames: z.array(z.object({ frame: z.enum(["before", "after", "live"]), file: z.string().nullable(), pins: z.array(numberedPin) })).max(3),
  at: z.string().optional(),
});
