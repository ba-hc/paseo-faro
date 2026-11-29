/**
 * Drafts that survive a reload: the Home composer, the Captain and inbox replies. Kept in this
 * device's localStorage (never synced); every access is guarded, so private windows and native
 * builds without storage just behave as before.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const PREFIX = "faro.draft.";
const MAX = 20_000;
const DEBOUNCE_MS = 400;

function storage(): { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } | null {
  try {
    const s = (globalThis as { localStorage?: Storage }).localStorage;
    return s ?? null;
  } catch {
    return null;
  }
}

export function readDraft(key: string): string {
  try {
    return storage()?.getItem(PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string, text: string): void {
  try {
    const s = storage();
    if (!s) return;
    if (text.trim()) s.setItem(PREFIX + key, text.slice(0, MAX));
    else s.removeItem(PREFIX + key);
  } catch {
    // Full or blocked storage: the draft just isn't kept.
  }
}

/**
 * Like useState for a text field, saved 400 ms after typing stops. `null` key: not kept.
 * The text and the key it belongs to change together, so a key switch never writes one draft
 * under another's name; a write still waiting when the key changes or the field unmounts (a tab
 * switch, closing a card) is flushed instead of dropped.
 */
export function useDraft(key: string | null, initial = ""): [string, (next: string | ((cur: string) => string)) => void] {
  const [state, setState] = useState(() => ({ key, text: key ? readDraft(key) || initial : initial }));
  let current = state;
  if (state.key !== key) {
    // A new key: show its draft from this render on (React re-renders before committing).
    current = { key, text: key ? readDraft(key) : "" };
    setState(current);
  }
  const pending = useRef<{ key: string; text: string } | null>(null);
  const flush = useCallback(() => {
    const p = pending.current;
    pending.current = null;
    if (p) writeDraft(p.key, p.text);
  }, []);
  useEffect(() => {
    if (pending.current && pending.current.key !== state.key) flush();
    if (!state.key) return;
    // Typed back to what is stored: nothing to write, and an older pending text must not win.
    if (state.text === readDraft(state.key)) {
      pending.current = null;
      return;
    }
    pending.current = { key: state.key, text: state.text };
    const t = setTimeout(flush, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [state, flush]);
  useEffect(() => flush, [flush]);
  const set = useCallback((next: string | ((cur: string) => string)) => setState((s) => ({ key: s.key, text: typeof next === "function" ? next(s.text) : next })), []);
  return [current.text, set];
}
