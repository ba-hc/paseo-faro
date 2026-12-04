/**
 * The handoff sheet: hand a thread to a fresh one with a note you checked. The sheet opens with
 * what Faro can read without a model (the thread's first request, its plan and recap, the files
 * it changed), you edit it and pick the model, and only then does the new thread start. Nothing
 * runs before your tap, no helper is spawned, and the old thread stays as it was, for reference.
 * ("Restart fresh" keeps working as before for those who use `/restart`'s older path.)
 */
import type { PaseoApi } from "./paseo";
import { BYPASS_MODES, DELEGATED_BY, DELEGATION_KIND, HANDOFF_TO_META, LABEL_ROLE, ROUTE_META, type FaroValues } from "../shared/contracts";
import { planTasks } from "../shared/plan";
import { readRecap, type Recap } from "../shared/recap";
import { billingOf, costsExtra } from "../shared/billing";
import { laneLabel, pickConfig, type TaskKind } from "../shared/router";
import { HANDOFF_KIND, handoffPromptFrom, type handoffPrepare } from "../shared/turns";
import type { z } from "zod";
import { readPlan } from "./actions";
import { routeMeta, routeNow } from "./fleet";
import { gitSummary } from "./git";
import { insights } from "./insights";
import { contextOf, paidRefusal } from "./limits";

type Prepared = z.output<typeof handoffPrepare.output>;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The goal as one editable line: the first paragraph of the first request. */
export function goalLine(text: string | null | undefined): string {
  const first = (text ?? "").trim().split(/\r?\n\s*\r?\n/)[0] ?? "";
  return clip(oneLine(first), 300);
}

/**
 * What is done so far: the plan's ticked steps when there is a plan, otherwise the recap's gist
 * and the first lines of the last answer. Short lines, no more than eight.
 */
