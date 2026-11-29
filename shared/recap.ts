/**
 * What an agent's last answer says, read without calling any model.
 *
 * At the end of each turn the daemon parses the final assistant message and keeps the result on
 * the agent's metadata: a one-line gist for Mission Control, the "Next:" line the discipline
 * asks for, and the lettered options when the agent closed on a multiple-choice question.
 */

import { COUNCIL_META, DELEGATED_BY, LABEL_ROLE, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR, ROLE_SWARM, SWARM_META } from "./contracts";

export const RECAP_META = "faro.recap";

export type Choice = { letter: string; text: string; recommended: boolean };
export type Recap = {
  /** When the daemon wrote it; a chip row is live only while it matches the agent's latest recap. */
  at: string;
  agentId: string;
  gist: string | null;
  next: string | null;
  question: string | null;
  choices: Choice[] | null;
  /** Share of the context window in use after the turn, 0–1, when the provider reports it. */
  context: number | null;
  /** The answer says it is done or works but shows no check: no «(measured)», command output or test count. */
  unverified?: boolean;
  /** Schema version in metadata, so a later shape can migrate old chats. */
  v?: 1;
};

const NL = /\r\n|\r|\n/;

/** Markdown out, whitespace collapsed. */
export function plain(text: string): string {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1$2")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.—-]+$/, "")}…`;
}

/** Lines outside code fences and quotes, with their original index. */
function proseLines(text: string): { text: string; index: number }[] {
  const out: { text: string; index: number }[] = [];
  let fence: string | null = null;
  text.split(NL).forEach((line, index) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      return;
    }
    if (marker) {
      fence = marker;
      return;
    }
    if (/^\s*>/.test(line)) return;
    out.push({ text: line, index });
  });
  return out;
}

// After the separator, "**" only closes a bold letter ("**B.** text"); "A) **text**" keeps its pair for plain().
const OPTION = /^\s*(?:[-*•]\s+)?(?:\*\*|__)?(?:opci[oó]n\s+|option\s+)?([A-H])(?:\*\*|__)?\s*(?:[).:：]|\s[—–-])\s*(?:(?:\*\*|__)(?=\s))?\s*(.+)$/i;
const RECOMMENDED_IN_TEXT = /\(?\b(?:recomendad[ao]|recommended|sugerid[ao])\b\)?/i;
const RECOMMENDS = /(?:recomiendo|recomendaci[oó]n|mi voto|recommend(?:ed|ation)?|sugiero|me quedo con)\s*(?:es|:|：)?\s*(?:la\s+|el\s+|(option|opci[oó]n)\s+)?\*{0,2}([A-Ha-h])(?![\w'’])/gi;
/** After a bare letter: the end, punctuation, or a word that explains the pick. Not "A fresh start". */
const AFTER_LETTER = /^(?:\*{0,2})(?:$|[).,;:!?\]»"”]|\s*[—–-]\s|\s*\(|\s+(?:because|since|as|over|instead|for|porque|ya|pues|por|frente|sobre|es|is)\b)/i;

/**
 * The option an answer recommends in prose: "I recommend B", "Mi voto: **C**", "option a". The
 * letter must be upper case unless "option" names it, and a bare letter must stand alone, so
 * "I recommend a phased rollout" or "My recommendation: A fresh migration" name nothing.
 */
export function recommendedLetter(text: string): string | null {
  for (const m of text.matchAll(RECOMMENDS)) {
    const [, named, letter] = m;
    if (!letter) continue;
    if (!named && letter !== letter.toUpperCase()) continue;
    const rest = text.slice((m.index ?? 0) + m[0].length);
    if (!named && !AFTER_LETTER.test(rest)) continue;
    return letter.toUpperCase();
  }
  return null;
}
const ASKS = /[?¿]|\b(?:elige|escoge|prefieres|qué opción|cuál|dime|responde|indica|choose|pick|which|prefer|reply with)\b/i;

/**
 * The lettered options an answer ends on: two or more lines "A) …", "**B.** …", "- C: …" or
 * "Opción D — …", in order, close to the end, with a question nearby. Prose and lists elsewhere
 * in the answer are left alone, so a plan with lettered steps mid-message does not count.
 */
export function parseChoices(text: string): { question: string | null; choices: Choice[] } | null {
  const lines = proseLines(text);
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (OPTION.test(lines[i]!.text)) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const indented = (line: string) => /^\s{2,}\S/.test(line);
  // Indented lines right after the last option continue it; then only a short tail may follow.
  let after = lines.slice(end + 1).filter((l) => l.text.trim());
  const lastMore: string[] = [];
  while (after.length && indented(after[0]!.text)) lastMore.push(after.shift()!.text.trim());
  const tail = after;
  if (tail.length > 4) return null;

  const run: { letter: string; text: string[] }[] = [];
  let start = end;
  // Scanning upwards, indented lines wait for the option above them.
  let pending: string[] = lastMore;
  for (let i = end; i >= 0; i--) {
    const line = lines[i]!.text;
    const m = OPTION.exec(line);
    if (m) {
      run.unshift({ letter: m[1]!.toUpperCase(), text: [m[2]!, ...pending] });
      pending = [];
      start = i;
      continue;
    }
    if (!line.trim()) continue;
    if (indented(line) && run.length) {
      pending.unshift(line.trim());
      continue;
    }
    break;
  }
  if (run.length < 2 || run[0]!.letter !== "A") return null;
  for (let i = 1; i < run.length; i++) {
    if (run[i]!.letter.charCodeAt(0) !== run[i - 1]!.letter.charCodeAt(0) + 1) return null;
  }

  const before = lines.slice(Math.max(0, start - 6), start).map((l) => l.text).filter((t) => t.trim());
  const nearby = [...before, ...tail.map((l) => l.text)].join(" ");
  const recommendedBy = recommendedLetter(nearby);
  const choices: Choice[] = run.map(({ letter, text: parts }) => {
    const full = plain(parts.join(" "));
    const flagged = RECOMMENDED_IN_TEXT.test(full);
    return {
      letter,
      text: clip(full.replace(RECOMMENDED_IN_TEXT, "").replace(/\s{2,}/g, " ").replace(/\s+([.,;:!?])/g, "$1").replace(/[\s,;:—–-]+$/, "").trim(), 140),
      recommended: flagged || letter === recommendedBy,
    };
  });
  if (!ASKS.test(nearby) && !choices.some((c) => c.recommended)) return null;
  const asked = [...before].reverse().find((t) => /[?¿]/.test(t)) ?? [...tail.map((l) => l.text)].find((t) => /[?¿]/.test(t)) ?? null;
  return { question: asked ? clip(plain(asked), 160) : null, choices };
}

const NEXT = /^\s*(?:[-*]\s+)?(?:\*\*|__)?(?:siguiente(?: paso)?|pr[oó]ximo paso|next(?: step)?)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+)$/i;

/** The "Next:" line, if the answer has one. */
export function nextLine(text: string): string | null {
  const lines = proseLines(text);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = NEXT.exec(lines[i]!.text);
    if (m) return clip(plain(m[1]!), 200);
  }
  return null;
}

