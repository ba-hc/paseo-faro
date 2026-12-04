/**
 * What an OpenCode model costs, so the router can keep to free and cheap ones (1.23). Prices are
 * USD per million tokens (input, output) from models.dev on 2026-12-04, for the gateways that bill
 * per token or draw on a dollar budget: OpenCode Go (a weekly dollar limit) and OpenCode Zen (pay
 * per use). Subscription CLIs (Claude Code, Codex, Antigravity) draw on their own plans and are not
 * priced here. A model this table doesn't know is treated as expensive, never as cheap.
 */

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

/** Whose money a lane spends: nothing, little, real money, or a flat subscription. */
export function costClass(provider: string, model: string | null): CostClass {
  if ((provider.split("/")[0] ?? provider) !== "opencode") return "plan";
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

/** A rough USD cost for a turn's tokens on a priced lane; 0 for free and subscription lanes. */
export function turnCost(provider: string, model: string | null, tokensIn: number, tokensOut: number): number {
  if (costClass(provider, model) !== "cheap" && costClass(provider, model) !== "paid") return 0;
  const price = OPENCODE_PRICES[(model ?? "").toLowerCase()];
  return price ? (tokensIn * price[0] + tokensOut * price[1]) / 1_000_000 : 0;
}

/** Model families with a track record; a free model outside them is a stealth or alpha model of unknown quality. */
const KNOWN = /^(deepseek|glm|minimax|mimo|hy\d|qwen|kimi|longcat|gpt|claude|gemini|grok|step)\b/i;

/** A free lane serving a model with a track record ("deepseek-v4.1-flash-free"), not a stealth one ("seaglass-alpha-free"). */
export function knownModel(model: string | null): boolean {
  const bare = (model ?? "").slice((model ?? "").lastIndexOf("/") + 1);
  return KNOWN.test(bare) && !/alpha|stealth/i.test(bare);
}
