/** The shape of a council, shared by the daemon that runs it and the card that draws it. */

export type CouncilStage = "positions" | "rebuttals" | "synthesis" | "done" | "failed";
export type CouncilRound = { stance: string | null; confidence: number | null; failed: boolean; vote?: string | null; turn?: string | null };
export type CouncilMember = { id: string; lens: string; lane: string; vendor: string; rounds: CouncilRound[] };
export type CouncilState = {
  id: string;
  chairId: string;
  question: string;
  stage: CouncilStage;
  members: CouncilMember[];
  chair: string;
  startedAt: string;
  updatedAt?: string;
  /** Everyone agreed with high confidence in round one, so the rebuttals were skipped. */
  unanimous?: boolean;
  /** The user asked for the rebuttal round even if round one is unanimous. */
  debate?: boolean;
  /** The user stopped waiting: members still thinking counted as silent and the chair decided. */
  forced?: boolean;
  /** One round only: no rebuttals, the chair decides on the first answers. */
  quick?: boolean;
  /** The lens pack the seats were drawn from. */
  pack?: CouncilPack;
  /** Marks the tags that delimit each position, so a member's text can't fake one. */
  nonce?: string;
  /** Schema version of this object in metadata. */
  v?: 1;
  /** What was done with the decision, so each follow-up runs once, across reloads and devices. */
  followUps?: CouncilFollowUps;
};

export type CouncilFollowUps = { built?: string; adr?: string; captain?: boolean };

/**
 * One lens per seat: what to look at first, never what to conclude. Diverse starting points are
 * what helps a debate; forced dissent is not, so every member critiques in round two instead.
 */
export const COUNCIL_LENSES: readonly string[] = [
  "Pragmatic: the simplest thing that works today, and its cost.",
  "Skeptic: what we take for granted and what evidence is missing.",
  "Long term: maintenance, architecture and the debt it leaves.",
  "User and product: the real impact on whoever uses it.",
];

/** Lens packs for Home's council picker: what each seat looks at first. */
export const COUNCIL_PACKS = {
  general: { label: "General", lenses: COUNCIL_LENSES },
  security: {
    label: "Security",
    lenses: [
      "Attacker: how this gets abused, by whom, and the cheapest exploit.",
      "Defender: detection, blast radius, and how we'd recover.",
      "Privacy: what data moves where, who can see it, and what we keep.",
      "Pragmatic: the protection worth its cost today.",
    ],
  },
  architecture: {
    label: "Architecture",
    lenses: [
      "Simplicity: the fewest moving parts that do the job.",
      "Scale: what breaks at 10× and 100× the load or the team.",
      "Operability: deploys, failures, on-call and observability.",
      "Cost: money, time and lock-in, now and in a year.",
    ],
  },
  product: {
    label: "Product and UX",
    lenses: [
      "First-time user: what they understand in the first minute.",
      "Power user: speed, shortcuts and what gets in the way daily.",
      "Edge cases: empty, huge, slow, offline, wrong input.",
      "Business: what it does for adoption, revenue and support load.",
    ],
  },
} as const satisfies Record<string, { label: string; lenses: readonly string[] }>;
export type CouncilPack = keyof typeof COUNCIL_PACKS;
export const COUNCIL_PACK_KEYS = Object.keys(COUNCIL_PACKS) as CouncilPack[];

/**
 * The lens for each seat. The order rotates by council (seeded), so seat 0 (often the top model)
 * isn't always the pragmatist: a lens never sticks to one vendor across councils.
 */
export function seatLenses(pack: CouncilPack | undefined, size: number, seed: string): string[] {
  const lenses = (COUNCIL_PACKS[pack ?? "general"] ?? COUNCIL_PACKS.general).lenses;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
  const offset = h % lenses.length;
  return Array.from({ length: size }, (_, i) => lenses[(i + offset) % lenses.length]!);
}

/**
 * A position wrapped in tags only Faro writes: the nonce is per council, and anything in the text
 * that looks like the tag is defanged, so a member (or a file it read) can't close it early or
 * pass off headings as Faro's.
 */
export function wrapPosition(text: string, nonce: string, attrs: string): string {
  const safe = text.split(nonce).join("·").replace(/<\s*\/?\s*position\b/gi, (m) => m.replace("<", "‹"));
  return `<position ${attrs} nonce="${nonce}">\n${safe}\n</position>`;
}

/**
 * The models a council's seats cycle through, from the router's picks: the best tier when it has
 * two of them, else the top two. Shared so Home's seat rows show what the daemon will run.
 */
export function seatPool<P extends { score: number; tier: string }>(picks: readonly P[]): P[] {
  const usable = picks.filter((p) => p.score > -5);
  if (!usable.length) return [];
  const top = usable.filter((p) => p.tier === usable[0]!.tier);
  return top.length >= 2 ? top : usable.slice(0, 2);
}

