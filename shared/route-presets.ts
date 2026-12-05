import { DEFAULT_WORKHORSES, type FaroValues } from "./contracts";
import { NEON_OVERRIDES, NEON_WORKHORSES } from "./onboarding";
import type { SpendPolicy } from "./prices";
import type { OpencodeScope, RoutePrefs, Strategy } from "./router";

export type RoutePresetId = "all-subs" | "balanced" | "neon-opus" | "save-claude" | "no-claude-delegates" | "quality-first" | "go-fast";

/**
 * 2.0 "Every subscription": Claude Max for thinking, Codex (both accounts, by handoff) and Sonnet for
 * building, Gemini on Google AI Pro (Antigravity) for UI when it is signed in, OpenCode Go's DeepSeek
 * Flash and its free twin for bulk and exploring. A missing provider is simply skipped by the router.
 */
export const ALL_SUBS_OVERRIDES: Readonly<Record<string, string>> = {
  plan: "claude/claude-opus-*@high",
  debug: "claude/claude-opus-*@xhigh",
  review: "codex/gpt-6.2-astra@high",
  ui: "antigravity*/*neon*",
  explore: "opencode/opencode/deepseek-*-flash-free@max",
};
export const ALL_SUBS_WORKHORSES: readonly string[] = [
  "codex/gpt-6.2-sol@medium",
  "claude/claude-sonnet-*@high",
  "opencode/opencode-go/deepseek-*-flash@max",
  "opencode/opencode/deepseek-*-flash-free@max",
  "antigravity*/*hydrogen*",
];

export type RoutePreset = {
  id: RoutePresetId;
  label: string;
  hint: string;
  patch: Partial<
    Pick<
      FaroValues,
      "routeStrategy" | "routeReserve" | "routeOpencode" | "routeSpend" | "routeBlocked" | "routeWorkhorses" | "routeOverrides" | "autoChecks" | "autoHandoff"
    >
  >;
};

export const ROUTE_PRESETS: readonly RoutePreset[] = [
  {
    id: "all-subs",
    label: "Every subscription",
    hint: "Opus plans and debugs, GPT-6.2 Astra reviews, Gemini designs UI; Codex Sol, Sonnet, DeepSeek Flash and its free twin build; free models explore. When one plan runs low the next takes over.",
    patch: {
      routeStrategy: "balanced",
      routeReserve: 10,
      routeOpencode: "go",
      routeSpend: "cheap",
      routeBlocked: [],
      routeWorkhorses: [...ALL_SUBS_WORKHORSES],
      routeOverrides: { ...ALL_SUBS_OVERRIDES },
      autoChecks: true,
      autoHandoff: "all",
    },
  },
  {
    id: "balanced",
    label: "Balanced multi-vendor",
    hint: "Spreads builds between DeepSeek Flash (and its free twin), Gemini Hydrogen and Sonnet, on free or cheap OpenCode models only, while keeping Opus/Sol for plans and hard bugs.",
    patch: {
      routeStrategy: "balanced",
      routeReserve: 10,
      routeOpencode: "go",
      routeSpend: "cheap",
      routeBlocked: [],
      routeWorkhorses: [...DEFAULT_WORKHORSES],
      routeOverrides: {},
      autoChecks: true,
      autoHandoff: "subagents",
    },
  },
  {
    id: "neon-opus",
    label: "Neon + Opus & Fable",
    hint: "Gemini Neon (Antigravity) plans and designs, Fable reviews, Opus at xhigh takes hard bugs; Opus, Sonnet, DeepSeek Flash and free swarms build.",
    patch: {
      routeStrategy: "balanced",
      routeReserve: 10,
      routeOpencode: "go",
      routeSpend: "cheap",
      routeBlocked: [],
      routeWorkhorses: [...NEON_WORKHORSES],
      routeOverrides: { ...NEON_OVERRIDES },
      autoChecks: true,
      autoHandoff: "all",
    },
  },
  {
    id: "save-claude",
    label: "Save Claude quota",
    hint: "Moves builds and quick work to DeepSeek Flash first, raises reserve to 20%, and hands off across vendors.",
    patch: {
      routeStrategy: "balanced",
      routeReserve: 20,
      routeOpencode: "go",
      routeSpend: "cheap",
      routeBlocked: [],
      routeWorkhorses: ["opencode/opencode-go/deepseek-*-flash@max", "opencode/opencode/deepseek-*-flash-free@max", "antigravity*/*hydrogen*", "claude/claude-sonnet-*"],
      routeOverrides: {},
      autoChecks: true,
      autoHandoff: "all",
    },
  },
  {
    id: "no-claude-delegates",
    label: "Claude lead only",
    hint: "Blocks delegated Claude threads (`claude*`) so Codex and OpenCode Go run checks, builds, and reviews.",
    patch: {
      routeStrategy: "balanced",
      routeReserve: 10,
      routeOpencode: "go",
      routeSpend: "cheap",
      routeBlocked: ["claude*"],
      routeWorkhorses: ["opencode/opencode-go/deepseek-*-flash@max", "opencode/opencode/deepseek-*-flash-free@max", "antigravity*/*hydrogen*"],
      routeOverrides: {},
      autoChecks: true,
      autoHandoff: "all",
    },
  },
  {
    id: "quality-first",
    label: "Max quality",
    hint: "Prioritizes highest capability tiers (`quality` strategy, 5% reserve) across all active subscriptions.",
    patch: {
      routeStrategy: "quality",
      routeReserve: 5,
      routeOpencode: "deepseek-go",
      routeSpend: "cheap",
      routeBlocked: [],
      routeWorkhorses: ["claude/claude-sonnet-*"],
      routeOverrides: {},
      autoChecks: true,
      autoHandoff: "subagents",
    },
  },
  {
    id: "go-fast",
    label: "OpenCode Go & fast",
    hint: "Maximizes fast Go/DeepSeek lanes (`saver` strategy) with minimal Claude spend across delegated tasks.",
    patch: {
      routeStrategy: "saver",
      routeReserve: 15,
      routeOpencode: "go",
      routeSpend: "cheap",
      routeBlocked: ["claude*"],
      routeWorkhorses: ["opencode/opencode-go/*"],
      routeOverrides: {},
      autoChecks: false,
      autoHandoff: "all",
    },
  },
];

export function prefsFromValues(values: {
  routeStrategy: Strategy;
  routeReserve: number;
  routeOverrides: Record<string, string>;
  routeWorkhorses?: string[];
  routeOpencode: OpencodeScope;
  routeSpend?: SpendPolicy;
  routeBlocked?: string[];
}): RoutePrefs {
  return {
    strategy: values.routeStrategy,
    reservePct: values.routeReserve,
    overrides: values.routeOverrides,
    workhorses: values.routeWorkhorses,
    opencode: values.routeOpencode,
    blocked: values.routeBlocked,
    spend: values.routeSpend,
  };
}
