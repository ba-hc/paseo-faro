/**
 * Restart fresh: a long chat writes what it learned to `.faro/progress.md`, then a new agent with
 * an empty context carries on from it, on the same provider, model, mode and effort.
 */
import type { PaseoApi } from "@getpaseo/client";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { DELEGATION_KIND, LABEL_ROLE, RESTART_META, ROUTE_META } from "../shared/contracts";
import { DELEGATED_BY } from "./fleet";

export const PROGRESS_FILE = ".faro/progress.md";
const NL = String.fromCharCode(10);

/** What the old agent is asked to write. It must not keep working. */
export function progressPrompt(): string {
  return [
    `This chat restarts in a new agent without your context. First write or update \`${PROGRESS_FILE}\` so it can continue without asking.`,
    "Sections: Goal (with done criteria), Done (each item with evidence), Left (in order, each with its check), Decisions (and why), Check (command and last result), Traps (what failed, what not to touch).",
    "Paths, names and commands, no narration. Don't continue the work or commit. Reply with the file path and the next item left.",
  ].join(NL);
}

/** What the new agent starts with. */
export function successorPrompt(cwd: string, previous: string, inline: string | null): string {
  return [
    `You continue the work of "${previous}" in ${cwd}, with a clean context on purpose.`,
    inline ? "1. It left no progress file. Its last message is below." : `1. Read \`${PROGRESS_FILE}\`.`,
    "2. Compare it with git status and git diff. If they disagree, the repo wins.",
    "3. Continue with the first item under Left. Run the check before editing.",
    `4. Update \`${PROGRESS_FILE}\` as items get done.`,
    ...(inline ? ["", "## Previous agent's last message", inline.slice(0, 8000)] : []),
  ].join(NL);
}

type Marker = { at: string };

function markerOf(metadata: Record<string, unknown> | undefined): Marker | null {
  const raw = metadata?.[RESTART_META];
  if (!raw || typeof raw !== "object") return null;
  const at = (raw as { at?: unknown }).at;
  return typeof at === "string" ? { at } : null;
}

async function writtenSince(cwd: string, since: number): Promise<boolean> {
  if (!isAbsolute(cwd)) return false;
  try {
    const info = await stat(join(cwd, PROGRESS_FILE));
    // A minute of slack for clock and filesystem rounding.
    return info.isFile() && info.mtimeMs >= since - 60_000;
  } catch {
    return false;
  }
}

async function lastAnswer(paseo: PaseoApi, agentId: string): Promise<string | null> {
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 200 });
    const items = page.entries.map((e) => e.item as { type: string; text?: string });
    return [...items].reverse().find((i) => i.type === "assistant_message")?.text ?? null;
  } catch {
    return null;
  }
}

/** Copied to the successor so routing, roles and delegation stay as they were. */
const CARRIED = [ROUTE_META.lane, ROUTE_META.kind, ROUTE_META.why, DELEGATED_BY, "faro.role"];

type HookAgent = {
  id: string;
  workspaceId: string | null;
  parentAgentId: string | null;
  provider: string;
  cwd: string;
  title: string | null;
  metadata: Record<string, unknown>;
};

type Notify = (n: { title: string; body: string; key: string; agentId: string }) => Promise<void>;

export class Restarts {
  /** Agents asked for their progress file, by id → when. Also on metadata, for daemon restarts. */
  private pending = new Map<string, number>();
  private notify: Notify;

  constructor(notify: Notify) {
    this.notify = notify;
  }

  /** Asks the agent to write its progress file; the successor opens when that turn ends. */
  async request(paseo: PaseoApi, agentId: string): Promise<{ message: string }> {
    const handle = paseo.agents.ref(agentId);
    await handle.refresh();
    const snap = handle.current();
    if (!snap) throw new Error("Agent not found.");
    if (snap.status === "running") throw new Error("It's working. Wait for the turn to end or stop it.");
    if (this.pending.has(agentId)) return { message: "Already writing its progress." };
    const at = Date.now();
    this.pending.set(agentId, at);
    try {
      await handle.setMetadata({ [RESTART_META]: { at: new Date(at).toISOString() } });
      await handle.send(progressPrompt());
    } catch (error) {
      this.pending.delete(agentId);
      throw error;
    }
    return { message: `Writing ${PROGRESS_FILE}, then a new agent opens.` };
  }

