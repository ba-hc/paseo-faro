/**
 * Someday and quota harvest (1.13), wired to the daemon in one place so index.server.ts needs a
 * registration block, one line in the minute timer and one after a turn: the five RPCs the list and
 * Settings make, the tick that starts a task when a plan's quota is about to reset, and the settle
 * after a harvest agent's turn. A model starts on its own only with the `harvest` setting on (off by
 * default), only on a model your plan includes, and never pushes; Run now starts one from your tap.
 */
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { harvestStatus, somedayAdd, somedayList, somedayRemove, somedayRun } from "../shared/harvest-contracts";
import { Harvest } from "./harvest";

export type HarvestDeps = {
  /** Faro's settings, or null when they can't be read (harvest is then off). */
  values: () => Promise<FaroValues | null>;
  /** Where the list lives: `~/.paseo/faro-someday.json`, PASEO_HOME aware. */
  file: string;
};

export type HarvestWire = {
  harvest: Harvest;
  /** From the minute timer. */
  tick(paseo: PaseoApi, values: FaroValues | null): Promise<number>;
  /** From `agent.turn.after`, for an agent that carries `faro.harvest`. */
  settle(paseo: PaseoApi, agent: { id: string; cwd?: string | null; metadata?: Readonly<Record<string, unknown>> | null }): Promise<void>;
};

export function registerHarvest(server: PluginServerContext, deps: HarvestDeps): HarvestWire {
  const harvest = new Harvest();
  void harvest.store.enable(deps.file);

  server.handle(somedayList, async () => {
    await harvest.store.ready();
    return { waiting: harvest.store.waiting(), done: harvest.store.done() };
  });

  server.handle(somedayAdd, async ({ text, cwd, kind }) => {
    if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
    // The folder is read on this host, only to see it exists; nothing in it is opened.
    if (!(await stat(cwd).then((s) => s.isDirectory()).catch(() => false))) throw new Error("That folder isn't on this host.");
    await harvest.store.ready();
    return { task: harvest.store.add({ text, cwd, ...(kind ? { kind } : {}) }) };
  });

  server.handle(somedayRemove, async ({ id }) => {
    await harvest.store.ready();
    return { ok: harvest.store.remove(id) };
  });

  server.handle(somedayRun, async ({ id }, { paseo }) => {
    const run = await harvest.run(paseo, await deps.values(), id);
    return { message: `Started on ${run.lane}.`, agentId: run.agentId, lane: run.lane };
  });

  server.handle(harvestStatus, async (_input, { paseo }) => harvest.status(paseo, await deps.values()));

  return {
    harvest,
    tick: (paseo, values) => harvest.tick(paseo, values),
    settle: (paseo, agent) => harvest.settle(paseo, agent),
  };
}
