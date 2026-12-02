/**
 * Collision radar (1.13), wired to the daemon in one place so index.server.ts only needs a
 * registration block and one line in its turn hook: the two calls Mission and the Overview panel make
 * (read, and "Tell both"), the looks it takes (after a turn, when a screen asks, every five minutes
 * while a thread works), and the note to the two agents. The measuring is in `server/radar.ts`;
 * nothing here pushes, merges or starts a model on its own: a note goes only on your tap, or when
 * the `radarTell` setting is "tell" (off by default).
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { DELEGATED_BY, LABEL_ROLE, type FaroValues } from "../shared/contracts";
import { radarRead, radarTell } from "../shared/radar-contracts";
import { FARO } from "../shared/mission";
import { redactSecrets } from "../shared/redact";
import { normPath } from "../shared/path";
import { tellText } from "../shared/radar";
import { eventLog } from "./crew";
import { queueAct } from "./queue";
import { Radar, viewOf, type Collision, type RadarState, type WorkspaceIn } from "./radar";

export type RadarDeps = {
  /** Faro's settings, or null when they can't be read (the defaults then apply: the radar is on, notes are off). */
  values: () => Promise<FaroValues | null>;
  /** The Paseo API from the latest hook or RPC, for timers that have no context of their own. */
  paseo: () => PaseoApi | null;
};

type HookAgent = { id: string; workspaceId?: string | null; background: boolean; cwd?: string | null };

export type RadarWire = {
  /** From `agent.turn.after` (any outcome): that workspace is read again about 20 s later, once the files settle. */
  afterTurn(paseo: PaseoApi, agent: HookAgent, values: FaroValues | null): void;
  radar: Radar;
  dispose(): void;
};

/** What was told, kept on the lead agent so a restart does not tell the same thing twice: pair id to ISO time. */
export const TOLD_META = "faro.radar.told";
const TOLD_KEEP = 12;
const TOLD_FOR_MS = 12 * 3600_000;

const DEBOUNCE_MS = 20_000;
const STALE_MS = 60_000;
const TICK_MS = 5 * 60_000;
const FIRST_WAIT_MS = 2_500;

type WsRow = { id: string; workspaceDirectory?: string; directory?: string; title?: string | null; name?: string; archivingAt?: string | null; archivedAt?: string | null; activityAt?: string | null; createdAt?: string | null };
type AgentRow = {
  id: string;
  title?: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  status?: string;
  parentAgentId?: string | null;
  background?: boolean;
  labels?: Record<string, string> | null;
  metadata?: Record<string, unknown> | null;
  lastActivityAt?: string | null;
  updatedAt?: string | null;
};

async function listWorkspaces(paseo: PaseoApi): Promise<WsRow[]> {
  const out: WsRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const ws of page.entries as unknown as WsRow[]) if (!ws.archivingAt && !ws.archivedAt) out.push(ws);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}

async function listAgents(paseo: PaseoApi): Promise<AgentRow[]> {
  const out: AgentRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries) out.push((entry as { agent: unknown }).agent as AgentRow);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}

const busy = (status: string | undefined) => status === "running" || status === "initializing";
const stamp = (iso: string | null | undefined) => {
  const at = Date.parse(iso ?? "");
  return Number.isFinite(at) ? at : 0;
};

/** The thread you work with in a folder: not a helper, not a subagent, not a role (reviewer, judge...). */
const isLead = (a: AgentRow) => !a.background && !a.parentAgentId && !a.labels?.[LABEL_ROLE] && typeof a.metadata?.[DELEGATED_BY] !== "string";

function toldOf(meta: Record<string, unknown> | null | undefined): Record<string, string> {
  const raw = meta?.[TOLD_META];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [id, at] of Object.entries(raw as Record<string, unknown>)) if (typeof at === "string") out[id] = at;
  return out;
}

