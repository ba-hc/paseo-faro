/** Home's fixed lists: the launch modes and the starter prompts. */

/** "new" is a launch mode with no tab: it starts from the where-picker's "New project…". */
/** "swarm" is the arena (its key predates the name); "hive" is the swarm of cheap models. */
export type Mode = "chat" | "solo" | "project" | "new" | "swarm" | "hive" | "council";

/** Modes that start one lead in a project: Single agent works alone, Orchestrator leads a crew (1.23). */
export const inProjectMode = (mode: Mode): boolean => mode === "project" || mode === "solo";

/** The tabs in Home's mode capsule. A new project lives in the where-picker, under Project. */
export const MODES: ReadonlyArray<{ key: Mode; label: string; icon: string; hint: string }> = [
  { key: "chat", label: "Chat", icon: "MessageCircle", hint: "No project" },
  { key: "solo", label: "Single agent", icon: "User", hint: "One agent in a project, no subagents: fastest on small tasks" },
  { key: "project", label: "Orchestrator", icon: "Workflow", hint: "A lead plans; cheap models build, tests gate, another lab reviews" },
  { key: "hive", label: "Swarm", icon: "Hexagon", hint: "Cheap models split the task and build it at once" },
  { key: "swarm", label: "Arena", icon: "Scale", hint: "Several models, one worktree each" },
  { key: "council", label: "Council", icon: "Users", hint: "Several models debate a decision" },
];

/** The tab that shows a mode: a new project is still Project's. */
export const tabOf = (mode: Mode): Mode => (mode === "new" ? "project" : mode);

/** Home's headline and subtitle per mode: a council decides and a chat asks, they don't build. */
export const HEADLINES: Readonly<Record<Mode, { title: string; subtitle: string }>> = {
  chat: { title: "What's on your mind?", subtitle: "Ask, think out loud, no project needed." },
  solo: { title: "What are we working on?", subtitle: "One agent alone, no subagents: the shortest path for small tasks." },
  project: { title: "What are we orchestrating?", subtitle: "A lead plans, cheap models build, tests gate every change and another lab reviews it." },
  new: { title: "What are we building?", subtitle: "A fresh folder with git, and an agent to set it up." },
  swarm: { title: "Who does it best?", subtitle: "Several models take the same task, each in its own worktree." },
  hive: { title: "What should the swarm build?", subtitle: "A planner splits it, cheap models build the parts at once, Faro checks and merges them." },
  council: { title: "What should we decide?", subtitle: "Several models weigh it, rebut each other, and a chair sums up." },
};

/** What the composer asks for in each mode; Project's names the project. */
export const PLACEHOLDERS: Readonly<Record<Mode, string>> = {
  chat: "Ask anything. No repo, no tools.",
  solo: "Describe a task in {project}",
  project: "Describe a task in {project}",
  new: "Describe the app. Faro sets up the repo and starts.",
  swarm: "One task. Every contender gets its own worktree.",
  hive: "A bigger task in {project}. The swarm splits it into parts.",
  council: "A question with real trade-offs.",
};

/**
 * Home's own glass, the prototype's neutral sheet: no accent in it, so the capsule, the why line,
 * the recent rows and the theme bar read as one material over any painting.
 */
export const HOME_GLASS = {
  light: { fill: "rgba(255, 255, 255, 0.52)", edge: "rgba(255, 255, 255, 0.7)", line: "rgba(0, 0, 0, 0.085)", hover: "rgba(27, 27, 29, 0.06)", ink: "#1B1B1D", ink2: "#6B6B72", ink3: "#7C7C83" },
  dark: { fill: "rgba(26, 26, 32, 0.5)", edge: "rgba(255, 255, 255, 0.1)", line: "rgba(255, 255, 255, 0.09)", hover: "rgba(244, 244, 246, 0.08)", ink: "#F4F4F6", ink2: "#9C9CA4", ink3: "#787881" },
} as const;
export type HomeGlass = (typeof HOME_GLASS)["light"] | (typeof HOME_GLASS)["dark"];

/** What Auto picks a model for, as the why line says it: "Auto picks Opus for planning". */
export const KIND_PHRASE: Readonly<Record<"plan" | "build" | "debug" | "review" | "ui" | "explore" | "quick", string>> = {
  plan: "planning",
  build: "building",
  debug: "fixing",
  review: "review",
  ui: "UI work",
  explore: "exploring",
  quick: "a quick task",
};

/** The headline's ink and the glow that lifts it off the painting. */
export const heroInk = (light: boolean): { color: string; shadow: string } =>
  light ? { color: "#1B1B1D", shadow: "rgba(255, 255, 255, 0.35)" } : { color: "#FFFFFF", shadow: "rgba(0, 0, 0, 0.35)" };

export const COUNCIL_STARTERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  {
    label: "Architecture",
    icon: "Boxes",
    text: "Which architecture for <system>?\n\nContext: <team, scale, deadline>. Options: <A>, <B>.",
  },
  {
    label: "Build or buy",
    icon: "Scale",
    text: "Build <piece> or use <service or library>?\n\nConstraints: <cost, GDPR, upkeep>.",
  },
  {
    label: "Refactor or rewrite",
    icon: "GitCompare",
    text: "<module> is hard to change. Refactor in steps or rewrite?\n\nWhat hurts: <symptoms>.",
  },
];

export const STARTERS: ReadonlyArray<{ label: string; icon: string; text: string }> = [
  {
    label: "Fix a bug",
    icon: "Bug",
    text: "Bug: <symptom>.\n\nReproduce it, find the root cause, fix it with the smallest change and add a test that fails without the fix.",
  },
  {
    label: "Feature",
    icon: "ListChecks",
    text: "I want <feature>.\n\nWrite a short plan (files, steps, risks) and wait for my OK. Then build and verify it.",
  },
  {
    label: "Review repo",
    icon: "ScanSearch",
    text: "Review this repo: architecture, debt, likely bugs, security. Top 10 findings with file:line.",
  },
  {
    label: "Write tests",
    icon: "FlaskConical",
    text: "Cover the untested paths in <module> with useful tests and leave the suite green.",
  },
  {
    label: "Polish UI",
    icon: "Sparkles",
    text: "Improve <screen>: hierarchy, spacing, type, empty and loading states. Keep the design system.",
  },
];

export const PLAN_FIRST = "\n\nWork in phases: plan briefly, build, then verify and summarize what changed.";
