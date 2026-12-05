/**
 * Faro's model router. Pure functions shared by the app and the daemon: given the providers the
 * host can run, the quota left on each subscription and a kind of task, it ranks every
 * provider/model/effort lane and explains the pick.
 */
import { blendedCostPerM, costClass, freeTwins, knownModel, runsOpencode, spendAllows, valueEfficiencyBonus, type SpendPolicy } from "./prices";
import { lookupNudge, trackLane, type SizeBucket } from "./track";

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
  /**
   * What a custom provider `extends` in the daemon config ("opencode"), followed to the end of the
   * chain. The provider snapshot doesn't carry it; the server adds it so a wrapper of OpenCode is
   * held to OpenCode's spend rule. Absent for built-in providers.
   */
  base?: string | null;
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
  /** The provider's `extends` (see ProviderInfo.base). */
  base?: string;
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
  /**
   * Lanes under this share of a window are skipped while another lane is healthy. A pin can still
   * hold one that has some left; a lane with none (2% or less) is skipped whatever pins it.
   */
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
  /**
   * Globs over lane keys Faro never routes to, not even when the main agent asks for them or a
   * kind pins them (1.23): "claude*" keeps every delegated thread off Claude, "*fable*" off Fable.
   */
  blocked?: string[];
  /**
   * What OpenCode may cost (1.23): "free" keeps it to $0 models, "cheap" adds the cheap ones
   * (DeepSeek, Hy4 and MiMo Flash, Haiku), "any" lifts the limit. A hard rule, like a block: a pin
   * or the main agent's ask can't reach a lane above it. Subscription CLIs are not affected.
   */
  spend?: SpendPolicy;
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
  /**
   * Critical-path work (the checks writer, a review). It may take the best lane even with one
   * agent already on that subscription; from two on the lane is saturated and the job spreads
   * like any other, so a wave of parallel tasks does not pile every helper on Codex.
   */
  ignoreLoad?: boolean;
  /** Keep the chosen effort at or below this id when the lane offers it (checks stay at medium). */
  effortCeiling?: string;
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
  /**
   * 1.24: the size of the task, for the contextual track key ("provider/model|kind|size"); the plain
   * "provider/model|kind" nudge is used when that size has no record of its own.
   */
  sizeBucket?: SizeBucket;
  /**
   * Gateways, plans or logins out of quota right now ("opencode-go", "claude", "claude-work"; see
   * `exhaustKey`): their paid lanes are skipped. A plan name marks every login of it that has no
   * usage source of its own; a login with one is marked by its provider id alone.
   */
  exhausted?: string[];
  /**
   * Gateways, plans or logins a swarm saw rate-limit and gave up on, named like `exhausted`. A hint,
   * not a quota stop: their paid lanes lose 12, so siblings and later rungs route around them while
   * another lane is healthy, and still use them when nothing else is.
   */
  cooling?: string[];
  /** A model that ran out: its free twin on another gateway is the first fallback (same model, $0). */
  twinOf?: string;
  now?: number;
};

export type ScorePart = {
  key: string;
  label: string;
  points: number;
};

export type Pick = {
  lane: Lane;
  thinking: string | null;
  score: number;
  reasons: string[];
  scoreParts?: ScorePart[];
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
  zhipu: "GLM",
  alibaba: "Qwen",
  minimax: "MiniMax",
  xiaomi: "MiMo",
  tencent: "Hunyuan",
  moonshot: "Kimi",
  xai: "Grok",
  nvidia: "Nemotron",
  meituan: "LongCat",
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
  // 1.23: gateways serve many labs; a review "from another lab" needs to tell them apart.
  if (/\bglm/.test(m)) return "zhipu";
  if (/qwen/.test(m)) return "alibaba";
  if (/minimax/.test(m)) return "minimax";
  if (/mimo/.test(m)) return "xiaomi";
  if (/\bhy\d|hunyuan/.test(m)) return "tencent";
  if (/kimi/.test(m)) return "moonshot";
  if (/grok/.test(m)) return "xai";
  if (/nemotron/.test(m)) return "nvidia";
  if (/longcat/.test(m)) return "meituan";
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
  plan: ["anthropic", "openai", "google", "deepseek"],
  build: ["openai", "anthropic", "opencode", "deepseek", "google"],
  debug: ["openai", "anthropic", "deepseek", "google"],
  review: ["openai", "anthropic", "deepseek", "google"],
  ui: ["anthropic", "openai", "deepseek", "google"],
  explore: ["openai", "anthropic", "opencode", "deepseek", "google"],
  quick: ["openai", "opencode", "anthropic", "deepseek", "google"],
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

/**
 * What a lane with no quota left (a window at or under OUT_AT, or its gateway marked out) scores:
 * more than every bonus the router can stack on one lane (a pin is +20, a workhorse +5, a
 * learned nudge +2), so it stays under the -5 that callers read as "nothing usable" and is chosen
 * only when no other lane is.
 */
const SPENT_PENALTY = -40;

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
  // A provider can send a run-out time that isn't a real clock time (or is already past): ignore it.
  let runsOutAt = typeof w.runsOutAt === "string" ? w.runsOutAt : null;
  if (runsOutAt) {
    const reported = Date.parse(runsOutAt);
    if (!Number.isFinite(reported) || reported <= now) runsOutAt = null;
  }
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
        ...(p.base ? { base: p.base } : {}),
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
      payPerUse: runsOpencode(lane.provider, lane.base) && /^opencode\//.test(lane.model ?? "") && costClass(lane.provider, lane.model, lane.base) !== "free",
      longContext: /\[1m\]|-1m\b/i.test(lane.model ?? ""),
    });
  }
  return notes;
}

