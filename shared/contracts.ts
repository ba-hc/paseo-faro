import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// ── Settings ──────────────────────────────────────────────────────────────────────────────────

export const faroSettings = defineSettings({
  id: "faro",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Archive idle, unpinned, non-worktree workspaces after `archiveAfterDays` without activity. */
    autoArchive: z.boolean().default(true),
    archiveAfterDays: z.number().int().min(1).max(90).default(3),
    /** Archive threads faro_delegate started once they have been quiet this many hours (0 = never). */
    archiveThreadsAfterHours: z.number().int().min(0).max(168).default(12),
    /** Claude Code compacts at this many thousand tokens instead of near the end of the window (0 = its default). */
    claudeCompactAt: z.number().int().min(0).max(1000).default(400),
    /** Largest single Read result for Claude Code, in thousands of tokens (0 = its default, 25). */
    claudeReadCap: z.number().int().min(0).max(25).default(10),
    /** Folder for quick chats with no project. Empty means ~/Paseo/Chats. */
    chatsDir: z.string().default(""),
    /** Parent folder for new projects. Empty means ~/Work. */
    projectsDir: z.string().default(""),
    /** New agents without an explicit mode (or Claude's "default") start without permission prompts. */
    bypassByDefault: z.boolean().default(true),
    /** Push a notification when every thread a captain dispatched has finished. */
    notifySwarmDone: z.boolean().default(true),
    /** Push a notification when an agent asks for permission or a question. */
    notifyNeedsYou: z.boolean().default(true),
    /** Push a notification with the summary when a top-level agent finishes a turn. */
    notifyDone: z.boolean().default(true),
    /** A roll-up push of what waits on you at most every this many hours, only when it changed (0 = off). */
    digestHours: z.number().int().min(0).max(24).default(3),
    /** No digest from 22:00 to 08:00. */
    digestQuiet: z.boolean().default(true),
    /** The user's IANA time zone, filled in from the first device that opens Faro. Empty means the server's. */
    timeZone: z.string().default(""),
    /** Draw the cards Faro adds to the chat: delegated threads, plans and compaction dividers. */
    chatCards: z.boolean().default(true),
    /** Restyle the desktop chat, composer and chrome. */
    chromePolish: z.boolean().default(true),
    /** Colour fields painted over the window by atmospheric themes (used when backdrop is "fields"). */
    atmosphere: z.enum(["off", "soft", "vivid"]).default("vivid"),
    /** What sits behind the app: the theme's painting under glass, soft colour fields, or nothing. */
    backdrop: z.enum(["painting", "fields", "plain"]).default("painting"),
    /** How much of the painting shows through the sidebar and the main pane. */
    glass: z.enum(["high", "medium", "low"]).default("medium"),
    /** Append Faro's working discipline (poteto-mode + Superpowers) to every agent. */
    discipline: z.boolean().default(true),
    /** When every model in a swarm finishes, start a read-only judge that compares them. */
    autoJudge: z.boolean().default(true),
    /** Home starts on "Auto": Faro picks provider, model and effort per task. */
    autoRoute: z.boolean().default(true),
    /** Shifts every task one tier up (quality) or down (saver). */
    routeStrategy: z.enum(["balanced", "quality", "saver"]).default("balanced"),
    /** Skip a subscription when its tightest window has less than this share left. */
    routeReserve: z.number().int().min(0).max(50).default(10),
    /** Lane key ("provider" or "provider/model") pinned per task kind. */
    routeOverrides: z.record(z.string(), z.string()).default({}),
    /** Give agents faro_route and faro_delegate so they can route subagents themselves. */
    routeTools: z.boolean().default(true),
    /** Globs over lane keys for the models that carry building, exploring and quick jobs; "@max" pins an effort. */
    routeWorkhorses: z.array(z.string()).default(["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"]),
    /** OpenCode lanes the router may use: DeepSeek on Go only, all of Go, or Zen too (billed per use). */
    routeOpencode: z.enum(["deepseek-go", "go", "all"]).default("deepseek-go"),
    /** Who settles the task kind when the keyword rules are unsure: Gemini Decision 1 through Go or Google, or nobody. Off by default: it sends the task text out. */
    routeDecider: z.enum(["go", "gemini", "off"]).default("off"),
    /** When an agent hits a quota limit, send "continue" once the window resets. */
    autoResume: z.boolean().default(true),
    /** Riso-style film grain over atmospheric themes. */
    grain: z.boolean().default(true),
    /** Optional image that replaces the theme's painting. Absolute path to PNG, JPEG, WebP. */
    wallpaperPath: z.string().default(""),
    wallpaperOpacity: z.number().min(0.02).max(0.4).default(0.06),
  }),
});
export type FaroValues = z.output<typeof faroSettings.schema>;

