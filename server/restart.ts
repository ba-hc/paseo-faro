/**
 * Restart fresh: a long chat writes what it learned to its own `.faro/progress-<id>.md`, then a
 * new agent with an empty context carries on from it, on the same provider, model, mode and effort.
 * Each chain of restarts keeps one file, so two chats in the same repo never share one.
 */
import type { PaseoApi } from "./paseo";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { DELEGATION_KIND, LABEL_ROLE, RESTART_FILE_META, RESTART_META, ROUTE_META } from "../shared/contracts";
import { DELEGATED_BY } from "./fleet";
import { dirtyPaths, gitHead } from "./git";

/** The file older Faro versions used; still the default name when an agent id is unknown. */
export const PROGRESS_FILE = ".faro/progress.md";
const NL = String.fromCharCode(10);
const FILE_RE = /^\.faro\/progress(?:-[A-Za-z0-9_-]{1,40})?\.md$/;

/** The progress file of an agent's restart chain: inherited from its predecessor, else its own. */
export function progressFile(agentId: string, metadata?: Record<string, unknown> | null): string {
  const inherited = metadata?.[RESTART_FILE_META];
  if (typeof inherited === "string" && FILE_RE.test(inherited)) return inherited;
  const id = agentId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8);
  return id ? `.faro/progress-${id}.md` : PROGRESS_FILE;
}

/** What the old agent is asked to write. It must not keep working. */
export function progressPrompt(file = PROGRESS_FILE): string {
  return [
    `This chat restarts in a new agent without your context. First write or update \`${file}\` so it can continue without asking.`,
    "Sections: Goal (with done criteria), Done (each item with evidence), Left (in order, each with its check), Decisions (and why), Check (command and last result), Traps (what failed, what not to touch).",
    "Paths, names and commands, no narration. Don't continue the work, edit other files or commit. Reply with the file path and the next item left.",
  ].join(NL);
}

/** The repo when the restart was asked for, and what changed during the progress turn. */
export type RestartBase = { head: string | null; dirty: string[]; touched: string[] };

/** What the new agent starts with. */
export function successorPrompt(cwd: string, previous: string, inline: string | null, file = PROGRESS_FILE, base: RestartBase | null = null): string {
  const repo: string[] = [];
  if (base?.head) repo.push(`Base commit when the restart began: ${base.head}.`);
  if (base?.dirty.length) repo.push(`Uncommitted then: ${base.dirty.slice(0, 30).join(", ")}${base.dirty.length > 30 ? ", …" : ""}.`);
  if (base?.touched.length) {
    repo.push(
      `Changed while it wrote its progress (it was told not to; check these first): ${base.touched.slice(0, 30).join(", ")}${base.touched.length > 30 ? ", …" : ""}.`,
    );
  }
  return [
    `You continue the work of "${previous}" in ${cwd}, with a clean context on purpose.`,
    inline ? "1. It left no progress file. Its last message is below." : `1. Read \`${file}\`.`,
    "2. Compare it with git status and git diff. If they disagree, the repo wins.",
    "3. Continue with the first item under Left. Run the check before editing.",
    `4. Update \`${file}\` as items get done.`,
    ...(repo.length ? ["", "## Repo", ...repo] : []),
    ...(inline ? ["", "## Previous agent's last message", inline.slice(0, 8000)] : []),
  ].join(NL);
}

type Marker = { at: string; file?: string; head?: string | null; dirty?: string[] };

function markerOf(metadata: Record<string, unknown> | undefined): Marker | null {
  const raw = metadata?.[RESTART_META];
  if (!raw || typeof raw !== "object") return null;
  const m = raw as { at?: unknown; file?: unknown; head?: unknown; dirty?: unknown };
  if (typeof m.at !== "string") return null;
  return {
    at: m.at,
    ...(typeof m.file === "string" && FILE_RE.test(m.file) ? { file: m.file } : {}),
    ...(typeof m.head === "string" ? { head: m.head } : {}),
    ...(Array.isArray(m.dirty) ? { dirty: m.dirty.filter((p): p is string => typeof p === "string") } : {}),
  };
}

