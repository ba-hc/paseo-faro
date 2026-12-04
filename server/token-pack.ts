/**
 * Faro 1.23: the checked-in Token Pack. It is offline on purpose: a version, the day it was
 * generated, a SHA-256 over its own content, and one spec per model (context, compaction point,
 * prices). Nothing here fetches a price list; `validateTokenPack` proves the table it ships with
 * has not drifted. Free lanes carry `prices: [0, 0, 0]`, so a zero is a real price, not a missing
 * one.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ModelTokenSpec, TokenPack, TokenPrices } from "../shared/token-pack";

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * A paid model's rates per million tokens. Input is the anchor: a cached read is a tenth of it
 * and a cache write costs the input rate (a write is an input token to OpenAI and the gateways).
 * Anthropic rewrites the write rates below with its 1.25× / 2× cache TTLs.
 */
function paid(input: number, output: number, cacheRead = input * 0.1, cacheWrite5m = input, cacheWrite1h = input): TokenPrices {
  return { input, output, cacheRead: round6(cacheRead), cacheWrite5m: round6(cacheWrite5m), cacheWrite1h: round6(cacheWrite1h) };
}

/** Anthropic: a 5-minute cache write is 1.25× input, an hour is 2×. */
const anthropic = (input: number, output: number, cacheRead = input * 0.1, cacheWrite5m = input * 1.25, cacheWrite1h = input * 2): TokenPrices =>
  paid(input, output, cacheRead, cacheWrite5m, cacheWrite1h);

/** Free lanes are exactly `[input, output, cacheRead]`: zero is a price, not a missing rate. */
const FREE: number[] = [0, 0, 0];

type Extra = Partial<Omit<ModelTokenSpec, "id" | "label" | "vendor" | "context" | "compactAt" | "prices">>;
const model = (id: string, label: string, vendor: string, context: number, compactAt: number, prices: TokenPrices | number[], extra: Extra = {}): ModelTokenSpec => ({
  id,
  label,
  vendor,
  context,
  compactAt,
  prices,
  ...extra,
});