/** Collapsed sidebar groups, kept on each device. */
export const faroDevice = defineSettings({
  id: "faro-device",
  scope: "device",
  version: 1,
  schema: z.object({
    collapsed: z.array(z.string()).default([]),
    missionLayout: z.enum(["board", "list"]).default("board"),
  }),
});

/** Full-access mode per provider. Providers without modes are left alone. */
export const BYPASS_MODES: Readonly<Record<string, string>> = {
  claude: "bypassPermissions",
  codex: "full-access",
  opencode: "build",
};

/** Labels Faro puts on agents so hooks can recognise their role. */
export const LABEL_ROLE = "faro/role";
export const ROLE_CAPTAIN = "captain";
export const ROLE_CRITIC = "critic";
export const ROLE_SWARM = "swarm";
export const ROLE_JUDGE = "judge";
export const ROLE_COUNCIL = "council";
export const ROLE_COUNCIL_CHAIR = "council-chair";

/** Metadata key on agents that faro_delegate started: the id of the agent that delegated. */
export const DELEGATED_BY = "faro.delegatedBy";

/** Where a council keeps its state: on the chair, and a pointer on each member. */
export const COUNCIL_META = { state: "faro.council", id: "faro.council.id", chair: "faro.council.chair" } as const;

/** Metadata Faro puts on swarm candidates so the daemon can judge them together. */
export const SWARM_META = {
  id: "faro.swarm.id",
  size: "faro.swarm.size",
  prompt: "faro.swarm.prompt",
  root: "faro.swarm.root",
  project: "faro.swarm.project",
  title: "faro.swarm",
} as const;

// ── Profiles and folders ──────────────────────────────────────────────────────────────────────

export const profile = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  thinkingOptionId: z.string().nullable(),
  modeId: z.string().nullable(),
});
export type FaroProfile = z.output<typeof profile>;

export const listProfiles = defineRpc({
  name: "faro.profiles",
  input: z.object({}),
  /** `configured` is false when the host has no agent profiles and the list is only a fallback. */
  output: z.object({ profiles: z.array(profile), defaultId: z.string().nullable(), configured: z.boolean() }),
});

/** The captain's home folder and the profile it starts with (null when the host has none). */
export const captainHome = defineRpc({
  name: "faro.captain-home",
  input: z.object({}),
  output: z.object({ path: z.string(), profile: profile.nullable() }),
});

export const prepareFolder = defineRpc({
  name: "faro.prepare-folder",
  input: z.object({
    kind: z.enum(["chat", "project"]),
    name: z.string().max(80).optional(),
  }),
  output: z.object({ path: z.string(), created: z.boolean() }),
});

// ── Workspace hygiene ─────────────────────────────────────────────────────────────────────────

export const sweepWorkspaces = defineRpc({
  name: "faro.sweep",
  input: z.object({ dryRun: z.boolean() }),
  output: z.object({
    archived: z.array(z.object({ id: z.string(), name: z.string(), idleDays: z.number() })),
    kept: z.number(),
  }),
});

