/**
 * Collision radar (1.13), wired to the daemon in one place so index.server.ts only needs a
 * registration block and one line in its turn hook: the two calls Mission and the Overview panel make
 * (read, and "Tell both"), the looks it takes (after a turn, when a screen asks, every five minutes
 * while a thread works), and the note to the two agents. The measuring is in `server/radar.ts`;
 * nothing here pushes, merges or starts a model on its own: a note goes only on your tap, or when
 * the `radarTell` setting is "tell" (off by default).
 *
 * 1.14: the same wire carries "Breaks together" (server/together.ts): a tap on "Check together" builds
 * the merge of two branches that git merges cleanly and runs the project's check on it in a throwaway
 * copy, and the `radarTogether` setting (off by default) does it by itself after a turn.
 *
 * 1.15: the same wire opens a conflicting file (`faro.radar.hunks`: its regions, read only when it is
 * asked for) and carries "Update from main" (`faro.radar.update`): on a tap, one message to the
 * branch's lead agent with the regions that clash and what to do, queued behind a working turn.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { DELEGATED_BY, LABEL_ROLE, type FaroValues } from "../shared/contracts";
import type { FileHunks } from "../shared/conflicts";
import { radarCheckTogether, radarHunks, radarRead, radarTell, radarUpdate, type RadarHunks } from "../shared/radar-contracts";
import { FARO } from "../shared/mission";
import { redactSecrets } from "../shared/redact";
import { normPath } from "../shared/path";
import { tellText, updateText } from "../shared/radar";
import { pickFor, togetherTell, type TogetherResult } from "../shared/together";
import { checkCommand, runnableCheck } from "./check";
import { eventLog } from "./crew";
import { LabGate } from "./lab";
import { queueAct } from "./queue";
import { Radar, revOf, viewOf, type CleanPair, type Collision, type RadarState, type WorkspaceIn } from "./radar";
import { faroState } from "./state";
import { Together } from "./together";

export type RadarDeps = {
  /** Faro's settings, or null when they can't be read (the defaults then apply: the radar is on, notes are off). */
  values: () => Promise<FaroValues | null>;
  /** The Paseo API from the latest hook or RPC, for timers that have no context of their own. */
  paseo: () => PaseoApi | null;
  /**
   * The proof lab's gate (1.14), so a check the radar runs and a lab job share its limits. Without
   * one the radar keeps its own, which lets one check run at a time.
   */
  gate?: LabGate;
};

type HookAgent = { id: string; workspaceId?: string | null; background: boolean; cwd?: string | null };

export type RadarWire = {
  /** From `agent.turn.after` (any outcome): that workspace is read again about 20 s later, once the files settle. */
  afterTurn(paseo: PaseoApi, agent: HookAgent, values: FaroValues | null): void;
  radar: Radar;
  /** The merges that were built and checked (1.14). */
  together: Together;
  dispose(): void;
};

/**
 * What was told, kept on the lead agent so a restart does not tell the same thing twice: pair id to ISO
 * time. "Update from main" keeps `update:<pair id>` here, and a break `together:<pair id>`.
 */
export const TOLD_META = "faro.radar.told";
const TOLD_KEEP = 12;
const TOLD_FOR_MS = 12 * 3600_000;

const DEBOUNCE_MS = 20_000;
const STALE_MS = 60_000;
const TICK_MS = 5 * 60_000;
const FIRST_WAIT_MS = 2_500;
/** What "Check together" found, kept across a restart in Faro's state file. */
const TOGETHER_KEY = "radarTogether";
/** A repository's check is looked at again after this long when the screens ask. */
const COMMAND_MS = 30_000;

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
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const ws of page.entries as unknown as WsRow[]) if (!ws.archivingAt && !ws.archivedAt) out.push(ws);
    const next = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
    // A daemon that repeats a cursor must not make this loop grow for ever.
    if (!next || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  } while (cursor);
  return out;
}

