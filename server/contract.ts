/**
 * The mission contract on the daemon: drafting it, writing `.faro/mission.md`, starting the lead,
 * following milestones, a checker from another vendor, limits answered through the permission
 * hook, the drift card, and the evidence report. No model sits in the control loop: the lead only
 * says where it is (`faro_milestone`); everything else reads git, the timeline and the metadata.
 *
 * Nothing here starts an agent on its own. A lead starts from your "Confirm and start"; a checker
 * runs per milestone only when the contract says so; the evidence report runs your trusted check
 * and nothing else.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { PaseoApi } from "./paseo";
import { CHECK_META, DELEGATED_BY, LABEL_ROLE, ROLE_CAPTAIN, type FaroValues } from "../shared/contracts";
import {
  CONTRACT_KIND,
  DRIFT_KIND,
  MILESTONE_KIND,
  MISSION_EVIDENCE_KIND,
  type ContractInput,
} from "../shared/contract-rpc";
import {
  CONTRACT_META,
  DRIFT_META,
  MISSION_EVIDENCE_META,
  MISSION_FILE,
  MISSION_META,
  STEER_BACK,
  STEER_STOP,
  activeLimits,
  advance,
  allowForMission,
  checkerPrompt,
  contractOf,
  currentMilestone,
  driftFromFiles,
  driftFromHit,
  driftFromVerdict,
  evidenceCounts,
  evidenceOf,
  filesOutside,
  formatMission,
  limitVerdict,
  parseMission,
  parseVerdict,
  progressOf,
  proofRequest,
  readContract,
  readDrift,
  resolveDrift,
  settleCheck,
  startProgress,
  steerAllowed,
  type Contract,
  type DoneBy,
  vendorFromLabel,
  type Drift,
  type EvidenceFacts,
  type EvItem,
  type Progress,
  type Verdict,
} from "../shared/contract";
import { laneLabel, pickConfig, type TaskKind } from "../shared/router";
import { checkCommand, runCheck, runnableCheck } from "./check";
import { routeMeta, routeNow } from "./fleet";
import { git } from "./git";
import { changedSinceSnapshot, isSha, readSnapshot, snapshotTree, type TurnEnd } from "./handback";
import { runHelper } from "./critic";
import { fileOf, shellOf } from "./interrupt";
import { redactSecrets } from "../shared/redact";
import { asksUser, readRecap } from "../shared/recap";
import { hasOwnBranch } from "../shared/mission";
import { openDraftPr } from "./pr";

/** The tree when the mission started: what the whole mission's changes are measured against. */
export { vendorFromLabel };
export const MISSION_BASE_META = "faro.mission.base";

// ── Pure helpers ──────────────────────────────────────────────────────────────────────────────

type Entry = { item: { type: string; text?: string; status?: string; detail?: Record<string, any> }; turnId?: string | null };

/** The shell commands a timeline ran, with their exit codes, oldest first. Secrets masked. */
export function ranCommands(entries: readonly Entry[]): Array<{ command: string; ok: boolean; note?: string }> {
  const out: Array<{ command: string; ok: boolean; note?: string }> = [];
  for (const { item } of entries) {
    const d = item.detail;
    if (item.type !== "tool_call" || !d || d.type !== "shell" || typeof d.command !== "string") continue;
    const failed = item.status === "failed" || (typeof d.exitCode === "number" && d.exitCode !== 0);
    const tail = typeof d.output === "string" ? d.output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-6).join(" ") : "";
    const count = /(\d+)\s+(?:tests?\s+)?(?:passed|passing|pass)\b/i.exec(tail) ?? /(?:passed|pass)[:=\s]+(\d+)/i.exec(tail);
    out.push({ command: redactSecrets(d.command).slice(0, 200), ok: !failed, ...(count && !failed ? { note: `${count[1]} passed` } : {}) });
  }
  return out;
}

/** What the lead is told on its first turn. The contract itself is in its system prompt and in the file. */
export function startPrompt(c: Contract, extra?: string): string {
  return [
    c.goal,
    "",
    `The contract is confirmed and written to ${MISSION_FILE}. Read it, then start milestone 1 and call faro_milestone as you go.`,
    ...(c.captain ? ["You are the Captain: split the milestones across threads with faro_delegate, give each thread the limits, and mark each milestone yourself when its thread is done and you have read its diff."] : []),
    ...(extra?.trim() ? ["", extra.trim()] : []),
  ].join("\n");
}

const KIND_FOR: Record<string, TaskKind> = { plan: "plan", build: "build", debug: "debug", review: "review", ui: "ui", explore: "explore", quick: "quick", test: "build" };

/** What the planner is asked: the goal as milestones, how each "done" is checked, and the limits. */
export function draftPrompt(goal: string, check: string | null): string {
  return [
    "You are Faro's planner. A person wants this done by a coding agent that will work for a while on its own. Read the repository (read-only; run nothing) and draft the contract they will confirm. You change nothing.",
    "",
    "## The goal",
    goal.slice(0, 4000),
    "",
    check ? `The project's own check is \`${check}\`.` : "No project check was found.",
    "",
    "Answer with one JSON object and nothing else:",
    '{"goal":"one line","milestones":[{"text":"what is done at the end of it","kind":"plan|build|debug|review|ui|explore|quick","needs":[1-based numbers of earlier milestones],"files":["paths it works in"],"minutes":N}],',
    '"doneWhen":[{"text":"a fact someone can check","by":"test|checker|log|you","command":"for test only"}],',
    '"limits":[{"kind":"folders|network|merge|messages|env|custom","text":"in plain words","paths":["for folders: where it may write; a folder ends in /"]}]}',
    "3 to 6 milestones, small enough that each ends in something you can show. 3 to 6 done-when facts: test for what a command proves, checker for what a reader of the diff can see, log for what a run's output shows, you for taste or sign-off. Limits that keep it inside the task: where it may write, no merge or push, no real messages, only .env.example may be read.",
  ].join("\n");
}