export const autoSweep = defineRpc({
  name: "faro.auto-sweep",
  input: z.object({}),
  output: z.object({ ran: z.boolean() }),
});

// ── Git summary for the Overview panel ─────────────────────────────────────────────────────────

export const gitFile = z.object({
  path: z.string(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
});
export type GitFile = z.output<typeof gitFile>;

export const gitSummary = defineRpc({
  name: "faro.git-summary",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    isRepo: z.boolean(),
    branch: z.string().nullable(),
    upstream: z.string().nullable(),
    ahead: z.number(),
    behind: z.number(),
    files: z.array(gitFile),
    additions: z.number(),
    deletions: z.number(),
    commits: z.array(z.object({ hash: z.string(), subject: z.string(), relative: z.string() })),
    /** The project's own check command (`npm test`, `make verify`…), when Faro can name it. */
    check: z.string().nullable().optional(),
  }),
});

// ── Wallpaper ─────────────────────────────────────────────────────────────────────────────────

export const wallpaperKey = defineRpc({
  name: "faro.wallpaper-key",
  input: z.object({}),
  output: z.object({ key: z.string().nullable() }),
});

export const readWallpaper = defineRpc({
  name: "faro.wallpaper",
  input: z.object({}),
  output: z.object({ dataUrl: z.string().nullable(), opacity: z.number(), error: z.string().nullable() }),
});

// ── Routing ───────────────────────────────────────────────────────────────────────────────────

export const taskKind = z.enum(["plan", "build", "debug", "review", "ui", "explore", "quick"]);

export const providerInfo = z.object({
  provider: z.string(),
  label: z.string(),
  status: z.string(),
  enabled: z.boolean(),
  models: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      isDefault: z.boolean().optional(),
      selectable: z.boolean().optional(),
      thinking: z.array(z.string()),
      defaultThinking: z.string().nullable().optional(),
    }),
  ),
});

export const quotaInfo = z.object({
  sourceId: z.string(),
  label: z.string(),
  status: z.enum(["available", "unavailable", "error"]),
  problem: z.string().nullable(),
  plan: z.string().nullable(),
  windows: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      remainingPct: z.number().nullable(),
      resetsAt: z.string().nullable(),
      runsOutAt: z.string().nullable(),
      durationSeconds: z.number().nullable().optional(),
    }),
  ),
});

/** Providers the host can run and the quota left on each subscription. */
export const readFleet = defineRpc({
  name: "faro.fleet",
  input: z.object({ force: z.boolean().optional() }),
  output: z.object({ providers: z.array(providerInfo), quotas: z.array(quotaInfo), fetchedAt: z.string() }),
});

export const routePick = z.object({
  key: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  vendor: z.string(),
  model: z.string().nullable(),
  modelLabel: z.string().nullable(),
  tier: z.enum(["ultra", "max", "std", "fast"]),
  thinking: z.string().nullable(),
  label: z.string(),
  score: z.number(),
  reasons: z.array(z.string()),
  quota: z.object({ remaining: z.number(), window: z.string(), resetsAt: z.string().nullable() }).nullable(),
});
export type RoutePickOut = z.output<typeof routePick>;

/** Faro's pick for a task, with the reasons and the runners-up. */
export const routeTask = defineRpc({
  name: "faro.route",
  input: z.object({
    kind: taskKind.optional(),
    text: z.string().max(8000).optional(),
    avoidVendors: z.array(z.string()).optional(),
    count: z.number().int().min(1).max(4).optional(),
    escalate: z.boolean().optional(),
  }),
  output: z.object({ kind: taskKind, picks: z.array(routePick), ranked: z.array(routePick), blocked: z.array(z.string()) }),
});

/** Metadata keys Faro stores on agents it routed. */
export const ROUTE_META = { lane: "faro.route.lane", kind: "faro.route.kind", why: "faro.route.why" } as const;

// ── Timeline cards ────────────────────────────────────────────────────────────────────────────

