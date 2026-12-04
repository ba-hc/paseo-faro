/** Feature wires: every 1.12–1.18 panel, card and tool registered in one place. */

import { join } from "node:path";
import type { FaroValues } from "../../shared/contracts";
import { registerAccounts } from "../accounts";
import { registerAffected } from "../affected-tool";
import { registerBench } from "../bench";
import { registerBlastRadius } from "../blast-radius";
import { registerBoot } from "../boot";
import { registerBreaking } from "../breaking-tool";
import { registerComposer } from "../composer-wire";
import { registerContract } from "../contract-wire";
import { registerCoverage } from "../coverage";
import { eventLog } from "../crew";
import { registerEnvs } from "../envs";
import { registerEta } from "../eta";
import { registerFragile } from "../fragile";
import { registerHarvest } from "../harvest-wire";
import { registerHouse } from "../house";
import { registerInterrogate } from "../interrogate";
import { registerMemory } from "../memory-wire";
import { registerLab } from "../lab-wire";
import { memory } from "../memory";
import { registerMission } from "../mission-wire";
import { registerPeek } from "../peek";
import { registerPins } from "../visual";
import { registerProblems } from "../problems";
import { provenance, registerProvenance } from "../provenance";
import { registerProfile } from "../profile";
import { registerRadar } from "../radar-wire";
import { registerReview } from "../review-wire";
import { registerRipple } from "../ripple-tool";
import { registerSafety } from "../safety-wire";
import { registerShip, radarHitsOf, type ShipWire } from "../ship";
import { registerSize } from "../size";
import { registerStack } from "../stack";
import { registerSyntax } from "../syntax";
import { registerTokenPack } from "../token-wire";
import { registerTwice } from "../twice";
import { registerTurns } from "../turns-wire";
import { registerVerifySetup } from "../verify-setup";
import { track } from "../track";
import { setTrackSource } from "../fleet";
import type { FaroContext } from "./context";
import { inChatsFolder } from "./paths";
import type { FaroRuntime } from "./runtime";
import type { FaroServices } from "./services";

export type Wires = ReturnType<typeof createWires>;