/** Every open workspace with its lead thread and whether a thread is mid-turn in it. */
export async function readInput(paseo: PaseoApi): Promise<WorkspaceIn[]> {
  const [workspaces, agents] = await Promise.all([listWorkspaces(paseo), listAgents(paseo)]);
  const rows = workspaces.flatMap((ws) => {
    const dir = ws.workspaceDirectory ?? ws.directory ?? "";
    return dir && /^(?:[A-Za-z]:[\\/]|\/)/.test(dir) ? [{ ws, dir }] : [];
  });
  const byDir = new Map(rows.map((r) => [normPath(r.dir), r.ws.id]));
  const known = new Set(rows.map((r) => r.ws.id));
  const mine = new Map<string, AgentRow[]>();
  for (const a of agents) {
    if (a.background) continue;
    const id = a.workspaceId && known.has(a.workspaceId) ? a.workspaceId : a.cwd ? byDir.get(normPath(a.cwd)) : undefined;
    if (id) mine.set(id, [...(mine.get(id) ?? []), a]);
  }
  return rows.map(({ ws, dir }) => {
    const here = mine.get(ws.id) ?? [];
    const lead = here
      .filter(isLead)
      .sort((p, q) => stamp(q.lastActivityAt ?? q.updatedAt) - stamp(p.lastActivityAt ?? p.updatedAt))[0];
    const latest = Math.max(stamp(ws.activityAt ?? ws.createdAt), ...here.map((a) => stamp(a.lastActivityAt ?? a.updatedAt)));
    return {
      id: ws.id,
      dir,
      title: String(ws.title ?? ws.name ?? ""),
      activityAt: latest,
      running: here.some((a) => busy(a.status)),
      lead: lead ? { id: lead.id, title: lead.title?.trim() || "", told: toldOf(lead.metadata) } : null,
    };
  });
}

