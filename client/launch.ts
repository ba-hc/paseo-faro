/**
 * Starting a thread from anywhere that isn't Home: the sidebar's per-project "+". Home has the
 * full composer (models, Arena, Council); this is the one-line path, routed like Home's Auto.
 */
import type { PluginPaseoApi, ProjectRef } from "@getpaseo/plugin/client";
import { ROUTE_META, type RoutePickOut } from "../shared/contracts";

/** The config and metadata for an agent Faro routed. */
export function routedAgent(pick: RoutePickOut, kind: string) {
  return {
    config: { provider: pick.key, ...(pick.thinking ? { thinkingOptionId: pick.thinking } : {}) },
    metadata: {
      [ROUTE_META.lane]: pick.label,
      [ROUTE_META.kind]: kind,
      [ROUTE_META.why]: pick.reasons.slice(0, 3).join("; ") || "best available",
    } as Record<string, string>,
  };
}

/** Where a project's new thread goes: read from any of its workspaces. */
export type ProjectTarget = {
  /** Routes the create to the project's own host when the window spans several. */
  project: ProjectRef | null;
  /** Empty for a plain folder Paseo tracks without a project record. */
  projectId: string;
  root: string;
  git: boolean;
};

export type QuickWhere = "chat" | "worktree";

/** The first line of a prompt, as a title. */
export const titleOf = (text: string): string => (text.trim().split(/\r?\n/)[0] ?? "").trim().slice(0, 70);

/**
 * A new thread in `target`: in the project's folder, or on a worktree branched off it. With no text
 * it is an empty workspace there, where Paseo's own composer takes over; with text, Faro routes it
 * (as Home's Auto does) and starts the agent on it. Returns the new workspace's id.
 */
export async function quickStart(
  paseo: PluginPaseoApi,
  route: (input: { text: string }) => Promise<{ kind: string; picks: RoutePickOut[]; blocked: string[] }>,
  target: ProjectTarget,
  where: QuickWhere,
  text: string,
): Promise<string> {
  const prompt = text.trim();
  const projectId = target.projectId || undefined;
  const title = prompt ? titleOf(prompt) : undefined;
  const source =
    where === "worktree" && target.git
      ? ({ kind: "worktree", cwd: target.root, projectId, action: "branch-off" } as const)
      : ({ kind: "directory", path: target.root, projectId } as const);
  let launch: ReturnType<typeof routedAgent> | null = null;
  if (prompt) {
    const routed = await route({ text: prompt.slice(0, 8000) });
    const pick = routed.picks[0];
    if (!pick) throw new Error(routed.blocked[0] ?? "No provider available.");
    launch = routedAgent(pick, routed.kind);
  }
  type Create = (options: Record<string, unknown>) => ReturnType<PluginPaseoApi["workspaces"]["create"]>;
  const create: Create = (options) =>
    target.project && typeof paseo.projects?.ref === "function"
      ? paseo.projects.ref(target.project).createWorkspace(options as never)
      : paseo.workspaces.create(options as never);
  if (source.kind === "worktree") {
    const ws = await create({ source, ...(title ? { title } : {}) });
    if (launch) await ws.agents.create({ ...launch, prompt } as never);
    return ws.id;
  }
  const ws = await create({ source, ...(title ? { title } : {}), ...(launch ? { agent: { ...launch, cwd: target.root, prompt } } : {}) });
  return ws.id;
}
