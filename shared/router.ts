/**
 * Faro's model router. Pure functions shared by the app and the daemon: given the providers the
 * host can run, the quota left on each subscription and a kind of task, it ranks every
 * provider/model/effort lane and explains the pick.
 */
import { statKey, trackLane } from "./track";

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────

export const TASK_KINDS = ["plan", "build", "debug", "review", "ui", "explore", "quick"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
/** ultra: Fable, Astra. max: Opus, Sol, Gemini Neon. std: Sonnet, Terra. fast: Haiku, Luna, Go. */
export type Tier = "ultra" | "max" | "std" | "fast";
export type Strategy = "balanced" | "quality" | "saver";

export const KIND_LABEL: Record<TaskKind, string> = {
  plan: "Plan",
  build: "Build",
  debug: "Debug",
  review: "Review",
  ui: "UI",
  explore: "Explore",
  quick: "Quick",
};

/** What the provider snapshot tells us, trimmed to what routing needs. */
export type ProviderInfo = {
  provider: string;
  label: string;
  status: string;
  enabled: boolean;
  models: Array<{
    id: string;
    label: string;
    isDefault?: boolean;
    selectable?: boolean;
    thinking: string[];
    defaultThinking?: string | null;
  }>;
};

/** One usage window or problem for a subscription, from Paseo's usage reports. */
export type QuotaInfo = {
  sourceId: string;
  label: string;
  status: "available" | "unavailable" | "error";
  problem: string | null;
  plan: string | null;
  windows: Array<{
    id: string;
    label: string;
    remainingPct: number | null;
    resetsAt: string | null;
    runsOutAt: string | null;
    durationSeconds?: number | null;
  }>;
  /** Money or credits the source reports (an API balance), when it does. Faro never prices anything itself. */
  balances?: Array<{ id: string; label: string; unit: "usd" | "credits" | "requests" | "tokens"; used: number | null; remaining: number | null; limit: number | null }>;
};

export type Lane = {
  /** Value for `config.provider`: "provider" or "provider/model". */
  key: string;
  provider: string;
  providerLabel: string;
  vendor: string;
  model: string | null;
  modelLabel: string | null;
  tier: Tier;
  thinkingOptions: string[];
  defaultThinking: string | null;
  isDefault: boolean;
};

export type RoutePrefs = {
  strategy: Strategy;
  /** Lanes under this share of a window are skipped while another lane is healthy. */
  reservePct: number;
  /** Lane keys the user pinned per task kind. */
  overrides: Partial<Record<TaskKind, string>>;
  /**
   * Globs over lane keys ("claude/claude-sonnet-*") for the models that carry the bulk of the
   * work: building, exploring and quick jobs go to them first, others only as overflow.
   */
  workhorses?: string[];
  /** Which OpenCode models may be routed to: DeepSeek on Go only, all of Go, or everything. */
  opencode?: OpencodeScope;
};

export type OpencodeScope = "deepseek-go" | "go" | "all";

export type RouteRequest = {
  kind: TaskKind;
  /** Vendors to stay away from, e.g. the author's vendor for a review. */
  avoidVendors?: string[];
  /** How many distinct vendors to return, for an arena. */
  count?: number;
  /** Earlier attempts failed: go one tier up (pstack escalates after two failed runs). */
  escalate?: boolean;
  /** Agents running right now per provider, so parallel work spreads across subscriptions. */
  load?: Record<string, number>;
  /** A word from the caller ("sonnet", "deepseek") that pins the lanes whose key contains it. */
  prefer?: string;
  /** A swarm: one tier down from the kind's own, and the premium lanes only as a last resort. */
  cheap?: boolean;
  /**
   * The highest tier this job may use (1.20): a critic reading a plan, or an arena judge before it
   * says it is unsure, needs no max-tier model. Lanes above it are picked only when none at or
   * below it has quota; a lane you pinned is never held back.
   */
  ceiling?: Tier;
  /**
   * What worked for you (shared/track.ts): a nudge of at most two points per "provider/model|kind",
   * earned from your own verified and undone turns. Absent, routing is as before.
   */
  track?: ReadonlyMap<string, { nudge: number; reason: string | null }>;
  now?: number;
};

export type Pick = {
  lane: Lane;
  thinking: string | null;
  score: number;
  reasons: string[];
  quota: { remaining: number; window: string; resetsAt: string | null } | null;
};

export type RouteResult = {
  kind: TaskKind;
  picks: Pick[];
  ranked: Pick[];
  /** Plain-language reasons nothing could be picked. */
  blocked: string[];
};

// ── Vendors and tiers ─────────────────────────────────────────────────────────────────────────

const PROVIDER_VENDOR: Record<string, string> = {
  claude: "anthropic",
  codex: "openai",
  antigravity: "google",
  copilot: "github",
  muse: "muse",
};

export const VENDOR_LABEL: Record<string, string> = {
  anthropic: "Claude",
  openai: "OpenAI",
  google: "Gemini",
  github: "Copilot",
  opencode: "OpenCode",
  muse: "Muse",
  deepseek: "DeepSeek",
  pi: "Pi",
  other: "Otro",
};

/** OpenCode and Pi run other vendors' models; the model id says whose. */
export function vendorOf(provider: string, model: string | null): string {
  const p = provider.split("/")[0] ?? provider;
  const plan = subscriptionOf(p);
  if (PROVIDER_VENDOR[plan]) return PROVIDER_VENDOR[plan]!;
  const m = (model ?? "").toLowerCase();
  if (/anthropic|claude|opus|sonnet|haiku|fable/.test(m)) return "anthropic";
  if (/openai|gpt|codex|\bo\d/.test(m)) return "openai";
  if (/google|gemini/.test(m)) return "google";
  if (/deepseek/.test(m)) return "deepseek";
  if (p === "opencode") return "opencode";
  if (p === "pi") return "pi";
  return "other";
}

export function tierOf(id: string, label = ""): Tier {
  // Gateway prefixes ("opencode-go/…") say who serves the model, not how strong it is.
  const bare = id.slice(id.lastIndexOf("/") + 1);
  const s = `${bare} ${label}`.toLowerCase();
  if (/fable|astra|ultra/.test(s)) return "ultra";
  // "mini" as a word: inside "gemini" or "minimax" it says nothing about the price.
  if (/haiku|luna|\bmini\b|nano|flash|lite|small|spark/.test(s)) return "fast";
  // Gemini 4's Carbon and Argon list at Opus's price; a "Max" model (Qwen Max) is the big one.
  if (/opus|\bsol\b|-sol|neon|carbon|argon|\bpro\b|-pro|large|\bmax\b/.test(s)) return "max";
  return "std";
}

// ── Policy ────────────────────────────────────────────────────────────────────────────────────

/**
 * Tier each kind wants, before the strategy shifts it. Ultra models (Fable, Astra) bill extra
 * credits, so no kind, strategy or escalation asks for them: only a lane you pin in settings.
 */
const WANTED_TIER: Record<TaskKind, Tier> = {
  plan: "max",
  build: "std",
  debug: "max",
  review: "max",
  ui: "max",
  explore: "fast",
  quick: "fast",
};

/**
 * Vendor order per kind, after practitioner reports (poteto: Opus for frontend and managing
 * agents, Codex for systems work) and Codex's per-message costs. Reviews go to whoever did not
 * write the code (handled by avoidVendors).
 */
const VENDOR_ORDER: Record<TaskKind, string[]> = {
  plan: ["anthropic", "openai", "google"],
  build: ["openai", "anthropic", "opencode", "google"],
  debug: ["openai", "anthropic", "google"],
  review: ["openai", "anthropic", "google"],
  ui: ["anthropic", "openai", "google"],
  explore: ["openai", "anthropic", "opencode", "google"],
  quick: ["openai", "opencode", "anthropic", "google"],
};

/** Effort per kind, most wanted first; the first id the model offers wins. */
const EFFORT: Record<TaskKind, string[]> = {
  // high is enough for plans, council seats and the Captain; xhigh only where nothing else is offered.
  plan: ["high", "xhigh", "max", "medium"],
  build: ["medium", "high", "default"],
  debug: ["high", "xhigh", "medium"],
  review: ["high", "medium"],
  ui: ["high", "medium"],
  explore: ["low", "minimal", "medium"],
  quick: ["low", "minimal", "none", "medium"],
};

const TIERS: Tier[] = ["fast", "std", "max", "ultra"];
/** Never past max: ultra lanes are reached only by pinning them. */
function shift(tier: Tier, strategy: Strategy, escalate = false): Tier {
  let i = TIERS.indexOf(tier);
  if (strategy === "quality") i += 1;
  if (strategy === "saver") i -= 1;
  if (escalate) i += 1;
  return TIERS[Math.max(0, Math.min(TIERS.indexOf("max"), i))]!;
}

/** Kinds worth spending premium quota on. */
const PREMIUM_KINDS = new Set<TaskKind>(["plan", "review", "debug"]);

// ── Classification ────────────────────────────────────────────────────────────────────────────

const KIND_PATTERNS: Array<[TaskKind, RegExp]> = [
  ["review", /\b(revis|review|audit|critic|interrog|pr #?\d|pull request)/i],
  ["debug", /\b(bug|error|falla|fallo|crash|roto|rompe|no funciona|broken|fix|arregl|depur|debug|stack ?trace|excepci)/i],
  ["plan", /\b(plan|dise[ñn]a|arquitect|propuesta|spec|estrategia|roadmap|brainstorm|enfoque)/i],
  // "tema" alone is a topic ("el tema de pagos"), not a theme.
  ["ui", /\b(ui|ux|interfaz|pantalla|css|estilo|layout|tema (?:claro|oscuro|visual|de colou?r)|modo (?:claro|oscuro)|dark mode|theme|bot[oó]n|componente|frontend|animaci|responsive)/i],
  // "resume" alone is English for "continue"; the Spanish asks name what to summarize.
  ["explore", /\b(expl[ií]ca|d[oó]nde|c[oó]mo funciona|entiende|investiga|busca|lee|res[uú]me(?:lo|me|n de)\b|haz un resumen|summari[sz]e|qu[eé] hace|explore|find)/i],
  ["quick", /\b(renombra|typo|traduce|formatea|rename|bump|actualiza la versi)/i],
];

/**
 * The rules' guess, the kinds whose keywords matched, and whether that settles it: exactly one
 * kind matched. No keyword, or keywords of two kinds, is a guess worth asking a model about.
 * With no keyword, a task is build work: a short one ("add a CSV export") still writes code. Only
 * a few words with nothing to make ("hola", "thanks") go to the quick lane.
 */
export function classifyDetail(text: string): { kind: TaskKind; hits: TaskKind[]; sure: boolean } {
  const head = text.slice(0, 600);
  const hits = KIND_PATTERNS.filter(([, pattern]) => pattern.test(head)).map(([kind]) => kind);
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const kind = hits[0] ?? (words <= 3 && !BUILD_VERB.test(head) ? "quick" : "build");
  return { kind, hits, sure: hits.length === 1 };
}
const BUILD_VERB = /\b(a[ñn]ade|agrega|crea|implementa|haz|escribe|migra|refactoriza|add|create|implement|build|make|write|migrate|refactor)\b/i;

// ── Pace per window ───────────────────────────────────────────────────────────────────────────

type PacedWindow = { id: string; label: string; remainingPct: number | null; resetsAt: string | null; runsOutAt?: string | null; durationSeconds?: number | null };

/** Window length when the report leaves it out, from its name. */
function durationOf(w: PacedWindow): number | null {
  if (w.durationSeconds) return w.durationSeconds;
  const name = `${w.id} ${w.label}`;
  if (/week|seman/i.test(name)) return 7 * 86400;
  if (/5.?h|five.?hour|session|sesi[oó]n/i.test(name)) return 5 * 3600;
  if (/\bday|d[ií]a|daily/i.test(name)) return 86400;
  if (/month|mes/i.test(name)) return 30 * 86400;
  return null;
}

/**
 * How a quota window is being spent. `elapsed` is the share of the window gone by, so an even
 * spend leaves `1 - elapsed` of it; `pace` above 1 burns faster than that. `runsOutAt` is when
 * it empties at the current rate, only if that comes before the reset.
 */
export function windowPace(w: PacedWindow, now = Date.now()): { elapsed: number; pace: number; runsOutAt: string | null } | null {
  if (w.remainingPct == null || !w.resetsAt) return null;
  const duration = durationOf(w);
  const reset = Date.parse(w.resetsAt);
  if (!duration || !Number.isFinite(reset)) return null;
  const left = reset - now;
  const elapsed = 1 - left / (duration * 1000);
  // Right after a reset the ratio is noise.
  if (elapsed < 0.03 || elapsed > 1) return null;
  const used = Math.max(0, Math.min(1, 1 - w.remainingPct / 100));
  const pace = used / elapsed;
  let runsOutAt = w.runsOutAt ?? null;
  if (!runsOutAt && used > 0 && used < 1 && pace > 1) {
    const perMs = used / (elapsed * duration * 1000);
    runsOutAt = new Date(now + (1 - used) / perMs).toISOString();
  }
  if (runsOutAt && Date.parse(runsOutAt) >= reset) runsOutAt = null;
  return { elapsed, pace, runsOutAt };
}

/** Guesses the kind of task from the prompt. Defaults to building. */
export function classify(text: string): TaskKind {
  return classifyDetail(text).kind;
}

// ── Lanes and quota ───────────────────────────────────────────────────────────────────────────

const USABLE = new Set(["ready", "loading"]);

export function lanesOf(providers: ProviderInfo[]): Lane[] {
  const lanes: Lane[] = [];
  for (const p of providers) {
    if (!p.enabled || !USABLE.has(p.status)) continue;
    // Paseo launches agents by "provider/model": a provider still loading its models can't take work yet.
    const models = p.models.filter((m) => m.selectable !== false);
    for (const m of models) {
      lanes.push({
        key: `${p.provider}/${m.id}`,
        provider: p.provider,
        providerLabel: p.label,
        vendor: vendorOf(p.provider, m.id),
        model: m.id,
        modelLabel: m.label,
        tier: tierOf(m.id, m.label),
        thinkingOptions: m.thinking,
        defaultThinking: m.defaultThinking ?? null,
        isDefault: !!m.isDefault,
      });
    }
  }
  return lanes;
}

/** Usage sources name the subscription, not the harness; codex-lb pools Codex accounts. */
// ── Lane notes ────────────────────────────────────────────────────────────────────────────────

export type LaneNote = {
  /** 0 for the newest version of its family on this provider, 1 for the one before, … */
  age: number;
  /** Free, alpha or preview models: uneven quality, and their terms may allow keeping prompts. */
  experimental: boolean;
  /** Gateways that bill per token instead of drawing on a subscription. */
  payPerUse: boolean;
  /** A long-context variant of a model that also exists in a normal size. */
  longContext: boolean;
};

const EXPERIMENTAL = /\b(free|alpha|preview|experimental|beta|contributor)\b/i;

function bareModel(model: string): string {
  const slash = model.lastIndexOf("/");
  return (slash >= 0 ? model.slice(slash + 1) : model).replace(/\[[^\]]*\]/g, "").toLowerCase();
}

/** "claude-opus-5-5" → family "claude-opus", version [5, 5]; "gpt-6.2-sol" → "gpt-sol", [6, 2]. */
function familyOf(model: string): { family: string; version: number[] } {
  const bare = bareModel(model);
  const version = (bare.match(/\d+/g) ?? []).map(Number);
  const family = bare
    .replace(/[\d.]+/g, "")
    .replace(/\b(free|fast|healthcare)\b/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return { family, version };
}

function newer(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Per lane: how many generations behind it is, and whether it is experimental or billed per use. */
export function laneNotes(lanes: Lane[]): Map<string, LaneNote> {
  const groups = new Map<string, Array<{ key: string; version: number[] }>>();
  for (const lane of lanes) {
    if (!lane.model) continue;
    const { family, version } = familyOf(lane.model);
    const prefix = lane.model.includes("/") ? lane.model.slice(0, lane.model.lastIndexOf("/")) : "";
    const group = `${lane.provider}|${prefix}|${family}`;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({ key: lane.key, version });
  }
  const age = new Map<string, number>();
  for (const members of groups.values()) {
    const versions = [...new Set(members.map((m) => m.version.join(".")))]
      .map((v) => (v ? v.split(".").map(Number) : []))
      .sort((a, b) => newer(b, a));
    for (const m of members) age.set(m.key, versions.findIndex((v) => v.join(".") === m.version.join(".")));
  }
  const notes = new Map<string, LaneNote>();
  for (const lane of lanes) {
    const id = `${lane.model ?? ""} ${lane.modelLabel ?? ""}`;
    notes.set(lane.key, {
      age: Math.max(0, age.get(lane.key) ?? 0),
      experimental: EXPERIMENTAL.test(id.replace(/[-_]/g, " ")),
      // OpenCode Zen ("opencode/…") bills per token; OpenCode Go ("opencode-go/…") is a subscription.
      payPerUse: lane.provider === "opencode" && /^opencode\//.test(lane.model ?? ""),
      longContext: /\[1m\]|-1m\b/i.test(lane.model ?? ""),
    });
  }
  return notes;
}

/** OpenCode serves several gateways; keep only the ones the user wants to spend on. */
export function laneAllowed(lane: Lane, scope: OpencodeScope = "deepseek-go"): boolean {
  if (lane.provider !== "opencode" || scope === "all") return true;
  const model = lane.model ?? "";
  if (!model.startsWith("opencode-go/")) return false;
  return scope === "go" || /deepseek/i.test(model);
}

/** Lanes the router may use under the user's preferences. */
export function usableLanes(providers: ProviderInfo[], prefs: { opencode?: OpencodeScope }): Lane[] {
  return lanesOf(providers).filter((l) => laneAllowed(l, prefs.opencode));
}

function globRe(glob: string): RegExp {
  return new RegExp(`^${glob.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");
}

/**
 * A workhorse entry is a glob over lane keys, optionally with the effort it always runs at:
 * "opencode/opencode-go/deepseek-*-flash@max".
 */
export function splitHorse(entry: string): { glob: string; effort: string | null } {
  const m = /^(.*\S)@([a-z]+)$/i.exec(entry.trim());
  return m ? { glob: m[1]!, effort: m[2]!.toLowerCase() } : { glob: entry.trim(), effort: null };
}

/** Whether a lane matches one of the user's workhorse globs. */
export function isWorkhorse(lane: Lane, globs: string[] | undefined): boolean {
  return (globs ?? []).some((g) => {
    const { glob } = splitHorse(g);
    return !!glob && globRe(glob).test(lane.key);
  });
}

/** The effort a workhorse entry pins for this lane, if the lane offers it. */
export function horseEffort(lane: Lane, globs: string[] | undefined): string | null {
  for (const entry of globs ?? []) {
    const { glob, effort } = splitHorse(entry);
    if (effort && glob && globRe(glob).test(lane.key) && lane.thinkingOptions.includes(effort)) return effort;
  }
  return null;
}

/** Kinds the workhorses take first; planning, UI, hard bugs and reviews stay with the premium models. */
const WORKHORSE_KINDS = new Set<TaskKind>(["build", "explore", "quick"]);

/** Lanes worth offering by hand: the newest of each family, nothing experimental. */
/**
 * Two starting profiles when the user configured none: the strongest current model and the best
 * one tier down, preferring one vendor so the pair reads as "deep" and "fast". Built from what the
 * host runs, so it never names a model that isn't there.
 */
export function fallbackProfiles(lanes: Lane[]): Array<{ id: string; name: string; provider: string; thinkingOptionId: string | null; modeId: null }> {
  const rank = (t: Tier) => ["ultra", "max", "std", "fast"].indexOf(t);
  const pool = currentLanes(lanes.filter((l) => l.model)).sort((a, b) => rank(a.tier) - rank(b.tier) || Number(b.isDefault) - Number(a.isDefault));
  const first = pool[0];
  if (!first) return [];
  const second = pool.find((l) => l.vendor === first.vendor && rank(l.tier) > rank(first.tier)) ?? pool.find((l) => l.key !== first.key);
  const effort = (l: Lane) => (l.thinkingOptions.includes("medium") ? "medium" : l.defaultThinking);
  return [first, second].filter((l): l is Lane => !!l).map((l, i) => ({
    id: i === 0 ? "faro-default" : "faro-second",
    name: [l.providerLabel, l.modelLabel ?? l.model].filter(Boolean).join(" "),
    provider: l.key,
    thinkingOptionId: effort(l),
    modeId: null,
  }));
}

export function currentLanes(lanes: Lane[]): Lane[] {
  const notes = laneNotes(lanes);
  return lanes.filter((l) => {
    const n = notes.get(l.key);
    return !n || (n.age === 0 && !n.experimental && !n.longContext);
  });
}

/**
 * The subscription a provider draws on. Custom providers wrap the same CLIs ("codex-lean",
 * "claude-orq") and usage sources can be pools ("codex-lb"): they all count against one plan.
 */
export function subscriptionOf(id: string): string {
  const s = (id.split(":")[0] ?? id).split("/")[0] ?? id;
  if (s.startsWith("codex")) return "codex";
  if (s.startsWith("claude")) return "claude";
  return s;
}

function providerForSource(sourceId: string): string {
  return subscriptionOf(sourceId);
}

type Health = {
  remaining: number;
  window: string;
  resetsAt: string | null;
  runsOutSoon: boolean;
  /** Weekly use projected to the reset at the current pace; above 1 the week runs dry early. */
  pace: number | null;
  /** Remaining share of the weekly window, when the host reports one. */
  weekly: number | null;
  weeklyResetsAt: string | null;
  /** Windows that only count for some models, such as a weekly cap on Fable. */
  models: Array<{ hint: string; remaining: number; window: string; resetsAt: string | null }>;
  problem: string | null;
};

const MODEL_WINDOW = /model[_-]([a-z0-9.]+)/i;

/** What quotasFromUsage says when a source simply reports nothing: unknown, not broken. */
export const NO_QUOTA_DATA = "no quota data";

/** The tightest window per provider. Null when the host reports nothing for it. */
export function healthByProvider(quotas: QuotaInfo[], now: number): Map<string, Health> {
  const out = new Map<string, Health>();
  for (const q of quotas) {
    const provider = providerForSource(q.sourceId);
    if (q.status !== "available") {
      // A source with nothing to report says nothing about the account; only real errors count.
      if (!out.has(provider) && q.problem && q.problem !== NO_QUOTA_DATA)
        out.set(provider, { remaining: 1, window: "", resetsAt: null, runsOutSoon: false, pace: null, weekly: null, weeklyResetsAt: null, models: [], problem: q.problem });
      continue;
    }
    let tight: Health | null = null;
    let pace: number | null = null;
    let weekly: number | null = null;
    let weeklyResetsAt: string | null = null;
    const models: Health["models"] = [];
    for (const w of q.windows) {
      if (w.remainingPct == null) continue;
      const remaining = Math.max(0, Math.min(1, w.remainingPct / 100));
      const scoped = MODEL_WINDOW.exec(w.id);
      if (scoped) {
        models.push({ hint: scoped[1]!.toLowerCase(), remaining, window: w.label, resetsAt: w.resetsAt });
        continue;
      }
      const runsOutSoon = !!w.runsOutAt && (!w.resetsAt || Date.parse(w.runsOutAt) < Date.parse(w.resetsAt)) && Date.parse(w.runsOutAt) - now < 6 * 3600_000;
      const isWeek = /week|sem/i.test(`${w.id} ${w.label}`) || (w.durationSeconds ?? 0) >= 5 * 86400;
      if (isWeek) {
        weekly = remaining;
        weeklyResetsAt = w.resetsAt;
        // claude-pacer: projected use at reset = used share / elapsed share of the window.
        const duration = (w.durationSeconds ?? 7 * 86400) * 1000;
        const left = w.resetsAt ? Date.parse(w.resetsAt) - now : NaN;
        const elapsed = Number.isFinite(left) ? 1 - left / duration : NaN;
        if (elapsed > 0.08 && elapsed <= 1) pace = (1 - remaining) / elapsed;
      }
      if (!tight || remaining < tight.remaining)
        tight = { remaining, window: w.label, resetsAt: w.resetsAt, runsOutSoon, pace: null, weekly: null, weeklyResetsAt: null, models: [], problem: null };
    }
    if (tight) {
      tight.pace = pace;
      tight.weekly = weekly;
      tight.weeklyResetsAt = weeklyResetsAt;
      tight.models = models;
    }
    const prev = out.get(provider);
    // With several accounts (a pool), keep the healthiest one.
    if (tight && (!prev || prev.problem || tight.remaining > prev.remaining)) out.set(provider, tight);
  }
  return out;
}

// ── Ranking ───────────────────────────────────────────────────────────────────────────────────

function pickEffort(lane: Lane, kind: TaskKind, strategy: Strategy, light = false): string | null {
  if (lane.thinkingOptions.length === 0) return null;
  const wanted = [...EFFORT[kind]];
  // Under a ceiling below the kind's own tier, the job is a lighter one: medium first.
  if (light) wanted.unshift("medium");
  // Saver thins the doing, not the thinking: a plan every worker follows, a review or a debug keep
  // their effort (a few thousand tokens), while builds, reads and quick jobs go light.
  if (strategy === "saver" && !PREMIUM_KINDS.has(kind)) wanted.unshift("low", "medium");
  if (strategy === "quality") wanted.unshift("high", "xhigh");
  for (const id of wanted) if (lane.thinkingOptions.includes(id)) return id;
  return lane.defaultThinking ?? null;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function route(providers: ProviderInfo[], quotas: QuotaInfo[], prefs: RoutePrefs, req: RouteRequest): RouteResult {
  const now = req.now ?? Date.now();
  const lanes = usableLanes(providers, prefs);
  const health = healthByProvider(quotas, now);
  const workKind = WORKHORSE_KINDS.has(req.kind);
  const horses = new Set(lanes.filter((l) => isWorkhorse(l, prefs.workhorses)).map((l) => l.key));
  const prefer = req.prefer?.trim().toLowerCase() || null;
  const avoid = new Set(req.avoidVendors ?? []);
  const shifted = shift(WANTED_TIER[req.kind], req.cheap ? "saver" : prefs.strategy, req.escalate);
  const ceiling = req.ceiling ? TIERS.indexOf(req.ceiling) : null;
  const wantTier = ceiling !== null && TIERS.indexOf(shifted) > ceiling ? req.ceiling! : shifted;
  const light = ceiling !== null && ceiling < TIERS.indexOf(WANTED_TIER[req.kind]);
  const pinnedKeys = new Set<string>();
  const order = VENDOR_ORDER[req.kind];
  const reserve = prefs.reservePct / 100;
  const pinned = prefs.overrides[req.kind];
  const notes = laneNotes(lanes);

  const blocked: string[] = [];
  for (const p of providers) {
    if (!p.enabled) continue;
    if (!USABLE.has(p.status)) blocked.push(`${p.label}: ${p.status === "unavailable" ? "CLI not found on the daemon" : "error"}`);
  }

  const ranked: Pick[] = lanes.map((lane) => {
    const reasons: string[] = [];
    let score = 0;
    const ultra = lane.tier === "ultra";
    // An agent asking for Fable doesn't unlock it; only you can, by pinning that exact lane.
    const asked = !!prefer && !ultra && `${lane.key} ${lane.modelLabel ?? ""}`.toLowerCase().includes(prefer);
    const pin = pinned === lane.key || (pinned === lane.provider && !ultra) || asked;
    if (pin) {
      score += 20;
      pinnedKeys.add(lane.key);
      reasons.push(asked ? "asked by the main agent" : "pinned in settings");
    } else if (ultra) {
      score -= 10;
      reasons.push("bills extra credits: pin it in settings to use it");
    }
    // A swarm's first pass keeps to the fast tier: a workhorse above it (Sonnet, by default) carried
    // a third of a "cheap" swarm's steps and most of its spend. An escalation lifts the ceiling.
    const horse = horses.has(lane.key) && !(req.cheap && !req.escalate && lane.tier !== "fast");
    if (workKind && horses.size > 0) {
      // The user's workhorses carry building, exploring and quick jobs; the rest is overflow.
      if (horse) {
        score += 5;
        reasons.push("workhorse");
      } else if (!pin) {
        score -= 2;
        reasons.push("kept for heavy work");
      }
    } else {
      const rank = order.indexOf(lane.vendor);
      score += rank === 0 ? 3 : rank === 1 ? 2 : rank === 2 ? 1 : 0;
      if (rank === 0) reasons.push(`${VENDOR_LABEL[lane.vendor] ?? lane.vendor} leads for ${KIND_LABEL[req.kind].toLowerCase()}`);
    }
    const running = req.load?.[subscriptionOf(lane.provider)] ?? 0;
    if (running > 0) {
      score -= Math.min(6, running * 1.2);
      reasons.push(running === 1 ? "1 agent already on this plan" : `${running} agents already on this plan`);
    }
    if (req.cheap && !pin) {
      if (lane.tier === "max") {
        score -= 3;
        reasons.push("a swarm keeps to cheaper models");
      } else if (req.escalate) {
        // A step a cheap model failed goes one tier up, not to another cheap model.
        if (lane.tier === "fast") {
          score -= 4;
          reasons.push("a cheap model already tried this");
        }
      } else if (lane.tier === "fast") {
        score += 1;
        reasons.push("cheap and fast");
      } else {
        score -= 1;
        reasons.push("a swarm's first pass keeps to fast models");
      }
    }
    const gap = Math.abs(TIERS.indexOf(lane.tier) - TIERS.indexOf(wantTier));
    score += gap === 0 ? 2.5 : gap === 1 ? 1 : -0.5;
    if (lane.isDefault) score += 0.3;
    const note = notes.get(lane.key);
    if (note) {
      if (note.age > 0) {
        score -= Math.min(1.5, note.age * 0.5);
        reasons.push(note.age === 1 ? "newer version exists" : `${note.age} versions behind`);
      }
      if (note.longContext) score -= 0.1;
      if (note.experimental && !pin) {
        score -= 3;
        reasons.push("free or preview: uneven quality, may keep what you send");
      }
      if (note.payPerUse && !pin) {
        score -= 1.5;
        reasons.push("OpenCode Zen bills per use");
      }
    }
    if (avoid.has(lane.vendor)) {
      score -= 8;
      reasons.push("same vendor as the author");
    } else if (avoid.size) {
      score += 1;
      reasons.push("different vendor from the author");
    }
    // Your own record with this model for this kind of task, when there is enough of it.
    const learned = req.track?.get(statKey(trackLane(lane.provider, lane.model), req.kind));
    if (learned && learned.nudge) {
      score += Math.max(-2, Math.min(2, learned.nudge));
      if (learned.reason) reasons.push(learned.reason);
    }

    const base = health.get(subscriptionOf(lane.provider)) ?? null;
    // A window that only counts for this model (a weekly cap on Fable, say) applies when tighter.
    const scoped = base && !base.problem ? base.models.find((m) => (lane.model ?? "").toLowerCase().includes(m.hint)) : undefined;
    const h = base && scoped && scoped.remaining < base.remaining ? { ...base, remaining: scoped.remaining, window: scoped.window, resetsAt: scoped.resetsAt } : base;
    let quota: Pick["quota"] = null;
    if (!h) {
      // No usage report (a flat-rate plan such as OpenCode Go): assume half, neither bonus nor penalty.
      if (!note?.payPerUse) score += 0.75;
    } else if (h.problem) {
      score -= 6;
      reasons.push(h.problem);
    } else if (h) {
      quota = { remaining: h.remaining, window: h.window, resetsAt: h.resetsAt };
      if (h.remaining < reserve) {
        score -= 12;
        reasons.push(`${h.window} quota nearly gone (${pct(h.remaining)})`);
      } else {
        score += h.remaining * 1.5;
        if (h.runsOutSoon) {
          score -= 1.5;
          reasons.push("runs out before reset at this pace");
        }
        const premium = lane.tier === "max" || lane.tier === "ultra";
        // When the week burns too fast, step down a tier rather than switch vendors.
        if (h.pace != null && h.pace > 1 && premium) {
          score -= Math.min(2, (h.pace - 1) * 3);
          reasons.push(`weekly pace high (${Math.round(h.pace * 100)}%): lighter model`);
        }
        // Keep premium headroom for planning, review and hard bugs.
        if (premium && !PREMIUM_KINDS.has(req.kind) && h.weekly != null && h.weekly < 0.3) {
          score -= 1.5;
          reasons.push("saving premium quota for plan and review");
        }
        // Use it or lose it: plenty of the week left and it resets within a day.
        const resetIn = h.weeklyResetsAt ? Date.parse(h.weeklyResetsAt) - now : Infinity;
        if (h.weekly != null && resetIn > 0 && resetIn < 24 * 3600_000 && h.weekly > 0.4) {
          score += 0.8;
          reasons.push(`weekly quota resets soon with ${pct(h.weekly)} left`);
        }
      }
    }
    if (ceiling !== null && !pin && TIERS.indexOf(lane.tier) > ceiling) {
      score -= 4;
      reasons.push("more than this job needs");
    }
    const thinking = horseEffort(lane, prefs.workhorses) ?? pickEffort(lane, req.kind, prefs.strategy, light && !pin);
    return { lane, thinking, score: Math.round(score * 100) / 100, reasons, quota };
  });

  ranked.sort((a, b) => b.score - a.score);
  // Under a ceiling, the lanes at or below it, unless none of them has quota.
  const within = ceiling === null ? ranked : ranked.filter((p) => pinnedKeys.has(p.lane.key) || TIERS.indexOf(p.lane.tier) <= ceiling);
  const pool = within.some((p) => p.score > -5) ? within : ranked;
  const count = Math.max(1, req.count ?? 1);
  const picks: Pick[] = [];
  const vendors = new Set<string>();
  for (const p of pool) {
    if (picks.length >= count) break;
    if (count > 1 && vendors.has(p.lane.vendor)) continue;
    picks.push(p);
    vendors.add(p.lane.vendor);
  }
  // Not enough vendors for an arena: fill with the next best lanes.
  for (const p of pool) {
    if (picks.length >= count) break;
    if (!picks.includes(p)) picks.push(p);
  }
  if (lanes.length === 0 && blocked.length === 0) blocked.push("No active providers on this host.");
  return { kind: req.kind, picks, ranked, blocked };
}

/** One line for a chip: "Codex · gpt-6.1-sol · high". */
export function laneLabel(p: Pick): string {
  return [p.lane.providerLabel, p.lane.modelLabel ?? p.lane.model, p.thinking].filter(Boolean).join(" · ");
}

/** The agent config a pick starts with. */
export function pickConfig(p: Pick): { provider: string; thinkingOptionId?: string } {
  return { provider: p.lane.key, ...(p.thinking ? { thinkingOptionId: p.thinking } : {}) };
}

// ── Raw Paseo payloads → shapes ───────────────────────────────────────────────────────────────

type RawModel = { id: string; label?: string; isDefault?: boolean; isSelectable?: boolean; thinkingOptions?: Array<{ id: string }>; defaultThinkingOptionId?: string };
type RawProvider = { provider: string; label?: string; status?: string; enabled?: boolean; models?: RawModel[] };

export function providersFromSnapshot(entries: unknown): ProviderInfo[] {
  const list = Array.isArray(entries) ? (entries as RawProvider[]) : [];
  return list.map((e) => ({
    provider: e.provider,
    label: e.label ?? e.provider,
    status: e.status ?? "unavailable",
    enabled: e.enabled !== false,
    models: (e.models ?? []).map((m) => ({
      id: m.id,
      label: m.label ?? m.id,
      isDefault: m.isDefault,
      selectable: m.isSelectable,
      thinking: (m.thinkingOptions ?? []).map((t) => t.id),
      defaultThinking: m.defaultThinkingOptionId ?? null,
    })),
  }));
}

type RawUsage = {
  providerId: string;
  displayName?: string;
  status?: "available" | "unavailable" | "error";
  planLabel?: string | null;
  error?: string | null;
  windows?: Array<{
    id: string;
    label: string;
    remainingPct?: number | null;
    usedPct?: number | null;
    resetsAt?: string | null;
    runsOutAt?: string | null;
    durationSeconds?: number;
  }>;
  balances?: Array<{ id: string; label: string; unit?: string; used?: number | null; remaining?: number | null; limit?: number | null }>;
};

const BALANCE_UNITS = new Set(["usd", "credits", "requests", "tokens"]);

export function quotasFromUsage(providers: unknown): QuotaInfo[] {
  const list = Array.isArray(providers) ? (providers as RawUsage[]) : [];
  return list.map((u) => {
    const error = u.error ?? "";
    return {
      sourceId: u.providerId,
      label: u.displayName ?? u.providerId,
      status: u.status ?? "unavailable",
      problem:
        u.status === "available"
          ? null
          : /expired|caduc/i.test(error)
            ? "sign-in expired: open the CLI to sign in"
            : /no.?quota|rejected|401|403/i.test(error)
              ? "account rejects requests"
              : NO_QUOTA_DATA,
      plan: u.planLabel ?? null,
      windows: (u.windows ?? []).map((w) => ({
        id: w.id,
        label: w.label,
        remainingPct: w.remainingPct ?? (w.usedPct != null ? 100 - w.usedPct : null),
        resetsAt: w.resetsAt ?? null,
        runsOutAt: w.runsOutAt ?? null,
        durationSeconds: w.durationSeconds ?? null,
      })),
      ...(u.balances?.length
        ? {
            balances: u.balances
              .filter((b) => b.unit && BALANCE_UNITS.has(b.unit))
              .map((b) => ({ id: b.id, label: b.label, unit: b.unit as "usd" | "credits" | "requests" | "tokens", used: b.used ?? null, remaining: b.remaining ?? null, limit: b.limit ?? null })),
          }
        : {}),
    };
  });
}
