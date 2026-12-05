/**
 * The swarm (server/hive.ts) wired to the daemon: its five RPCs, recovery after a restart, what each
 * step teaches the router, and a stop when Paseo archives the swarm's workspace.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { FaroValues } from "../shared/contracts";
import { hiveRead, hiveRetry, hiveStart, hiveStepDiff, hiveStop } from "../shared/hive";
import { Hives, type HiveLearn } from "./hive";
import { faroState } from "./state";
import { track, type Track } from "./track";

export type HiveWireDeps = {
  values: () => Promise<FaroValues | null>;
  /** A push for Faro's own notices, with the agent it opens. */
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
};

/**
 * What a swarm step teaches the router (1.21), with how long it ran (1.25): the contextual bandit
 * learns real latencies, not only verified or failed. Off with "Learn from my results" off.
 */
export function hiveLearner(values: () => Promise<FaroValues | null>, sink: Pick<Track, "record"> = track): (o: HiveLearn) => Promise<void> {
  return (o) =>
    values()
      .then((v) => {
        if (v?.learnRouting === false) return;
        sink.record(o.lane, "build", o.signal, typeof o.durationMs === "number" ? { durationMs: o.durationMs } : null, o.agentId);
      })
      .catch(() => undefined);
}

export function registerHive(server: PluginServerContext, deps: HiveWireDeps): { dispose(): void } {
  // The router learns from Faro's own look at each step (1.21), not from the worker's word on its turn.
  const hives = new Hives(async (n) => deps.push(n.title, n.body, n.key, n.agentId), {}, hiveLearner(deps.values));
  void faroState.loaded.then(() => hives.recover());

  server.handle(hiveStart, async (input, { paseo }) => hives.start(paseo, await deps.values(), input));
  server.handle(hiveRead, async ({ workspaceId, id }, { paseo }) => {
    hives.remember(paseo);
    return { hive: (id ? hives.byId(id) : null) ?? (workspaceId ? hives.byWorkspace(workspaceId) : null) };
  });
  server.handle(hiveStop, async ({ id }, { paseo }) => {
    const ok = await hives.stop(paseo, id);
    return { ok, message: ok ? "Stopping: archiving the models at work." : "This swarm isn't running." };
  });
  server.handle(hiveStepDiff, async ({ id, stepIndex }) => hives.stepDiff(id, stepIndex));
  server.handle(hiveRetry, async ({ id, steps }, { paseo }) => hives.retry(paseo, await deps.values(), id, steps));

  // Paseo archived a workspace: a swarm still marked live there stops its models instead of leaving
  // timers and turns pointing at a worktree that is going away.
  const removeArchive = server.addHook("workspace.archive.after", async ({ workspace }, { paseo }) => {
    const hive = hives.byWorkspace(workspace.id);
    if (hive) void hives.stop(paseo, hive.id).catch((error: unknown) => console.error("Faro: swarm archive:", error));
  });

  return {
    dispose() {
      // Cancel the swarms' waits for a subscription slot.
      hives.dispose();
      removeArchive();
    },
  };
}