export function registerRadar(server: PluginServerContext, deps: RadarDeps): RadarWire {
  const radar = new Radar();
  let lastPaseo: PaseoApi | null = null;
  let scanning: Promise<void> | null = null;
  let queued: { ids: Set<string>; dirs: Set<string> } | null = null;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const enabled = async () => (await deps.values())?.radar !== false;

  // ── A note to an agent: now when it is idle, behind its turn when it is not ──
  const deliver = async (paseo: PaseoApi, agentId: string, text: string): Promise<"sent" | "queued"> => {
    // The same note already waiting (two taps in a row) is not queued twice.
    const waiting = await queueAct(paseo, { agentId, action: "read" });
    if (waiting.items.includes(text)) return "queued";
    const after = await queueAct(paseo, { agentId, action: "add", text });
    return after.items.includes(text) ? "queued" : "sent";
  };

  const remember = async (paseo: PaseoApi, agentId: string, id: string): Promise<void> => {
    const ref = paseo.agents.ref(agentId);
    await ref.refresh();
    const told = { ...toldOf(ref.current()?.metadata as Record<string, unknown> | null | undefined), [id]: new Date().toISOString() };
    const newest = Object.entries(told).sort((a, b) => b[1].localeCompare(a[1])).slice(0, TOLD_KEEP);
    await ref.setMetadata({ [TOLD_META]: Object.fromEntries(newest) });
  };

  /** Tells each side's lead agent about the other (a branch is told about main, never the reverse). */
  const tellOne = async (paseo: PaseoApi, c: Collision): Promise<{ told: number; queued: number; notes: string[] }> => {
    let told = 0;
    let queued = 0;
    const notes: string[] = [];
    for (const me of ["a", "b"] as const) {
      const mine = c[me];
      const otherKey = me === "a" ? "b" : "a";
      const other = c[otherKey];
      if (mine.main) continue;
      if (!mine.agentId) {
        notes.push(`“${mine.title}” has no thread to tell.`);
        continue;
      }
      try {
        const diff = await radar.diffOf(c, otherKey);
        const mergeFirst = other.main ? "main" : c.order.first === otherKey ? "other" : "mine";
        const text = redactSecrets(tellText({ other: { title: other.title, branch: other.branch, main: other.main }, files: c.conflicts, diff, mergeFirst }));
        const how = await deliver(paseo, mine.agentId, text);
        if (how === "queued") queued++;
        told++;
        await remember(paseo, mine.agentId, c.id).catch(() => undefined);
        const files = c.conflicts.slice(0, 3).map((f) => f.path).join(", ");
        eventLog.add({ kind: "coordinate", from: FARO, to: mine.agentId, text: other.main ? `Told it that main moved and will conflict in ${files}.` : `Told it that its branch will conflict with “${other.title}” in ${files}.`, tn: mine.title });
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        notes.push(/queue holds/i.test(why) ? `“${mine.title}” has a full queue.` : `Couldn't tell “${mine.title}”: ${why}`);
      }
    }
    if (told) radar.markTold(c.id, c.conflicts.map((f) => f.path));
    return { told, queued, notes };
  };

  // ── A look: list the workspaces, read each one's state, compare the pairs ──
  const seedTold = (state: RadarState, input: readonly WorkspaceIn[]) => {
    // A restart forgets what the daemon told; the lead agents remember (for 12 hours).
    const byId = new Map(input.map((w) => [w.id, w]));
    const now = Date.now();
    for (const c of state.collisions) {
      if (radar.isTold(c)) continue;
      const leads = [c.a, c.b].filter((s) => !s.main && s.workspaceId).map((s) => byId.get(s.workspaceId!)?.lead);
      if (!leads.length || leads.some((l) => !l || !l.told?.[c.id] || now - stamp(l.told[c.id]) > TOLD_FOR_MS)) continue;
      radar.markTold(c.id, c.conflicts.map((f) => f.path));
    }
  };

  const autoTell = async (paseo: PaseoApi, state: RadarState) => {
    // Only with the setting on, and only for a collision that appeared in this look: never twice for one.
    if ((await deps.values())?.radarTell !== "tell") return;
    for (const id of state.appeared) {
      const c = state.collisions.find((x) => x.id === id);
      if (c && !radar.isTold(c)) await tellOne(paseo, c).catch((error) => console.error("Faro: radar:", error));
    }
  };

  const scan = (paseo: PaseoApi, want: { ids?: readonly string[]; dirs?: readonly string[] } = {}): Promise<void> => {
    lastPaseo = paseo;
    const ids = new Set(want.ids ?? []);
    const dirs = new Set((want.dirs ?? []).map(normPath));
    if (scanning) {
      if (ids.size || dirs.size) {
        queued = { ids: new Set([...(queued?.ids ?? []), ...ids]), dirs: new Set([...(queued?.dirs ?? []), ...dirs]) };
      }
      return scanning;
    }
    const job = (async () => {
      let now = { ids, dirs };
      do {
        queued = null;
        const input = await readInput(paseo);
        const fresh = new Set([...now.ids, ...input.filter((w) => now.dirs.has(normPath(w.dir))).map((w) => w.id)]);
        const state = await radar.check(input, { fresh });
        seedTold(state, input);
        await autoTell(paseo, state);
        now = queued ?? { ids: new Set<string>(), dirs: new Set<string>() };
      } while (queued);
    })();
    scanning = job
      .catch((error) => console.error("Faro: radar:", error))
      .finally(() => {
        scanning = null;
      });
    return scanning;
  };

  // ── RPCs ──
  server.handle(radarRead, async ({ cwd }, { paseo }) => {
    lastPaseo = paseo;
    if (!(await enabled())) return viewOf(radar, false, false);
    const state = radar.state;
    const stale = !state || Date.now() - state.at > STALE_MS;
    if (stale) {
      const started = scan(paseo, { dirs: cwd ? [cwd] : [] });
      // The first look of a run is worth a moment's wait; after that a screen never waits on git.
      if (!state) await Promise.race([started, new Promise<void>((done) => setTimeout(done, FIRST_WAIT_MS))]);
    }
    return viewOf(radar, true, scanning !== null);
  });

  server.handle(radarTell, async ({ id }, { paseo }) => {
    const c = radar.state?.collisions.find((x) => x.id === id);
    if (!c) throw new Error("Those two don't conflict any more.");
    const r = await tellOne(paseo, c);
    if (!r.told) throw new Error(r.notes[0] ?? "There was nobody to tell.");
    const waits = r.queued ? " It will read it when its turn ends." : "";
    const who = r.told > 1 ? "Told both." : c.a.main || c.b.main ? "Told it that main moved." : "Told it.";
    return { message: [who + waits, ...r.notes].join(" "), told: r.told, queued: r.queued };
  });

  // Every five minutes, only while a thread works: files change between turns, too.
  const tick = setInterval(() => {
    const paseo = lastPaseo ?? deps.paseo();
    if (!paseo) return;
    void (async () => {
      if (!(await enabled())) return;
      const page = await paseo.agents.list({ filter: { includeArchived: false, statuses: ["running"] }, page: { limit: 1 } });
      if (page.entries.length) await scan(paseo);
    })().catch((error) => console.error("Faro: radar:", error));
  }, TICK_MS);
  (tick as { unref?: () => void }).unref?.();

  return {
    radar,
    afterTurn(paseo, agent, values) {
      if (values?.radar === false || agent.background) return;
      const key = agent.workspaceId ?? agent.cwd ?? agent.id;
      const old = timers.get(key);
      if (old) clearTimeout(old);
      const timer = setTimeout(() => {
        timers.delete(key);
        void scan(paseo, agent.workspaceId ? { ids: [agent.workspaceId] } : { dirs: agent.cwd ? [agent.cwd] : [] });
      }, DEBOUNCE_MS);
      (timer as { unref?: () => void }).unref?.();
      timers.set(key, timer);
    },
    dispose() {
      clearInterval(tick);
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
