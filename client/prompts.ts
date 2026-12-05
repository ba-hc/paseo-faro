/**
 * New thread's prompt history: the last 20 prompts sent, newest first, kept in localStorage on the web
 * and in memory elsewhere. ArrowUp in an empty box walks back through them, ArrowDown walks forward.
 * The ring and the walk are pure; only `promptStore` touches storage.
 */

export const PROMPT_KEY = "faro.prompts";
export const PROMPT_MAX = 20;
/** One prompt is kept up to this long: 20 of them stay far under a storage quota. */
const PROMPT_CHARS = 20_000;

type Store = Pick<Storage, "getItem" | "setItem">;

/** `prompt` first, an equal earlier one dropped, at most `max` kept; a blank prompt changes nothing. */
export function pushPrompt(items: readonly string[], prompt: string, max = PROMPT_MAX): string[] {
  const text = prompt.trim().slice(0, PROMPT_CHARS);
  if (!text) return items.slice(0, max);
  return [text, ...items.filter((p) => p !== text)].slice(0, max);
}

/** What storage held, cleaned: non-blank strings only, newest first, at most `max`. */
export function readPrompts(raw: string | null | undefined, max = PROMPT_MAX): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const p of parsed) {
      if (typeof p !== "string" || !p.trim()) continue;
      const text = p.slice(0, PROMPT_CHARS);
      if (!out.includes(text)) out.push(text);
      if (out.length >= max) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** Where the walk stands: `cursor` into the list (-1: not walking) and the text it put in the box. */
export type Walk = { readonly cursor: number; readonly shown: string | null };
export const FRESH_WALK: Walk = { cursor: -1, shown: null };

/**
 * One ArrowUp or ArrowDown. Up starts only from an empty box; once a prompt is recalled and not yet edited,
 * up goes further back and down comes forward, down past the newest leaving the box empty again. Null means
 * "not for the history": the box has text of its own, or there is nowhere further to go.
 */
export function walkPrompts(items: readonly string[], walk: Walk, current: string, dir: "up" | "down"): { walk: Walk; text: string } | null {
  const walking = walk.cursor >= 0 && walk.shown !== null && current === walk.shown;
  if (dir === "up") {
    if (!walking) return current === "" && items.length ? { walk: { cursor: 0, shown: items[0]! }, text: items[0]! } : null;
    const at = Math.min(walk.cursor, items.length - 1);
    if (at + 1 >= items.length) return null;
    return { walk: { cursor: at + 1, shown: items[at + 1]! }, text: items[at + 1]! };
  }
  if (!walking) return null;
  if (walk.cursor === 0) return { walk: FRESH_WALK, text: "" };
  const at = Math.min(walk.cursor, items.length) - 1;
  return at < 0 ? { walk: FRESH_WALK, text: "" } : { walk: { cursor: at, shown: items[at]! }, text: items[at]! };
}

/** The saved prompts, read once and kept; a store that is missing or refuses writes leaves them in memory. */
export function promptStore(storage: () => Store | null) {
  let items: string[] | null = null;
  const open = (): Store | null => {
    try {
      return storage();
    } catch {
      return null;
    }
  };
  const load = (): string[] => {
    if (items) return items;
    try {
      items = readPrompts(open()?.getItem(PROMPT_KEY));
    } catch {
      items = [];
    }
    return items;
  };
  return {
    list: (): readonly string[] => load(),
    push(prompt: string): void {
      items = pushPrompt(load(), prompt);
      try {
        open()?.setItem(PROMPT_KEY, JSON.stringify(items));
      } catch {
        // Storage full or blocked: memory only.
      }
    },
  };
}

export const prompts = promptStore(() => (globalThis as { localStorage?: Store }).localStorage ?? null);