const SPECS: ModelTokenSpec[] = [
  // ── Anthropic ──────────────────────────────────────────────────────────────────────────────
  model("claude-opus-5-5", "Opus 5.5", "anthropic", 1_000_000, 400_000, anthropic(15, 75), {
    tier: "max",
    aliases: ["claude-opus", "claude-opus-5.5", "opus-5-5", "opus"],
  }),
  model("claude-sonnet-5-5", "Sonnet 5.5", "anthropic", 1_000_000, 400_000, anthropic(3, 15), {
    tier: "std",
    aliases: ["claude-sonnet", "claude-sonnet-5.5", "sonnet-5-5", "sonnet"],
  }),
  // Haiku 5.5: $0.10 / $0.50 per million, five times that once the prompt passes 100K. The 90K
  // compaction point keeps a thread on the low side of the line; cache reads count toward it.
  model("claude-haiku-5-5", "Haiku 5.5", "anthropic", 200_000, 90_000, anthropic(0.1, 0.5, 0.01, 0.125, 0.2), {
    tier: "fast",
    aliases: ["claude-haiku", "claude-haiku-5.5", "haiku-5-5", "haiku"],
    longContext: { threshold: 100_000, multiplier: 5 },
  }),
  model("claude-fable-5-2", "Fable 5.2", "anthropic", 1_000_000, 400_000, anthropic(10, 50), {
    tier: "ultra",
    aliases: ["claude-fable", "claude-fable-5.2", "fable-5-2", "fable"],
  }),

  // ── OpenAI ────────────────────────────────────────────────────────────────────────────────
  model("gpt-6.2-sol", "GPT-6.2 Sol", "openai", 400_000, 320_000, paid(8, 32), { tier: "max" }),
  model("gpt-6.2-terra", "GPT-6.2 Terra", "openai", 400_000, 320_000, paid(4, 16), { tier: "std" }),
  model("gpt-6.2-astra", "GPT-6.2 Astra", "openai", 400_000, 320_000, paid(2.5, 10), { tier: "std" }),
  model("gpt-6.2-mini", "GPT-6.2 mini", "openai", 400_000, 320_000, paid(0.5, 2), { tier: "fast" }),
  model("gpt-6.2-luna", "GPT-6.2 Luna", "openai", 400_000, 320_000, paid(0.25, 1), { tier: "fast" }),
  model("gpt-6.2", "GPT-6.2", "openai", 400_000, 320_000, paid(4, 16), { tier: "std" }),

  model("gpt-6.1-sol", "GPT-6.1 Sol", "openai", 400_000, 320_000, paid(7.5, 30), { tier: "max" }),
  model("gpt-6.1-terra", "GPT-6.1 Terra", "openai", 400_000, 320_000, paid(3.5, 14), { tier: "std" }),
  model("gpt-6.1-astra", "GPT-6.1 Astra", "openai", 400_000, 320_000, paid(2, 8), { tier: "std" }),
  model("gpt-6.1-mini", "GPT-6.1 mini", "openai", 400_000, 320_000, paid(0.4, 1.6), { tier: "fast" }),
  model("gpt-6.1-luna", "GPT-6.1 Luna", "openai", 400_000, 320_000, paid(0.2, 0.8), { tier: "fast" }),
  model("gpt-6.1", "GPT-6.1", "openai", 400_000, 320_000, paid(3.5, 14), { tier: "std" }),

  model("gpt-6-sol", "GPT-6 Sol", "openai", 400_000, 320_000, paid(6, 24), { tier: "max" }),
  model("gpt-6-terra", "GPT-6 Terra", "openai", 400_000, 320_000, paid(3, 12), { tier: "std" }),
  model("gpt-6-astra", "GPT-6 Astra", "openai", 400_000, 320_000, paid(1.75, 7), { tier: "std" }),
  model("gpt-6-mini", "GPT-6 mini", "openai", 400_000, 320_000, paid(0.35, 1.4), { tier: "fast" }),
  model("gpt-6-luna", "GPT-6 Luna", "openai", 400_000, 320_000, paid(0.15, 0.6), { tier: "fast" }),
  model("gpt-6", "GPT-6", "openai", 400_000, 320_000, paid(3, 12), { tier: "std" }),

  // ── DeepSeek ──────────────────────────────────────────────────────────────────────────────
  model("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek", 256_000, 200_000, paid(0.3, 0.45, 0.03), {
    tier: "fast",
    aliases: ["deepseek-v4.1-flash-1017", "deepseek-flash"],
  }),
  model("deepseek-v4.1-pro", "DeepSeek V4.1 Pro", "deepseek", 256_000, 200_000, paid(0.7, 2.5, 0.07), {
    tier: "max",
    aliases: ["deepseek-pro"],
  }),
  model("deepseek-v4.1", "DeepSeek V4.1", "deepseek", 256_000, 200_000, paid(0.5, 1.5, 0.05), { tier: "std" }),
  model("deepseek-v4-flash", "DeepSeek V4 Flash", "deepseek", 256_000, 200_000, paid(0.28, 0.42, 0.028), { tier: "fast" }),
  model("deepseek-v4-pro", "DeepSeek V4 Pro", "deepseek", 256_000, 200_000, paid(0.6, 2.2, 0.06), { tier: "max" }),
  model("deepseek-v4", "DeepSeek V4", "deepseek", 256_000, 200_000, paid(0.4, 1.2, 0.04), { tier: "std" }),

  // ── GLM, Kimi, MiniMax ────────────────────────────────────────────────────────────────────
  model("glm-5.3", "GLM-5.3", "glm", 200_000, 160_000, paid(0.7, 2.5, 0.07), { tier: "std" }),
  model("glm-5.2", "GLM-5.2", "glm", 200_000, 160_000, paid(0.6, 2.2, 0.06), { tier: "std" }),
  model("glm-5.1", "GLM-5.1", "glm", 200_000, 160_000, paid(0.55, 2.2, 0.055), { tier: "std" }),
  model("glm-5", "GLM-5", "glm", 200_000, 160_000, paid(0.5, 2, 0.05), { tier: "std" }),
  model("kimi-k3", "Kimi K3", "kimi", 256_000, 200_000, paid(0.6, 2.5, 0.06), { tier: "std", aliases: ["kimi"] }),
  model("minimax-m4", "MiniMax M4", "minimax", 200_000, 160_000, paid(0.4, 1.6, 0.04), { tier: "std", aliases: ["minimax"] }),
  model("minimax-m3", "MiniMax M3", "minimax", 200_000, 160_000, paid(0.3, 1.2, 0.03), { tier: "std" }),

  // ── Free lanes: zero is a price, not an unknown ──────────────────────────────────────────
  model("minimax:free", "MiniMax (free)", "minimax", 200_000, 160_000, FREE, {
    tier: "std",
    free: true,
    aliases: ["minimax-m3:free", "minimax-m4:free"],
  }),
  model("deepseek-v4.1-flash:free", "DeepSeek V4.1 Flash (free)", "deepseek", 256_000, 200_000, FREE, {
    tier: "fast",
    free: true,
    aliases: ["deepseek-v4.1-flash-1017:free"],
  }),
  model("glm-5.3:free", "GLM-5.3 (free)", "glm", 200_000, 160_000, FREE, { tier: "std", free: true }),
  model("kimi-k3:free", "Kimi K3 (free)", "kimi", 256_000, 200_000, FREE, { tier: "std", free: true }),
  model("qwen3-coder:free", "Qwen3 Coder (free)", "qwen", 128_000, 100_000, FREE, { tier: "fast", free: true }),
];