export function doneLines(plan: string | null, recap: Recap | null, answer: string | null): string[] {
  const ticked = plan ? planTasks(plan).filter((t) => t.done).map((t) => clip(oneLine(t.text), 160)) : [];
  if (ticked.length) return ticked.slice(-8);
  const sentences = (recap?.gist ?? "")
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => oneLine(s.replace(/^[-*•]\s*/, "")))
    .filter((s) => s.length > 3);
  if (sentences.length) return sentences.slice(0, 4).map((s) => clip(s, 160));
  const lines = (answer ?? "")
    .split(/\r?\n/)
    .map((l) => oneLine(l.replace(/^[-*•#>\s]+/, "")))
    .filter((l) => l.length > 12 && !/^```/.test(l));
  return lines.slice(0, 3).map((l) => clip(l, 160));
}

/** What comes next: the agent's own "Next:" line, else the plan's first open step. */
export function nextLine(plan: string | null, recap: Recap | null): string {
  if (recap?.next?.trim()) return clip(oneLine(recap.next), 300);
  const open = plan ? planTasks(plan).find((t) => !t.done) : null;
  return open ? clip(oneLine(open.text), 300) : "";
}

type Snap = {
  id: string;
  title?: string | null;
  cwd: string;
  workspaceId?: string | null;
  parentAgentId?: string | null;
  provider: string;
  model?: string | null;
  status?: string;
  thinkingOptionId?: string | null;
  currentModeId?: string | null;
  labels?: Record<string, string> | null;
  metadata?: Record<string, unknown> | null;
};

const CARRIED = [ROUTE_META.kind, DELEGATED_BY, "faro.role"];

export type HandoffDeps = {
  values: () => Promise<FaroValues | null>;
  /** After the new thread exists: logs the switch. A failure in it never undoes the handoff. */
  afterHandoff?: (info: { paseo: PaseoApi; from: Snap; childId: string; lane: string; promptChars: number }) => void | Promise<void>;
};

type StartInput = { agentId: string; goal: string; done: string[]; next: string; files: string[]; lane?: string };

export class Handoffs {
  private readonly deps: HandoffDeps;
  /** Agents with a start in flight, reserved before the first await so a double tap can't start two threads. */
  private starting = new Set<string>();

  constructor(deps: HandoffDeps) {
    this.deps = deps;
  }

  private async snap(paseo: PaseoApi, agentId: string): Promise<Snap> {
    const s = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as Snap | undefined;
    if (!s) throw new Error("That agent is gone.");
    return { ...s, id: agentId };
  }

  /** What the sheet opens with. No model is called. */
  async prepare(paseo: PaseoApi, agentId: string): Promise<Prepared> {
    const snap = await this.snap(paseo, agentId);
    const values = await this.deps.values();
    const [ctx, plan, git, routed] = await Promise.all([
      contextOf(paseo, agentId),
      readPlan(snap.cwd).catch(() => null),
      gitSummary(snap.cwd).catch(() => null),
      routeNow(paseo, values, { kind: kindOf(snap), count: 6 }, snap.cwd).catch(() => null),
    ]);
    const recap = readRecap(snap.metadata);
    const own = snap.model && !snap.provider.includes("/") ? `${snap.provider}/${snap.model}` : snap.provider;
    // A model that bills extra credits is not offered here unless Paid credits is Allowed: the sheet has no "This spends money" step.
    const picks = (routed?.ranked ?? []).filter((p) => p.score > -5 && (values?.paidCredits === "allowed" || !costsExtra(billingOf(p.lane))));
    const same = picks.find((p) => p.lane.key === own || p.lane.key === snap.provider);
    const lanes = [
      { key: own, label: same?.lane.modelLabel ?? snap.model ?? snap.provider, vendor: same?.lane.vendor ?? "other", current: true },
      ...picks.filter((p) => p !== same).slice(0, 5).map((p) => ({ key: p.lane.key, label: laneLabel(p), vendor: p.lane.vendor, current: false })),
    ];
    return {
      title: snap.title?.trim() || agentId.slice(0, 8),
      goal: goalLine(ctx.goal),
      done: doneLines(plan, recap, ctx.answer),
      next: nextLine(plan, recap),
      files: (git?.files ?? []).map((f) => f.path).slice(0, 40),
      lanes,
      busy: snap.status === "running" || snap.status === "initializing",
    };
  }

  /** Starts the new thread from the sheet as you edited it. */
  async start(paseo: PaseoApi, input: StartInput): Promise<{ ok: boolean; message: string; agentId: string | null }> {
    // The check and the reservation are synchronous: a second tap cannot get past the first await.
    if (this.starting.has(input.agentId)) return { ok: false, message: "Handoff is already starting.", agentId: null };
    this.starting.add(input.agentId);
    try {
      return await this.startNow(paseo, input);
    } finally {
      this.starting.delete(input.agentId);
    }
  }

  private async startNow(paseo: PaseoApi, input: StartInput): Promise<{ ok: boolean; message: string; agentId: string | null }> {
    const snap = await this.snap(paseo, input.agentId);
    if (snap.status === "running" || snap.status === "initializing") return { ok: false, message: "It's working. Wait for the turn to end, or stop it first.", agentId: null };
    const values = await this.deps.values();
    const own = snap.model && !snap.provider.includes("/") ? `${snap.provider}/${snap.model}` : snap.provider;
    let config: { provider: string; thinkingOptionId?: string; modeId?: string };
    let route: Record<string, string> = {};
    let lane = snap.model ?? snap.provider;
    if (input.lane && input.lane !== own && input.lane !== snap.provider) {
      const kind = kindOf(snap);
      const pick = (await routeNow(paseo, values, { kind, count: 8 }, snap.cwd)).ranked.find((p) => p.lane.key === input.lane);
      if (!pick || pick.score <= -5) return { ok: false, message: "That model has no quota now. Pick another.", agentId: null };
      const refusal = paidRefusal(billingOf(pick.lane), values?.paidCredits ?? "ask", false, values?.paidCredits === "allowed");
      if (refusal) return { ok: false, message: refusal, agentId: null };
      const picked = pickConfig(pick);
      const fromBase = snap.provider.split("/")[0] ?? snap.provider;
      const toBase = picked.provider.split("/")[0] ?? picked.provider;
      // A full-access chat stays full access on another vendor; other modes don't translate.
      const bypass = !!snap.currentModeId && snap.currentModeId === BYPASS_MODES[fromBase] && BYPASS_MODES[toBase];
      config = { ...picked, ...(bypass ? { modeId: BYPASS_MODES[toBase] } : {}) };
      route = routeMeta(pick, kind);
      lane = laneLabel(pick);
    } else {
      config = { provider: own, ...(snap.thinkingOptionId ? { thinkingOptionId: snap.thinkingOptionId } : {}), ...(snap.currentModeId ? { modeId: snap.currentModeId } : {}) };
      const carriedRoute = [ROUTE_META.lane, ROUTE_META.why].flatMap((k) => (typeof snap.metadata?.[k] === "string" ? [[k, snap.metadata![k] as string] as const] : []));
      route = Object.fromEntries(carriedRoute);
    }
    const title = snap.title?.trim() || input.agentId.slice(0, 8);
    const prompt = handoffPromptFrom({ title, cwd: snap.cwd, goal: input.goal, done: input.done, next: input.next, files: input.files });
    const carried: Record<string, string> = {};
    for (const key of CARRIED) {
      const v = snap.metadata?.[key];
      if (typeof v === "string") carried[key] = v;
    }
    const role = snap.labels?.[LABEL_ROLE];
    const options = {
      config,
      prompt,
      title: `Handoff · ${title}`.slice(0, 70),
      ...(snap.parentAgentId ? { parent: snap.parentAgentId } : {}),
      ...(role ? { labels: { [LABEL_ROLE]: role } } : {}),
      metadata: { ...carried, ...route, "faro.handoff.from": input.agentId },
    };
    const child = snap.workspaceId ? await paseo.workspaces.ref(snap.workspaceId).agents.create(options) : await paseo.agents.create({ ...options, cwd: snap.cwd });
    const old = paseo.agents.ref(input.agentId);
    await old.setMetadata({ [HANDOFF_TO_META]: { to: child.id, limitAt: null } }).catch(() => undefined);
    await old.timeline
      .append({ type: "plugin", id: `handoff-${child.id}`, kind: DELEGATION_KIND, version: 1, data: { childId: child.id, title: `Handed off to ${lane}`, provider: config.provider, role: role ?? null, route: "From the handoff sheet" } })
      .catch((e: unknown) => console.error("Faro: handoff card:", e));
    await paseo.agents
      .ref(child.id)
      .timeline.append({
        type: "plugin",
        id: `handoff-from-${child.id}`,
        kind: HANDOFF_KIND,
        version: 1,
        data: { fromId: input.agentId, title, goal: input.goal, done: input.done, next: input.next, files: input.files },
      })
      .catch((e: unknown) => console.error("Faro: handoff note:", e));
    insights.record("handoffs");
    try {
      await this.deps.afterHandoff?.({ paseo, from: snap, childId: child.id, lane, promptChars: prompt.length });
    } catch (error) {
      console.error("Faro: handoff log:", error);
    }
    return { ok: true, message: `Handed off to ${lane}. The old thread stays for reference.`, agentId: child.id };
  }
}

function kindOf(snap: Snap): TaskKind {
  const k = snap.metadata?.[ROUTE_META.kind];
  return typeof k === "string" ? (k as TaskKind) : "build";
}
