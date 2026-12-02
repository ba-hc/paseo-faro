/**
 * The agent's "Next:" line offered as your next message. Paseo's composer can't show ghost text, so
 * it is a chip above the composer: one tap puts the line in the box to edit or send.
 */
import { asksUser, readRecap, type Recap } from "./recap";

const FIRST_PERSON = /^(?:next,?\s+)?(?:i(?:'ll| will| would| can)|let me|i'd|voy a|vamos a|luego|despu[eé]s,?\s+voy a|ahora voy a)\s+/i;
const SPANISH = /^(?:voy a|vamos a|luego|despu[eé]s,?\s+voy a|ahora voy a)\s+/i;

const capital = (text: string): string => (text ? text[0]!.toUpperCase() + text.slice(1) : text);

/**
 * What goes in the composer. An agent says "I'll run the migration"; you'd say "Go ahead and run
 * the migration". Anything not in the first person goes in as the agent wrote it.
 */
export function nextPrompt(next: string): string {
  const text = next.replace(/\s+/g, " ").trim().replace(/[.]+$/, "");
  if (!text) return "";
  if (SPANISH.test(text)) return `Adelante, ${text.replace(SPANISH, "")}.`;
  if (FIRST_PERSON.test(text)) return `Go ahead and ${text.replace(FIRST_PERSON, "")}.`;
  return `${capital(text)}.`;
}

/** Short enough for a pill. */
export function nextChip(next: string, max = 54): string {
  const text = next.replace(/\s+/g, " ").trim().replace(/[.]+$/, "");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export type NextOffer = { next: string; at: string };

/**
 * The suggestion to show now: the recap's Next line, once the agent is done and isn't asking you
 * something, you haven't started typing, and you haven't set this one aside.
 */
export function nextOffer(input: {
  metadata: Readonly<Record<string, unknown>> | null | undefined;
  status: string | null | undefined;
  typing: boolean;
  dismissed: string | null | undefined;
  held: boolean;
}): NextOffer | null {
  if (input.status !== "idle" || input.typing || input.held) return null;
  const recap: Recap | null = readRecap(input.metadata);
  if (!recap?.next || asksUser(recap)) return null;
  if (input.dismissed === recap.at) return null;
  return { next: recap.next, at: recap.at };
}