/** SHA-256 over the pack's content, in the same field order every time. */
export function tokenPackDigest(pack: Pick<TokenPack, "version" | "generatedAt" | "specs">): string {
  return createHash("sha256").update(JSON.stringify({ version: pack.version, generatedAt: pack.generatedAt, specs: pack.specs })).digest("hex");
}

const BASE = { version: "1.24.0", generatedAt: "2026-12-01T00:00:00.000Z", specs: SPECS } as const;

/** The pack that ships with Faro. No file, no network, no environment variable needed. */
export const DEFAULT_TOKEN_PACK: TokenPack = { ...BASE, sha256: tokenPackDigest(BASE) };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const goodNumber = (value: unknown, min = 0): boolean => typeof value === "number" && Number.isFinite(value) && value >= min;

export type TokenPackCheck = { verifySha?: boolean } | boolean;
const shouldVerifySha = (options: TokenPackCheck): boolean => (typeof options === "boolean" ? options : options.verifySha !== false);

/**
 * What is wrong with a pack, as short lines. An empty list means it is usable. `verifySha` is on
 * by default: changing a price without restamping the digest is a different pack, not this one.
 */
export function tokenPackIssues(pack: unknown, options: TokenPackCheck = {}): string[] {
  const issues: string[] = [];
  if (!isObject(pack)) return ["the pack is not an object"];
  if (typeof pack.version !== "string" || !pack.version.trim()) issues.push("version is missing");
  if (typeof pack.generatedAt !== "string" || !Number.isFinite(Date.parse(pack.generatedAt))) issues.push("generatedAt is not a date");
  if (typeof pack.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(pack.sha256)) issues.push("sha256 is not 64 hex characters");
  if (!Array.isArray(pack.specs) || pack.specs.length === 0) {
    issues.push("specs is empty");
    return issues;
  }
  const ids = new Set<string>();
  for (let i = 0; i < pack.specs.length; i++) {
    const spec = pack.specs[i];
    const where = `spec ${i + 1}`;
    if (!isObject(spec)) {
      issues.push(`${where} is not an object`);
      continue;
    }
    if (typeof spec.id !== "string" || !spec.id.trim()) issues.push(`${where} has no id`);
    else if (ids.has(spec.id.toLowerCase())) issues.push(`${where} repeats id ${spec.id}`);
    else ids.add(spec.id.toLowerCase());
    if (!goodNumber(spec.context, 1) || !Number.isInteger(spec.context)) issues.push(`${where} has no context`);
    if (!goodNumber(spec.compactAt, 1) || !Number.isInteger(spec.compactAt)) issues.push(`${where} has no compactAt`);
    if (spec.aliases !== undefined && (!Array.isArray(spec.aliases) || spec.aliases.some((a) => typeof a !== "string"))) issues.push(`${where} has bad aliases`);
    if (spec.free !== undefined && typeof spec.free !== "boolean") issues.push(`${where} has a bad free flag`);
    if (spec.maxOutput !== undefined && (!goodNumber(spec.maxOutput, 1) || !Number.isInteger(spec.maxOutput))) issues.push(`${where} has a bad maxOutput`);
    if (spec.tier !== undefined && !["ultra", "max", "std", "fast"].includes(spec.tier as string)) issues.push(`${where} has a bad tier`);
    const prices = spec.prices;
    if (prices !== undefined && prices !== null) {
      if (Array.isArray(prices)) {
        if (prices.length < 3 || prices.slice(0, 3).some((v) => !goodNumber(v))) issues.push(`${where} has bad prices`);
        if (prices.slice(3).some((v) => !goodNumber(v))) issues.push(`${where} has bad prices`);
      } else if (isObject(prices)) {
        for (const key of ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"] as const) {
          if (prices[key] !== undefined && !goodNumber(prices[key])) issues.push(`${where} has a bad ${key} price`);
        }
        if (prices.input === undefined || prices.output === undefined) issues.push(`${where} has no input/output price`);
      } else {
        issues.push(`${where} has bad prices`);
      }
    }
    if (spec.longContext !== undefined && spec.longContext !== null) {
      const lc = spec.longContext;
      if (!isObject(lc) || !goodNumber(lc.threshold, 1) || !goodNumber(lc.multiplier, 1)) issues.push(`${where} has bad longContext`);
    }
  }
  if (typeof pack.sha256 === "string" && /^[a-f0-9]{64}$/i.test(pack.sha256) && shouldVerifySha(options)) {
    const digest = tokenPackDigest(pack as unknown as Pick<TokenPack, "version" | "generatedAt" | "specs">);
    if (digest !== pack.sha256.toLowerCase()) issues.push("sha256 does not match the pack");
  }
  return issues;
}

/** True when the pack is structurally sound and its digest matches (`false` or `{ verifySha: false }` skips the digest). */
export function validateTokenPack(pack: unknown, options: TokenPackCheck = {}): pack is TokenPack {
  return tokenPackIssues(pack, options).length === 0;
}

/**
 * The pack to use: the built-in one when called with nothing, a checked-in JSON file when given a
 * path, or a pack object (or JSON text) for tests and a future settings override. A bad pack
 * throws with the lines that failed; there is no half-valid table.
 */
export function loadTokenPack(source?: string | TokenPack): TokenPack {
  if (source === undefined) {
    if (!validateTokenPack(DEFAULT_TOKEN_PACK)) throw new Error(`Invalid built-in token pack: ${tokenPackIssues(DEFAULT_TOKEN_PACK).join("; ")}`);
    return DEFAULT_TOKEN_PACK;
  }
  let candidate: unknown = source;
  if (typeof source === "string") {
    const text = source.trim();
    candidate = text.startsWith("{") ? JSON.parse(text) : JSON.parse(readFileSync(source, "utf8"));
  }
  if (!validateTokenPack(candidate)) throw new Error(`Invalid token pack: ${tokenPackIssues(candidate).join("; ")}`);
  return candidate;
}
