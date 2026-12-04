/**
 * 1.25 Swimlane: the 3-layer orchestration drawn as a Gantt. You hand a job to the main session, the
 * main session hands it to an isolated orchestrator and sleeps, the orchestrator fans it out to workers
 * (build, checks, reviews, one fix), and the main session wakes once, when the orchestrator ends.
 *
 * Pure: it reads agent snapshots (as `paseo.agents.list()` returns them) and their metadata. No node:*,
 * no server/ or client/ code, so the daemon builds it and the app could too.
 */

import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { DELEGATED_BY, ROUTE_META, isOrchestratorAgent } from "./contracts";

export const SWIMLANE_LAYERS = ["user", "main", "orchestrator", "worker"] as const;
export const SWIMLANE_PHASES = ["brief", "build", "wait", "check", "review", "fix", "done"] as const;

export const swimlaneSpan = z.object({
  id: z.string(),
  parentId: z.string().nullable().optional(),
  layer: z.enum(SWIMLANE_LAYERS),
  label: z.string(),
  model: z.string().optional(),
  kind: z.string().optional(),
  phase: z.enum(SWIMLANE_PHASES),
  startMs: z.number(),
  endMs: z.number().nullable(),
  status: z.enum(["running", "done", "error"]),
  files: z.array(z.string()).optional(),
  /** On the main session's span that starts when the orchestrator's one wake-up reached it. */
  wakeup: z.boolean().optional(),
  /** On the orchestrator: how many fix workers it started. */
  fixCount: z.number().optional(),
});

export const swimlaneSnapshot = z.object({
  /** The orchestrator's id: one snapshot per orchestrated job. */
  rootId: z.string(),
  title: z.string(),
  startedAt: z.number(),
  nowMs: z.number(),
  elapsedMs: z.number(),
  workerCount: z.number(),
  /** Wake-ups the main session got from this job: 0 while the orchestrator runs, then 1. */
  wakeups: z.number(),
  spans: z.array(swimlaneSpan),
});

export type SwimlaneLayer = (typeof SWIMLANE_LAYERS)[number];
export type SwimlanePhase = (typeof SWIMLANE_PHASES)[number];
export type SwimlaneSpan = z.output<typeof swimlaneSpan>;
export type SwimlaneSnapshot = z.output<typeof swimlaneSnapshot>;

/** The newest orchestrated jobs one read returns besides the one asked for. */
export const SWIMLANE_RECENT_MAX = 5;

/** The Swimlane panel's read: one job (`rootId`, or the newest), and the recent ones, in a workspace or anywhere. */
export const swimlaneRead = defineRpc({
  name: "faro.swimlane",
  input: z.object({ workspaceId: z.string().max(200).optional(), rootId: z.string().max(200).optional() }),
  output: z.object({ snapshot: swimlaneSnapshot.nullable(), recent: z.array(swimlaneSnapshot).max(SWIMLANE_RECENT_MAX) }),
});

/** What the builder reads of an agent: the fields `paseo.agents.list()` entries carry. */
export type SwimlaneAgent = {
  id: string;
  title?: string | null;
  provider?: string | null;
  model?: string | null;
  status?: string | null;
  createdAt?: string | number | null;
  updatedAt?: string | number | null;
  archivedAt?: string | null;
  parentAgentId?: string | null;
  workspaceId?: string | null;
  labels?: Readonly<Record<string, unknown>> | null;
  metadata?: Readonly<Record<string, unknown>> | null;
};