/** The answer's first real paragraph: what most agents lead with. Headings, tables and code are skipped. */
export function gistOf(text: string): string | null {
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const { text: line } of proseLines(text)) {
    if (!line.trim()) {
      if (current.length) paragraphs.push(current.join(" "));
      current = [];
      continue;
    }
    if (/^\s*#/.test(line) || /^\s*\|/.test(line) || /^\s*[-*_]{3,}\s*$/.test(line)) {
      if (current.length) paragraphs.push(current.join(" "));
      current = [];
      continue;
    }
    current.push(line.trim());
  }
  if (current.length) paragraphs.push(current.join(" "));
  const first = paragraphs.map((p) => plain(p.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ""))).find((p) => p.length > 0 && !NEXT.test(p));
  return first ? clip(first, 220) : null;
}

/** A Next line that hands the decision to you: "Next: tell me which one", "Next: dime cuál prefieres". */
const ASKS_YOU = /^(?:please\s+|por favor,?\s+)?(?:tell me|let me know|choose|pick|decide|dime|ind[ií]came|av[ií]same|elige|escoge|decide|conf[ií]rmame)\b/i;

/** A closing line that says the agent waits on you, with no question mark of its own. */
const WAITING = /\b(?:waiting (?:for|on) your (?:answer|reply|call|go-ahead|ok|confirmation|decision)|espero tu (?:respuesta|confirmaci[oó]n|ok|visto bueno|decisi[oó]n)|quedo a la espera)\b/i;
/** Questions nobody answers: "The cache was stale, who knew?". */
const RHETORICAL = /(?:^|[—–,:;]\s*|\s-\s)¿?(?:who knew|who'd have thought|why not|right|guess what|what could go wrong|go figure|qui[eé]n lo dir[ií]a|por qu[eé] no|verdad)\s*[?？]$/i;

// "Next: **…?**" leaves a closing "**" once the label's opening one is gone.
const tidy = (line: string) =>
  plain(line)
    .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
    .replace(/(?:\*\*|__)+$/, "")
    .trim();
const sentencesOf = (line: string) => line.split(/(?<=[.!?？])\s+/).map((s) => s.trim());
function asks(sentence: string): boolean {
  const core = sentence.replace(/\s*\([^)]*\)$/, "").replace(/[\s"'»”]+$/, "");
  return sentence.length >= 6 && /[?？]$/.test(core) && !RHETORICAL.test(core);
}
/** The line's last sentence when it asks ("Shall I push? (recommended)" does). */
function closingOf(line: string): string | null {
  const closing = sentencesOf(line)
    .filter((s) => !/^\([^)]*\)$/.test(s))
    .pop();
  return closing && asks(closing) ? clip(closing, 160) : null;
}

/**
 * The question an answer closes on, without lettered options. The «Next:» line counts if any
 * sentence in it asks, or if it asks you to choose; otherwise the question can sit just above it
 * ("Shall I run it?" then "Next: run the migration once you say so"). A plain last line has to end
 * on its question, or say it waits for your answer. A question mid-answer is rhetoric, not a wait.
 */
export function closingQuestion(text: string): string | null {
  const lines = proseLines(text).filter((l) => l.text.trim());
  const last = lines[lines.length - 1]?.text;
  if (!last) return null;
  const above = lines[lines.length - 2]?.text;
  const fromAbove = () => (above && !NEXT.test(above) ? closingOf(tidy(above)) : null);
  const next = NEXT.exec(last)?.[1];
  const line = tidy(next ?? last);
  if (next) {
    const asked = sentencesOf(line).find((s) => asks(s.replace(/^\([^)]*\)\s*/, "")));
    if (asked) return clip(asked.replace(/^\([^)]*\)\s*/, ""), 160);
    if (ASKS_YOU.test(line)) return clip(line, 160);
    return fromAbove();
  }
  const closing = closingOf(line);
  if (closing) return closing;
  return WAITING.test(line) ? (fromAbove() ?? clip(line, 160)) : null;
}