async function writtenSince(cwd: string, file: string, since: number): Promise<boolean> {
  if (!isAbsolute(cwd)) return false;
  try {
    const info = await stat(join(cwd, file));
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

const SUFFIX = /\s*·\s*(?:continued|continuación)(?: (\d+))?$/;
const TITLE_MAX = 70;

/** "Fix login" → "Fix login · continued" → "… · continued 2". The base is cut, never the suffix. */
export function continuedTitle(previous: string): string {
  const match = SUFFIX.exec(previous);
  const base = previous.replace(SUFFIX, "").trim() || "Agent";
  const n = match ? (match[1] ? Number(match[1]) + 1 : 2) : null;
  const suffix = ` · continued${n ? ` ${n}` : ""}`;
  const room = TITLE_MAX - suffix.length;
  const cut = base.length > room ? `${base.slice(0, room - 1).trimEnd()}…` : base;
  return `${cut}${suffix}`;
}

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
  /** Agents asked for their progress file, by id → marker. Also on metadata, for daemon restarts. */
  private pending = new Map<string, Marker>();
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
    const file = progressFile(agentId, (snap as { metadata?: Record<string, unknown> }).metadata);
    const cwd = (snap as { cwd?: string }).cwd ?? "";
    const [head, dirty] = await Promise.all([gitHead(cwd), dirtyPaths(cwd)]);
    const marker: Marker = { at: new Date().toISOString(), file, head, dirty: dirty.slice(0, 200) };
    this.pending.set(agentId, marker);
    try {
      await handle.setMetadata({ [RESTART_META]: marker });
      await handle.send(progressPrompt(file));
    } catch (error) {
      this.pending.delete(agentId);
      // Left behind, the marker would turn the next ordinary turn into a restart nobody asked for.
      await handle.setMetadata({ [RESTART_META]: null }).catch(() => undefined);
      throw error;
    }
    return { message: `Writing ${file}, then a new agent opens.` };
  }

  /** Called on every turn end. Returns the successor's id when it opened one. */
  async onTurn(paseo: PaseoApi, agent: HookAgent, completed: boolean): Promise<string | null> {
    const marker = this.pending.get(agent.id) ?? markerOf(agent.metadata);
    const since = marker ? Date.parse(marker.at) : NaN;
    if (!marker || Number.isNaN(since)) return null;
    this.pending.delete(agent.id);
    const handle = paseo.agents.ref(agent.id);
    try {
      await handle.setMetadata({ [RESTART_META]: null });
    } catch {
      // The marker only guards a daemon restart; leaving it is harmless.
    }
    if (!completed) return null;
    const file = marker.file ?? PROGRESS_FILE;
    try {
      return await this.open(paseo, agent, since, file, marker);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      await this.notify({
        title: `Couldn't continue "${agent.title ?? agent.id.slice(0, 8)}"`,
        body: `${why}. Progress is in ${file}.`,
        key: `restart:${agent.id}`,
        agentId: agent.id,
      }).catch(() => undefined);
      throw error;
    }
  }

  private async open(paseo: PaseoApi, agent: HookAgent, since: number, file: string, marker: Marker): Promise<string | null> {
    const handle = paseo.agents.ref(agent.id);
    await handle.refresh().catch(() => undefined);
    const snap = handle.current();
    const written = await writtenSince(agent.cwd, file, since);
    const inline = written ? null : await lastAnswer(paseo, agent.id);
    const previous = agent.title ?? agent.id.slice(0, 8);
    // Files that became dirty during the progress turn, other than the progress file itself.
    const before = new Set(marker.dirty ?? []);
    const now = marker.head !== undefined || marker.dirty ? await dirtyPaths(agent.cwd) : [];
    const touched = now.filter((p) => !before.has(p) && p !== file && !p.startsWith(".faro/"));
    const base: RestartBase = { head: marker.head ?? null, dirty: marker.dirty ?? [], touched };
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
    const options = {
      config,
      title: continuedTitle(previous),
      prompt: successorPrompt(agent.cwd, previous, inline, file, base),
      ...(agent.parentAgentId ? { parent: agent.parentAgentId } : {}),
      ...(role ? { labels: { [LABEL_ROLE]: role } } : {}),
      // The successor keeps the chain's file, so its own restart updates the same one.
      metadata: { ...carried, "faro.restart.from": agent.id, [RESTART_FILE_META]: file },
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
        data: { childId: child.id, title: "Fresh continuation", provider: agent.provider, role: null, route: written ? `From ${file}` : "From its last message" },
      });
    } catch (error) {
      console.error("Faro: restart card:", error);
    }
    try {
      await this.notify({
        title: `"${previous}" continues in a new agent`,
        body: written ? `From ${file}, clean context.` : `No ${file}; it starts from the last message.`,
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
