/**
 * The keyboard side of Home's "Needs you" queue, with no React and no DOM: where the cursor goes, what
 * a key means on the row under it, and which key events are not ours to take (typing in a field, a
 * shortcut, an open dialog). live.tsx wires these to the document and to the rows.
 */

/**
 * What the row under the cursor can answer: a permission, a question with options, a PR ready to merge, a red PR to
 * fix, findings to send or dismiss, or only open.
 */
export type QueueKind = "permission" | "question" | "merge" | "fix" | "finding" | "plain";

export type QueueAction =
  | { type: "move"; by: 1 | -1 }
  | { type: "open" }
  | { type: "clear" }
  | { type: "allow" }
  | { type: "deny" }
  | { type: "fix" }
  | { type: "pick"; index: number };

/**
 * The cursor follows an agent by its key, so rows arriving above it do not move it. `index` is where
 * it last stood. If that agent leaves the list (archived, answered elsewhere) the cursor is gone: it
 * never slides to the row that takes its place, because an `a` or `d` would then answer a request you
 * had not chosen. `index` -1 is no cursor.
 */
export type Cursor = { key: string | null; index: number };
export const NO_CURSOR: Cursor = { key: null, index: -1 };

/** The row the cursor is on now, or null when there is none, its agent has left, or the list is empty. */
export function resolveCursor(order: readonly string[], cursor: Cursor): string | null {
  if (!order.length || cursor.index < 0 || cursor.key === null) return null;
  return order.includes(cursor.key) ? cursor.key : null;
}

/**
 * One row down (`by` 1) or up (-1), stopping at the ends: holding a key must not loop round. With no
 * cursor yet either direction lands on the first row, which is the one that needs you most.
 */
export function stepCursor(order: readonly string[], cursor: Cursor, by: 1 | -1): Cursor {
  if (!order.length) return NO_CURSOR;
  const now = resolveCursor(order, cursor);
  const at = now === null ? 0 : Math.max(0, Math.min(order.length - 1, order.indexOf(now) + by));
  return { key: order[at] ?? null, index: at };
}

/**
 * What a key does, given the row under the cursor (null: none). Null back means the key is not ours
 * and must reach the page untouched. Letters are matched as typed: Shift or Caps Lock never answers
 * a permission by accident. `j` and `k` start the cursor; the arrows move it once it is there, so
 * until you have asked for the queue they keep scrolling the page.
 */
export function keyAction(key: string, row: { kind: QueueKind; choices: number } | null): QueueAction | null {
  if (key === "j") return { type: "move", by: 1 };
  if (key === "k") return { type: "move", by: -1 };
  if (!row) return null;
  if (key === "ArrowDown") return { type: "move", by: 1 };
  if (key === "ArrowUp") return { type: "move", by: -1 };
  if (key === "Enter") return { type: "open" };
  if (key === "Escape") return { type: "clear" };
  if (row.kind === "permission") {
    if (key === "a") return { type: "allow" };
    if (key === "d") return { type: "deny" };
  }
  // A decision: `a` merges a ready PR, `f` fixes a red one or sends findings, `d` dismisses findings.
  if (row.kind === "merge" && key === "a") return { type: "allow" };
  if ((row.kind === "fix" || row.kind === "finding") && key === "f") return { type: "fix" };
  if (row.kind === "finding" && key === "d") return { type: "deny" };
  if (row.kind === "question" && /^[1-9]$/.test(key)) {
    const index = Number(key) - 1;
    if (index < row.choices) return { type: "pick", index };
  }
  return null;
}

/** The part of a DOM node these checks read. */
export type NodeLike = { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown };

/** A field you type in, or something that sits above the page: its keys belong to it. */
const OWNS_KEYS =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"], [role="dialog"], [role="alertdialog"], [aria-modal="true"], #overlay-root';
/** A control Enter already presses. */
const PRESSES_ON_ENTER = 'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="switch"], [role="checkbox"]';

function matches(node: NodeLike | null | undefined, selector: string): boolean {
  if (!node) return false;
  try {
    return !!node.closest?.(selector);
  } catch {
    return false;
  }
}

/** Whether the node is a field you type in, or inside a dialog, menu or Paseo's overlay layer. */
export function ownsKeys(node: NodeLike | null | undefined): boolean {
  if (!node) return false;
  if (node.isContentEditable) return true;
  const tag = typeof node.tagName === "string" ? node.tagName.toLowerCase() : "";
  return tag === "input" || tag === "textarea" || tag === "select" || matches(node, OWNS_KEYS);
}

export type KeyLike = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean; defaultPrevented?: boolean; target?: unknown };

/**
 * Whether to leave a key event alone: someone handled it already, a shortcut or an input method is in
 * play, the target or the focused element is a field or sits in a dialog, or (for Enter) the focus is
 * on a control that Enter presses itself, which would otherwise be pressed and opened both.
 */
export function ignoreKey(e: KeyLike, focused: NodeLike | null | undefined): boolean {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return true;
  const target = (e.target ?? null) as NodeLike | null;
  if (ownsKeys(target) || ownsKeys(focused)) return true;
  return e.key === "Enter" && (matches(target, PRESSES_ON_ENTER) || matches(focused, PRESSES_ON_ENTER));
}