/** The whole recap for one answer. */
const CLAIMS = /\b(list[oa]s?|hech[oa]s?|termin(?:ado|ada|é)|complet(?:ado|ada|é)|arreglad[oa]s?|resuelt[oa]s?|funciona(?:n)?|pasa(?:n)? (?:los|todos|el)|en verde|done|fixed|works|passing|all tests pass)\b/i;
/**
 * A trace of a run: a count with its verb either side ("42 passed", "42 tests pass", "passed: 42",
 * "pasaron 42"), exit 0, PASS, 0 errors. A tick counts only next to a number, a test file or the
 * name of a check: "✓ Done" is decoration.
 */
const EVIDENCE =
  /\((?:medido|measured)\)|\b\d+(?:\s*\/\s*\d+)?\s*(?:(?:tests?|specs?|pruebas?)\s+)?(?:passed|passing|pass|pasan|pasaron|ok)\b|\b(?:passed|passing|pasan|pasaron)\s*[:=]?\s*\d+\b|\bexit(?: code)? 0\b|[✓✔]\s*(?:\d|[\w./-]+\.(?:test|spec)\.\w+|(?:tests?|build|lint|typecheck|tsc|check|pruebas?)\b)|\b\d+\s*[✓✔]|\bPASS\b|\b0 errors?\b|TSC_OK/i;