  /** Called on every turn end. Returns the successor's id when it opened one. */
  async onTurn(paseo: PaseoApi, agent: HookAgent, completed: boolean): Promise<string | null> {
    const marker = markerOf(agent.metadata);
    const since = this.pending.get(agent.id) ?? (marker ? Date.parse(marker.at) : NaN);
    if (Number.isNaN(since)) return null;
    this.pending.delete(agent.id);
    const handle = paseo.agents.ref(agent.id);
    try {
      await handle.setMetadata({ [RESTART_META]: null });
    } catch {
      // The marker only guards a daemon restart; leaving it is harmless.
    }
    if (!completed) return null;
    try {
      return await this.open(paseo, agent, since);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      await this.notify({
        title: `Couldn't continue "${agent.title ?? agent.id.slice(0, 8)}"`,
        body: `${why}. Progress is in ${PROGRESS_FILE}.`,
        key: `restart:${agent.id}`,
        agentId: agent.id,
      }).catch(() => undefined);
      throw error;
    }
  }

  private async open(paseo: PaseoApi, agent: HookAgent, since: number): Promise<string | null> {
    const handle = paseo.agents.ref(agent.id);
    await handle.refresh().catch(() => undefined);
    const snap = handle.current();
    const written = await writtenSince(agent.cwd, since);
    const inline = written ? null : await lastAnswer(paseo, agent.id);
    const previous = agent.title ?? agent.id.slice(0, 8);
    // Creating an agent wants "provider/model"; the hook may carry the bare provider.
    const provider = agent.provider.includes("/") || !snap?.model ? agent.provider : `${agent.provider}/${snap.model}`;
    const config = {
      provider,
      ...(snap?.thinkingOptionId ? { thinkingOptionId: snap.thinkingOptionId } : {}),
      ...(snap?.currentModeId ? { modeId: snap.currentModeId } : {}),
    };
    const carried: Record<string, string> = {};
    for (const key of CARRIED) {
      const value = agent.metadata[key];
      if (typeof value === "string") carried[key] = value;
    }
    const role = snap?.labels?.[LABEL_ROLE];
    const base = previous.replace(/\s*·\s*(?:continued|continuación)(?: \d+)?$/, "");
    const round = /· (?:continued|continuación) (\d+)$/.exec(previous)?.[1];
    const title = `${base} · continued${round ? ` ${Number(round) + 1}` : previous !== base ? " 2" : ""}`.slice(0, 70);
    const options = {
      config,
      title,
      prompt: successorPrompt(agent.cwd, previous, inline),
      ...(agent.parentAgentId ? { parent: agent.parentAgentId } : {}),
      ...(role ? { labels: { [LABEL_ROLE]: role } } : {}),
      metadata: { ...carried, "faro.restart.from": agent.id },
    };
    const child = agent.workspaceId
      ? await paseo.workspaces.ref(agent.workspaceId).agents.create(options)
      : await paseo.agents.create({ ...options, cwd: agent.cwd });
    try {
      await handle.timeline.append({
        type: "plugin",
        id: `restart-${child.id}`,
        kind: DELEGATION_KIND,
        version: 1,
        data: { childId: child.id, title: "Fresh continuation", provider: agent.provider, role: null, route: written ? `From ${PROGRESS_FILE}` : "From its last message" },
      });
    } catch (error) {
      console.error("Faro: restart card:", error);
    }
    try {
      await this.notify({
        title: `"${previous}" continues in a new agent`,
        body: written ? `From ${PROGRESS_FILE}, clean context.` : `No ${PROGRESS_FILE}; it starts from the last message.`,
        key: `restart:${agent.id}`,
        agentId: child.id,
      });
    } catch (error) {
      console.error("Faro: restart notice:", error);
    }
    return child.id;
  }

  forget(agentId: string): void {
    this.pending.delete(agentId);
  }
}
