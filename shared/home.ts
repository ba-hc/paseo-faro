/**
 * Home's numbers. The daemon keeps one small row per finished turn (when, which lane, tokens, price,
 * seconds, how it was paid, which mode) and sums them here: today, the week, 24 hourly and 14 daily
 * buckets, the lanes that did the work and the modes they ran in. Pure: no I/O, no model.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const CREWS = ["agent", "orchestrator", "worker", "swarm", "arena", "council"] as const;
export type CrewKind = (typeof CREWS)[number];

export type TurnRow = {
  /** When the turn ended, epoch ms. */
  at: number;
  agent: string;
  /** What the router called the lane, or the model, or the provider. */
  lane: string;
  vendor: string;
  tokens: number;
  /** The price the provider reported for this turn; for a plan turn it is what the API would charge. */
  usd: number | null;
  secs: number | null;
  billed: "plan" | "api" | "unknown";
  crew: CrewKind;
  ok: boolean;
};

const HOUR = 3600_000;
const DAY = 24 * HOUR;
export const STATS_KEEP_MS = 30 * DAY;

const totals = z.object({
  turns: z.number(),
  tokens: z.number(),
  secs: z.number(),
  /** Paid per token. */
  usd: z.number(),
  /** What the plan turns would have cost on the API: what your subscriptions covered. */
  covered: z.number(),
  failed: z.number(),
});
export type Totals = z.output<typeof totals>;

export const homeStatsOut = z.object({
  since: z.string().nullable(),
  today: totals,
  week: totals,
  /** 24 rolling hours, oldest first; the last one ends now. */
  hours: z.array(z.object({ turns: z.number(), tokens: z.number() })).max(24),
  /** 14 local days, oldest first; the last one is today. */
  days: z.array(z.object({ day: z.string().max(10), turns: z.number(), tokens: z.number() })).max(14),
  /** The lanes that did the week's work, most tokens first. */
  lanes: z.array(z.object({ lane: z.string().max(80), vendor: z.string().max(40), turns: z.number(), tokens: z.number(), share: z.number() })).max(8),
  crews: z.array(z.object({ crew: z.enum(CREWS), turns: z.number() })).max(CREWS.length),
});
export type HomeStats = z.output<typeof homeStatsOut>;

export const homeStats = defineRpc({
  name: "faro.home.stats",
  /** The client's UTC offset in minutes (`-getTimezoneOffset()`), so "today" is its today. */
  input: z.object({ tz: z.number().int().min(-900).max(900).default(0) }),
  output: homeStatsOut,
});

const zero = (): Totals => ({ turns: 0, tokens: 0, secs: 0, usd: 0, covered: 0, failed: 0 });

function add(t: Totals, r: TurnRow): void {
  t.turns++;
  t.tokens += r.tokens;
  t.secs += r.secs ?? 0;
  if (r.usd != null && r.usd > 0) {
    if (r.billed === "api") t.usd += r.usd;
    else if (r.billed === "plan") t.covered += r.usd;
  }
  if (!r.ok) t.failed++;
}

const round = (t: Totals): Totals => ({ ...t, secs: Math.round(t.secs), usd: Math.round(t.usd * 100) / 100, covered: Math.round(t.covered * 100) / 100 });

/** The local day (YYYY-MM-DD) of an instant, for a UTC offset in minutes. */
export function localDay(at: number, tz: number): string {
  return new Date(at + tz * 60_000).toISOString().slice(0, 10);
}

/** Start of the local day that holds `at`, as epoch ms. */
export function dayStart(at: number, tz: number): number {
  const shifted = at + tz * 60_000;
  return shifted - (((shifted % DAY) + DAY) % DAY) - tz * 60_000;
}

