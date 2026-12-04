/**
 * Faro 1.12 D, wired to the daemon in one place so index.server.ts needs a registration block and
 * two small hooks: the mission contract and its checker, drift and limits, the evidence report,
 * the critic before Auto-Run, parallel builds, split PRs, and questions that don't block.
 * Every handler lives in its own module.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { DELEGATED_BY, LABEL_ROLE, ROLE_CAPTAIN, ROUTE_META, WORKER_ROLES, type FaroValues } from "../shared/contracts";
import { askAction, buildInParallel, contractLimit, criticAction, draftContract, driftAction, missionEvidence, readPlanView, splitPrs, startContract } from "../shared/contract-rpc";
import { contractOf, missionNote } from "../shared/contract";
import { hasDependencies, planSteps, waveSummary, wavesOf } from "../shared/plan";
import { normPath } from "../shared/path";
import { vendorOf } from "../shared/router";
import { LITE_KINDS } from "./roles";
import type { AutoRun } from "./autorun";
import { Builds } from "./contract-build";
import { Hives, type HiveLearn } from "./hive";
import { hiveRead, hiveRetry, hiveStart, hiveStepDiff, hiveStop } from "../shared/hive";
import { ASK_NOTE, Asks, CAPTAIN_TASTE_NOTE, QUESTION_NOTE, askTools } from "./contract-ask";
import { Contracts, missionTools, type MissionAlert } from "./contract";
import { Critics } from "./critic";
import { faroState } from "./state";
import { track, type Track } from "./track";

export type ContractWireDeps = {
  values: () => Promise<FaroValues | null>;
  /** A push for Faro's own notices, with the agent it opens. */
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
  /** Whether a notice of this kind reaches you now (its level, Quiet, where you are). */
  needsYou: (paseo: PaseoApi, type: "question" | "finished", agent: { id: string; workspaceId?: string | null; title?: string | null }, values: FaroValues | null) => Promise<boolean>;
  autorun: AutoRun;
  /** A folder in the quick-chats area: no project, so no mission notes. */
  plainChat: (cwd: string, values: FaroValues | null) => boolean;
  /** The latest API from any hook or RPC, for the clocks. */
  paseo: () => PaseoApi | null;
  /** "Checked by Faro" for a mission's draft PR (1.14 D). */
  evidence?: (paseo: PaseoApi, cwd: string, agentId: string) => Promise<string>;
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

export type ContractWire = {
  dispose(): void;
  /** `agent.permission.before`: true when a limit of the mission refused the request. Call it first. */
  enforce: Contracts["enforce"];
};