async function listAgents(paseo: PaseoApi): Promise<AgentRow[]> {
  const out: AgentRow[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries) out.push((entry as { agent: unknown }).agent as AgentRow);
    const next = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
    if (!next || seen.has(next)) break;
    seen.add(next);
    cursor = next;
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
    // A drive path, a POSIX path, or a Windows network share (`\\server\share`).
    return dir && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(dir) ? [{ ws, dir }] : [];
  });
  const byDir = new Map(rows.map((r) => [normPath(r.dir), r.ws.id]));
  const known = new Set(rows.map((r) => r.ws.id));
  const mine = new Map<string, AgentRow[]>();
  for (const a of agents) {
    if (a.background) continue;
    const id = a.workspaceId && known.has(a.workspaceId) ? a.workspaceId : a.cwd ? byDir.get(normPath(a.cwd)) : undefined;
    if (!id) continue;
    const list = mine.get(id);
    if (list) list.push(a);
    else mine.set(id, [a]);
  }
  return rows.map(({ ws, dir }) => {
    const here = mine.get(ws.id) ?? [];
    const lead = here
      .filter(isLead)
      .sort((p, q) => stamp(q.lastActivityAt ?? q.updatedAt) - stamp(p.lastActivityAt ?? p.updatedAt))[0];
    const latest = here.reduce((at, a) => Math.max(at, stamp(a.lastActivityAt ?? a.updatedAt)), stamp(ws.activityAt ?? ws.createdAt));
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
  const together = new Together({
    gate: deps.gate ?? new LabGate(1),
    // A tap has the command in view (a detected one counts); Faro on its own runs only what it may run unasked.
    command: (dir, mode) => (mode === "auto" ? runnableCheck(dir) : checkCommand(dir)),
    store: { read: () => faroState.get(TOGETHER_KEY), write: (value) => faroState.set(TOGETHER_KEY, JSON.parse(JSON.stringify(value))) },
  });
  let togetherLoaded = false;
  const loadTogether = async () => {
    if (togetherLoaded) return;
    await faroState.loaded;
    togetherLoaded = true;
    together.load();
  };
  const commands = new Map<string, { at: number; command: string | null }>();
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

  /**
   * Tells each side's lead agent that its branch merges cleanly with the other and the check fails on
   * the merged files (a branch is told about main, never the reverse). Plain text, nothing that asks
   * for a push or a merge; behind the turn when the agent is working.
   */
  const tellBreak = async (paseo: PaseoApi, pair: CleanPair, result: TogetherResult): Promise<{ told: number; queued: number; notes: string[] }> => {
    let told = 0;
    let queued = 0;
    const notes: string[] = [];
    for (const me of ["a", "b"] as const) {
      const mine = pair[me];
      const other = pair[me === "a" ? "b" : "a"];
      if (mine.main) continue;
      if (!mine.agentId) {
        notes.push(`“${mine.title}” has no thread to tell.`);
        continue;
      }
      try {
        const text = redactSecrets(togetherTell({ other: { title: other.title, branch: other.branch, main: other.main }, command: result.command, tail: redactSecrets(result.tail) }));
        const how = await deliver(paseo, mine.agentId, text);
        if (how === "queued") queued++;
        told++;
        await remember(paseo, mine.agentId, `together:${pair.id}`).catch(() => undefined);
        eventLog.add({ kind: "coordinate", from: FARO, to: mine.agentId, text: other.main ? "Told it that its branch merges cleanly with main but the check fails on the merge." : `Told it that its branch merges cleanly with “${other.title}” but the check fails on the merge.`, tn: mine.title });
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        notes.push(/queue holds/i.test(why) ? `“${mine.title}” has a full queue.` : `Couldn't tell “${mine.title}”: ${why}`);
      }
    }
    if (told) together.markTold(pair);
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
    // "Update from main" is remembered the same way, on the branch's lead agent.
    for (const c of state.collisions) {
      if (radar.isUpdated(c) || (!c.a.main && !c.b.main)) continue;
      const branch = c.a.main ? c.b : c.a;
      const lead = branch.workspaceId ? byId.get(branch.workspaceId)?.lead : null;
      const at = lead?.told?.[`update:${c.id}`];
      if (at && now - stamp(at) <= TOLD_FOR_MS) radar.markUpdated(c.id, c.conflicts.map((f) => f.path));
    }
  };

  /** The same for a break: the lead agents remember (12 hours) that they were told about it. */
  const seedBreaks = (state: RadarState, input: readonly WorkspaceIn[]) => {
    const byId = new Map(input.map((w) => [w.id, w]));
    const now = Date.now();
    for (const pair of state.cleans) {
      const found = together.resultFor(pair);
      if (!found || found.stale || found.result.verdict !== "breaks" || together.isTold(pair)) continue;
      const leads = [pair.a, pair.b].filter((s) => !s.main && s.workspaceId).map((s) => byId.get(s.workspaceId!)?.lead);
      const key = `together:${pair.id}`;
      if (!leads.length || leads.some((l) => !l || !l.told?.[key] || now - stamp(l.told[key]!) > TOLD_FOR_MS)) continue;
      together.markTold(pair);
    }
  };

  /**
   * With "Check clean merges together" on: the pairs of a workspace that was just read again (a turn
   * ended there), its merge with main and with the three most recent others, are queued once per pair
   * of states. They run one at a time, behind the lab's gate; the look does not wait for them.
   */
  const autoTogether = async (state: RadarState, fresh: ReadonlySet<string>) => {
    if (!fresh.size || (await deps.values())?.radarTogether !== true) return;
    await loadTogether();
    const picked = new Map<string, CleanPair>();
    for (const id of fresh) for (const pair of pickFor(state.cleans, id)) picked.set(pair.id, pair);
    together.request([...picked.values()], "auto");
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
        await loadTogether();
        seedBreaks(state, input);
        await autoTell(paseo, state);
        await autoTogether(state, fresh).catch((error) => console.error("Faro: radar:", error));
        now = queued ?? { ids: new Set<string>(), dirs: new Set<string>() };
      } while (queued);
    })();
    scanning = job
      .catch((error) => console.error("Faro: radar:", error))
      .finally(() => {
        scanning = null;
        // A look asked for while the loop was finishing (after its last `while (queued)` check) is not
        // lost: start the next one now. Scanning is null again, so this is a fresh job, not a join.
        const pending = queued;
        if (!pending) return;
        queued = null;
        void scan(paseo, { ids: [...pending.ids], dirs: [...pending.dirs] });
      });
    return scanning;
  };

  /** What a tap would run for each folder the clean pairs are checked from (null: no check Faro may run there). */
  const commandsOf = async (cleans: readonly CleanPair[]): Promise<Map<string, string | null>> => {
    const out = new Map<string, string | null>();
    const now = Date.now();
    for (const dir of new Set(cleans.map((p) => p.dir))) {
      const key = normPath(dir);
      const hit = commands.get(key);
      if (hit && now - hit.at < COMMAND_MS) {
        out.set(key, hit.command);
        continue;
      }
      const command = (await checkCommand(dir).catch(() => null))?.command ?? null;
      commands.set(key, { at: now, command });
      if (commands.size > 100) commands.delete(commands.keys().next().value as string);
      out.set(key, command);
    }
    return out;
  };

  const togetherView = async () => {
    await loadTogether();
    const cleans = radar.state?.cleans ?? [];
    return together.items(cleans, await commandsOf(cleans));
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
      if (!state) {
        await Promise.race([
          started,
          new Promise<void>((done) => {
            const timer = setTimeout(done, FIRST_WAIT_MS);
            (timer as { unref?: () => void }).unref?.();
            // A quick first look clears the timer instead of leaving a handle behind for 2.5 s.
            void started.then(() => clearTimeout(timer), () => clearTimeout(timer));
          }),
        ]);
      }
    }
    return viewOf(radar, true, scanning !== null, await togetherView());
  });

  server.handle(radarTell, async ({ id }, { paseo }) => {
    const c = radar.state?.collisions.find((x) => x.id === id);
    if (!c) {
      // Not a clash: the merge is clean, and the note is about the check failing on it.
      const pair = radar.state?.cleans.find((x) => x.id === id);
      if (!pair) throw new Error("Those two don't conflict any more.");
      await loadTogether();
      const found = together.resultFor(pair);
      if (!found || found.result.verdict !== "breaks") throw new Error("That merge doesn't break any more.");
      if (found.stale) throw new Error("One of them changed since the check. Check them together again first.");
      const b = await tellBreak(paseo, pair, found.result);
      if (!b.told) throw new Error(b.notes[0] ?? "There was nobody to tell.");
      const later = b.queued ? " It will read it when its turn ends." : "";
      return { message: [(b.told > 1 ? "Told both." : "Told it.") + later, ...b.notes].join(" "), told: b.told, queued: b.queued };
    }
    const r = await tellOne(paseo, c);
    if (!r.told) throw new Error(r.notes[0] ?? "There was nobody to tell.");
    const waits = r.queued ? " It will read it when its turn ends." : "";
    const who = r.told > 1 ? "Told both." : c.a.main || c.b.main ? "Told it that main moved." : "Told it.";
    return { message: [who + waits, ...r.notes].join(" "), told: r.told, queued: r.queued };
  });

  /**
   * The collision as it stands now, for a tap that reads or sends from its files (1.15). A pair that no
   * longer conflicts is refused. A look older than a minute is made again for these two first, so the
   * lines are the ones in the files now; and a screen that gives back the `rev` it was showing is
   * refused when the files have moved since ("Open it again").
   */
  const liveCollision = async (paseo: PaseoApi, id: string, rev: string | undefined): Promise<Collision> => {
    const find = () => radar.state?.collisions.find((x) => x.id === id);
    let c = find();
    if (!c) throw new Error("Those two don't conflict any more.");
    if (!radar.state || Date.now() - radar.state.at > STALE_MS) {
      await scan(paseo, { ids: [c.a.workspaceId, c.b.workspaceId].filter((x): x is string => !!x) });
      // A failed look must not answer from the old files: the tap says so and the screen can retry.
      if (!radar.state || Date.now() - radar.state.at > STALE_MS) throw new Error("Faro couldn't read those files again. Try again.");
      c = find();
      if (!c) throw new Error("Those two don't conflict any more.");
    }
    if (rev && rev !== revOf(c)) throw new Error("One of them changed since you opened this. Open it again.");
    return c;
  };

  const wireHunks = (h: FileHunks): RadarHunks =>
    h.status === "regions"
      ? { status: "regions", deletedBy: null, regions: h.regions, total: h.total, lines: h.lines, more: h.more, hasBase: h.hasBase }
      : { status: h.status, deletedBy: h.status === "deleted" ? h.deletedBy : null, regions: [], total: 0, lines: 0, more: 0, hasBase: false };

  server.handle(radarHunks, async ({ id, path, rev }, { paseo }) => {
    lastPaseo = paseo;
    if (!(await enabled())) throw new Error("The collision radar is off.");
    const c = await liveCollision(paseo, id, rev);
    return wireHunks(await radar.hunks(c, path));
  });

  /** "Update from main": the branch's lead agent is asked, once per tap, to bring main in and resolve the regions. */
  server.handle(radarUpdate, async ({ id, rev }, { paseo }) => {
    lastPaseo = paseo;
    if (!(await enabled())) throw new Error("The collision radar is off.");
    const c = await liveCollision(paseo, id, rev);
    if (!c.a.main && !c.b.main) throw new Error("Only a branch that conflicts with main can be brought up to date from main.");
    // Main is the second side of a collision, but the question is asked of the sides, not of their order.
    const mine = c.a.main ? "b" : "a";
    const side = c[mine];
    if (!side.agentId) throw new Error(`“${side.title}” has no thread to ask.`);
    const items = await radar.updateItems(c, mine);
    const text = redactSecrets(updateText({ items, total: c.conflicts.length }));
    let how: "sent" | "queued";
    try {
      how = await deliver(paseo, side.agentId, text);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(/queue holds/i.test(why) ? `“${side.title}” has a full queue.` : `Couldn't ask “${side.title}”: ${why}`);
    }
    radar.markUpdated(c.id, c.conflicts.map((f) => f.path));
    await remember(paseo, side.agentId, `update:${c.id}`).catch(() => undefined);
    const files = c.conflicts.slice(0, 3).map((f) => f.path).join(", ");
    eventLog.add({ kind: "coordinate", from: FARO, to: side.agentId, text: `Asked it to bring main into its branch and resolve the conflict in ${files}.`, tn: side.title });
    return how === "queued"
      ? { message: "Asked it to bring main in. It will read it when its turn ends.", queued: 1 }
      : { message: "Asked it to bring main in.", queued: 0 };
  });

  server.handle(radarCheckTogether, async ({ id, workspaceId }) => {
    if (!(await enabled())) return { ok: false, message: "The collision radar is off.", started: 0 };
    const cleans = radar.state?.cleans ?? [];
    const pairs = id ? cleans.filter((p) => p.id === id) : workspaceId ? pickFor(cleans, workspaceId) : [];
    if (!pairs.length) return { ok: false, message: id ? "Those two don't merge cleanly any more." : "This workspace has no branch that merges cleanly with it.", started: 0 };
    await loadTogether();
    // The command is detected here, on the daemon: a tap names pairs, never a command.
    const check = await checkCommand(pairs[0]!.dir).catch(() => null);
    if (!check) return { ok: false, message: "There is no check to run here. Add one line with the command to .faro/check, then trust it.", started: 0 };
    const started = together.request(pairs, "asked");
    if (started) return { ok: true, message: "Checking the merge in a throwaway copy. Your files and branches aren't touched.", started };
    const busy = pairs.some((p) => together.status(p.id) !== "idle");
    return { ok: true, message: busy ? "Already checking." : "They were checked on these files already.", started: 0 };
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
    together,
    dispose() {
      together.dispose();
      clearInterval(tick);
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