/** OpenCode serves several gateways; keep only the ones the user wants to spend on. Free models cost nothing on any of them. */
export function laneAllowed(lane: Lane, scope: OpencodeScope = "deepseek-go"): boolean {
  // A custom provider that extends OpenCode serves the same gateways: same scope, same spend rule.
  if (!runsOpencode(lane.provider, lane.base) || scope === "all") return true;
  if (costClass(lane.provider, lane.model, lane.base) === "free") return true;
  const model = lane.model ?? "";
  if (!model.startsWith("opencode-go/")) return false;
  return scope === "go" || /deepseek/i.test(model);
}

/** Whether a lane matches one of the globs the user blocked. */
export function isBlocked(lane: Lane, globs: string[] | undefined): boolean {
  return keyBlocked(lane.key, globs);
}

/** Whether a "provider/model" key matches one of the blocked globs. */
export function keyBlocked(key: string, globs: string[] | undefined): boolean {
  return (globs ?? []).some((g) => matchesGlob(key, g));
}

/** Lanes the router may use under the user's preferences. */
export function usableLanes(providers: ProviderInfo[], prefs: { opencode?: OpencodeScope; blocked?: string[]; spend?: SpendPolicy }): Lane[] {
  return lanesOf(providers).filter((l) => laneAllowed(l, prefs.opencode) && spendAllows(costClass(l.provider, l.model, l.base), prefs.spend) && !isBlocked(l, prefs.blocked));
}

/** The gateway or subscription a lane draws on: "opencode-go", "opencode" (Zen), "claude", "codex"… */
export function gatewayOf(provider: string, model: string | null, base?: string | null): string {
  const plan = subscriptionOf(provider);
  if (!runsOpencode(provider, base)) return plan;
  const m = model ?? "";
  return m.includes("/") ? m.slice(0, m.indexOf("/")) : "opencode";
}

/**
 * Trim, dedupe and bound a list of globs from settings or a repo config. Empty entries (a stray
 * comma, a blank line) never reach the matcher, so " " can't become a match-everything pattern.
 */
export function cleanGlobs(globs: string[] | undefined, max = 16): string[] {
  return [
    ...new Set(
      (globs ?? [])
        .map((g) => (typeof g === "string" ? g.trim() : ""))
        .filter((g) => g.length > 0 && g.length <= 200 && (g.match(/\*/g)?.length ?? 0) <= 3),
    ),
  ].slice(0, max);
}

/**
 * One glob matcher for blocked lanes and workhorses alike: `*` is any run of characters and `?`
 * one character, case-insensitive and anchored to the whole lane key. O4 (1.25): an iterative
 * two-pointer matcher with no RegExp, so a 3-star glob on a giant key stays fast instead of
 * backtracking for seconds. Globs past 200 characters or 3 stars match nothing, as `cleanGlobs`
 * keeps them out.
 */
const GLOB_MAX_LEN = 200;
const GLOB_MAX_STARS = 3;
const STAR = 42;
const QUESTION = 63;

