/**
 * Starting a thread, shared by New thread and Home's main agent: the routed agent config, the chats
 * folder (asked once per host), and the one create call that carries the workspace, the agent and the
 * prompt, so the thread opens as soon as its workspace exists.
 */
import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { CREW_META, MAIN_META, ROUTE_META, type RoutePickOut } from "../shared/contracts";
import type { ModelChoice } from "./data";

export type Route = { kind: string; pick: RoutePickOut };
export type AgentStart = { config: { provider: string; thinkingOptionId?: string }; metadata: Record<string, string> };

export { MAIN_META };

export function routedConfig(route: Route): AgentStart {
  return {
    config: { provider: route.pick.key, ...(route.pick.thinking ? { thinkingOptionId: route.pick.thinking } : {}) },
    metadata: {
      [ROUTE_META.lane]: route.pick.label,
      [ROUTE_META.kind]: route.kind,
      [ROUTE_META.why]: route.pick.reasons.slice(0, 3).join("; ") || "best available",
    },
  };
}

/** The agent for a prompt: Auto's route (worked out by `route`) or the model picked by hand. */
export async function agentStart(model: ModelChoice, crew: "solo" | "orchestrator", route: () => Promise<Route>): Promise<AgentStart> {
  if (model.kind === "auto") {
    const r = routedConfig(await route());
    return { config: r.config, metadata: { ...r.metadata, [CREW_META]: crew } };
  }
  return { config: { provider: model.key, ...(model.thinking ? { thinkingOptionId: model.thinking } : {}) }, metadata: { [CREW_META]: crew } };
}

const chatFolders = new Map<string, string>();

/** The chats folder per host, asked once: a chat then starts without that round trip. */
export async function chatFolder(hostId: string, prepare: (input: { kind: "chat" }) => Promise<{ path: string }>): Promise<string> {
  const known = chatFolders.get(hostId);
  if (known) return known;
  const folder = await prepare({ kind: "chat" });
  chatFolders.set(hostId, folder.path);
  return folder.path;
}

export const titleOf = (text: string) => (text.trim().split(/\r?\n/)[0] ?? "").trim().slice(0, 70);

/** Where a prompt ended up when the start failed. */
export type PromptHome = "box" | "composer" | "history";

/**
 * Keeps what was typed when the start fails. Before the thread opened the New thread box is still on screen:
 * the prompt goes back in it. After, you are in the new workspace and the box is gone: it goes into that
 * workspace's composer when Paseo lets us (`composer` says whether it did), else it is only in the prompt history.
 */
export function keepPrompt(opened: boolean, prompt: string, put: { box: (text: string) => void; composer: (text: string) => boolean }): PromptHome {
  if (!opened) {
    put.box(prompt);
    return "box";
  }
  return put.composer(prompt) ? "composer" : "history";
}

/**
 * One thread in a folder (or a fresh worktree of a git project). Calls `opened` with the workspace id
 * as soon as it exists; resolves with it too.
 */
export async function startThread(
  paseo: PluginPaseoApi,
  opts: { path: string; projectId: string | null; worktree: boolean; title: string; agent: AgentStart; prompt: string; opened: (workspaceId: string) => void },
): Promise<string> {
  const { path, projectId, title, agent, prompt, opened } = opts;
  if (projectId && opts.worktree) {
    // A worktree's folder exists only once it is made: open it, then start the agent in it.
    const ws = await paseo.workspaces.create({ source: { kind: "worktree", cwd: path, projectId, action: "branch-off" } as never, title });
    opened(ws.id);
    await ws.agents.create({ ...agent, prompt } as never);
    return ws.id;
  }
  const ws = await paseo.workspaces.create({
    source: { kind: "directory", path, ...(projectId ? { projectId } : {}) } as never,
    title,
    agent: { ...agent, cwd: path, prompt } as never,
    onEvent: (snap: { workspaceId?: string | null }) => {
      if (snap.workspaceId) opened(snap.workspaceId);
    },
  } as never);
  opened(ws.id);
  return ws.id;
}