/** One pick per seat: the user's choice where it is still available, else the pool in turn. */
export function seatsFor<P extends { key: string; score: number; tier: string }>(picks: readonly P[], known: readonly P[], size: number, chosen: ReadonlyArray<string | undefined> = []): P[] {
  const pool = seatPool(picks);
  if (!pool.length) return [];
  const live = known.filter((p) => p.score > -5);
  return Array.from({ length: size }, (_, i) => live.find((p) => p.key === chosen[i]) ?? pool[i % pool.length]!);
}

export const COUNCIL_STATE_KEY = "faro.council";

/** How the messages Faro sends in each round begin, so the chat can fold them into one line. */
export const COUNCIL_OPENERS = {
  brief: "You sit on a council of",
  rebuttal: "The other members' positions, unsigned:",
  synthesis: "You chair a council of",
} as const;
export type CouncilStep = keyof typeof COUNCIL_OPENERS;

/** Openers of councils run before Faro switched to English, so old chats still fold. */
const LEGACY_OPENERS: ReadonlyArray<[CouncilStep, string]> = [
  ["brief", "Eres miembro de un consejo de"],
  ["rebuttal", "Estas son las posiciones de los otros miembros, sin firma:"],
  ["synthesis", "Presides un consejo de"],
];

export function councilStepOf(text: string | null | undefined): CouncilStep | null {
  const head = (text ?? "").trimStart().slice(0, 80);
  const all = [...(Object.entries(COUNCIL_OPENERS) as Array<[CouncilStep, string]>), ...LEGACY_OPENERS];
  for (const [step, opener] of all) if (head.startsWith(opener)) return step;
  return null;
}

/**
 * "Stance: …" and "Confidence: 70%" from an answer, tolerating bold and bullets. `label` may list
 * alternatives ("Stance|Postura"): members sometimes translate labels into the user's language.
 */
export function stanceOf(text: string, label: string): { stance: string | null; confidence: number | null } {
  const line = new RegExp(`^\\s*(?:[-*]\\s+)?(?:\\*\\*|__)?(?:${label})(?:\\*\\*|__)?\\s*[:：]\\s*(?:\\*\\*|__)?\\s*(.+)$`, "im").exec(text);
  const conf = /^\s*(?:[-*]\s+)?(?:\*\*|__)?(?:Confidence|Confianza)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(\d{1,3})/im.exec(text);
  const stance = line?.[1]?.replace(/\*\*|__|`/g, "").trim() ?? null;
  const n = conf ? Number(conf[1]) : NaN;
  return {
    stance: stance ? (stance.length > 200 ? `${stance.slice(0, 199)}…` : stance) : null,
    confidence: Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null,
  };
}

/** "Vote: B" as the letter, or a short free-text vote; null when the member did not vote. */
export function voteOf(text: string): string | null {
  const m = /^\s*(?:[-*]\s+)?(?:\*\*|__)?(?:Vote|Voto)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+)$/im.exec(text);
  const raw = m?.[1]?.replace(/\*\*|__|`/g, "").trim();
  if (!raw) return null;
  // "B", "B) …", "b)", "c porque…"; only "a" needs a delimiter, so "a phased rollout" stays text,
  // and "e.g. …" / "i.e. …" are prose.
  const letter = /^[a-z]\.[a-z]\./i.test(raw)
    ? null
    : /^([A-H])(?:[).:,\s]|$)/.exec(raw) ?? /^([a-h])(?:[).:]|$)/.exec(raw) ?? /^([b-h])[,\s]/.exec(raw);
  if (letter) return letter[1]!.toUpperCase();
  return raw.length > 60 ? `${raw.slice(0, 59)}…` : raw;
}

/** "other: rewrite it in Go" and "Other — rewrite it in Go" are the same vote. */
const voteKey = (vote: string) => norm(vote.replace(/^\s*(?:other|otra|otro)\s*[:：—-]\s*/i, "").replace(/…$/, ""));

/**
 * Round one ended in agreement, so a rebuttal would only add more of it. Any of:
 * - the same lettered option, everyone at 80 % or more;
 * - the same vote once normalised (letters or free text), with mean confidence 85 % or more;
 * - the same stance once normalised, everyone at 80 % or more.
 */
export function unanimous(members: readonly CouncilMember[]): boolean {
  if (members.length < 2) return false;
  const first = members.map((m) => m.rounds[0]);
  if (first.some((r) => !r || r.failed)) return false;
  const rounds = first as CouncilRound[];
  const conf = rounds.map((r) => r.confidence ?? 0);
  const everyone80 = conf.every((x) => x >= 80);
  const mean = conf.reduce((a, b) => a + b, 0) / conf.length;
  const same = (keys: string[]) => keys.every((k) => !!k) && new Set(keys).size === 1;
  if (rounds.every((r) => r.vote)) {
    const keys = rounds.map((r) => voteKey(r.vote!));
    if (same(keys) && (everyone80 || mean >= 85)) return true;
    // Different votes are disagreement, whatever the stances say.
    if (!same(keys)) return false;
  }
  return rounds.every((r) => r.stance) && same(rounds.map((r) => norm(r.stance!))) && everyone80;
}

/**
 * What another member reads of a position: from its Vote or Stance line on (no preamble, no tool
 * logs before the answer), at most `max` characters. Round two used to carry up to 6,000
 * characters per member; this keeps it near the 250 words round one asks for.
 */