/** Whether `key` matches one glob. Blank globs match nothing. */
export function matchesGlob(key: string, glob: string | null | undefined): boolean {
  if (typeof glob !== "string" || typeof key !== "string") return false;
  const g = glob.trim().toLowerCase();
  if (g.length === 0 || g.length > GLOB_MAX_LEN) return false;
  let stars = 0;
  for (let i = 0; i < g.length; i++) if (g.charCodeAt(i) === STAR && ++stars > GLOB_MAX_STARS) return false;
  const k = key.toLowerCase();
  let ki = 0;
  let gi = 0;
  // The last `*` seen, and the key position it swallows up to so far.
  let star = -1;
  let mark = 0;
  while (ki < k.length) {
    const c = gi < g.length ? g.charCodeAt(gi) : -1;
    if (c === STAR) {
      star = gi++;
      mark = ki;
    } else if (c !== -1 && (c === QUESTION || c === k.charCodeAt(ki))) {
      gi++;
      ki++;
    } else if (star >= 0) {
      gi = star + 1;
      ki = ++mark;
    } else return false;
  }
  while (gi < g.length && g.charCodeAt(gi) === STAR) gi++;
  return gi === g.length;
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
    return matchesGlob(lane.key, glob);
  });
}

/** The effort a workhorse entry pins for this lane, if the lane offers it. */
export function horseEffort(lane: Lane, globs: string[] | undefined): string | null {
  for (const entry of globs ?? []) {
    const { glob, effort } = splitHorse(entry);
    if (effort && matchesGlob(lane.key, glob) && lane.thinkingOptions.includes(effort)) return effort;
  }
  return null;
}

/**
 * 1.26.1: whether a per-kind override (`routeOverrides`) pins this lane, and the effort it pins.
 * An override is an exact lane key, a provider id (never an ultra lane: those bill extra credits),
 * or a workhorse-style `<glob>[@effort]` parsed by `splitHorse`. An explicit glob may reach an ultra
 * lane ("claude/claude-fable-*"), like an exact key does; a bare provider id never does.
 */
export function overrideMatch(lane: Lane, pinned: string | null | undefined): { effort: string | null } | null {
  if (typeof pinned !== "string") return null;
  const raw = pinned.trim();
  if (!raw) return null;
  if (raw === lane.key) return { effort: null };
  const ultra = lane.tier === "ultra";
  const { glob, effort } = splitHorse(raw);
  const offered = effort && lane.thinkingOptions.includes(effort) ? effort : null;
  if (glob === lane.provider) return ultra ? null : { effort: offered };
  return matchesGlob(lane.key, glob) ? { effort: offered } : null;
}

/** Kinds the workhorses take first; planning, UI, hard bugs and reviews stay with the premium models. */
const WORKHORSE_KINDS = new Set<TaskKind>(["build", "explore", "quick"]);

/** Kinds a free model takes as readily as a paid one (1.23): the doing and a second pair of eyes. */
const FREE_KINDS = new Set<TaskKind>(["build", "explore", "quick", "review"]);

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

/**
 * Lanes worth offering by hand: the newest of each family, nothing experimental. A free or preview
 * lane you listed as a workhorse stays (OpenCode's $0 DeepSeek Flash twin in the presets): you chose it.
 */
