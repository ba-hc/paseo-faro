/**
 * Faro 1.15 B, "Where the time went", on the daemon. When a turn completes, its timeline is read
 * once and split into what the agent was doing (shared/profile.ts does the arithmetic); the summary
 * goes on the agent as `faro.profile`, and a small line of it is added to the project's record
 * (the last 200 turns per project, in `~/.paseo/faro-profile.json`, written whole or not at all).
 * From that record Settings shows where each project's time goes and, when the numbers support it,
 * one suggestion.
 *
 * The timeline is read in its canonical projection: the default one folds a tool call's running and
 * completed updates into one entry, and with it goes the time the call took. The permission waits
 * are seen here, through the permission hooks, because no timeline item says them.
 *
 * Nothing here calls a model and nothing leaves the machine. Hidden helpers, quick chats and council
 * seats are not profiled; with the `profile` setting off nothing new is recorded or written.
 */
import { readFile } from "node:fs/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { projectName } from "../shared/memory";
import { PROFILE_META, addTurn, profileOf, readStore, recordOf, storable, summarize, type Profile, type ProfileEntry, type Store, type Summary, type TurnRecord, type Wait } from "../shared/profile";
import { profileForget, profileProjects } from "../shared/profile-contracts";
import { writeFileAtomic } from "./atomic";
import { checkCommand, fullCheckCommand } from "./check";
import { projectOf } from "./memory";
import { councilThread } from "./memory-wire";

const SAVE_DELAY_MS = 2000;
/** Projects Settings lists, newest first. */
const LISTED = 12;

type Project = { key: string; root: string; name: string };

/** Each project's recent turns, kept on disk. */
export class Profiles {
  private data: Store = {};
  private file: string | null = null;
  private loaded: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Loads the file once. Turns added before it finished loading are kept after what was on disk. */
  enable(file: string): Promise<void> {
    if (this.file === file && this.loaded) return this.loaded;
    this.file = file;
    this.loaded = (async () => {
      try {
        const raw = JSON.parse(await readFile(file, "utf8")) as { projects?: unknown };
        let merged = readStore(raw.projects);
        for (const [key, record] of Object.entries(this.data)) for (const turn of record.turns) merged = addTurn(merged, { key, root: record.root, name: record.name }, turn);
        this.data = merged;
      } catch {
        // No file yet, or unreadable: start from here.
      }
    })();
    return this.loaded;
  }

  ready(): Promise<void> {
    return this.loaded ?? Promise.resolve();
  }

  add(project: Project, turn: TurnRecord): void {
    this.data = addTurn(this.data, project, turn);
    this.save();
  }

  /** Every project, the one used last first. */
  entries(): Array<[string, Store[string]]> {
    return Object.entries(this.data).sort((a, b) => (b[1].turns.at(-1)?.at ?? "").localeCompare(a[1].turns.at(-1)?.at ?? ""));
  }

  turns(): number {
    return Object.values(this.data).reduce((n, p) => n + p.turns.length, 0);
  }

  forget(project: string): boolean {
    if (!(project in this.data)) return false;
    const { [project]: _gone, ...rest } = this.data;
    this.data = rest;
    this.save();
    return true;
  }

  private save(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.write();
    }, SAVE_DELAY_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private async write(): Promise<void> {
    if (!this.file) return;
    try {
      // A turn added while the file was still loading must not write the in-memory part first:
      // that write would replace the history the load is about to bring in, and nothing would
      // save the merged result. Wait for the load, then write all of it.
      await this.loaded?.catch(() => undefined);
      await writeFileAtomic(this.file, JSON.stringify({ v: 1, projects: storable(this.data) }));
    } catch (error) {
      console.error("Faro: profile save:", error);
    }
  }

  /** Writes now what is waiting for the timer. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.write();
  }

  /** Tests. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.data = {};
    this.file = null;
    this.loaded = null;
  }
}

export const profiles = new Profiles();

// ── The turns in flight ────────────────────────────────────────────────────────────────────────

type Run = {
  turnId: string | null;
  /** Permission requests open now, and since when. */
  open: Map<string, number>;
  waits: Wait[];
};

type HookAgent = { id: string; cwd: string; background: boolean; parentAgentId?: string | null; metadata?: Readonly<Record<string, unknown>> | null };

