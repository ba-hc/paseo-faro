/**
 * The side chat (/btw) and "Is this right?". A cheap read-only helper reads a short account of the
 * thread and answers; it changes nothing and never interrupts the agent. Everything here is text in
 * and text out: the daemon starts the helper (server/btw.ts).
 */

export type ThreadItem = {
  type: string;
  text?: string;
  detail?: { type?: string; filePath?: string; command?: string; exitCode?: number | null; query?: string } | null;
  status?: string;
};

/** How much of the thread the helper reads: the end of it, which is what a question is usually about. */
export const EXCERPT_MAX = 7_000;

const one = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** One line per thing that happened, newest last. Tool output is left out: names and results only. */
export function threadLines(items: readonly ThreadItem[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (item.type === "user_message" && item.text?.trim()) out.push(`You: ${one(item.text, 700)}`);
    else if (item.type === "assistant_message" && item.text?.trim()) out.push(`Agent: ${one(item.text, 1_100)}`);
    else if (item.type === "tool_call" && item.detail) {
      const d = item.detail;
      const failed = item.status === "failed" || (typeof d.exitCode === "number" && d.exitCode !== 0);
      if ((d.type === "edit" || d.type === "write") && d.filePath) out.push(`Agent ${d.type === "write" ? "wrote" : "edited"} ${d.filePath}${failed ? " (failed)" : ""}`);
      else if (d.type === "read" && d.filePath) out.push(`Agent read ${d.filePath}`);
      else if (d.type === "shell" && d.command) out.push(`Agent ran \`${one(d.command, 120)}\`${typeof d.exitCode === "number" ? ` (exit ${d.exitCode})` : failed ? " (failed)" : ""}`);
      else if (d.type === "search" && d.query) out.push(`Agent searched for ${one(d.query, 80)}`);
    }
  }
  return out;
}

/** The thread's end, cut to `max` characters on a line boundary. */
export function threadExcerpt(items: readonly ThreadItem[], max = EXCERPT_MAX): string {
  const lines = threadLines(items);
  const kept: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    used += lines[i]!.length + 1;
    if (used > max && kept.length) break;
    kept.push(lines[i]!);
  }
  return kept.reverse().join("\n");
}

const RULES = [
  "You are a side-chat helper for a coding thread. Someone asked a question while the agent works; the agent keeps going and must not be disturbed.",
  "Answer from the thread below and, only if you must, by reading files in this folder. Change nothing: no edits, no commands that write, no network.",
  "Answer in plain prose, under 120 words, naming files in `backticks`. If the thread doesn't say, say so; don't guess.",
].join("\n");

export function btwPrompt(excerpt: string, question: string, first: boolean): string {
  return [first ? RULES : "Same rules. The thread has moved on; here is where it is now.", "", "## The thread so far (oldest first)", excerpt || "(nothing yet)", "", "## Question", question.trim()].join("\n");
}

const CHECK_RULES = [
  "You check one claim from a coding thread. You are a second pair of eyes from another vendor; the agent that said it keeps working and must not be disturbed.",
  "Judge the claim against the thread below and, where it can be tested, the files in this folder. Change nothing: no edits, no commands that write, no network.",
  "Reply in exactly this form and nothing else:",
  "Verdict: Right | Partly | Wrong",
  "Evidence: two or three sentences, naming files in `backticks` and what you saw.",
  "If you can't tell from what's here, say Partly and say what is missing.",
].join("\n");

export function checkPrompt(excerpt: string, claim: string): string {
  return [CHECK_RULES, "", "## The thread so far (oldest first)", excerpt || "(nothing yet)", "", "## The claim to check", claim.trim()].join("\n");
}

export type Verdict = "right" | "partly" | "wrong";

/** Reads the helper's reply; a reply that breaks the form is shown as it is, with no verdict. */
export function parseVerdict(reply: string): { verdict: Verdict | null; evidence: string } {
  const text = reply.trim();
  const v = /^\W*verdict\s*[:：]\s*\**\s*(right|partly|wrong)\b/im.exec(text);
  const e = /evidence\s*[:：]\s*([\s\S]+)$/i.exec(text);
  const verdict = (v?.[1]?.toLowerCase() as Verdict | undefined) ?? null;
  return { verdict, evidence: (e?.[1] ?? (verdict ? text.replace(v![0], "") : text)).trim() };
}

/** What "Ask it to fix it" sends the agent: the claim, the verdict and the evidence. */
export function fixPrompt(claim: string, verdict: Verdict, evidence: string, by: string): string {
  return [
    `A second reviewer (${by}) checked this claim of yours and found it ${verdict === "wrong" ? "wrong" : "only partly right"}:`,
    `> ${one(claim, 400)}`,
    "",
    evidence.trim(),
    "",
    "Check it yourself, fix what's wrong, and say what you changed.",
  ].join("\n");
}

/** Sentences of an answer, for picking one to check. Code blocks are left out. */
export function claimsOf(text: string, max = 12): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/`([^`]+)`/g, "$1");
  const parts = prose
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9¿¡])/)
    .map((s) => s.replace(/^[\s>*#\-\d.)]+/, "").trim())
    .filter((s) => s.length >= 24 && !/[?¿]$/.test(s));
  return [...new Set(parts)].slice(0, max);
}