function ms(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/** Paseo's agent status as a span's: working, finished, or failed. */
function statusOf(agent: SwimlaneAgent): SwimlaneSpan["status"] {
  if (agent.status === "error") return "error";
  if (!agent.archivedAt && (agent.status === "running" || agent.status === "initializing")) return "running";
  return "done";
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** The model a span names: the lane Faro routed it to, else provider/model. */
function modelOf(agent: SwimlaneAgent): string | undefined {
  return str(agent.metadata?.[ROUTE_META.lane]) ?? ([agent.provider, agent.model].filter(Boolean).join("/") || undefined);
}

/** What a worker does, read from its kind and title: a review, the checks, a fix, or the build. */
export function workerPhase(agent: SwimlaneAgent): SwimlanePhase {
  const kind = str(agent.metadata?.[ROUTE_META.kind]);
  const title = `${agent.title ?? ""}`.toLowerCase();
  if (kind === "review" || /\breview/.test(title)) return "review";
  if (/\bfix(es|ing)?\b|\brepair\b/.test(title)) return "fix";
  if (/\bchecks?\b|\btests?\b|\bverify\b/.test(title)) return "check";
  return "build";
}

function endOf(agent: SwimlaneAgent, status: SwimlaneSpan["status"], start: number): number | null {
  if (status === "running") return null;
  return Math.max(start, ms(agent.updatedAt) ?? ms(agent.archivedAt) ?? start);
}

/** Every orchestrator in the list, newest first. */
function orchestratorsOf(agents: readonly SwimlaneAgent[]): SwimlaneAgent[] {
  return agents.filter((a) => isOrchestratorAgent(a.metadata, a.labels)).sort((a, b) => (ms(b.createdAt) ?? 0) - (ms(a.createdAt) ?? 0));
}

/** One orchestrated job's swimlane. */
function snapshotOf(orch: SwimlaneAgent, agents: readonly SwimlaneAgent[], now: number): SwimlaneSnapshot {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const mainId = str(orch.metadata?.[DELEGATED_BY]) ?? orch.parentAgentId ?? null;
  const main = mainId ? byId.get(mainId) : undefined;
  const orchStart = ms(orch.createdAt) ?? now;
  const orchStatus = statusOf(orch);
  const orchEnd = endOf(orch, orchStatus, orchStart);
  const workers = agents
    .filter((a) => a.id !== orch.id && (str(a.metadata?.[DELEGATED_BY]) === orch.id || a.parentAgentId === orch.id))
    .sort((a, b) => (ms(a.createdAt) ?? 0) - (ms(b.createdAt) ?? 0));

  const spans: SwimlaneSpan[] = [];
  const mainStart = Math.min(ms(main?.createdAt) ?? orchStart, orchStart);
  const userId = `user:${mainId ?? orch.id}`;
  const mainSpanId = mainId ?? `main:${orch.id}`;
  // You: the request you gave the main session, until it handed the job on.
  spans.push({ id: userId, parentId: null, layer: "user", label: "You", phase: "brief", startMs: mainStart, endMs: orchStart, status: "done" });
  // The main session: briefing the orchestrator, then asleep (no turns, no steers) until the one wake-up.
  spans.push({
    id: mainSpanId,
    parentId: userId,
    layer: "main",
    label: main?.title?.trim() || "Main session",
    ...(main && modelOf(main) ? { model: modelOf(main)! } : {}),
    phase: orchStatus === "running" ? "wait" : "done",
    startMs: mainStart,
    endMs: orchEnd,
    status: orchStatus === "error" ? "error" : orchStatus === "running" ? "running" : "done",
  });

  // The orchestrator's own phase: what its workers are doing, or done.
  const running = workers.filter((w) => statusOf(w) === "running").map(workerPhase);
  const orchPhase: SwimlanePhase =
    orchStatus !== "running"
      ? "done"
      : running.includes("fix")
        ? "fix"
        : running.includes("review")
          ? "review"
          : running.includes("check")
            ? "check"
            : running.length
              ? "wait"
              : workers.length
                ? "check"
                : "brief";
  const fixCount = workers.filter((w) => workerPhase(w) === "fix").length;
  const orchModel = modelOf(orch);
  spans.push({
    id: orch.id,
    parentId: mainSpanId,
    layer: "orchestrator",
    label: orch.title?.trim() || "Orchestrator",
    ...(orchModel ? { model: orchModel } : {}),
    kind: "orchestrate",
    phase: orchPhase,
    startMs: orchStart,
    endMs: orchEnd,
    status: orchStatus,
    ...(fixCount ? { fixCount } : {}),
  });

  for (const w of workers) {
    const start = ms(w.createdAt) ?? orchStart;
    const status = statusOf(w);
    const files = Array.isArray(w.metadata?.["faro.files"]) ? (w.metadata["faro.files"] as unknown[]).filter((f): f is string => typeof f === "string").slice(0, 20) : [];
    const model = modelOf(w);
    const kind = str(w.metadata?.[ROUTE_META.kind]);
    spans.push({
      id: w.id,
      parentId: orch.id,
      layer: "worker",
      label: w.title?.trim() || w.id.slice(0, 8),
      ...(model ? { model } : {}),
      ...(kind ? { kind } : {}),
      phase: status === "running" ? workerPhase(w) : "done",
      startMs: start,
      endMs: endOf(w, status, start),
      status,
      ...(files.length ? { files } : {}),
    });
  }

  // The one wake-up: once the orchestrator ended, the main session runs again on its summary.
  let wakeups = 0;
  if (orchStatus !== "running" && orchEnd !== null) {
    wakeups = 1;
    const mainStatus = main ? statusOf(main) : "done";
    const mainLast = ms(main?.updatedAt);
    spans.push({
      id: `wake:${orch.id}`,
      parentId: mainSpanId,
      layer: "main",
      label: "Wake-up: final summary",
      phase: mainStatus === "running" ? "review" : "done",
      startMs: orchEnd,
      endMs: mainStatus === "running" ? null : Math.max(orchEnd, mainLast ?? orchEnd),
      status: mainStatus,
      wakeup: true,
    });
  }

  const startedAt = Math.min(...spans.map((s) => s.startMs));
  const live = spans.some((s) => s.endMs === null);
  const lastEnd = Math.max(...spans.map((s) => s.endMs ?? now));
  return {
    rootId: orch.id,
    title: orch.title?.trim() || main?.title?.trim() || "Orchestrated job",
    startedAt,
    nowMs: now,
    elapsedMs: Math.max(0, (live ? now : lastEnd) - startedAt),
    workerCount: workers.length,
    wakeups,
    spans,
  };
}

/**
 * The swimlane of one orchestrated job: `rootId` names the orchestrator, or a main session (its newest
 * orchestrator), or a worker (its orchestrator); without it, the newest job. Null when there is none.
 */
export function buildSwimlane(agents: readonly SwimlaneAgent[], now: number, rootId?: string | null): SwimlaneSnapshot | null {
  const orchestrators = orchestratorsOf(agents);
  if (!orchestrators.length) return null;
  let orch: SwimlaneAgent | undefined = orchestrators[0];
  if (rootId) {
    const hit = agents.find((a) => a.id === rootId);
    if (hit && isOrchestratorAgent(hit.metadata, hit.labels)) orch = hit;
    else {
      const parent = hit ? (str(hit.metadata?.[DELEGATED_BY]) ?? hit.parentAgentId ?? null) : null;
      orch = orchestrators.find((o) => o.id === parent) ?? orchestrators.find((o) => str(o.metadata?.[DELEGATED_BY]) === rootId);
    }
    if (!orch) return null;
  }
  return snapshotOf(orch!, agents, now);
}

/** The newest orchestrated jobs, newest first, at most `limit`. */
export function recentSwimlanes(agents: readonly SwimlaneAgent[], now: number, limit = SWIMLANE_RECENT_MAX): SwimlaneSnapshot[] {
  return orchestratorsOf(agents)
    .slice(0, Math.max(0, limit))
    .map((o) => snapshotOf(o, agents, now));
}
