import { DEFAULT_WORKHORSES, type FaroValues } from "./contracts";
import type { SpendPolicy } from "./prices";
import type { OpencodeScope, RoutePrefs, Strategy } from "./router";

export type RoutePresetId = "balanced" | "save-claude" | "no-claude-delegates" | "quality-first" | "go-fast";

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