/** A thread the agent dispatched. Appended by the daemon to the parent's chat. */
export const delegationCard = z.object({
  childId: z.string(),
  title: z.string().nullable(),
  provider: z.string(),
  role: z.string().nullable(),
  /** Why Faro routed this thread where it did, when it did. */
  route: z.string().nullable().optional(),
});
export const DELEGATION_KIND = "faro-thread";

/** The agent's live plan (todo list), drawn as a checklist card. */
export const planCard = z.object({
  items: z.array(z.object({ text: z.string(), status: z.enum(["pending", "in_progress", "completed"]) })),
  phase: z.enum(["streaming", "complete"]),
});
export const PLAN_KIND = "faro-plan";

/** A quota limit stopped an agent: when it resets and who could take over. */
export const limitCard = z.object({
  agentId: z.string(),
  provider: z.string(),
  message: z.string(),
  resetsAt: z.string().nullable(),
  alternative: z.string().nullable(),
  autoResume: z.boolean(),
  /** Another plugin, such as Usage Auto Resume, resumes this agent; Faro stays out of it. */
  resumedBy: z.string().nullable().optional(),
});
export const LIMIT_KIND = "faro-limit";

/** Acts on a limit card: hand the work to another vendor, resume now, or stop the auto-resume. */
export const limitAction = defineRpc({
  name: "faro.limit-action",
  input: z.object({ agentId: z.string(), action: z.enum(["handoff", "resume", "cancel"]) }),
  output: z.object({ ok: z.boolean(), agentId: z.string().nullable(), message: z.string() }),
});

/** A slim divider in place of the compaction row. */
export const compactionCard = z.object({
  status: z.enum(["loading", "completed"]),
  trigger: z.string().nullable(),
  preTokens: z.number().nullable(),
});
export const COMPACTION_KIND = "faro-compaction";

/** Lettered options an answer ended on, drawn as buttons under it. */
export const choicesCard = z.object({
  /** Matches the agent's recap while this is still the question on the table. */
  at: z.string(),
  question: z.string().nullable(),
  choices: z.array(z.object({ letter: z.string(), text: z.string(), recommended: z.boolean() })),
});
export const CHOICES_KIND = "faro-choices";

/** The council's live card in the chair's chat; the state itself is on the chair's metadata. */
export const councilCard = z.object({ id: z.string() });
export const COUNCIL_KIND = "faro-council";
/** A message Faro sent in a council round, folded into one line in the chat. */
export const councilStep = z.object({ step: z.enum(["brief", "rebuttal", "synthesis"]), text: z.string() });
export const COUNCIL_STEP_KIND = "faro-council-step";

/** Convenes a council in a workspace and returns the chair, whose chat shows the debate. */
export const startCouncil = defineRpc({
  name: "faro.council",
  input: z.object({
    question: z.string().min(3).max(8000),
    workspaceId: z.string(),
    size: z.number().int().min(2).max(4).default(3),
    parentAgentId: z.string().nullable().optional(),
  }),
  output: z.object({ chairId: z.string(), members: z.array(z.string()) }),
});

/** Marks an agent asked to write `.faro/progress.md`; its successor opens when that turn ends. */
export const RESTART_META = "faro.restart";

/** Send the digest now, even when nothing changed. */
export const sendDigest = defineRpc({
  name: "faro.digest",
  input: z.object({ force: z.boolean().optional() }),
  output: z.object({ sent: z.boolean(), message: z.string() }),
});

/** Restart fresh: the agent writes its progress, then a new agent carries on from it. */
export const restartAgent = defineRpc({
  name: "faro.restart",
  input: z.object({ agentId: z.string() }),
  output: z.object({ message: z.string() }),
});

/** The painting a theme shows behind the glass, as a data URL. */
export const readScenery = defineRpc({
  name: "faro.scenery",
  input: z.object({ key: z.string().regex(/^[a-z0-9-]+$/) }),
  output: z.object({ dataUrl: z.string().nullable() }),
});
