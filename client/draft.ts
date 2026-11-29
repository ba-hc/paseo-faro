/**
 * Drafts that survive a reload: the Home composer, the Captain and inbox replies. Kept in this
 * device's localStorage (never synced); every access is guarded, so private windows and native
 * builds without storage just behave as before.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const PREFIX = "faro.draft.";
const MAX = 20_000;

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

/** Like useState for a text field, saved 400 ms after typing stops. `null` key: not kept. */
export function useDraft(key: string | null, initial = ""): [string, (next: string | ((cur: string) => string)) => void] {
  const [text, setText] = useState(() => (key ? readDraft(key) || initial : initial));
  const keyRef = useRef(key);
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    setText(key ? readDraft(key) || "" : "");
  }, [key]);
  useEffect(() => {
    if (!key) return;
    const t = setTimeout(() => writeDraft(key, text), 400);
    return () => clearTimeout(t);
  }, [key, text]);
  const set = useCallback((next: string | ((cur: string) => string)) => setText(next), []);
  return [text, set];
}
