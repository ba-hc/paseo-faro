/**
 * The peek's rules without React (1.12): what a row opens (the ask, the work, or the finish), the
 * words for what a thread is doing now, and when the card shows and hides, so it neither flashes
 * past a pointer crossing the list nor lingers after it left. Pure, so the tests can run it.
 */
import type { PeekNow, PeekStep } from "../shared/attention";

/** What the peek of a row shows: the question with its answers, the work in progress, or what it finished. */
export type PeekKind = "ask" | "work" | "done";

/** A row opens a peek when it needs you, works, or finished unread; a resting thread has nothing to say. */
export function peekKind(s: { glyph: "working" | "needs" | "failed" | "snoozed" | "unread" | "mark" }): PeekKind | null {
  if (s.glyph === "needs" || s.glyph === "failed") return "ask";
  if (s.glyph === "working") return "work";
  if (s.glyph === "unread") return "done";
  return null;
}

/** An English template for `t()` and what fills it. */
export type Words = { text: string; vars?: Record<string, string> };

/** "Running npm test", "Reading client/ui.tsx", "Thinking": the now line, as templates the app translates. */
export function nowWords(now: PeekNow | null): Words | null {
  if (!now) return null;
  const x = now.text;
  switch (now.kind) {
    case "run":
      return x ? { text: "Running {x}", vars: { x } } : { text: "Running a command" };
    case "read":
      return x ? { text: "Reading {x}", vars: { x } } : { text: "Reading" };
    case "edit":
      return x ? { text: "Editing {x}", vars: { x } } : { text: "Editing" };
    case "search":
      return x ? { text: "Searching {x}", vars: { x } } : { text: "Searching" };
    case "fetch":
      return x ? { text: "Fetching {x}", vars: { x } } : { text: "Fetching" };
    case "agent":
      return x ? { text: "Delegating: {x}", vars: { x } } : { text: "Delegating" };
    case "plan":
      return { text: "Planning" };
    case "write":
      return { text: "Writing" };
    case "compact":
      return { text: "Compacting context" };
    case "start":
      return { text: "Reading your message" };
    case "think":
      return { text: "Thinking" };
    default:
      return { text: "Working" };
  }
}

/** The icon of a step (Lucide names, as the app's Icon takes them). */
export const STEP_ICON: Readonly<Record<PeekStep["kind"], string>> = {
  read: "FileText",
  edit: "Pencil",
  run: "SquareTerminal",
  search: "Search",
  fetch: "Globe",
  agent: "Bot",
  plan: "ListChecks",
  note: "Dot",
};

// ── When it shows ─────────────────────────────────────────────────────────────────────────────

/** A pointer rests on a row this long before its peek opens. */
export const SHOW_MS = 420;
/** Moving to the next row while one is open: the card follows at once. */
export const SWITCH_MS = 80;
/** Leaving a row (or the card) hides it after this, so crossing the gap between them keeps it open. */
export const HIDE_MS = 240;
/** Moving onto a row that has no peek. */
export const HIDE_OTHER_MS = 140;

export type Intent = { kind: "show"; after: number } | { kind: "hide"; after: number } | { kind: "keep" };

/**
 * What a pointer move on a row means. `open`: the key of the card on show. `peekable`: the row it
 * moved onto has a peek. Hovering the row whose card is open keeps it.
 */
export function onRowHover(s: { open: string | null; row: string; peekable: boolean }): Intent {
  if (!s.peekable) return s.open ? { kind: "hide", after: HIDE_OTHER_MS } : { kind: "keep" };
  if (s.open === s.row) return { kind: "keep" };
  return { kind: "show", after: s.open ? SWITCH_MS : SHOW_MS };
}

/** The pointer left a row or the card: it hides soon, unless you are using the card. */
export function onLeave(s: { engaged: boolean }): Intent {
  return s.engaged ? { kind: "keep" } : { kind: "hide", after: HIDE_MS };
}