/** A contract a person can start from when no planner could draft one. */
export function skeleton(goal: string, check: string | null, lead: string, captain: boolean): ContractInput {
  const clip = goal.replace(/\s+/g, " ").trim().slice(0, 140);
  return {
    goal: clip,
    lead,
    captain,
    checker: null,
    checkerLane: null,
    milestones: [
      { text: "Read the code it touches and write down the approach", owner: lead, needs: [], files: [], minutes: null },
      { text: "Build it in small steps, each one tested", owner: lead, needs: [0], files: [], minutes: null },
      { text: "Run the full check and a dry run", owner: lead, needs: [1], files: [], minutes: null },
      { text: "Summarise what changed, and what was left out", owner: lead, needs: [2], files: [], minutes: null },
    ],
    doneWhen: [
      { text: "The project check passes", by: "test", ...(check ? { command: check } : {}) },
      { text: "Nothing outside the limits changed", by: "checker" },
      { text: "Every step is done or marked as not done", by: "checker" },
      { text: "You read the summary", by: "you" },
    ],
    limits: [
      { kind: "folders", text: "Only this project", on: true, paths: ["./"] },
      { kind: "merge", text: "No merge, no push", on: true },
      { kind: "network", text: "Network: package registries only", on: true, allow: ["registries"] },
      { kind: "env", text: "Reads .env.example only", on: true },
    ],
    budget: null,
    checkEach: true,
    stopOnDrift: true,
    commitEach: false,
  };
}

/** The planner's JSON as a contract input, with owners from `owners` (a label per task kind). */
export function draftFrom(text: string | null | undefined, base: ContractInput, owners: Readonly<Record<string, string>>): ContractInput | null {
  const json = /\{[\s\S]*\}/.exec(text ?? "");
  if (!json) return null;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(json[0]) as Record<string, unknown>;
  } catch {
    return null;
  }
  const ms = Array.isArray(o.milestones) ? o.milestones.slice(0, 8) : [];
  const milestones = ms
    .map((m) => {
      const r = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
      const textOf = typeof r.text === "string" ? r.text.trim().slice(0, 300) : "";
      if (!textOf) return null;
      const kind = typeof r.kind === "string" ? (KIND_FOR[r.kind] ?? "build") : "build";
      const needs = Array.isArray(r.needs) ? r.needs.map((n) => Number(n) - 1).filter((n) => Number.isInteger(n) && n >= 0) : [];
      const files = Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === "string").map((f) => f.slice(0, 200)).slice(0, 8) : [];
      const minutes = typeof r.minutes === "number" && r.minutes > 0 ? Math.round(r.minutes) : null;
      return { text: textOf, owner: owners[kind] ?? base.lead ?? "", needs, files, minutes };
    })
    .filter((m): m is NonNullable<typeof m> => !!m);
  if (!milestones.length) return null;
  const doneWhen = (Array.isArray(o.doneWhen) ? o.doneWhen : [])
    .slice(0, 8)
    .map((d) => {
      const r = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
      const t = typeof r.text === "string" ? r.text.trim().slice(0, 300) : "";
      if (!t) return null;
      const by: DoneBy = r.by === "test" || r.by === "checker" || r.by === "log" || r.by === "you" ? r.by : "you";
      return { text: t, by, ...(by === "test" && typeof r.command === "string" && r.command.trim() ? { command: r.command.trim().slice(0, 300) } : {}) };
    })
    .filter((d): d is NonNullable<typeof d> => !!d);
  const limits = (Array.isArray(o.limits) ? o.limits : [])
    .slice(0, 8)
    .map((l) => {
      const r = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
      const t = typeof r.text === "string" ? r.text.trim().slice(0, 200) : "";
      if (!t) return null;
      const kind = r.kind === "folders" || r.kind === "network" || r.kind === "merge" || r.kind === "messages" || r.kind === "env" ? r.kind : "custom";
      const paths = Array.isArray(r.paths) ? r.paths.filter((p): p is string => typeof p === "string" && !!p.trim()).map((p) => p.slice(0, 200)).slice(0, 12) : [];
      return { kind, text: t, on: true, ...(kind === "folders" && paths.length ? { paths } : {}), ...(kind === "network" ? { allow: ["registries"] } : {}) };
    })
    .filter((l): l is NonNullable<typeof l> => !!l && !(l.kind === "folders" && !("paths" in l)));
  const goal = typeof o.goal === "string" && o.goal.trim() ? o.goal.trim().slice(0, 300) : base.goal;
  return { ...base, goal, milestones, doneWhen: doneWhen.length ? doneWhen : base.doneWhen, limits: limits.length ? (limits as ContractInput["limits"]) : base.limits };
}

// ── The daemon side ───────────────────────────────────────────────────────────────────────────

export type MissionAlert = { type: "question" | "finished"; title: string; body: string; key: string };

export type ContractDeps = {
  values: () => Promise<FaroValues | null>;
  /** A push at the right level, when it is the kind you hear about. */
  alert: (paseo: PaseoApi, agent: { id: string; title?: string | null; workspaceId?: string | null; metadata?: Readonly<Record<string, unknown>> | null }, note: MissionAlert) => Promise<void>;
  helper?: typeof runHelper;
  /** Opens the draft PR, from your tap on "Open draft PR". */
  open?: typeof openDraftPr;
  /** "Checked by Faro" for the end of the draft's description: what Faro itself ran and saw on the branch ("" when off or nothing is known). */
  evidence?: (paseo: PaseoApi, cwd: string, agentId: string) => Promise<string>;
  now?: () => number;
};

type HookAgent = { id: string; cwd: string; title?: string | null; workspaceId?: string | null; metadata?: Readonly<Record<string, unknown>> | null; background?: boolean };

const isoNow = (now: () => number) => new Date(now()).toISOString();

/** Metadata values must be plain JSON. */
const plain = <T>(v: T): never => JSON.parse(JSON.stringify(v)) as never;

/** Whether the evidence report itself was written; a bare confirmation before it has no `check` key yet. */
const evidenceWritten = (meta: Readonly<Record<string, unknown>>): boolean => {
  const raw = meta[MISSION_EVIDENCE_META];
  return !!raw && typeof raw === "object" && Object.prototype.hasOwnProperty.call(raw, "check");
};