export function createWires(ctx: FaroContext, services: FaroServices, runtime: FaroRuntime) {
  const { server } = ctx;
  const paseo = () => ctx.lastPaseo();
  const pushTo = ctx.pushTo;
  const values = ctx.valuesOrNull;
  const needsYou = async (paseoApi: Parameters<typeof services.interrupts.needsYou>[0], type: Parameters<typeof services.interrupts.needsYou>[1], agent: Parameters<typeof services.interrupts.needsYou>[2], current: Parameters<typeof services.interrupts.needsYou>[3]) =>
    services.interrupts.needsYou(paseoApi, type, agent as never, current, { focused: services.calm.focused(), busy: services.calm.busy() });

  // ── 1.12 A composer ──
  // Steer and interrupt, the side chat, Run on shell blocks, which agent a composer belongs to.
  const composer = registerComposer(server, { values });

  // ── 1.12 F review ──
  const review = registerReview(server, {
    values,
    push: pushTo,
    paseo,
    // Mission's "Resolved without you" lists what Approve for me and Merge when ready did.
    decided: (agentId, what, how) => mission.decision({ agentId, what, how }),
  });

  // ── 1.12 D contract ──
  // The mission contract and its checker, drift and limits; the critic before Auto-Run; parallel
  // builds and split PRs; questions that don't block. Its `enforce` runs first in the permission hook above.
  // 1.14 D: "Checked by Faro" for a mission's draft PR. The ship wire is registered further down and set here then.
  let shipBlock: ShipWire["block"] | null = null;
  const contract = registerContract(server, {
    values,
    push: pushTo,
    needsYou: async (paseoApi, type, agent, current) => needsYou(paseoApi, type, agent, current),
    autorun: services.autorun,
    plainChat: (cwd, current) => inChatsFolder(cwd, current),
    paseo,
    evidence: async (paseoApi, cwd, agentId) => (shipBlock ? await shipBlock(paseoApi, cwd, agentId) : ""),
  });

  // ── 1.12 B attention ──
  const peeks = registerPeek(server);
  registerSyntax(server);

  // ── 1.12 G pins + accounts ──
  // Pins on the before/after card: kept on the agent, sent with the marked frames, a fresh shot to pin on.
  registerPins(server, services.visual);
  // Other accounts and paid credits on the limit card: the accounts you named, what a stopped thread may continue on, the tap.
  registerAccounts(server, { values, cancelResume: (agentId, paseoApi) => void services.limits.cancel(agentId, paseoApi) });

  // ── 1.12 C mission ──
  // Pull requests on cards, the same files, the event log, CREW.md and linked tasks.
  const mission = registerMission(server, {
    values,
    push: pushTo,
    plainChat: (cwd, current) => inChatsFolder(cwd, current),
    coordinate: (paseoApi, agentId, otherId) => services.guards.act(paseoApi, { agentId, action: "coordinate", otherId }),
  });
  services.interrupts.onAuto = (decision) => mission.decision(decision);
  void eventLog.enable(join(ctx.faroHome, "faro-events.jsonl"));

  // ── 1.12 E turns ──
  const turns = registerTurns(server, {
    values,
    needsYou: async (paseoApi, type, agent, current) => needsYou(paseoApi, type, agent, current),
    push: pushTo,
    limits: services.limits,
    paseo,
  });

  // ── 1.13 P proof lab ──
  const lab = registerLab(server, { values });

  // ── 1.13 R collision radar ──
  const radar = registerRadar(server, { values, paseo, gate: lab.gate });

  // ── 1.13 S safety and context ──
  const safety = registerSafety(server, { values });

  // ── 1.13 M project memory ──
  memory.enable(join(ctx.faroHome, "faro-memory.jsonl"));
  const memoryWire = registerMemory(server, { values, plainChat: (cwd: string, current: FaroValues | null) => inChatsFolder(cwd, current) });
  memoryWire.watchCouncils(services.councils, paseo);

  // ── 1.13 L learned routing ──
  void track.enable(join(ctx.faroHome, "faro-track.json"));
  setTrackSource(() => track.nudges());

  // ── 1.13 H quota harvest ──
  const harvest = registerHarvest(server, { values, file: join(ctx.faroHome, "faro-someday.json") });

  // ── 1.13 T rule of two ──
  const removeTaintArchive = server.addHook("agent.archive.after", async ({ agent }, { paseo }) => services.taint.forget(paseo, agent.id));

  // ── 1.14 C provenance ──
  provenance.enable(join(ctx.faroHome, "faro-provenance.jsonl"));
  const provenanceWire = registerProvenance(server, { values });

  // ── 1.14 D proof in the PR ──
  const ship = registerShip(server, { values, radarFor: async (who) => radarHitsOf(radar.radar.state, who) });
  shipBlock = ship.block;
  const etaWire = registerEta(server, { values, file: join(ctx.faroHome, "faro-eta.json") });

  // ── 1.15 A diff coverage ──
  const coverage = registerCoverage(server, { gate: lab.gate });

  // ── 1.15 B turn profile ──
  const profile = registerProfile(server, { values, plainChat: (cwd, current) => inChatsFolder(cwd, current), file: join(ctx.faroHome, "faro-profile.json") });

  // ── 1.15 C ripple ──
  const ripple = registerRipple(server, { values });

  // ── 1.16 A new problems ──
  const problems = registerProblems(server, { gate: lab.gate });

  // ── 1.16 B affected tests ──
  const affected = registerAffected(server, { values, gate: lab.gate });

  // ── 1.16 C does it start ──
  const boot = registerBoot(server, { gate: lab.gate });

  // ── 1.16 D fragile files ──
  const fragile = registerFragile(server);

  // ── 1.17 A build size ──
  const size = registerSize(server, { gate: lab.gate });

  // ── 1.17 C breaking for clients ──
  const breaking = registerBreaking(server, { values });

  // ── 1.17 D house checks ──
  const house = registerHouse(server, { values, file: join(ctx.faroHome, "faro-house.jsonl") });

  // ── 1.18 A benchmarks ──
  const bench = registerBench(server, { gate: lab.gate });

  // ── 1.18 B written twice ──
  const twice = registerTwice(server, { values });

  // ── 1.18 C settings the change needs ──
  const envs = registerEnvs(server, { values });

  // ── 1.18 D split into a stack ──
  const stack = registerStack(server, { values, gate: lab.gate });
  const tokenPack = registerTokenPack(server);

  // ── 1.25 pstack rigor ──
  // Interrogate, blast radius and verify setup: RPCs run only on your tap. No hook, timer, prompt text or lead tool, so 0 Turn-1 tokens.
  const interrogate = registerInterrogate(server, { values });
  const blastRadius = registerBlastRadius(server);
  const verifySetup = registerVerifySetup(server);

  void runtime;

  return {
    composer,
    review,
    contract,
    peeks,
    mission,
    turns,
    lab,
    radar,
    safety,
    memory: memoryWire,
    harvest,
    provenance: provenanceWire,
    ship,
    eta: etaWire,
    coverage,
    profile,
    ripple,
    problems,
    affected,
    boot,
    fragile,
    size,
    breaking,
    house,
    bench,
    twice,
    envs,
    stack,
    tokenPack,
    interrogate,
    blastRadius,
    verifySetup,
    async dispose(): Promise<void> {
      // 1.13 dispose
      safety.dispose();
      memoryWire.dispose();
      setTrackSource(null);
      track.dispose();
      lab.dispose();
      services.interrupts.leak = null;
      // 1.14 dispose
      await etaWire.dispose();
      provenanceWire.dispose();
      // 1.15 dispose
      ripple.dispose();
      profile.dispose();
      // 1.16 dispose
      affected.dispose();
      fragile.dispose();
      // 1.17 dispose
      breaking.dispose();
      house.dispose();
      // 1.18 dispose
      bench.dispose();
      envs.dispose();
      twice.dispose();
      stack.dispose();
      tokenPack.dispose();
      // 1.25 dispose
      interrogate.dispose();
      blastRadius.dispose();
      verifySetup.dispose();
      turns.dispose();
      peeks.dispose();
      mission.dispose();
      services.interrupts.onAuto = null;
      contract.dispose();
      review.dispose();
      radar.dispose();
      coverage.dispose();
      problems.dispose();
      boot.dispose();
      size.dispose();
      composer.dispose();
      removeTaintArchive();
    },
  };
}