export function registerContract(server: PluginServerContext, deps: ContractWireDeps): ContractWire {
  const removers: Array<() => void> = [];
  const alert = async (paseo: PaseoApi, agent: { id: string; title?: string | null; workspaceId?: string | null }, note: MissionAlert) => {
    const current = await deps.values();
    if (!(await deps.needsYou(paseo, note.type, agent, current))) return;
    await deps.push(note.title, note.body, note.key, agent.id);
  };
  const contracts = new Contracts({ values: deps.values, alert, ...(deps.evidence ? { evidence: deps.evidence } : {}) });
  const asks = new Asks(deps.values);
  const builds = new Builds(async (n) => deps.push(n.title, n.body, n.key, null));
  void faroState.loaded.then(() => builds.recover());
  // The router learns from Faro's own look at each step (1.21), not from the worker's word on its turn.
  const hives = new Hives(async (n) => deps.push(n.title, n.body, n.key, n.agentId), {}, hiveLearner(deps.values));
  void faroState.loaded.then(() => hives.recover());

  /** Who wrote the plan: the vendors of the agents working in that folder, so the critic is someone else. */
  const authorsIn = async (paseo: PaseoApi, cwd: string): Promise<string[]> => {
    const out = new Set<string>();
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 100 } });
    for (const entry of page.entries) {
      const a = entry.agent as { cwd?: string; provider?: string; model?: string | null; background?: boolean };
      if (a.background || !a.provider || !a.cwd || normPath(a.cwd) !== normPath(cwd)) continue;
      out.add(vendorOf(a.provider, a.model ?? null));
    }
    return [...out];
  };
  const critics = new Critics({
    values: deps.values,
    vendorOf: authorsIn,
    startAutorun: async (paseo, cwd, workspaceId) => {
      const current = await deps.values();
      await deps.autorun.start(paseo, current, cwd, workspaceId, current?.autorunRetries ?? 2, { skipGate: true });
    },
  });
  // Auto-Run asks the critic first when "Critic before Auto-Run" is on; an open risk holds it.
  deps.autorun.setGate((paseo, _values, cwd, workspaceId) => critics.gate(paseo, cwd, workspaceId));

  // ── RPCs ──
  server.handle(draftContract, async (input, { paseo }) => contracts.draft(paseo, await deps.values(), input));
  server.handle(startContract, async (input, { paseo }) => contracts.start(paseo, await deps.values(), input));
  server.handle(contractLimit, async ({ agentId, index, on }, { paseo }) => contracts.setLimit(paseo, agentId, index, on));
  server.handle(driftAction, async ({ agentId, action }, { paseo }) => contracts.driftAct(paseo, agentId, action));
  server.handle(missionEvidence, async ({ agentId, action, index, all }, { paseo }) => {
    const r = await contracts.evidenceAct(paseo, agentId, action, index, all);
    return { items: r.items, message: r.message, url: r.url ?? null };
  });
  server.handle(askAction, async (input, { paseo }) => asks.act(paseo, input));

  server.handle(readPlanView, async ({ cwd }) => {
    const current = await deps.values();
    const plan = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => "");
    const steps = planSteps(plan);
    const waves = wavesOf(steps);
    const edited = critics.edited(cwd);
    const cap = current?.parallelBuild && current.parallelBuild >= 2 ? current.parallelBuild : 3;
    const b = builds.status(cwd);
    const stepProgress = (s: { state: string }) => (s.state === "ok" ? 1 : s.state === "run" ? 0.5 : 0);
    return {
      steps: steps.map((s, i) => ({ index: i, text: s.text, done: s.done, needs: s.needs, files: s.files, owner: s.owner, minutes: s.minutes, wave: waves[i] ?? 1, edited: edited[i] ?? null })),
      parallelCap: current?.parallelBuild ?? 0,
      summary: waveSummary(steps, cap),
      hasDeps: hasDependencies(steps),
      critic: await critics.view(cwd),
      build: b
        ? { state: b.state, wave: b.waveHeads.at(-1)?.wave ?? 1, batch: b.batch, progress: b.steps.map(stepProgress), message: b.message }
        : { state: "none" as const, wave: 0, batch: 0, progress: [], message: "" },
    };
  });

  server.handle(criticAction, async ({ cwd, workspaceId, action, index }, { paseo }) => {
    if (action === "read") return critics.view(cwd);
    if (action === "run") {
      // A critic takes a minute or more: start it, and let the card poll for the answer.
      const job = critics.run(paseo, cwd, workspaceId ?? null).catch((e: unknown) => console.error("Faro: critic:", e));
      await Promise.race([job, new Promise((r) => setTimeout(r, 400))]);
      return critics.view(cwd);
    }
    if (action === "apply" || action === "ignore") return critics.resolve(cwd, index ?? -1, action);
    if (!workspaceId) throw new Error("Auto-Run needs a workspace.");
    return critics.release(paseo, cwd, workspaceId, action === "gate-fix");
  });

  server.handle(buildInParallel, async ({ cwd, workspaceId, agentId, action }, { paseo }) => {
    if (action === "stop") {
      const stopped = builds.stop(cwd, paseo);
      return { ok: stopped, message: stopped ? "Stopping after this batch." : "Nothing is building." };
    }
    await builds.start(paseo, await deps.values(), cwd, workspaceId, agentId ?? null);
    return { ok: true, message: "Building. Each step has its own worktree." };
  });
  server.handle(splitPrs, async ({ cwd, mode, preview }, { paseo }) => builds.split(paseo, cwd, mode, !!preview));

  // Swarms: only from your tap on Home.
  server.handle(hiveStart, async (input, { paseo }) => hives.start(paseo, await deps.values(), input));
  server.handle(hiveRead, async ({ workspaceId }) => ({ hive: hives.byWorkspace(workspaceId) }));
  server.handle(hiveStop, async ({ id }, { paseo }) => {
    const ok = await hives.stop(paseo, id);
    return { ok, message: ok ? "Stopping: archiving the models at work." : "This swarm isn't running." };
  });
  server.handle(hiveStepDiff, async ({ id, stepIndex }) => hives.stepDiff(id, stepIndex));
  server.handle(hiveRetry, async ({ id, steps }, { paseo }) => hives.retry(paseo, await deps.values(), id, steps));

  // ── Hooks ──
  // Paseo archived a workspace: a swarm or build still marked live there must stop its models
  // instead of leaving timers and turns pointing at a worktree that is going away.
  removers.push(
    server.addHook("workspace.archive.after", async ({ workspace }, { paseo }) => {
      const hive = hives.byWorkspace(workspace.id);
      if (hive) void hives.stop(paseo, hive.id).catch((error: unknown) => console.error("Faro: swarm archive:", error));
      if (workspace.cwd) builds.stop(workspace.cwd, paseo);
    }),
  );

  // Instructions and tools. Registered after the main open hook, so its `faro_*` clean-up has already run.
  removers.push(
    server.addHook("agent.open.before", async ({ request }) => {
      if (request.background || request.purpose !== "interactive") return undefined;
      const role = request.labels?.[LABEL_ROLE];
      if (role && WORKER_ROLES.has(role)) return undefined;
      const current = await deps.values();
      const extra: string[] = [];
      const tools: AgentToolDefinition[] = [];
      const kind = typeof request.metadata?.[ROUTE_META.kind] === "string" ? (request.metadata[ROUTE_META.kind] as string) : null;
      const delegated = typeof request.metadata?.[DELEGATED_BY] === "string";
      const plain = deps.plainChat(request.cwd, current);
      const contract = contractOf(request.metadata);
      // Tastes and kinds of question: the discipline's own audience (not threads, not quick or explore work, not a chat folder).
      if (current?.discipline && !delegated && !plain && !(kind && LITE_KINDS.has(kind))) extra.push(QUESTION_NOTE);
      // "Keep going while it asks": the agent states a default and works on, with one tool for several questions.
      if (current?.askMode === "go" && !delegated && !plain) {
        extra.push(ASK_NOTE);
        tools.push(...askTools(asks));
      }
      if (role === ROLE_CAPTAIN) extra.push(CAPTAIN_TASTE_NOTE);
      if (contract) {
        extra.push(missionNote(contract));
        tools.push(...missionTools(contracts));
      }
      if (!extra.length && !tools.length) return undefined;
      const have = new Set(request.tools.map((t) => t.name));
      return {
        ...request,
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...extra],
        ...(tools.length ? { tools: [...request.tools, ...tools.filter((t) => !have.has(t.name))] } : {}),
      };
    }),
  );

  removers.push(
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
      if (agent.background) return;
      await contracts.turnStarted(paseo, agent).catch((e) => console.error("Faro: mission turn:", e));
    }),
  );

  removers.push(
    server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
      if (agent.background) return;
      // The recap is written a moment after the turn ends: give it that, then look at where the mission is.
      if (contractOf(agent.metadata)) setTimeout(() => void contracts.after(paseo, agent, outcome.kind).catch((e) => console.error("Faro: mission after:", e)), 2000).unref?.();
      if (outcome.kind === "completed") asks.watchTurn(paseo, agent);
    }),
  );

  removers.push(
    server.addHook("agent.archive.after", async ({ agent }) => {
      asks.forget(agent.id);
      contracts.forget(agent.id);
    }),
  );

  // The clock for defaults, every few seconds. It only reads the stored clocks: nothing runs without one.
  const timer = setInterval(() => {
    const paseo = deps.paseo();
    if (paseo) void asks.tick(paseo).catch((e) => console.error("Faro: question clock:", e));
  }, 5000);
  (timer as { unref?: () => void }).unref?.();

  return {
    enforce: (paseo, agent, request) => contracts.enforce(paseo, agent, request),
    dispose() {
      clearInterval(timer);
      // Cancel the swarms' waits for a subscription slot and the builds' waits on their models.
      hives.dispose();
      builds.dispose();
      for (const remove of removers) remove();
    },
  };
}