export class Contracts {
  private readonly deps: ContractDeps;
  private readonly now: () => number;
  /** One metadata write at a time per agent: milestone calls, verdicts and drift cards race otherwise. */
  private chains = new Map<string, Promise<unknown>>();
  /** Turns Faro started itself (a steer to stop, "Back to the plan"): they don't count as you answering in chat. */
  private own = new Map<string, number>();
  private checking = new Set<string>();
  /** The tree each running milestone started from, with untracked files (too big for metadata). */
  private bases = new Map<string, TurnEnd>();
  /** Milestone calls seen this turn, and nudges sent: an agent that forgets is asked once per milestone. */
  private called = new Set<string>();
  private nudged = new Set<string>();
  /** A mission whose evidence report is being written: two triggers must not run the check twice. */
  private finishing = new Set<string>();

  constructor(deps: ContractDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  private chain<T>(agentId: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(agentId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    const settled = next.catch(() => undefined);
    this.chains.set(agentId, settled);
    void settled.then(() => {
      if (this.chains.get(agentId) === settled) this.chains.delete(agentId);
    });
    return next;
  }

  /** One of Faro's own sends failed before it started a turn: give back only that one mark. */
  private dropOwn(agentId: string): void {
    const n = this.own.get(agentId) ?? 0;
    if (n <= 1) this.own.delete(agentId);
    else this.own.set(agentId, n - 1);
  }

  /**
   * An agent is gone (archived, or its mission settled): its per-agent memory goes with it. Without
   * this, a long daemon run keeps a base snapshot (with every untracked hash) and nudge marks for
   * each mission it ever ran. Safe to call while a chain settles: the pending job holds its own
   * references and its cleanup only deletes the map entry if it is still the current one.
   */
  forget(agentId: string): void {
    this.chains.delete(agentId);
    this.own.delete(agentId);
    this.called.delete(agentId);
    this.finishing.delete(agentId);
    const prefix = `${agentId}:`;
    for (const key of [...this.bases.keys()]) if (key.startsWith(prefix)) this.bases.delete(key);
    for (const key of [...this.nudged]) if (key.startsWith(prefix)) this.nudged.delete(key);
    for (const key of [...this.checking]) if (key.startsWith(prefix)) this.checking.delete(key);
  }

  /** Whether a message to this agent starts a turn of its own (it isn't mid-turn). */
  private async isIdle(ref: { refresh(): Promise<{ agent: { status?: string } } | null> }): Promise<boolean> {
    const status = (await ref.refresh().catch(() => null))?.agent.status;
    return status !== "running" && status !== "initializing";
  }

  private async read(paseo: PaseoApi, agentId: string) {
    const ref = paseo.agents.ref(agentId);
    const fresh = (await ref.refresh().catch(() => null))?.agent as
      | { cwd?: string; title?: string | null; workspaceId?: string | null; provider?: string; model?: string | null; metadata?: Record<string, unknown> | null; status?: string; archivedAt?: string | null }
      | undefined;
    // A hard-deleted agent can't come back: drop what only it could have used.
    if (!fresh) this.forget(agentId);
    const meta = fresh?.metadata ?? {};
    return { ref, agent: fresh, contract: contractOf(meta), progress: progressOf(meta), drift: readDrift(meta), meta };
  }

  /** The contract an agent works under: its own, or the one of the Captain that delegated it. */
  async contractFor(paseo: PaseoApi, agent: HookAgent): Promise<{ contract: Contract; leadId: string; own: boolean } | null> {
    const own = contractOf(agent.metadata);
    if (own) return { contract: own, leadId: agent.id, own: true };
    const parentId = agent.metadata?.[DELEGATED_BY];
    if (typeof parentId !== "string") return null;
    // Read fresh: a limit you lifted a moment ago must count at once. A permission request is rare enough.
    const meta = (await paseo.agents.ref(parentId).refresh().catch(() => null))?.agent.metadata as Record<string, unknown> | null | undefined;
    const c = contractOf(meta);
    return c ? { contract: c, leadId: parentId, own: false } : null;
  }

  // ── Starting ──

  /** A starting contract: the planner's draft when one could be had, a plain skeleton otherwise. */
  async draft(paseo: PaseoApi, values: FaroValues | null, input: { prompt: string; cwd: string; captain?: boolean; lead?: string }) {
    const check = (await checkCommand(input.cwd).catch(() => null))?.command ?? null;
    const lead = input.lead ?? "";
    // Settings → Mission contract: a checker per milestone, and whether drift stops the run.
    const base = { ...skeleton(input.prompt, check, lead, !!input.captain), ...(values ? { checkEach: values.checkMilestones, stopOnDrift: values.stopOnDrift } : {}) };
    // Owners: the model the router would pick for each kind of work.
    const owners: Record<string, string> = {};
    for (const kind of ["plan", "build", "debug", "review", "ui", "explore", "quick"] as TaskKind[]) {
      const pick = (await routeNow(paseo, values, { kind }, input.cwd).catch(() => null))?.picks[0];
      if (pick && pick.score > -5) owners[kind] = pick.lane.modelLabel ?? pick.lane.model ?? pick.lane.providerLabel;
    }
    const checkers = await this.checkerOptions(paseo, values, input.cwd, lead);
    const withChecker = { ...base, checker: checkers[0]?.label ?? null, checkerLane: checkers[0]?.lane ?? null, lead: lead || owners.plan || "" };
    const run = await (this.deps.helper ?? runHelper)(paseo, values, { cwd: input.cwd, prompt: draftPrompt(input.prompt, check), title: "Planner · drafting the contract", kind: "plan", timeoutMs: 50_000 });
    const drafted = draftFrom(run.text, withChecker, owners);
    const enforced = !values?.bypassByDefault;
    if (!drafted) {
      const message = run.error ?? "The planner's answer couldn't be read.";
      return { contract: { ...withChecker, milestones: withChecker.milestones.map((m) => ({ ...m, owner: owners.build ?? m.owner })) }, drafted: false, message, checkerOptions: checkers, enforced };
    }
    return { contract: drafted, drafted: true, message: `Drafted by ${run.label ?? "the planner"}. Every line can be edited.`, checkerOptions: checkers, enforced };
  }

  /** Models from other vendors than the lead's, for "Checked by". */
  async checkerOptions(paseo: PaseoApi, values: FaroValues | null, cwd: string, lead: string): Promise<Array<{ label: string; lane: string; vendor: string }>> {
    const leadVendor = lead ? (vendorFromLabel(lead) ?? null) : null;
    const result = await routeNow(paseo, values, { kind: "review", avoidVendors: leadVendor ? [leadVendor] : [], count: 3 }, cwd).catch(() => null);
    return (result?.ranked ?? [])
      .filter((p) => p.score > -5 && (!leadVendor || p.lane.vendor !== leadVendor))
      .slice(0, 4)
      .map((p) => ({ label: p.lane.modelLabel ?? p.lane.model ?? p.lane.providerLabel, lane: p.lane.key, vendor: p.lane.vendor }));
  }

  /** Writes the file, starts the lead with the contract on its metadata. Nothing ran before this. */
  async start(paseo: PaseoApi, values: FaroValues | null, input: { contract: ContractInput; cwd: string; workspaceId: string; prompt?: string }): Promise<{ agentId: string; message: string }> {
    if (!isAbsolute(input.cwd)) throw new Error("The folder must be an absolute path.");
    const contract = readContract({ ...input.contract, id: input.contract.id ?? `m${this.now().toString(36)}`, at: isoNow(this.now) });
    if (!contract) throw new Error("The contract needs a goal and at least one milestone.");
    await mkdir(join(input.cwd, ".faro"), { recursive: true });
    await writeFile(join(input.cwd, MISSION_FILE), formatMission(contract), "utf8");
    const kind: TaskKind = contract.captain ? "plan" : "build";
    const pick = (await routeNow(paseo, values, { kind, ...(contract.lead ? { prefer: contract.lead } : {}) }, input.cwd)).picks[0];
    if (!pick || pick.score <= -5) throw new Error("No model has quota to lead this mission now.");
    const progress = startProgress(contract, isoNow(this.now));
    const base = await snapshotTree(input.cwd).catch(() => null);
    const options = {
      config: pickConfig(pick),
      prompt: startPrompt(contract, input.prompt),
      title: `Mission: ${contract.goal}`.slice(0, 70),
      ...(contract.captain ? { labels: { [LABEL_ROLE]: ROLE_CAPTAIN } } : {}),
      metadata: plain({ ...routeMeta(pick, kind), ...(contract.captain ? { "faro.role": ROLE_CAPTAIN } : {}), [CONTRACT_META]: contract, [MISSION_META]: progress, ...(base ? { [MISSION_BASE_META]: base } : {}) }),
    };
    const agent = await paseo.workspaces.ref(input.workspaceId).agents.create(options as never);
    const ref = paseo.agents.ref(agent.id);
    await ref.timeline.append({ type: "plugin", id: `contract-${contract.id}`, kind: CONTRACT_KIND, version: 1, data: { id: contract.id } }).catch((e: unknown) => console.error("Faro: contract card:", e));
    return { agentId: agent.id, message: `Started on ${laneLabel(pick)}. The contract is in ${MISSION_FILE}.` };
  }

  /** Reads the contract back from the file, for a mission whose metadata was lost (a restarted chain). */
  async fromFile(cwd: string, base?: Pick<Contract, "id" | "checkerLane">): Promise<Contract | null> {
    const md = await readFile(join(cwd, MISSION_FILE), "utf8").catch(() => null);
    return md ? parseMission(md, base) : null;
  }

  // ── Following the work ──

  /** `faro_milestone`: where the lead is. A finished milestone goes to the checker when the contract says so. */
  milestone(paseo: PaseoApi, agent: HookAgent, input: { n: number; status: "start" | "done" | "blocked"; evidence?: string }): Promise<{ text: string; isError?: boolean }> {
    return this.chain(agent.id, async () => {
      const { ref, agent: fresh, contract, progress } = await this.read(paseo, agent.id);
      if (fresh?.archivedAt) {
        this.forget(agent.id);
        return { text: "This mission was archived.", isError: true };
      }
      if (!contract || !progress) return { text: "There is no mission contract on this agent.", isError: true };
      const i = input.n - 1;
      if (i < 0 || i >= progress.ms.length) return { text: `There is no milestone ${input.n}. The contract has ${progress.ms.length}.`, isError: true };
      if (progress.st === "stopped") {
        this.forget(agent.id);
        return { text: "The user stopped this mission. Stop and summarise." };
      }
      if (progress.st === "drift") return { text: "This mission is paused on a drift. Wait for the user." };
      let evidence = input.evidence?.trim() ?? null;
      if (input.status === "done" && !evidence) return { text: "Say what proves it: a command and its result, a file, a log. Then call again.", isError: true };
      // Only a call that moved the mission counts as "said where it is": a rejected one must still get the nudge.
      this.called.add(agent.id);
      if (evidence) evidence = redactSecrets(evidence);
      const { progress: next, needsCheck } = advance(contract, progress, i, input.status, evidence, isoNow(this.now));
      // The tree a milestone starts from, so the checker reads only its own changes.
      const started = next.ms[i]?.s === "run" && progress.ms[i]?.s !== "run";
      if (started && agent.cwd) {
        const snap = await snapshotTree(agent.cwd).catch(() => null);
        if (snap) {
          this.bases.set(`${agent.id}:${i}`, snap);
          next.ms[i] = { ...next.ms[i]!, base: snap.sha };
        }
      }
      await ref.setMetadata({ [MISSION_META]: plain(next) });
      // The base (with every untracked hash) is only needed until the checker reads it. Without a
      // checker the milestone ends here, and the in-memory snapshot must not outlive it.
      if (!needsCheck && next.ms[i]!.s === "done") this.bases.delete(`${agent.id}:${i}`);
      if (input.status === "done" && next.ms[i]!.s !== "wait") {
        await ref.timeline.append({ type: "plugin", id: `milestone-${contract.id}-${i}-${this.now()}`, kind: MILESTONE_KIND, version: 1, data: { index: i, at: isoNow(this.now) } }).catch((e: unknown) => console.error("Faro: milestone card:", e));
      }
      if (needsCheck) {
        void this.check(paseo, agent, i).catch((e) => console.error("Faro: checker:", e));
        return { text: `Milestone ${input.n} is with the checker (${contract.checker}). Carry on with the next one.` };
      }
      if (next.st === "done") void this.finish(paseo, agent).catch((e) => console.error("Faro: mission end:", e));
      const nextOpen = next.ms.findIndex((m) => m.s === "run");
      return { text: input.status === "done" ? (next.st === "done" ? "Every milestone is done. Faro is writing the evidence report; give the user a short summary." : `Milestone ${input.n} done. Next: ${nextOpen + 1}.`) : `Milestone ${input.n} noted.` };
    });
  }

  /** The checker reads milestone `i`'s changes against the contract. Never blocks the mission on its own failure. */
  async check(paseo: PaseoApi, agent: HookAgent, i: number): Promise<void> {
    const key = `${agent.id}:${i}`;
    if (this.checking.has(key)) return;
    this.checking.add(key);
    try {
      const { agent: fresh, contract, meta, progress } = await this.read(paseo, agent.id);
      if (fresh?.archivedAt) {
        this.forget(agent.id);
        return;
      }
      if (!contract || !progress) return;
      const missionBase = readSnapshot(meta[MISSION_BASE_META]);
      const base: string | null = progress.ms[i]?.base && isSha(progress.ms[i]!.base) ? progress.ms[i]!.base! : (missionBase?.sha ?? null);
      let files: string[] = [];
      let diff = "";
      if (base && agent.cwd) {
        const snap = this.bases.get(key) ?? (missionBase && missionBase.sha === base ? missionBase : { sha: base, at: "", untracked: {} });
        const changed = await changedSinceSnapshot(agent.cwd, snap).catch(() => ({ tracked: [] as string[], added: [] as string[] }));
        files = [...new Set([...changed.tracked, ...changed.added])].filter((f) => !f.startsWith(".faro/"));
        diff = redactSecrets(await git(agent.cwd, ["diff", base, "--"]).catch(() => ""));
      }
      const lead = vendorFromLabel(contract.lead) ?? null;
      const run = await (this.deps.helper ?? runHelper)(paseo, await this.deps.values(), {
        cwd: agent.cwd,
        workspaceId: agent.workspaceId ?? null,
        prompt: checkerPrompt(contract, i, diff, files),
        title: `Checker · milestone ${i + 1}`,
        kind: "review",
        avoidVendors: lead ? [lead] : [],
        prefer: contract.checker,
        timeoutMs: 150_000,
      });
      const verdict: Verdict = (run.text && parseVerdict(run.text)) || { v: "note", text: `The checker couldn't read this milestone${run.error ? ` (${run.error.split("\n")[0]})` : ""}. Its work stands, unchecked.` };
      await this.settle(paseo, agent, i, verdict, files);
    } finally {
      this.checking.delete(key);
      // The milestone's untracked hashes can be large and are never read again once the verdict is in.
      this.bases.delete(key);
    }
  }

  /** Writes a verdict: the milestone is done, or the mission stops on a drift. */
  async settle(paseo: PaseoApi, agent: HookAgent, i: number, verdict: Verdict, files: readonly string[] = []): Promise<void> {
    await this.chain(agent.id, async () => {
      const { ref, agent: fresh, contract, progress } = await this.read(paseo, agent.id);
      // An archived agent must not get a verdict card or a fresh drift: the user put it away.
      if (fresh?.archivedAt) {
        this.forget(agent.id);
        return;
      }
      // A checker that returns after the user stopped the mission (or after it was already closed)
      // must not bring it back: its verdict only applies while the mission still runs.
      if (!contract || !progress || progress.st === "stopped" || progress.st === "done") return;
      const next = settleCheck(contract, progress, i, verdict, isoNow(this.now));
      const patch: Record<string, unknown> = { [MISSION_META]: next };
      let drift: Drift | null = null;
      if (next.st === "drift") {
        drift = driftFromVerdict(contract, verdict, i, isoNow(this.now));
        if (files.length) drift = { ...drift, changed: files.slice(0, 4).join(", ") + (files.length > 4 ? ` and ${files.length - 4} more` : "") };
        patch[DRIFT_META] = drift;
      }
      await ref.setMetadata(plain(patch));
      // The verdict is in: the base snapshot will not be read again, drift or not.
      this.bases.delete(`${agent.id}:${i}`);
      await ref.timeline.append({ type: "plugin", id: `milestone-${contract.id}-${i}-${this.now()}`, kind: MILESTONE_KIND, version: 1, data: { index: i, at: isoNow(this.now) } }).catch(() => undefined);
      if (drift) await this.holdOnDrift(paseo, agent, drift, "It left the contract at a milestone");
      else if (next.st === "done") void this.finish(paseo, agent).catch((e) => console.error("Faro: mission end:", e));
    });
  }

  /** The drift card, the stop and the push. `why` is what the push says. */
  private async holdOnDrift(paseo: PaseoApi, agent: HookAgent, drift: Drift, why: string): Promise<void> {
    const ref = paseo.agents.ref(agent.id);
    await ref.timeline.append({ type: "plugin", id: `drift-${drift.at}`, kind: DRIFT_KIND, version: 1, data: { at: drift.at } }).catch((e: unknown) => console.error("Faro: drift card:", e));
    // It stops where it is. Idle or running, this reaches it. An idle agent starts a turn for it (Faro's, not yours);
    // a running one takes it as a steer, which starts none.
    const idle = await this.isIdle(ref);
    if (idle) this.own.set(agent.id, (this.own.get(agent.id) ?? 0) + 1);
    await ref.send(`Stop. ${drift.did[0]!.toUpperCase()}${drift.did.slice(1)}, which the contract limits (${drift.says}). Do nothing else until the user answers.`, { activeTurnBehavior: "steer" }).catch((e: unknown) => {
      if (idle) this.dropOwn(agent.id);
      console.error("Faro: drift stop:", e);
    });
    await this.deps
      .alert(paseo, agent, { type: "question", title: `${agent.title ?? "A mission"} is off the plan`, body: `${why}: ${drift.did}.`, key: `drift:${agent.id}:${drift.at}`.slice(0, 128) })
      .catch((e) => console.error("Faro: drift notice:", e));
  }

  /**
   * `agent.permission.before`: a request that crosses a limit is refused, the way a rule of yours
   * answers one for you. True when it was answered here. With "stop on drift" the mission also
   * pauses on a drift card; without it the agent is only told no.
   */
  async enforce(paseo: PaseoApi, agent: HookAgent, request: { id: string; kind?: string | null; name?: string | null; detail?: unknown; actions?: unknown; input?: unknown }): Promise<boolean> {
    if (request.kind && request.kind !== "tool" && request.kind !== "other") return false;
    const found = await this.contractFor(paseo, agent);
    if (!found) return false;
    const { contract, leadId } = found;
    const lead = leadId === agent.id ? agent : null;
    const progress = lead ? progressOf(lead.metadata) : progressOf((await paseo.agents.ref(leadId).refresh().catch(() => null))?.agent.metadata as Record<string, unknown> | undefined);
    if (progress && (progress.st === "done" || progress.st === "stopped")) return false;
    const shell = shellOf(request as never);
    const file = fileOf(request as never, agent.cwd);
    if (!shell && !file) return false;
    const hit = limitVerdict(contract.limits, { shell, file }, agent.cwd);
    if (!hit) return false;
    const deny = (Array.isArray(request.actions) ? (request.actions as Array<{ id?: unknown; behavior?: unknown }>) : []).find((a) => a?.behavior === "deny" && typeof a.id === "string");
    try {
      await paseo.agents.ref(agent.id).respondToPermission({
        requestId: request.id,
        response: { behavior: "deny", ...(deny ? { selectedActionId: deny.id as string } : {}), message: `Mission limit: ${hit.limit.text}. ${hit.reason} Stop and say what you were trying to do; the user decides.` } as never,
      });
    } catch (e) {
      console.error("Faro: limit deny:", e);
      return false;
    }
    if (contract.stopOnDrift) {
      const cur = progress ? currentMilestone(progress) : -1;
      const drift: Drift = { ...driftFromHit({ ...hit, did: redactSecrets(hit.did) }, cur >= 0 ? cur : null, isoNow(this.now)), state: "open" };
      await this.chain(leadId, async () => {
        const ref = paseo.agents.ref(leadId);
        const fresh = await this.read(paseo, leadId);
        if (readDrift(fresh.meta)?.state === "open") return;
        // The mission may have ended while the request was being answered: don't reopen it as a drift.
        if (fresh.progress && (fresh.progress.st === "done" || fresh.progress.st === "stopped")) return;
        const next = fresh.progress ? { ...fresh.progress, st: "drift" as const } : null;
        await ref.setMetadata(plain({ [DRIFT_META]: drift, ...(next ? { [MISSION_META]: next } : {}) }));
        await this.holdOnDrift(paseo, { ...agent, id: leadId, title: fresh.agent?.title ?? agent.title }, drift, "It asked for something the contract forbids");
      });
    }
    return true;
  }

  /** A turn started. One you started (a plain message) answers an open drift: it is "back to the plan". */
  async turnStarted(paseo: PaseoApi, agent: HookAgent): Promise<void> {
    this.called.delete(agent.id);
    const own = this.own.get(agent.id) ?? 0;
    if (own > 0) {
      this.own.set(agent.id, own - 1);
      return;
    }
    const drift = readDrift(agent.metadata);
    if (!drift || drift.state !== "open") return;
    await this.chain(agent.id, async () => {
      const { ref, progress, drift: cur } = await this.read(paseo, agent.id);
      if (!cur || cur.state !== "open") return;
      await ref.setMetadata(plain({ [DRIFT_META]: { ...cur, state: "back" }, ...(progress ? { [MISSION_META]: resolveDrift(progress, "back", isoNow(this.now)) } : {}) }));
    });
  }

  /**
   * After a turn: files outside the folders (the check for modes that never ask: "checked, not
   * enforced"), and one nudge per milestone when the lead said nothing about where it is.
   */
  async after(paseo: PaseoApi, agent: HookAgent, outcome: string): Promise<void> {
    if (outcome !== "completed" || agent.background) return;
    const { agent: fresh, contract, progress, meta, drift } = await this.read(paseo, agent.id);
    // The 2 s delayed hook can land after the user archived the thread: it has no mission to nudge.
    if (fresh?.archivedAt) {
      this.forget(agent.id);
      return;
    }
    if (!contract || !progress) return;
    if (progress.st !== "run") {
      // A budget stop arrived just before this hook: release the mission's marks. A finished
      // mission is left to `finish`, which is the one serializing its last write.
      if (progress.st === "stopped") this.forget(agent.id);
      return;
    }
    const asks = asksUser(readRecap(meta));
    const base = readSnapshot(meta[MISSION_BASE_META]);
    if (base && agent.cwd && contract.limits.some((l) => l.on && l.kind === "folders")) {
      const changed = await changedSinceSnapshot(agent.cwd, base).catch(() => null);
      const hits = changed ? filesOutside(contract.limits, [...changed.tracked, ...changed.added]) : [];
      const found = driftFromFiles(hits, currentMilestone(progress) >= 0 ? currentMilestone(progress) : null, isoNow(this.now));
      // The same files, already answered, don't raise it again.
      const seen = drift && drift.changed === found?.changed;
      if (found && !seen && contract.stopOnDrift) {
        await this.chain(agent.id, async () => {
          const fresh = await this.read(paseo, agent.id);
          if (fresh.drift?.state === "open" || fresh.progress?.st !== "run") return;
          await fresh.ref.setMetadata(plain({ [DRIFT_META]: found, [MISSION_META]: { ...fresh.progress, st: "drift" } }));
          await this.holdOnDrift(paseo, agent, found, "Changed files outside the limits");
        });
        return;
      }
    }
    // The milestone actually running, not one already with the checker.
    const i = progress.ms.findIndex((m) => m.s === "run");
    const nudgeKey = `${agent.id}:${i}`;
    if (i >= 0 && !asks && !this.called.has(agent.id) && !this.nudged.has(nudgeKey) && progress.ms[i]!.s === "run") {
      this.nudged.add(nudgeKey);
      this.own.set(agent.id, (this.own.get(agent.id) ?? 0) + 1);
      await paseo.agents.ref(agent.id).send(`Faro: say where milestone ${i + 1} stands with faro_milestone (start, done or blocked), with the evidence.`).catch(() => this.dropOwn(agent.id));
    }
  }

  // ── Drift card actions ──

  async driftAct(paseo: PaseoApi, agentId: string, action: "back" | "allow" | "stop"): Promise<{ ok: boolean; message: string }> {
    return this.chain(agentId, async () => {
      const { ref, contract, progress, drift } = await this.read(paseo, agentId);
      if (!contract || !progress || !drift) return { ok: false, message: "There is no drift to answer." };
      if (drift.state !== "open") return { ok: false, message: "That was already answered." };
      const at = isoNow(this.now);
      const patch: Record<string, unknown> = {};
      let steer: string;
      let behavior: "steer" | "interrupt" = "steer";
      if (action === "stop") {
        patch[DRIFT_META] = { ...drift, state: "stopped" };
        patch[MISSION_META] = resolveDrift(progress, "stop", at);
        steer = STEER_STOP;
        behavior = "interrupt";
      } else if (action === "allow") {
        if (!drift.allow || drift.limit === null) return { ok: false, message: "There is nothing to allow here." };
        const next = allowForMission(contract, drift.limit, drift.allow);
        patch[CONTRACT_META] = next;
        patch[DRIFT_META] = { ...drift, state: "allowed" };
        patch[MISSION_META] = resolveDrift(progress, "allow", at);
        steer = steerAllowed(drift.allow);
        const cwd = (await ref.refresh().catch(() => null))?.agent.cwd;
        if (cwd) await writeFile(join(cwd, MISSION_FILE), formatMission(next), "utf8").catch(() => undefined);
      } else {
        patch[DRIFT_META] = { ...drift, state: "back" };
        patch[MISSION_META] = resolveDrift(progress, "back", at);
        steer = STEER_BACK;
      }
      await ref.setMetadata(plain(patch));
      const idle = await this.isIdle(ref);
      if (idle) this.own.set(agentId, (this.own.get(agentId) ?? 0) + 1);
      await ref.send(steer, { activeTurnBehavior: behavior }).catch((e: unknown) => {
        if (idle) this.dropOwn(agentId);
        throw e;
      });
      // The mission is over (or paused no more): its per-agent memory goes now, not at restart.
      if (action === "stop") this.forget(agentId);
      return { ok: true, message: action === "stop" ? "Stopped the mission." : action === "allow" ? `Allowed ${drift.allow} for this mission.` : "Back to the plan." };
    });
  }

  /** Lifts or restores one limit while the mission runs. */
  async setLimit(paseo: PaseoApi, agentId: string, index: number, on: boolean): Promise<{ ok: boolean; message: string }> {
    return this.chain(agentId, async () => {
      const { ref, contract, agent } = await this.read(paseo, agentId);
      if (!contract || !contract.limits[index]) return { ok: false, message: "There is no such limit." };
      const next: Contract = { ...contract, limits: contract.limits.map((l, i) => (i === index ? { ...l, on } : l)) };
      await ref.setMetadata({ [CONTRACT_META]: plain(next) });
      if (agent?.cwd) await writeFile(join(agent.cwd, MISSION_FILE), formatMission(next), "utf8").catch(() => undefined);
      return { ok: true, message: on ? "Limit back on." : "Limit lifted for this mission." };
    });
  }

  // ── The evidence report ──

  /** Mission over: the report card, and a push. Runs your trusted check, and only that. */
  async finish(paseo: PaseoApi, agent: HookAgent): Promise<void> {
    // A milestone's last verdict and a finishing checker can both land here; the check runs once.
    if (this.finishing.has(agent.id)) return;
    this.finishing.add(agent.id);
    try {
      const { ref, agent: first, contract, progress, meta } = await this.read(paseo, agent.id);
      if (first?.archivedAt) {
        this.forget(agent.id);
        return;
      }
      if (!contract || !progress || progress.st !== "done" || evidenceWritten(meta)) {
        // Stopped or already reported: the mission is over, so nothing else needs its per-agent marks.
        if (progress?.st === "done" || progress?.st === "stopped") this.forget(agent.id);
        return;
      }
      let check: { ok: boolean; command: string; at: string } | null = null;
      if (agent.cwd && contract.doneWhen.some((d) => d.by === "test")) {
        const runnable = await runnableCheck(agent.cwd).catch(() => null);
        if (runnable) {
          const run = await runCheck(agent.cwd).catch(() => null);
          if (run?.command) check = { ok: run.ok, command: run.command, at: isoNow(this.now) };
        }
      }
      // The check took time: don't report a mission the user stopped meanwhile, and keep a
      // confirmation that landed while it ran. Another trigger that finished first wins. This
      // last read-and-write shares the agent's chain with a confirmation tap, so neither can
      // overwrite the other's `check`/`confirmed` with a snapshot read before it.
      let at: string | null = null;
      const wrote = await this.chain(agent.id, async () => {
        const fresh = await this.read(paseo, agent.id);
        if (fresh.agent?.archivedAt) {
          this.forget(agent.id);
          return false;
        }
        if (fresh.progress?.st !== "done") {
          if (fresh.progress?.st === "stopped") this.forget(agent.id);
          return false;
        }
        if (evidenceWritten(fresh.meta)) return false;
        const stored = (fresh.meta[MISSION_EVIDENCE_META] ?? {}) as { confirmed?: number[] };
        const confirmed = Array.isArray(stored.confirmed) ? stored.confirmed : [];
        at = isoNow(this.now);
        await ref.setMetadata(plain({ [MISSION_EVIDENCE_META]: { at, check, confirmed } }));
        return true;
      });
      if (!wrote || !at) return;
      await ref.timeline.append({ type: "plugin", id: `mission-evidence-${contract.id}`, kind: MISSION_EVIDENCE_KIND, version: 1, data: { at } }).catch((e: unknown) => console.error("Faro: evidence card:", e));
      const items = await this.evidence(paseo, agent.id);
      const n = evidenceCounts(items);
      await this.deps
        .alert(paseo, agent, { type: "finished", title: `Mission done: ${contract.goal}`.slice(0, 120), body: `${n.ok} of ${n.total} confirmed${n.no ? `, ${n.no} not confirmed` : ""}${n.you ? `, ${n.you} for you` : ""}.`, key: `mission-done:${agent.id}` })
        .catch((e) => console.error("Faro: mission notice:", e));
      this.forget(agent.id);
    } finally {
      this.finishing.delete(agent.id);
    }
  }

  /** The report as it stands: each done-when against what is on record. */
  async evidence(paseo: PaseoApi, agentId: string): Promise<EvItem[]> {
    const { contract, progress, meta } = await this.read(paseo, agentId);
    if (!contract) return [];
    const stored = (meta[MISSION_EVIDENCE_META] ?? {}) as { check?: EvidenceFacts["check"]; confirmed?: number[] };
    let ran: EvidenceFacts["ran"] = [];
    try {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 400 });
      ran = ranCommands(page.entries as unknown as Entry[]);
    } catch {
      // The report still says what it knows.
    }
    const last = meta[CHECK_META] as { ok?: boolean; command?: string; at?: string } | undefined;
    const check = stored.check ?? (last && typeof last.command === "string" ? { ok: last.ok === true, command: last.command, at: String(last.at ?? "") } : null);
    return evidenceOf(contract, progress, { check, ran, evidence: (progress?.ms ?? []).map((m) => m.evidence ?? ""), confirmed: Array.isArray(stored.confirmed) ? stored.confirmed : [] });
  }

