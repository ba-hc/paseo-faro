/** Home's fixed lists: the launch modes and the starter prompts. */

export type Mode = "chat" | "project" | "new" | "swarm" | "council";

export const MODES: ReadonlyArray<{ key: Mode; label: string; icon: string; hint: string }> = [
  { key: "chat", label: "Chat", icon: "MessageCircle", hint: "No project" },
  { key: "project", label: "Project", icon: "Folder", hint: "An existing project" },
  { key: "new", label: "New", icon: "FolderPlus", hint: "New folder with git" },
  { key: "swarm", label: "Arena", icon: "Swords", hint: "Several models, one worktree each" },
  { key: "council", label: "Council", icon: "Scale", hint: "Several models debate a decision" },
];

/** Home's headline and subtitle per mode: a council decides and a chat asks, they don't build. */
export const HEADLINES: Readonly<Record<Mode, { title: string; subtitle: string }>> = {
  chat: { title: "What's on your mind?", subtitle: "Ask, think out loud, no project needed." },
  project: { title: "What are we building?", subtitle: "One agent, in a project you already have." },
  new: { title: "What should we start?", subtitle: "A fresh folder with git, and an agent to set it up." },
  swarm: { title: "Who does it best?", subtitle: "Several models take the same task, each in its own worktree." },
  council: { title: "What should we decide?", subtitle: "Several models weigh it, rebut each other, and a chair sums up." },
};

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
