/**
 * Faro 1.23: the Token Pack's RPC surface. `faro.tokens.pack` serves the checked-in, offline table
 * (version, day, digest, every spec); `faro.tokens.estimate` counts a text and resolves the model
 * or lane it was asked about. Both are pure reads: no network, no model call, no filesystem walk.
 */
import { defineRpc } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { compactionWindow, estimateTokens, specFor, type ModelTokenSpec, type TokenPack } from "../shared/token-pack";
import { loadTokenPack } from "./token-pack";

const priceOut = z.union([
  z.object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cacheRead: z.number().nonnegative().optional(),
    cacheWrite5m: z.number().nonnegative().optional(),
    cacheWrite1h: z.number().nonnegative().optional(),
  }),
  z.array(z.number().nonnegative()).min(3),
]);

export const modelTokenSpecOut = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  vendor: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  context: z.number().int().positive(),
  compactAt: z.number().int().positive(),
  maxOutput: z.number().int().positive().optional(),
  prices: priceOut.nullable().optional(),
  longContext: z.object({ threshold: z.number().positive(), multiplier: z.number().positive() }).nullable().optional(),
  free: z.boolean().optional(),
  tier: z.enum(["ultra", "max", "std", "fast"]).optional(),
});

/** The whole pack: enough for a settings screen or a diagnostics line, without a second call. */
export const tokenPackRpc = defineRpc({
  name: "faro.tokens.pack",
  input: z.object({}),
  output: z.object({
    version: z.string(),
    generatedAt: z.string(),
    sha256: z.string(),
    modelsCount: z.number().int().nonnegative(),
    specs: z.array(modelTokenSpecOut),
  }),
});

/** Estimate a text; `model` may be an id or any lane key, and an unknown one keeps the count. */
export const tokenEstimateRpc = defineRpc({
  name: "faro.tokens.estimate",
  input: z.object({
    text: z.string().max(4_000_000),
    model: z.string().max(200).optional(),
    kind: z.enum(["prose", "code", "json"]).optional(),
  }),
  output: z.object({
    tokens: z.number().int().nonnegative(),
    exact: z.literal(false),
    spec: modelTokenSpecOut.nullable(),
    /** The spec's compaction window, or 0 for an unknown model. */
    window: z.number().int().nonnegative(),
  }),
});

export type TokenPackWire = {
  /** The pack this registration serves. */
  pack: TokenPack;
  /** The handlers live as long as the daemon's plugin does; there is nothing of its own to stop. */
  dispose(): void;
};

export type TokenPackDeps = {
  /** Override the built-in pack (tests, or a checked-in file loaded by a caller). */
  pack?: TokenPack;
};

/**
 * Registers `faro.tokens.pack` and `faro.tokens.estimate`. The pack is loaded once here, so a call
 * never touches the disk or the network and every caller sees the same version and digest.
 */
export function registerTokenPack(server: PluginServerContext, deps: TokenPackDeps = {}): TokenPackWire {
  const pack = deps.pack ? loadTokenPack(deps.pack) : loadTokenPack();

  server.handle(tokenPackRpc, async () => ({
    version: pack.version,
    generatedAt: pack.generatedAt,
    sha256: pack.sha256,
    modelsCount: pack.specs.length,
    specs: pack.specs,
  }));

  server.handle(tokenEstimateRpc, async (input) => {
    // The daemon parses before calling a handler; parsing here too makes a fake server and a
    // direct test exercise the same schema.
    const { text, model, kind } = tokenEstimateRpc.input.parse(input);
    const spec: ModelTokenSpec | null = model ? specFor(pack, model) : null;
    const estimate = estimateTokens(text, kind);
    return {
      tokens: estimate.tokens,
      exact: false as const,
      spec,
      window: compactionWindow(spec),
    };
  });

  return { pack, dispose() {} };
}

/** Short aliases for callers that name the contract rather than the RPC. */
export const tokenPack = tokenPackRpc;
export const tokenEstimate = tokenEstimateRpc;