export function summarize(rows: readonly TurnRow[], now: number, tz = 0): HomeStats {
  const today = zero();
  const week = zero();
  const todayFrom = dayStart(now, tz);
  const weekFrom = now - 7 * DAY;
  const hours = Array.from({ length: 24 }, () => ({ turns: 0, tokens: 0 }));
  const firstDay = todayFrom - 13 * DAY;
  const days = Array.from({ length: 14 }, (_, i) => ({ day: localDay(firstDay + i * DAY + HOUR, tz), turns: 0, tokens: 0 }));
  const lanes = new Map<string, { lane: string; vendor: string; turns: number; tokens: number }>();
  const crews = new Map<CrewKind, number>();
  let first: number | null = null;

  for (const r of rows) {
    if (r.at > now + 60_000) continue;
    if (first === null || r.at < first) first = r.at;
    if (r.at >= todayFrom) add(today, r);
    if (r.at >= weekFrom) {
      add(week, r);
      const key = `${r.vendor}|${r.lane}`;
      const lane = lanes.get(key) ?? { lane: r.lane, vendor: r.vendor, turns: 0, tokens: 0 };
      lane.turns++;
      lane.tokens += r.tokens;
      lanes.set(key, lane);
      crews.set(r.crew, (crews.get(r.crew) ?? 0) + 1);
    }
    const h = 23 - Math.floor((now - r.at) / HOUR);
    if (h >= 0 && h < 24) {
      hours[h]!.turns++;
      hours[h]!.tokens += r.tokens;
    }
    if (r.at >= firstDay) {
      const d = Math.floor((r.at - firstDay) / DAY);
      if (d >= 0 && d < 14) {
        days[d]!.turns++;
        days[d]!.tokens += r.tokens;
      }
    }
  }

  const weekTokens = week.tokens || 1;
  return {
    since: first === null ? null : new Date(first).toISOString(),
    today: round(today),
    week: round(week),
    hours,
    days,
    lanes: [...lanes.values()]
      .sort((a, b) => b.tokens - a.tokens || b.turns - a.turns)
      .slice(0, 8)
      .map((l) => ({ ...l, lane: l.lane.slice(0, 80), vendor: l.vendor.slice(0, 40), share: Math.round((l.tokens / weekTokens) * 1000) / 10 })),
    crews: CREWS.map((crew) => ({ crew, turns: crews.get(crew) ?? 0 })).filter((c) => c.turns > 0),
  };
}

/** A row read back from disk, or null when it isn't one. */
export function cleanRow(v: unknown): TurnRow | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const at = num(r.at);
  const tokens = num(r.tokens);
  if (at === null || tokens === null || typeof r.agent !== "string" || typeof r.lane !== "string") return null;
  const crew = CREWS.includes(r.crew as CrewKind) ? (r.crew as CrewKind) : "agent";
  const billed = r.billed === "plan" || r.billed === "api" ? r.billed : "unknown";
  return {
    at,
    agent: r.agent.slice(0, 80),
    lane: r.lane.slice(0, 80),
    vendor: typeof r.vendor === "string" ? r.vendor.slice(0, 40) : "",
    tokens: Math.max(0, tokens),
    usd: num(r.usd),
    secs: num(r.secs),
    billed,
    crew,
    ok: r.ok !== false,
  };
}

const WORD: Readonly<Record<string, string>> = { gpt: "GPT", glm: "GLM", deepseek: "DeepSeek", minimax: "MiniMax", qwen: "Qwen", kimi: "Kimi", mimo: "MiMo", grok: "Grok", gemini: "Gemini", hy: "Hy" };

/**
 * A model id as people say it: "claude-opus-5-5" → "Opus 5.5", "gpt-6.2-sol" → "GPT-6.2 Sol",
 * "opencode/deepseek-v4.1-flash-free" → "DeepSeek V4.1 Flash (free)". A label that already reads
 * like one (spaces or capitals, as a routed lane is) comes back as it was.
 */
export function prettyModel(id: string): string {
  const raw = id.trim();
  if (!raw || /\s|[A-Z]/.test(raw)) return raw;
  let bare = raw.slice(raw.lastIndexOf("/") + 1);
  const long = bare.endsWith("[1m]");
  if (long) bare = bare.slice(0, -4);
  const tail = long ? " 1M" : "";
  const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?$/.exec(bare);
  if (claude) return `${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}${tail}`;
  const gpt = /^gpt-([\d.]+)(?:-(.+))?$/.exec(bare);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split("-").map(cap).join(" ")}` : ""}${tail}`;
  const parts = bare.split("-");
  const free = parts[parts.length - 1] === "free";
  if (free) parts.pop();
  return `${parts.map(cap).join(" ")}${free ? " (free)" : ""}${tail}`;
}

function cap(word: string): string {
  const w = word.toLowerCase();
  if (WORD[w]) return WORD[w]!;
  if (/^v\d/.test(w)) return w.toUpperCase();
  const hy = /^([a-z]+)(\d.*)$/.exec(w);
  if (hy && WORD[hy[1]!]) return `${WORD[hy[1]!]}${hy[2]}`;
  return w ? `${w[0]!.toUpperCase()}${w.slice(1)}` : w;
}
