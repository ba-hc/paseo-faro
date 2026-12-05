/**
 * What an OpenCode model costs, so the router can keep to free and cheap ones (1.23). Prices are
 * USD per million tokens (input, output) from models.dev on 2026-12-04, for the gateways that bill
 * per token or draw on a dollar budget: OpenCode Go (a weekly dollar limit) and OpenCode Zen (pay
 * per use). Subscription CLIs (Claude Code, Codex, Antigravity) draw on their own plans and are not
 * priced here. A model this table doesn't know is treated as expensive, never as cheap.
 */

import type { TaskKind, Tier } from "./router";

export type SpendPolicy = "free" | "cheap" | "any";
export type CostClass = "free" | "cheap" | "paid" | "plan";

/** [input, output] USD per million tokens. Free models are found by name and need no entry. */
export const OPENCODE_PRICES: Readonly<Record<string, readonly [number, number]>> = {
  "opencode-go/claude-haiku-5-5": [0.1, 0.5],
  "opencode-go/deepseek-v4-pro": [0.66, 1.98],
  "opencode-go/deepseek-v4.1-flash": [0.15, 0.6],
  "opencode-go/gemini-4-argon": [4, 20],
  "opencode-go/glm-5.3": [1.4, 4.4],
  "opencode-go/glm-5.3-flash": [0.15, 0.5],
  "opencode-go/glm-5.4": [1.4, 4.4],
  "opencode-go/gpt-5.6-luna": [0.2, 1.2],
  "opencode-go/gpt-6-luna": [0.1, 0.5],
  "opencode-go/grok-4.7": [2, 6],
  "opencode-go/hy3": [0.14, 0.58],
  "opencode-go/hy4": [0.834, 2.501],
  "opencode-go/hy4-flash": [0.07, 0.281],
  "opencode-go/hy4-preview": [0.834, 2.501],
  "opencode-go/kimi-k3": [3, 15],
  "opencode-go/kimi-k3.1-pro": [2, 10],
  "opencode-go/longcat-2.5": [0.3, 1.2],
  "opencode-go/mimo-v2.5": [0.14, 0.28],
  "opencode-go/mimo-v2.6-flash": [0.14, 0.28],
  "opencode-go/mimo-v2.6-pro": [0.435, 0.87],
  "opencode-go/minimax-m3": [0.3, 1.2],
  "opencode-go/minimax-m3.1-flash": [0.15, 0.6],
  "opencode-go/minimax-m4": [0.8, 3.1],
  "opencode-go/muse-spark-1.3-contributor": [0.1, 0.2],
  "opencode-go/qwen3.7-plus": [0.4, 1.6],
  "opencode-go/qwen3.8-flash": [0.15, 0.47],
  "opencode-go/qwen3.8-max": [2, 6],
  "opencode-go/qwen4-max": [1.5, 4.5],
  "opencode-go/space-bunny": [0.15, 0.6],
  "opencode-go/step-5": [1, 2.7],
  "opencode/claude-haiku-5-5": [0.1, 0.5],
  "opencode/claude-opus-5-5": [4, 20],
  "opencode/claude-sonnet-5-5": [2, 10],
  "opencode/deepseek-v4.1-flash": [0.12, 0.48],
  "opencode/gemini-4-hydrogen": [1.5, 7.5],
  "opencode/gemini-4-neon": [3, 15],
  "opencode/glm-5.3-flash": [0.15, 0.5],
};

/** At most this per million tokens, input and output, to count as cheap: DeepSeek Flash, Hy4 Flash, MiMo Flash, Haiku. */
export const CHEAP_MAX: readonly [number, number] = [0.2, 0.7];

/** A free model on either gateway: "-free", "contributor-free" and Zen's own free ones. */
const FREE = /(?:^|[-/])free$|-free-|\bbig-pickle$|\bbeam-contributor$/i;

const head = (id: string | null | undefined): string => (id ?? "").split("/")[0]!.split(":")[0]!;

/**
 * Whether a provider runs OpenCode: it is "opencode", a custom provider that `extends` it (`base`,
 * read from the daemon config), or one named like it ("opencode-lean") when the config is unknown.
 * A wrapper serves the same gateways at the same prices, so it gets the same spend rule.
 */
export function runsOpencode(provider: string, base?: string | null): boolean {
  return head(provider).startsWith("opencode") || head(base).startsWith("opencode");
}

/** Whose money a lane spends: nothing, little, real money, or a flat subscription. `base` is what the provider extends. */
export function costClass(provider: string, model: string | null, base?: string | null): CostClass {
  if (!runsOpencode(provider, base)) return "plan";
  const id = (model ?? "").toLowerCase();
  if (FREE.test(id)) return "free";
  const price = OPENCODE_PRICES[id];
  if (!price) return "paid";
  if (price[0] === 0 && price[1] === 0) return "free";
  return price[0] <= CHEAP_MAX[0] && price[1] <= CHEAP_MAX[1] ? "cheap" : "paid";
}

/** Whether a lane fits the spend policy: "free" keeps OpenCode to $0 models, "cheap" adds the cheap ones. */
export function spendAllows(cls: CostClass, policy: SpendPolicy = "cheap"): boolean {
  if (policy === "any" || cls === "plan" || cls === "free") return true;
  return policy === "cheap" && cls === "cheap";
}

