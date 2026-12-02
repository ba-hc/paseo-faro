/**
 * Notes that travel with your next message. Each one becomes an attachment on the composer: Paseo
 * draws it as a chip with a remove button, keeps it until you send, and hands its text to the agent
 * along with your message. (An attachment's `text` reaches Claude, Codex, OpenCode and the other
 * providers as one more block of the prompt.)
 */
import type { PluginAttachmentItem } from "@getpaseo/plugin";

/** The attachment source Faro registers; the id Paseo files these chips under. */
export const NOTES_SOURCE = "faro-notes";
/** A chip opens its link when pressed: this one goes to the plugin's page. */
export const NOTES_URL = "https://github.com/ba-hc/paseo-faro";

export type Note =
  | { kind: "line"; path: string; line: number | null; side?: "new" | "old"; excerpt: string; note: string }
  | { kind: "plan"; step: string; note: string }
  | { kind: "quote"; quote: string; note: string }
  | { kind: "btw"; question: string; answer: string };

const TITLE_MAX = 64;
const BODY_MAX = 6_000;

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** A short stable hash, so adding the same note twice adds one chip. */
export function noteHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Where a note applies, short: `panel.tsx:204`, `Plan: step`, `“quote”`, `Side chat`. */
export function noteWhere(n: Note): string {
  if (n.kind === "line") {
    const file = n.path.split("/").pop() || n.path;
    return n.line === null ? file : `${file}:${n.line}`;
  }
  if (n.kind === "plan") return `Plan · ${clip(n.step, 28)}`;
  if (n.kind === "quote") return `“${clip(n.quote, 28)}”`;
  return "Side chat";
}

/** What the agent reads: where the note is, what was being looked at, and what to do. */
export function noteText(n: Note): string {
  if (n.kind === "line") {
    const at = n.line === null ? n.path : `${n.path}:${n.line}${n.side === "old" ? " (a removed line)" : ""}`;
    return [`Review note on ${at}. Address it and say what you changed.`, "```diff", n.excerpt.slice(0, 2_000), "```", n.note.trim()].join("\n").slice(0, BODY_MAX);
  }
  if (n.kind === "plan") return [`Note on this step of your plan: ${n.step.trim()}`, n.note.trim()].join("\n").slice(0, BODY_MAX);
  if (n.kind === "quote") return [`Note on this passage of your last answer:`, `> ${n.quote.trim().split("\n").join("\n> ")}`, n.note.trim()].join("\n").slice(0, BODY_MAX);
  return [`A side question I asked while you worked, and the answer a helper gave from reading this thread (it changed nothing):`, `Q: ${n.question.trim()}`, `A: ${n.answer.trim()}`].join("\n").slice(0, BODY_MAX);
}

/** One composer attachment for a note. The id is the same for the same note, so it can't double up. */
export function noteItem(n: Note): PluginAttachmentItem {
  const text = noteText(n);
  const title = n.kind === "line" || n.kind === "plan" || n.kind === "quote" ? clip(n.note, TITLE_MAX) : clip(n.question, TITLE_MAX);
  return {
    id: `n${noteHash(`${n.kind}\n${noteWhere(n)}\n${text}`)}`,
    identifier: noteWhere(n),
    title: title || "Note",
    url: NOTES_URL,
    text,
    resourceType: `note-${n.kind}`,
  };
}

/** The items that aren't on the composer yet, so adding a batch twice adds nothing new. */
export function freshNotes(have: ReadonlyArray<{ item: { id: string } }>, notes: readonly Note[]): PluginAttachmentItem[] {
  const seen = new Set(have.map((a) => a.item.id));
  const out: PluginAttachmentItem[] = [];
  for (const n of notes) {
    const item = noteItem(n);
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}
