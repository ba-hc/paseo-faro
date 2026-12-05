/** Feature wires: accounts, turns, swarm, PR care, safety, project memory, learned routing and pstack, registered in one place. */

import { join } from "node:path";
import type { FaroValues } from "../../shared/contracts";
import { registerAccounts } from "../accounts";
import { registerBlastRadius } from "../blast-radius";
import { eventLog } from "../crew";
import { registerHive } from "../hive-wire";
import { registerInterrogate } from "../interrogate";
import { registerMemory } from "../memory-wire";
import { registerDecisions } from "../decisions";
import { registerPrCare } from "../pr-wire";
import { memory } from "../memory";
import { registerSafety } from "../safety-wire";
import { registerTurns } from "../turns-wire";
import { registerVerifySetup } from "../verify-setup";
import { track } from "../track";
import { setTrackSource } from "../fleet";
import { statsLog } from "../stats";
import type { FaroContext } from "./context";
import { inChatsFolder } from "./paths";
import type { FaroRuntime } from "./runtime";
import type { FaroServices } from "./services";

export type Wires = ReturnType<typeof createWires>;

export function createWires(ctx: FaroContext, services: FaroServices, runtime: FaroRuntime) {
  const { server } = ctx;
  const paseo = () => ctx.lastPaseo();
  const values = ctx.valuesOrNull;
  const needsYou = async (paseoApi: Parameters<typeof services.interrupts.needsYou>[0], type: Parameters<typeof services.interrupts.needsYou>[1], agent: Parameters<typeof services.interrupts.needsYou>[2], current: Parameters<typeof services.interrupts.needsYou>[3]) =>
    services.interrupts.needsYou(paseoApi, type, agent as never, current, { focused: services.calm.focused(), busy: services.calm.busy() });

  // Other accounts and paid credits on the limit card: what a stopped thread may continue on, the tap.
  registerAccounts(server, { values, cancelResume: (agentId, paseoApi) => void services.limits.cancel(agentId, paseoApi) });
  void eventLog.enable(join(ctx.faroHome, "faro-events.jsonl"));
  // Home's numbers: one row per finished turn, 30 days.
  void statsLog.enable(join(ctx.faroHome, "faro-stats.jsonl"));

  // Model switches, vendor outages and the limit card's resume and hand off.
  const turns = registerTurns(server, {
    values,
    needsYou: async (paseoApi, type, agent, current) => needsYou(paseoApi, type, agent, current),
    push: ctx.pushTo,
    limits: services.limits,
    // The boot connection too: after a daemon restart nothing may call a hook or RPC for a long time.
    paseo: () => ctx.timerPaseo(),
  });

  // Safety holds on risky commands, registry checks and agent-file scans.
  const safety = registerSafety({ values });

  // Project memory: faro_recall and faro_note, and what councils decided.
  memory.enable(join(ctx.faroHome, "faro-memory.jsonl"));
  const memoryWire = registerMemory(server, { values, plainChat: (cwd: string, current: FaroValues | null) => inChatsFolder(cwd, current) });
  memoryWire.watchCouncils(services.councils, paseo);

  // Learned routing: which lanes finished which kinds of work.
  void track.enable(join(ctx.faroHome, "faro-track.json"));
  setTrackSource(() => track.nudges());

  // The rule of two forgets an archived thread.
  const removeTaintArchive = server.addHook("agent.archive.after", async ({ agent }, { paseo }) => services.taint.forget(paseo, agent.id));

  // Swarm: a planner splits the task, cheap models build the steps in parallel worktrees.
  const hive = registerHive(server, { values, push: ctx.pushTo });

  // PR care: the PR panel and strip, Fix per check or comment, merge held by a skipped test, Look after this PR.
  // The care clock has no hook or RPC of its own to take a Paseo API from: it uses the timers' (the boot connection too).
  const pr = registerPrCare(server, { values, push: ctx.pushTo, paseo: () => ctx.timerPaseo() });
  // Home's decisions: PRs that wait on you and today's reproduced findings, in one read.
  registerDecisions(server, { waiting: () => pr.waiting() });

  // pstack: interrogate, blast radius and verify setup run only on your tap. No hook, timer, prompt text or lead tool.
  const interrogate = registerInterrogate(server, { values });
  const blastRadius = registerBlastRadius(server);
  const verifySetup = registerVerifySetup(server);

  void runtime;

  return {
    turns,
    hive,
    pr,
    safety,
    memory: memoryWire,
    interrogate,
    blastRadius,
    verifySetup,
    async dispose(): Promise<void> {
      safety.dispose();
      memoryWire.dispose();
      setTrackSource(null);
      track.dispose();
      services.interrupts.leak = null;
      hive.dispose();
      pr.dispose();
      interrogate.dispose();
      blastRadius.dispose();
      verifySetup.dispose();
      await statsLog.flush();
      statsLog.dispose();
      turns.dispose();
      removeTaintArchive();
    },
  };
}