export type ProfileDeps = {
  /** Faro's settings, or null when they can't be read (the profile is then on, as its default). */
  values: () => Promise<FaroValues | null>;
  /** A folder in the quick-chats area: no project, so nothing to profile. */
  plainChat: (cwd: string, values: FaroValues | null) => boolean;
  /** Where the record lives; omit in tests to keep it in memory. */
  file?: string;
  store?: Profiles;
  now?: () => number;
  /** The turn's timeline entries with the time of each update; the canonical projection by default. */
  read?: (paseo: PaseoApi, agentId: string, turnId: string | null) => Promise<ProfileEntry[]>;
  /** The project's own check commands, so a run of one is a check even when no runner's name is in it. */
  checks?: (cwd: string) => Promise<string[]>;
  /** The repository a folder belongs to. */
  project?: (cwd: string) => Promise<{ project: string; root: string }>;
  /** Whether the project already splits a quick `check` from a `fullCheck`: then there is nothing to suggest. */
  hasFullCheck?: (root: string) => Promise<boolean>;
};

export type ProfileWire = {
  store: Profiles;
  /** What the turn-end hook does for a completed turn; never throws. Tests call it with their own entries. */
  afterTurn(paseo: PaseoApi, agent: HookAgent, turnId: string | null, waits?: readonly Wait[], entries?: readonly ProfileEntry[]): Promise<Profile | null>;
  /** Resolves when the profiles started by turn ends so far are written. */
  settled(): Promise<void>;
  /** What Settings lists. */
  projects(): Promise<Summary[]>;
  dispose(): void;
};

/**
 * The turn's updates in the order they happened. The projected timeline (the default) has already
 * folded each tool call into one entry, so the time it took is gone; the canonical one still has the
 * running and the completed update, each with its own time.
 */
async function canonicalEntries(paseo: PaseoApi, agentId: string, turnId: string | null): Promise<ProfileEntry[]> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "canonical" });
  const entries = page.entries as unknown as Array<ProfileEntry & { turnId?: string | null }>;
  return turnId ? entries.filter((e) => e.turnId === undefined || e.turnId === turnId) : entries;
}