/** The free twin of a paid OpenCode model, when the gateways offer one: "opencode-go/deepseek-v4.1-flash" → "opencode/deepseek-v4.1-flash-free". */
export function freeTwins(model: string): string[] {
  const bare = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  if (FREE.test(bare)) return [];
  return [`opencode-go/${bare}-free`, `opencode/${bare}-free`];
}

/** Whether `model` is a free twin of `of` (2.0.1): the same model on a free gateway, so a hand-off to it is not a vendor change. */
export function isFreeTwin(of: string | null | undefined, model: string | null | undefined): boolean {
  return !!of && !!model && freeTwins(of).includes(model.toLowerCase());
}

/** Model families with a track record; a free model outside them is a stealth or alpha model of unknown quality. */
const KNOWN = /^(deepseek|glm|minimax|mimo|hy\d|qwen|kimi|longcat|gpt|claude|gemini|grok|step)\b/i;

/** A free lane serving a model with a track record ("deepseek-v4.1-flash-free"), not a stealth one ("seaglass-alpha-free"). */
export function knownModel(model: string | null): boolean {
  const bare = (model ?? "").slice((model ?? "").lastIndexOf("/") + 1);
  return KNOWN.test(bare) && !/alpha|stealth/i.test(bare);
}

// ── Quality per dollar (1.25) ─────────────────────────────────────────────────────────────────

/**
 * One price per lane: USD per million tokens, weighting output three to one (an agent turn writes
 * far more than it reads back uncached). 0 for a free lane, null for a subscription plan or a paid
 * model this table doesn't know.
 */
export function blendedCostPerM(provider: string, model: string | null, base?: string | null): number | null {
  const cls = costClass(provider, model, base);
  if (cls === "free") return 0;
  if (cls === "plan") return null;
  const price = OPENCODE_PRICES[(model ?? "").toLowerCase()];
  if (!price) return null;
  return (price[0] + 3 * price[1]) / 4;
}

/** What `tokens` cost on a lane at its blended price; null when the price or the count is unknown. */
export function estimateTurnCostUsd(provider: string, model: string | null, tokens: number): number | null {
  const blended = blendedCostPerM(provider, model);
  if (blended == null || typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return null;
  return (blended * tokens) / 1_000_000;
}

/** The blended price at the edge of "cheap". */
const CHEAP_BLEND_MAX = (CHEAP_MAX[0] + 3 * CHEAP_MAX[1]) / 4;
/** How much a tier is worth when quality is weighed against price. */
const TIER_QUALITY: Record<Tier, number> = { fast: 1, std: 1.6, max: 2.2, ultra: 2.6 };
/** Kinds where price per token matters more than the last bit of quality. */
const VALUE_KINDS = new Set<TaskKind>(["build", "explore", "quick"]);
/** Mid-price value models and expensive API lanes, by blended USD per million tokens. */
const VALUE_MAX = 2;
const EXPENSIVE_MIN = 8;

/**
 * A tie-breaker toward more quality per dollar, in [-0.5, 0.45]: far below a pin (+20), a reserve
 * (-12), an avoided vendor (-8), a workhorse (+5), a vendor preference (+3) or the tier fit (+2.5).
 * Subscription plans get 0: their cost is already paid. Under "free" and "cheap" it ranks the cheap
 * OpenCode lanes by quality per dollar; under "any" it leans builds, reads and quick jobs toward
 * mid-price value models and away from the expensive API ones.
 */
export function valueEfficiencyBonus(provider: string, model: string | null, tier: Tier, kind: TaskKind, spend: SpendPolicy, base?: string | null): number {
  const cls = costClass(provider, model, base);
  if (cls === "plan") return 0;
  const blended = blendedCostPerM(provider, model, base);
  const valueKind = VALUE_KINDS.has(kind);
  const quality = TIER_QUALITY[tier] ?? 1;
  let bonus = 0;
  if (spend === "any") {
    if (blended == null) bonus = 0;
    else if (valueKind && blended <= VALUE_MAX) bonus = 0.35 - 0.05 * blended;
    else if (valueKind && blended >= EXPENSIVE_MIN) bonus = -0.45;
    else if (blended >= EXPENSIVE_MIN) bonus = -0.15;
  } else if (cls === "free") {
    // Free is infinite value, but of uneven quality: a small lean only where free kinds already go.
    bonus = valueKind ? 0.1 : 0;
  } else if (cls === "cheap" && blended != null) {
    // Cheaper and stronger first: quality per dollar, scaled into [0.05, 0.3].
    const cheapness = Math.max(0, Math.min(1, 1 - blended / CHEAP_BLEND_MAX));
    bonus = 0.05 + 0.15 * cheapness + 0.1 * Math.min(1, (quality - 1) / 1.2);
  } else if (cls === "paid") {
    bonus = -0.2;
  }
  if (!Number.isFinite(bonus)) return 0;
  return Math.round(Math.max(-0.5, Math.min(0.45, bonus)) * 100) / 100;
}