export function positionOf(text: string, max = 2200): string {
  const m = /^\s*(?:[-*]\s+)?(?:\*\*|__)?(?:Vote|Voto|Stance|Postura)(?:\*\*|__)?\s*[:：]/im.exec(text);
  const from = (m ? text.slice(m.index) : text).trim();
  return from.length > max ? `${from.slice(0, max - 1).trimEnd()}…` : from;
}

export function readCouncil(metadata: Readonly<Record<string, unknown>> | null | undefined): CouncilState | null {
  const raw = metadata?.[COUNCIL_STATE_KEY];
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<CouncilState>;
  if (typeof s.id !== "string" || typeof s.question !== "string" || !Array.isArray(s.members)) return null;
  return {
    id: s.id,
    chairId: typeof s.chairId === "string" ? s.chairId : "",
    question: s.question,
    stage: (["positions", "rebuttals", "synthesis", "done", "failed"] as const).includes(s.stage as CouncilStage) ? (s.stage as CouncilStage) : "positions",
    members: s.members.map((m) => ({
      id: String(m.id),
      lens: String(m.lens ?? ""),
      lane: String(m.lane ?? ""),
      vendor: String(m.vendor ?? ""),
      rounds: Array.isArray(m.rounds) ? m.rounds : [],
    })),
    chair: typeof s.chair === "string" ? s.chair : "",
    startedAt: typeof s.startedAt === "string" ? s.startedAt : "",
    ...(typeof s.updatedAt === "string" ? { updatedAt: s.updatedAt } : {}),
    ...(s.unanimous ? { unanimous: true } : {}),
    ...(s.debate ? { debate: true } : {}),
    ...(s.forced ? { forced: true } : {}),
    ...(s.quick ? { quick: true } : {}),
    ...(typeof s.pack === "string" && (COUNCIL_PACK_KEYS as readonly string[]).includes(s.pack) ? { pack: s.pack } : {}),
    ...(typeof s.nonce === "string" && /^[\w-]{4,40}$/.test(s.nonce) ? { nonce: s.nonce } : {}),
    ...(s.v === 1 ? { v: 1 as const } : {}),
    ...(s.followUps && typeof s.followUps === "object" ? { followUps: readFollowUps(s.followUps) } : {}),
  };
}

function readFollowUps(raw: object): CouncilFollowUps {
  const f = raw as Record<string, unknown>;
  return {
    ...(typeof f.built === "string" ? { built: f.built } : {}),
    ...(typeof f.adr === "string" ? { adr: f.adr } : {}),
    ...(f.captain === true ? { captain: true } : {}),
  };
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();

/**
 * Did a member change sides between two rounds? The vote when both rounds have one, else the
 * stance, ignoring case and punctuation. The tally sent to the chair and the card's badge both
 * use this, so they never disagree.
 */
export function changedMind(a: CouncilRound | undefined, b: CouncilRound | undefined): boolean {
  if (!a || !b || a.failed || b.failed) return false;
  if (a.vote && b.vote) return norm(a.vote) !== norm(b.vote);
  if (!a.stance || !b.stance) return false;
  return norm(a.stance) !== norm(b.stance);
}

/** Did this member change its stance between the rounds? */
export function shifted(member: CouncilMember): boolean {
  const [a, b] = member.rounds;
  return changedMind(a, b);
}

/** A file name for an ADR: lower case, ASCII, dashes, at most 50 characters. */
export function adrSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  return slug || "decision";
}

/** The next ADR number after the files already in the folder ("0007-foo.md" → 8). */
export function nextAdrNumber(files: readonly string[]): number {
  let max = 0;
  for (const f of files) {
    const m = /^(\d{1,5})-.+\.md$/i.exec(f);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

/** The ADR's title: the chair's "Decision:" line, else the question's first line. */
export function adrTitle(question: string, decision: string): string {
  const line = stanceOf(decision, "Decision|Decisión").stance ?? question.split(NEWLINE)[0]!;
  return line.replace(/[.;,]\s*(?:reversible|irreversible|not reversible).*$/i, "").slice(0, 80).trim();
}

const NEWLINE = "\n";

/** A Michael Nygard style ADR from a council: the question as context, the chair's answer as the decision. */
export function adrMarkdown(n: number, state: Pick<CouncilState, "question" | "members" | "chair">, decision: string, date: string): string {
  const seats = state.members.map((m) => `- ${m.lens.split(":")[0]} (${m.lane})`).join(NEWLINE);
  return [
    `# ${String(n).padStart(4, "0")}. ${adrTitle(state.question, decision)}`,
    "",
    `Date: ${date}`,
    "",
    "Status: Accepted",
    "",
    "## Context",
    "",
    state.question,
    "",
    "## Decision",
    "",
    decision.trim(),
    "",
    "## How it was decided",
    "",
    `A Faro council of ${state.members.length} models from different vendors, chaired by ${state.chair}:`,
    "",
    seats,
    "",
  ].join(NEWLINE);
}