export function currentLanes(lanes: Lane[], workhorses?: string[]): Lane[] {
  const notes = laneNotes(lanes);
  return lanes.filter((l) => {
    const n = notes.get(l.key);
    return !n || (n.age === 0 && !n.longContext && (!n.experimental || isWorkhorse(l, workhorses)));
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

/** At or under this share left, a window counts as spent: sending more work there would only stop again. */
export const OUT_AT = 0.02;

/**
 * Whether a usage source belongs to this provider: its own id, or one with an account suffix
 * ("claude-work:max"). The suffix can have more segments, and a provider id may itself contain a
 * colon, so match the whole prefix rather than the text before the first colon.
 */
export const sourceMatches = (sourceId: string, provider: string): boolean => sourceId === provider || sourceId.startsWith(`${provider}:`);

/** Whether the host reports a usage source of this very provider (not only one of its plan's family). */
export function hasOwnSource(quotas: readonly QuotaInfo[], provider: string): boolean {
  return quotas.some((q) => sourceMatches(q.sourceId, provider));
}

/**
 * What a limit on this lane marks as out of quota. A login the host reports usage for is marked by
 * itself, so a second login of the same vendor (`claude-work` beside `claude`) stays usable; one with
 * no usage source of its own can't be told apart from its plan, so the plan's gateway ("claude",
 * "opencode-go") is marked.
 */
export function exhaustKey(quotas: readonly QuotaInfo[], provider: string, model: string | null, base?: string | null): string {
  if (runsOpencode(provider, base)) return gatewayOf(provider, model, base);
  return hasOwnSource(quotas, provider) ? provider : subscriptionOf(provider);
}

/** What the usage reports say about the windows a provider draws on. */
export type QuotaRead = { state: "spent"; window: string; resetsAt: string | null } | { state: "open" } | { state: "unknown" };

/**
 * Whether the provider is really out of quota: every account behind it (one, or a pool) has a window
 * at or under OUT_AT. The window that stops it is the drained one, and when several are, the one that
 * resets last, since all of them have to come back. A window whose reset already passed is a stale
 * reading, not a spent one. `unknown` when no report has a window for it, so nothing can be said.
 */
export function readQuota(quotas: readonly QuotaInfo[], provider: string, model: string | null, now: number, base?: string | null): QuotaRead {
  const own = quotas.filter((q) => sourceMatches(q.sourceId, provider));
  const key = gatewayOf(provider, model, base);
  const sources = (own.length ? own : quotas.filter((q) => subscriptionOf(q.sourceId) === key)).filter((q) => q.status === "available");
  const m = (model ?? "").toLowerCase();
  let seen = false;
  let spentAll = true;
  let soonest: { at: number | null; window: string; resetsAt: string | null } | null = null;
  for (const q of sources) {
    let counted = false;
    const drained: Array<{ at: number | null; window: string; resetsAt: string | null }> = [];
    for (const w of q.windows) {
      if (w.remainingPct == null) continue;
      const scoped = MODEL_WINDOW.exec(w.id);
      if (scoped && !m.includes(scoped[1]!.toLowerCase())) continue;
      counted = true;
      if (w.remainingPct / 100 > OUT_AT) continue;
      const at = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
      if (Number.isFinite(at) && at <= now) continue;
      drained.push({ at: Number.isFinite(at) ? at : null, window: w.label, resetsAt: Number.isFinite(at) ? w.resetsAt : null });
    }
    if (!counted) continue;
    seen = true;
    if (!drained.length) {
      spentAll = false;
      continue;
    }
    // Back only when its last drained window is: one with no reset time leaves the whole account unplaced.
    const last = drained.some((d) => d.at === null) ? drained.find((d) => d.at === null)! : drained.reduce((a, b) => (b.at! > a.at! ? b : a));
    if (!soonest || (last.at !== null && (soonest.at === null || last.at < soonest.at))) soonest = last;
  }
  if (!seen) return { state: "unknown" };
  if (!spentAll || !soonest) return { state: "open" };
  return { state: "spent", window: soonest.window, resetsAt: soonest.resetsAt };
}

type Health = {
  remaining: number;
  window: string;
  resetsAt: string | null;
  runsOutSoon: boolean;
  /** Weekly use projected to the reset at the current pace; above 1 the week runs dry early. */
  pace: number | null;
  /** 1.25: the same pace on a short (5-hour) session window; above 1 the session hits its wall early. */
  sessionPace: number | null;
  /**
   * 1.25: remaining share of the short session window that pace came from (or the lowest short
   * window when none has a pace). The session-pace penalty reads this, not the tightest window: a
   * tight weekly says nothing about how full the 5-hour session is.
   */
  sessionRemaining: number | null;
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
        out.set(provider, { remaining: 1, window: "", resetsAt: null, runsOutSoon: false, pace: null, sessionPace: null, sessionRemaining: null, weekly: null, weeklyResetsAt: null, models: [], problem: q.problem });
      continue;
    }
    let tight: Health | null = null;
    let pace: number | null = null;
    let sessionPace: number | null = null;
    let pacedRemaining: number | null = null;
    let shortMin: number | null = null;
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
      const isSession =
        (w.durationSeconds != null && w.durationSeconds > 0 && w.durationSeconds <= 12 * 3600) || /5.?h|five.?hour|session|sesi[oó]n/i.test(`${w.id} ${w.label}`);
      if (isSession && !isWeek) {
        const sp = windowPace(w, now)?.pace;
        if (sp != null && Number.isFinite(sp) && (sessionPace == null || sp > sessionPace)) {
          sessionPace = sp;
          pacedRemaining = remaining;
        }
        if (shortMin == null || remaining < shortMin) shortMin = remaining;
      }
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
        tight = { remaining, window: w.label, resetsAt: w.resetsAt, runsOutSoon, pace: null, sessionPace: null, sessionRemaining: null, weekly: null, weeklyResetsAt: null, models: [], problem: null };
    }
    if (tight) {
      tight.pace = pace;
      tight.sessionPace = sessionPace;
      tight.sessionRemaining = sessionPace != null ? pacedRemaining : shortMin;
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

/** Named efforts from cheapest to strongest; "default" is the middle when a lane reports it. */
const EFFORT_RANK: Record<string, number> = { none: 0, minimal: 1, low: 2, medium: 3, default: 3, high: 4, xhigh: 5, max: 6 };

/** Keep a critical job's effort at or below its ceiling when the lane offers a fitting effort. */
function capEffort(lane: Lane, thinking: string | null, ceiling: string | undefined): string | null {
  if (!thinking || !ceiling) return thinking;
  const cap = EFFORT_RANK[ceiling.trim().toLowerCase()];
  const rank = EFFORT_RANK[thinking.trim().toLowerCase()];
  if (cap == null || rank == null || rank <= cap) return thinking;
  let best: string | null = null;
  let bestRank = -1;
  for (const option of lane.thinkingOptions) {
    const r = EFFORT_RANK[option.trim().toLowerCase()];
    if (r == null || r > cap) continue;
    if (r > bestRank) {
      best = option;
      bestRank = r;
    }
  }
  return best ?? thinking;
}

export function route(providers: ProviderInfo[], quotas: QuotaInfo[], prefs: RoutePrefs, req: RouteRequest): RouteResult {
  const now = req.now ?? Date.now();
  const lanes = usableLanes(providers, prefs);
  // A login with a usage source of its own is read from that source alone; only one without
  // (a wrapper of a plan, a pooled report) falls back to what its plan's family reports.
  const poolHealth = healthByProvider(quotas, now);
  const ownHealth = new Map<string, Map<string, Health> | null>();
  const healthOf = (provider: string): Health | undefined => {
    let mine = ownHealth.get(provider);
    if (mine === undefined) {
      const sources = quotas.filter((q) => sourceMatches(q.sourceId, provider));
      mine = sources.length ? healthByProvider(sources, now) : null;
      ownHealth.set(provider, mine);
    }
    return (mine ?? poolHealth).get(subscriptionOf(provider));
  };
  const owned = new Map<string, boolean>();
  const hasOwn = (provider: string): boolean => {
    let has = owned.get(provider);
    if (has === undefined) owned.set(provider, (has = hasOwnSource(quotas, provider)));
    return has;
  };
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
  // A critical build is the checks writer: on the lead's path, so it runs at medium even when a
  // workhorse is configured for max. Overflowing onto DeepSeek must not mean a 10-minute wait.
  const effortCeiling = req.effortCeiling ?? (req.ignoreLoad && req.kind === "build" ? "medium" : undefined);

  const blocked: string[] = [];
  for (const p of providers) {
    if (!p.enabled) continue;
    if (!USABLE.has(p.status)) blocked.push(`${p.label}: ${p.status === "unavailable" ? "CLI not found on the daemon" : "error"}`);
  }

  const ranked: Pick[] = lanes.map((lane) => {
    const reasons: string[] = [];
    const scoreParts: ScorePart[] = [];
    let score = 0;
    const add = (key: string, label: string, delta: number, reason?: string) => {
      if (delta !== 0) {
        score += delta;
        scoreParts.push({ key, label, points: Math.round(delta * 100) / 100 });
      }
      if (reason) reasons.push(reason);
    };
    const ultra = lane.tier === "ultra";
    const cls = costClass(lane.provider, lane.model, lane.base);
    const outOf = gatewayOf(lane.provider, lane.model, lane.base);
    const opencode = runsOpencode(lane.provider, lane.base);
    // "any" lifts the spend rule and keeps the old lean away from free and preview models.
    const priced = (prefs.spend ?? "cheap") !== "any";
    const asked = !!prefer && !ultra && `${lane.key} ${lane.modelLabel ?? ""}`.toLowerCase().includes(prefer);
    const override = overrideMatch(lane, pinned);
    const pin = !!override || asked;
    // 1.26.1: an ultra lane with its own included window (Fable's weekly_model_fable) is quota you
    // already pay for: on plans, reviews, hard bugs, quality or an escalation it competes like a
    // max lane. With no such window, a provider issue or the window under reserve it stays extra credits.
    const drawn = cls === "free" ? null : (healthOf(lane.provider) ?? (opencode ? poolHealth.get(outOf) : undefined) ?? null);
    const scoped = drawn && !drawn.problem ? drawn.models.find((m) => (lane.model ?? "").toLowerCase().includes(m.hint)) : undefined;
    const includedUltra =
      ultra && !!scoped && scoped.remaining >= reserve && (PREMIUM_KINDS.has(req.kind) || prefs.strategy === "quality" || !!req.escalate);
    if (pin) {
      pinnedKeys.add(lane.key);
      add("pin", asked ? "Asked by lead" : "Pinned in settings", 20, asked ? "asked by the main agent" : "pinned in settings");
    } else if (includedUltra) {
      reasons.push(`included ${scoped!.window || "model"} window (${pct(scoped!.remaining)})`);
    } else if (ultra) {
      add("ultra", "Ultra paid tier", -10, "bills extra credits: pin it in settings to use it");
    }
    const horse = horses.has(lane.key) && !(req.cheap && !req.escalate && lane.tier !== "fast");
    // 1.26.1: quality and escalations want the strongest lane, so the workhorse lean steps aside
    // there; otherwise a cascade's frontier rung would land on DeepSeek Flash. A swarm's escalation
    // (cheap) only goes one tier up and keeps its workhorses.
    const frontierAsk = prefs.strategy === "quality" || (!!req.escalate && !req.cheap);
    if (workKind && horses.size > 0 && !frontierAsk) {
      if (horse) add("workhorse", "Workhorse", 5, "workhorse");
      else if (!pin) add("workhorse", "Kept for heavy work", -2, "kept for heavy work");
    } else {
      const rank = order.indexOf(lane.vendor);
      const pts = rank === 0 ? 3 : rank === 1 ? 2 : rank === 2 ? 1 : 0;
      add("vendor", "Vendor preference", pts, rank === 0 ? `${VENDOR_LABEL[lane.vendor] ?? lane.vendor} leads for ${KIND_LABEL[req.kind].toLowerCase()}` : undefined);
    }
    const busy = req.load?.[subscriptionOf(lane.provider)] ?? 0;
    const running = req.ignoreLoad && busy < 2 ? 0 : busy;
    if (running > 0) {
      add("load", "Parallel load", -Math.min(6, running * 1.2), running === 1 ? "1 agent already on this plan" : `${running} agents already on this plan`);
    }
    if (req.cheap && !pin) {
      if (lane.tier === "max") add("swarm", "Swarm avoids max tier", -3, "a swarm keeps to cheaper models");
      else if (req.escalate) {
        if (lane.tier === "fast") add("swarm", "Escalate off fast tier", -4, "a cheap model already tried this");
      } else if (lane.tier === "fast") add("swarm", "Swarm fast tier", 1, "cheap and fast");
      else add("swarm", "Swarm first pass prefers fast", -1, "a swarm's first pass keeps to fast models");
    }
    const gap = Math.abs(TIERS.indexOf(lane.tier) - TIERS.indexOf(wantTier));
    add("tier", "Tier fit", gap === 0 ? 2.5 : gap === 1 ? 1 : -0.5);
    if (lane.isDefault) add("default", "Provider default", 0.3);
    const note = notes.get(lane.key);
    if (note) {
      if (note.age > 0) add("age", "Newer version exists", -Math.min(1.5, note.age * 0.5), note.age === 1 ? "newer version exists" : `${note.age} versions behind`);
      if (note.longContext) add("context", "Long-context variant", -0.1);
      if (note.experimental && !pin && (cls !== "free" || !priced)) add("experimental", "Preview/free", -3, "free or preview: uneven quality, may keep what you send");
      if (note.payPerUse && !pin) add("pay", "OpenCode Zen pay-per-use", -1.5, "OpenCode Zen bills per use");
    }
    // 1.23: price. Free lanes carry builds, reads, quick jobs and reviews; plans, hard bugs and UI
    // keep a small lean toward stronger models. A free twin of a model that ran out comes first.
    if (priced && cls === "free" && !pin) {
      // A free twin of a known model is that model; a stealth or alpha one is an unknown.
      const known = knownModel(lane.model);
      if (FREE_KINDS.has(req.kind)) add("cost", known ? "Free ($0)" : "Free stealth model", known ? 1.5 : 0, known ? "free: costs nothing" : "free, but a stealth model of unknown quality");
      else add("cost", "Free model on a critical job", known ? -1 : -3, "free: uneven on plans, hard bugs and UI");
    } else if (priced && cls === "cheap" && !pin) add("cost", "Cheap", 0.5, "cheap per token");
    // A login the host reports usage for is marked by its own id, one without by its plan's gateway;
    // an OpenCode lane always by its gateway. Free lanes draw on no quota.
    const markedAs = opencode || !hasOwn(lane.provider) ? outOf : lane.provider;
    const marked = cls !== "free" && !!req.exhausted?.includes(markedAs);
    if (marked) add("quota", "Quota used up", SPENT_PENALTY, `${markedAs} quota used up`);
    else if (cls !== "free" && req.cooling?.includes(markedAs)) add("quota", "Rate limited", -12, `${markedAs} is rate limiting right now`);
    if (req.twinOf && freeTwins(req.twinOf).includes((lane.model ?? "").toLowerCase())) add("twin", "Free twin", 8, "the same model, free, while the paid one is out");
    if (avoid.has(lane.vendor)) add("avoid", "Same vendor as author", -8, "same vendor as the author");
    else if (avoid.size) add("avoid", "Independent vendor", 1, "different vendor from the author");
    const learned = lookupNudge(req.track, trackLane(lane.provider, lane.model), req.kind, req.sizeBucket);
    // A NaN nudge (a hand-edited or overflowed table) would make the score NaN and the ranking arbitrary.
    if (learned && Number.isFinite(learned.nudge) && learned.nudge) {
      add("track", "Track history", Math.max(-2, Math.min(2, learned.nudge)), learned.reason ?? undefined);
    }
    // 1.25: quality per dollar, a tie-breaker never strong enough to beat a pin, a block or a tier.
    if (!pin) {
      const bonus = valueEfficiencyBonus(lane.provider, lane.model, lane.tier, req.kind, prefs.spend ?? "cheap", lane.base);
      if (bonus) add("value", "Price/quality value", bonus, bonus > 0 ? "strong quality per dollar" : "higher token cost");
    }

    // A free lane draws on no quota; an OpenCode lane on its own gateway's when the host reports one
    // (`drawn` and `scoped` are read above, next to the ultra check).
    const h = drawn && scoped && scoped.remaining < drawn.remaining ? { ...drawn, remaining: scoped.remaining, window: scoped.window, resetsAt: scoped.resetsAt } : drawn;
    let quota: Pick["quota"] = null;
    if (!h) {
      if (!note?.payPerUse) add("quota", "Unmetered / flat plan", 0.75);
    } else if (h.problem) {
      add("quota", "Provider issue", -6, h.problem);
    } else if (h) {
      quota = { remaining: h.remaining, window: h.window, resetsAt: h.resetsAt };
      if (h.remaining <= OUT_AT) {
        // Spent: no pin, ask or workhorse lean may lift it over the cutoff callers read as "no quota".
        if (!marked) add("quota", "Quota used up", SPENT_PENALTY, `${h.window} quota used up`);
      } else if (h.remaining < reserve) {
        add("quota", "Under reserve", -12, `${h.window} quota nearly gone (${pct(h.remaining)})`);
      } else {
        add("quota", "Remaining quota", h.remaining * 1.5);
        if (h.runsOutSoon) add("pace", "Runs out before reset", -1.5, "runs out before reset at this pace");
        const premium = lane.tier === "max" || lane.tier === "ultra";
        if (h.pace != null && h.pace > 1 && premium) {
          add("pace", "High weekly burn pace", -Math.min(2, (h.pace - 1) * 3), `weekly pace high (${Math.round(h.pace * 100)}%): lighter model`);
        }
        // 1.25: a 5-hour session burning fast with less than half left: non-critical work spills now,
        // before the wall, so plans, reviews and hard bugs still find the session open.
        if (h.sessionPace != null && h.sessionPace > 1.4 && (h.sessionRemaining ?? h.remaining) < 0.5 && !PREMIUM_KINDS.has(req.kind) && !pin) {
          add("pace", "High session burn pace", -Math.min(1.2, (h.sessionPace - 1.4) * 1.5), `session pace high (${Math.round(h.sessionPace * 100)}%): spilling before the 5-hour wall`);
        }
        if (premium && !PREMIUM_KINDS.has(req.kind) && h.weekly != null && h.weekly < 0.3) {
          add("pace", "Save weekly quota", -1.5, "saving premium quota for plan and review");
        }
        const resetIn = h.weeklyResetsAt ? Date.parse(h.weeklyResetsAt) - now : Infinity;
        if (h.weekly != null && resetIn > 0 && resetIn < 24 * 3600_000 && h.weekly > 0.4) {
          add("pace", "Weekly resets soon", 0.8, `weekly quota resets soon with ${pct(h.weekly)} left`);
        }
      }
    }
    if (ceiling !== null && !pin && TIERS.indexOf(lane.tier) > ceiling) add("ceiling", "Above tier ceiling", -4, "more than this job needs");
    const pinnedEffort = override?.effort ?? horseEffort(lane, prefs.workhorses);
    let thinking = pinnedEffort ?? pickEffort(lane, req.kind, prefs.strategy, light && !pin);
    thinking = capEffort(lane, thinking, effortCeiling);
    // 1.25: a small task needs no deep thinking, unless it escalated, asks for quality or is critical.
    if (req.sizeBucket === "small" && !req.escalate && prefs.strategy !== "quality" && !PREMIUM_KINDS.has(req.kind) && !pinnedEffort) {
      thinking = capEffort(lane, thinking, "medium");
    }
    const total = Math.round(scoreParts.reduce((s, p) => s + p.points, 0) * 100) / 100;
    return { lane, thinking, score: total, reasons, scoreParts, quota };
  });

  ranked.sort((a, b) => b.score - a.score);
  // Under a ceiling, the lanes at or below it, unless none of them has quota.
  const within = ceiling === null ? ranked : ranked.filter((p) => pinnedKeys.has(p.lane.key) || TIERS.indexOf(p.lane.tier) <= ceiling);
  const pool = within.some((p) => p.score > -5) ? within : ranked;
  // A NaN count would never stop the loops below and hand back every lane: one pick instead.
  const count = Math.max(1, Number.isNaN(req.count) ? 1 : (req.count ?? 1));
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

/**
 * 1.25: a three-rung escalation path for one kind of task. `fast` is the cheapest lane that can try
 * it, `balanced` the std-tier workhorse, `frontier` the strongest lane from another vendor for when
 * both failed. `estimatedSavingsPct` is how much cheaper per token the fast rung is than the
 * frontier one, when both are priced.
 */
export function cascadeLadder(
  providers: ProviderInfo[],
  quotas: QuotaInfo[],
  prefs: RoutePrefs,
  kind: TaskKind,
  req: Partial<RouteRequest> = {},
): { fast: Pick | null; balanced: Pick | null; frontier: Pick | null; estimatedSavingsPct: number | null } {
  const base: RouteRequest = { ...req, kind };
  const fast = route(providers, quotas, prefs, { ...base, cheap: true, ceiling: "fast" }).picks[0] ?? null;
  const balanced = route(providers, quotas, prefs, { ...base, ceiling: "std" }).picks[0] ?? null;
  const avoidVendors = balanced ? [...new Set([...(req.avoidVendors ?? []), balanced.lane.vendor])] : req.avoidVendors;
  const frontier = route(providers, quotas, { ...prefs, strategy: "quality" }, { ...base, escalate: true, avoidVendors }).picks[0] ?? null;
  const fastCost = fast ? blendedCostPerM(fast.lane.provider, fast.lane.model, fast.lane.base) : null;
  const frontierCost = frontier ? blendedCostPerM(frontier.lane.provider, frontier.lane.model, frontier.lane.base) : null;
  const estimatedSavingsPct =
    fastCost != null && frontierCost != null && frontierCost > 0 ? Math.round(((frontierCost - fastCost) / frontierCost) * 100) : null;
  return { fast, balanced, frontier, estimatedSavingsPct };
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

/** `bases`: what each custom provider extends, from the daemon config (the snapshot doesn't say). */
export function providersFromSnapshot(entries: unknown, bases?: ReadonlyMap<string, string>): ProviderInfo[] {
  const list = Array.isArray(entries) ? (entries as RawProvider[]) : [];
  return list.map((e) => ({
    provider: e.provider,
    ...(bases?.get(e.provider) ? { base: bases.get(e.provider)! } : {}),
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