/** "not done yet", "isn't fixed", "no está listo", "todavía no funciona": a claim it isn't. */
const NEGATED = /(?:\b(?:not|never|no|nunca|sin)\b|n't\b)[^.!?,;\n]{0,12}$/i;
/** A fenced block counts as evidence only when it holds a run: a prompt line or a shell/output tag. */
const FENCE = /```([^\n`]*)\n([\s\S]*?)```/g;
const RUN_TAG = /^(?:console|shell-session|terminal|output|log|text|sh-session)$/i;
const PROMPT_LINE = /^\s*(?:\$|PS[^>]*>|>|❯)\s+\S/m;
/** Work that changes code; without it, "done" is about reading, planning or writing a plan. */
const CHANGE = /\b(arregl\w*|corregid\w*|implement\w*|cambi\w*|edit\w*|añad\w*|agregu?\w*|elimin\w*|refactoric\w*|migr\w*|funciona\w*|pasa(?:n)? (?:los|todos|el)|en verde|fix(?:ed|es)?|changed|edited|added|removed|updated|refactored|migrated|works|passing|all tests pass|bug)\b/i;
const READ_ONLY = /\b(plan|planning|revis\w*|review\w*|audit\w*|anali[sz]\w*|analy[sz]\w*|investig\w*|explor\w*|propuesta|proposal|resumen|summary|summari[sz]\w*|le[ií]do|read(?:ing)?|documento|spec|informe|report)\b/i;

function ranSomething(text: string): boolean {
  for (const m of text.matchAll(FENCE)) {
    const tag = m[1]!.trim();
    const body = m[2] ?? "";
    if (RUN_TAG.test(tag) || PROMPT_LINE.test(body) || EVIDENCE.test(body)) return true;
  }
  return false;
}

/**
 * Faro's discipline asks for a check before any claim. An answer that claims the work is done
 * without a trace of one gets a quiet flag; it never blocks anything. A pasted snippet is not a
 * trace, and a read-only task ("the plan is written", "I finished reviewing") has nothing to check.
 */
export function unverifiedClaim(text: string): boolean {
  const prose = proseLines(text)
    .map((l) => l.text)
    .join("\n");
  const claims = [...prose.matchAll(new RegExp(CLAIMS.source, "gi"))].filter((m) => !NEGATED.test(prose.slice(Math.max(0, m.index - 24), m.index)));
  if (claims.length === 0) return false;
  if (READ_ONLY.test(prose) && !CHANGE.test(prose)) return false;
  return !EVIDENCE.test(text.replace(FENCE, " ")) && !ranSomething(text);
}

export function recapOf(text: string, agentId: string, context: number | null, at = new Date().toISOString()): Recap {
  const parsed = parseChoices(text);
  return {
    v: 1,
    at,
    agentId,
    gist: gistOf(text),
    next: nextLine(text),
    question: parsed ? parsed.question : closingQuestion(text),
    choices: parsed?.choices ?? null,
    context,
    ...(!parsed && unverifiedClaim(text) ? { unverified: true } : {}),
  };
}

/** What a chip sends: the letter, so the agent can match it, and the option so the chat reads well. */
export function answerFor(choice: Choice): string {
  return `${choice.letter}) ${choice.text}`;
}

/** Reads a recap back from agent metadata, tolerating older or foreign shapes. */
export function readRecap(metadata: Readonly<Record<string, unknown>> | null | undefined): Recap | null {
  const raw = metadata?.[RECAP_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Recap>;
  if (typeof r.at !== "string" || typeof r.agentId !== "string") return null;
  return {
    ...(r.v === 1 ? { v: 1 as const } : {}),
    at: r.at,
    agentId: r.agentId,
    gist: typeof r.gist === "string" ? r.gist : null,
    next: typeof r.next === "string" ? r.next : null,
    question: typeof r.question === "string" ? r.question : null,
    choices: Array.isArray(r.choices) ? r.choices.filter((c): c is Choice => !!c && typeof c.letter === "string" && typeof c.text === "string") : null,
    context: typeof r.context === "number" ? r.context : null,
    ...(r.unverified === true ? { unverified: true } : {}),
  };
}

/** The recap ends on something only you can answer: lettered options or a closing question. */
export const asksUser = (recap: Recap | null): boolean => !!recap && (!!recap.question || (recap.choices?.length ?? 0) >= 2);

type AskingAgent = {
  status?: string;
  background?: boolean;
  parentAgentId?: string | null;
  labels?: Readonly<Record<string, string>>;
  metadata?: Readonly<Record<string, unknown>> | null;
};

/** Roles whose answers go to Faro's own cards, never to you. */
const CARD_ROLES = new Set<unknown>([ROLE_COUNCIL, ROLE_COUNCIL_CHAIR, ROLE_SWARM]);

/**
 * Idle on a question it asked you. Threads, council seats and arena candidates answer to their
 * parent or their card instead, so their questions don't count.
 */
export function waitsOnAnswer(agent: AskingAgent): boolean {
  if (agent.status !== "idle" || agent.background || agent.parentAgentId) return false;
  const meta = agent.metadata ?? {};
  if (typeof meta[DELEGATED_BY] === "string" || typeof meta[COUNCIL_META.id] === "string" || typeof meta[SWARM_META.id] === "string") return false;
  if (CARD_ROLES.has(agent.labels?.[LABEL_ROLE] ?? meta["faro.role"])) return false;
  return asksUser(readRecap(meta));
}

/** The recap once a new turn has started: the question is answered, so its options go too. */
export function answered(recap: Recap, at = new Date().toISOString()): Recap {
  return { ...recap, at, question: null, choices: null };
}