export function registerProfile(server: PluginServerContext, deps: ProfileDeps): ProfileWire {
  const store = deps.store ?? profiles;
  const now = deps.now ?? Date.now;
  if (deps.file) void store.enable(deps.file);
  const read = deps.read ?? canonicalEntries;
  const projectFor = deps.project ?? ((cwd: string) => projectOf(cwd));
  const checksFor =
    deps.checks ??
    (async (cwd: string) => {
      const [check, full] = await Promise.all([checkCommand(cwd).catch(() => null), fullCheckCommand(cwd).catch(() => null)]);
      return [check?.command, full].filter((c): c is string => !!c);
    });
  const hasFull = deps.hasFullCheck ?? (async (root: string) => !!(await fullCheckCommand(root).catch(() => null)));
  const runs = new Map<string, Run>();
  /** Profiles being read and written now, so a test (and a shutdown) can wait for them. */
  const jobs = new Set<Promise<unknown>>();
  /** One profile at a time per agent: two turns finishing close together can't write the older
   * summary last, and their turns reach the project's record in the order they ended. */
  const chains = new Map<string, Promise<unknown>>();
  const removers: Array<() => void> = [];

  function serial<T>(agentId: string, job: () => Promise<T>): Promise<T> {
    const run = (chains.get(agentId) ?? Promise.resolve()).then(job, job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    chains.set(agentId, tail);
    void tail.then(() => {
      if (chains.get(agentId) === tail) chains.delete(agentId);
    });
    return run;
  }

  const runOf = (agentId: string): Run => {
    let run = runs.get(agentId);
    if (!run) {
      run = { turnId: null, open: new Map(), waits: [] };
      runs.set(agentId, run);
      // One small entry per working agent; a daemon that ran for months doesn't keep every agent it ever saw.
      if (runs.size > 500) runs.delete(runs.keys().next().value as string);
    }
    return run;
  };

  function afterTurn(paseo: PaseoApi, agent: HookAgent, turnId: string | null, waits: readonly Wait[] = [], entries?: readonly ProfileEntry[]): Promise<Profile | null> {
    return serial(agent.id, () => profileTurn(paseo, agent, turnId, waits, entries));
  }

  async function profileTurn(paseo: PaseoApi, agent: HookAgent, turnId: string | null, waits: readonly Wait[], entries?: readonly ProfileEntry[]): Promise<Profile | null> {
    try {
      if (agent.background || !agent.cwd) return null;
      const values = await deps.values().catch(() => null);
      if (values?.profile === false) return null;
      if (deps.plainChat(agent.cwd, values) || councilThread({ metadata: agent.metadata })) return null;
      const rows = entries ?? (await read(paseo, agent.id, turnId));
      // Empty when a newer turn began before the read: this turn can't be told from that one.
      if (!rows.length) return null;
      const profile = profileOf(rows, { waits, checks: await checksFor(agent.cwd).catch(() => []), turnId });
      const ref = paseo.agents.ref(agent.id);
      if (!profile) {
        // The turn before's summary would read as this one's.
        if (agent.metadata?.[PROFILE_META] != null) await ref.setMetadata({ [PROFILE_META]: null });
        return null;
      }
      await ref.setMetadata({ [PROFILE_META]: profile });
      const id = await projectFor(agent.cwd);
      store.add({ key: id.project, root: id.root, name: projectName(id.root) }, recordOf(profile));
      return profile;
    } catch (error) {
      console.error("Faro: profile:", error);
      return null;
    }
  }

  removers.push(
    server.addHook("agent.turn.before", async ({ agent, turnId }) => {
      if (agent.background) return;
      // A new turn starts its waits over; requests still open from before (they can't be) are not carried.
      runs.set(agent.id, { turnId, open: new Map(), waits: [] });
      if (runs.size > 500) {
        for (const id of runs.keys()) {
          if (id !== agent.id) {
            runs.delete(id);
            break;
          }
        }
      }
    }),
  );

  // An archived thread never sends the turn end that would clear its run; its open permission
  // timestamps (and the agent id) would otherwise stay here for the life of the daemon.
  removers.push(server.addHook("agent.archive.after", async ({ agent }) => void runs.delete(agent.id)));

  // The time a turn spends waiting for your answer to a permission request, from the request to the answer.
  removers.push(
    server.addHook("agent.permission.before", async ({ agent, request }) => {
      if (agent.background) return;
      const run = runOf(agent.id);
      run.open.set(String((request as { id?: unknown }).id ?? `open-${run.open.size}`), now());
    }),
  );
  removers.push(
    server.addHook("agent.permission.after", async ({ agent, requestId }) => {
      const run = runs.get(agent.id);
      if (!run?.open.size) return;
      // An answer for a request it never saw still closes one.
      const id = run.open.has(String(requestId)) ? String(requestId) : (run.open.keys().next().value as string);
      const since = run.open.get(id);
      run.open.delete(id);
      if (since !== undefined) run.waits.push({ from: since, to: now() });
    }),
  );

  removers.push(
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      const run = runs.get(agent.id);
      // The end of an older turn that arrives after the next one began isn't this turn's end.
      if (run && run.turnId && turnId && run.turnId !== turnId) return;
      runs.delete(agent.id);
      // Only a turn that finished says where the time of such a turn goes.
      if (outcome.kind !== "completed" || agent.background) return;
      // A request still open when the turn ends was waited on to its end.
      const waits = [...(run?.waits ?? []), ...[...(run?.open.values() ?? [])].map((from) => ({ from, to: now() }))];
      // Read and written behind the hook: the turn is over, and nothing waits on its profile.
      const job = afterTurn(paseo, agent as HookAgent, turnId, waits).finally(() => jobs.delete(job));
      jobs.add(job);
    }),
  );

  async function projects(): Promise<Summary[]> {
    await store.ready();
    const out: Summary[] = [];
    for (const [key, record] of store.entries().slice(0, LISTED)) out.push(summarize(key, record, await hasFull(record.root).catch(() => false)));
    return out;
  }

  server.handle(profileProjects, async () => {
    const list = await projects();
    return { projects: list, turns: store.turns() };
  });
  server.handle(profileForget, async ({ project }) => ({ ok: store.forget(project) }));

  return {
    store,
    afterTurn,
    settled: async () => void (await Promise.allSettled([...jobs])),
    projects,
    dispose() {
      for (const remove of removers) remove();
      runs.clear();
      chains.clear();
      void store.flush();
    },
  };
}