  async evidenceAct(paseo: PaseoApi, agentId: string, action: "read" | "proof" | "confirm" | "pr", index?: number, all?: boolean): Promise<{ items: EvItem[]; message: string; url?: string }> {
    const { ref, contract } = await this.read(paseo, agentId);
    if (!contract) return { items: [], message: "There is no mission here." };
    if (action === "proof") {
      if (index === undefined || !contract.doneWhen[index]) return { items: await this.evidence(paseo, agentId), message: "Pick one to ask about." };
      await ref.send(proofRequest(contract, index));
      return { items: await this.evidence(paseo, agentId), message: "Asked for the proof." };
    }
    if (action === "confirm") {
      // A confirmation tap and the mission's final report can land together. Serialize them and
      // re-read the evidence record just before writing, so this never overwrites the report's
      // `check` (or another tap's `confirmed`) with a snapshot taken before it.
      return this.chain(agentId, async () => {
        const fresh = await this.read(paseo, agentId);
        if (!fresh.contract) return { items: [], message: "There is no mission here." };
        if (index !== undefined && !fresh.contract.doneWhen[index]) {
          return { items: await this.evidence(paseo, agentId), message: "Pick one to confirm." };
        }
        const items = await this.evidence(paseo, agentId);
        // "Confirm the rest" settles what is yours and what wasn't proved; one item settles only itself.
        const pick = index !== undefined ? [index] : items.flatMap((x, i) => (x.state === "you" || (all && x.state === "no") ? [i] : []));
        const latest = ((await fresh.ref.refresh().catch(() => null))?.agent.metadata ?? {}) as Record<string, unknown>;
        const stored = (latest[MISSION_EVIDENCE_META] ?? {}) as { at?: string; confirmed?: number[] };
        const confirmed = [...new Set([...(Array.isArray(stored.confirmed) ? stored.confirmed : []), ...pick])].sort((a, b) => a - b);
        await fresh.ref.setMetadata(plain({ [MISSION_EVIDENCE_META]: { ...stored, at: stored.at ?? isoNow(this.now), confirmed } }));
        return { items: await this.evidence(paseo, agentId), message: pick.length ? "Confirmed." : "Nothing left to confirm." };
      });
    }
    if (action === "pr") {
      const cwd = (await ref.refresh().catch(() => null))?.agent.cwd;
      if (!cwd) return { items: await this.evidence(paseo, agentId), message: "This agent has no folder." };
      const head = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim();
      const upstream = (await git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).catch(() => "")).trim().replace(/^origin\//, "") || "main";
      if (!head || head === "HEAD") return { items: await this.evidence(paseo, agentId), message: "Not on a branch: switch to one first." };
      // Never a trunk branch (main, master, develop, trunk…): a draft needs its own. Same rule as the PR chips.
      if (head === upstream || !hasOwnBranch(head)) return { items: await this.evidence(paseo, agentId), message: `You're on ${head}: switch to a branch for this mission first.` };
      const items = await this.evidence(paseo, agentId);
      // "Checked by Faro" under the mission's own list, when the setting is on and Faro knows something.
      const proof = ((await this.deps.evidence?.(paseo, cwd, agentId).catch(() => "")) ?? "").trim();
      const body = [`Mission: ${contract.goal}`, "", "Done when:", ...contract.doneWhen.map((d, i) => `- [${items[i]?.state === "ok" ? "x" : " "}] ${d.text}${items[i] ? ` — ${items[i]!.detail}` : ""}`), ...(proof ? ["", proof] : [])].join("\n");
      const made = await (this.deps.open ?? openDraftPr)({ cwd, base: upstream, head, title: `Mission: ${contract.goal}`.slice(0, 120), body, push: true });
      return { items, message: `Opened draft #${made.number}.`, url: made.url };
    }
    return { items: await this.evidence(paseo, agentId), message: "" };
  }
}

/** The mission lead's tool: where it is, with the evidence. */
export function missionTools(contracts: Contracts): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "faro_milestone",
      title: "Mission milestone",
      description:
        "Tell Faro where you are in the mission contract. Call with status start when you begin a milestone, and done when it is finished, with the evidence: a command and its result, a file, a log. blocked when something stops you. A checker reads each finished milestone.",
      input: z.object({
        n: z.number().int().min(1).max(12).describe("Milestone number, from 1, as in the contract"),
        status: z.enum(["start", "done", "blocked"]),
        evidence: z.string().max(600).optional().describe("What proves it, for done: the command and what it printed, or the file"),
      }),
      async execute(input, { agent, paseo }) {
        return contracts.milestone(paseo, agent as unknown as HookAgent, input);
      },
    }),
  ];
}
