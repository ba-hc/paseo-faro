import type { PaseoApi } from "./paseo";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { DELEGATED_BY, ROUTE_META, taskKind, type FaroValues, type RoutePickOut } from "../shared/contracts";
import {
  KIND_LABEL,
  isWorkhorse,
  laneLabel,
  pickConfig,
  providersFromSnapshot,
  quotasFromUsage,
  route,
  subscriptionOf,
  vendorOf,
  type Pick,
  type ProviderInfo,
  type QuotaInfo,
  type RoutePrefs,
  type RouteRequest,
  type RouteResult,
  type TaskKind,
} from "../shared/router";
import { decideKind } from "./decider";
import { readCouncil, type CouncilState } from "../shared/council";
import { cleanOutput, failureExcerpt } from "../shared/clean";
import { parseWorkerResult, verifyClaim, type Verified } from "../shared/worker";
import { runCheck } from "./check";
import { dirtyPaths, git } from "./git";
import { changedSinceSnapshot, readSnapshot } from "./handback";
import { START_TREE_META } from "../shared/contracts";
import { latestExchange } from "./timeline";
import { insights } from "./insights";
import { projectConfig, type ProjectConfig } from "./project";

export { DELEGATED_BY };

const TTL_MS = 60_000;
/**
 * Past `TTL_MS`, a read answers at once from what is kept, up to this age, and refreshes behind it (1.21).
 * The daemon's usage read takes about a second, and every agent open, route and composer pill used to
 * wait for it whenever the copy was over a minute old. Quotas move slowly, and a call that must be exact
 * (a limit hit, Doctor, Refresh) passes `force`.
 */
const STALE_MS = 15 * 60_000;
const LOAD_TTL_MS = 8_000;
/** Running agents a minute old still spread work well enough; a newer count is read behind it. */
const LOAD_STALE_MS = 60_000;
let load: { at: number; byProvider: Record<string, number> } | null = null;
let loadPending: Promise<Record<string, number>> | null = null;

/** Agents running right now per provider, so parallel work spreads across subscriptions. */
export async function readLoad(paseo: PaseoApi): Promise<Record<string, number>> {
  const age = load ? Date.now() - load.at : Infinity;
  if (load && age < LOAD_TTL_MS) return load.byProvider;
  if (load && age < LOAD_STALE_MS) {
    void refreshLoad(paseo);
    return load.byProvider;
  }
  return refreshLoad(paseo);
}

function refreshLoad(paseo: PaseoApi): Promise<Record<string, number>> {
  loadPending ??= (async () => {
    const byProvider: Record<string, number> = {};
    try {
      const page = await paseo.agents.list();
      for (const entry of page.entries) {
        const a = entry.agent as { provider?: string; status?: string; archivedAt?: string | null };
        if (a.status !== "running" || a.archivedAt || !a.provider) continue;
        const plan = subscriptionOf(a.provider);
        byProvider[plan] = (byProvider[plan] ?? 0) + 1;
      }
    } catch (error) {
      console.error("Faro: agent load:", error);
    }
    load = { at: Date.now(), byProvider };
    return byProvider;
  })().finally(() => {
    loadPending = null;
  });
  return loadPending;
}
type Fleet = { providers: ProviderInfo[]; quotas: QuotaInfo[]; fetchedAt: string; at: number };
let cache: Fleet | null = null;
let pending: Promise<Fleet> | null = null;

/** The provider catalogue. Right after a daemon start, providers are still finding their models: wait once. */
async function catalogue(paseo: PaseoApi) {
  const first = await paseo.providers.snapshot();
  const loading = providersFromSnapshot(first?.entries).some((p) => p.enabled && p.status === "loading" && p.models.length === 0);
  if (!loading) return first;
  return paseo.providers.waitForReady({ timeoutMs: 20_000 }).catch(() => first);
}

/**
 * Providers and usage, kept a minute; past that a copy up to 15 minutes old answers at once while a
 * new one is read behind it, so routing never waits on the daemon's slow usage read. `force` waits.
 */
export async function readFleet(paseo: PaseoApi, force = false): Promise<Fleet> {
  const age = cache ? Date.now() - cache.at : Infinity;
  if (!force && cache && age < TTL_MS) return cache;
  if (!force && cache && age < STALE_MS) {
    void refreshFleet(paseo).catch(() => undefined);
    return cache;
  }
  return refreshFleet(paseo);
}

/** Warms the fleet (and the running count) behind the first call that brings an API, so the first route doesn't wait. */
export function warmFleet(paseo: PaseoApi): void {
  if (cache || pending) return;
  void refreshFleet(paseo).catch(() => undefined);
  void readLoad(paseo).catch(() => undefined);
}

/** The catalogue half of the read in flight: what a caller that needs no quotas waits for (about 40 ms, not a second). */
let pendingProviders: Promise<ProviderInfo[]> | null = null;

/**
 * Just the models the host can run, for callers that don't weigh quotas (the workhorse line in a new
 * agent's prompt). With nothing kept yet it waits for the catalogue only, never for the usage read.
 */
export async function readProviders(paseo: PaseoApi): Promise<ProviderInfo[]> {
  if (cache) return (await readFleet(paseo)).providers;
  if (!pending) void refreshFleet(paseo).catch(() => undefined);
  return pendingProviders ?? (await readFleet(paseo)).providers;
}

function refreshFleet(paseo: PaseoApi): Promise<Fleet> {
  if (pending) return pending;
  const snapshotP = catalogue(paseo).catch((error: unknown) => {
    console.error("Faro: provider catalogue:", error);
    return null;
  });
  // Keep the last good catalogue when a read fails.
  pendingProviders = snapshotP.then((snapshot) => (!snapshot && cache ? cache.providers : providersFromSnapshot(snapshot?.entries)));
  pending = (async () => {
    const [snapshot, usage] = await Promise.all([
      snapshotP,
      paseo.providers.listUsage().catch((error: unknown) => {
        console.error("Faro: usage:", error);
        return null;
      }),
    ]);
    const next: Fleet = {
      providers: providersFromSnapshot(snapshot?.entries),
      quotas: quotasFromUsage(usage?.providers),
      fetchedAt: new Date().toISOString(),
      at: Date.now(),
    };
    if (!snapshot && cache) next.providers = cache.providers;
    if (!usage && cache) next.quotas = cache.quotas;
    cache = next;
    return next;
  })().finally(() => {
    pending = null;
    pendingProviders = null;
  });
  return pending;
}

export function prefsOf(values: FaroValues | null): RoutePrefs {
  return {
    strategy: values?.routeStrategy ?? "balanced",
    reservePct: values?.routeReserve ?? 10,
    overrides: (values?.routeOverrides ?? {}) as RoutePrefs["overrides"],
    workhorses: values?.routeWorkhorses ?? ["claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash@max"],
    opencode: values?.routeOpencode ?? "deepseek-go",
  };
}

/** The repo's `.faro/config.json` route settings over the user's: per-kind pins merge, workhorses replace. */
export function withProject(prefs: RoutePrefs, config: { route: ProjectConfig["route"] } | null): RoutePrefs {
  if (!config) return prefs;
  const { overrides, workhorses } = config.route;
  return {
    ...prefs,
    overrides: { ...prefs.overrides, ...(overrides as RoutePrefs["overrides"]) },
    ...(workhorses && workhorses.length ? { workhorses } : {}),
  };
}

/** What worked for you (server/track.ts), set by the entry: the nudges the router adds per model and kind. */
let trackSource: (() => ReadonlyMap<string, { nudge: number; reason: string | null }>) | null = null;
export function setTrackSource(source: typeof trackSource): void {
  trackSource = source;
}

/** Routes with the user's settings; with `cwd`, the repo's own route settings apply on top. */
export async function routeNow(paseo: PaseoApi, values: FaroValues | null, req: RouteRequest, cwd?: string | null): Promise<RouteResult> {
  const [fleet, running, config] = await Promise.all([
    readFleet(paseo),
    req.load ? Promise.resolve(req.load) : readLoad(paseo),
    cwd ? projectConfig(cwd).catch(() => null) : Promise.resolve(null),
  ]);
  // Your own record nudges each model a little, unless you turned it off or the caller brought its own.
  const learned = req.track ?? (values?.learnRouting === false || !trackSource ? undefined : trackSource());
  return route(fleet.providers, fleet.quotas, withProject(prefsOf(values), config), { ...req, load: running, ...(learned && learned.size ? { track: learned } : {}) });
}

export function pickOut(p: Pick): RoutePickOut {
  return {
    key: p.lane.key,
    provider: p.lane.provider,
    providerLabel: p.lane.providerLabel,
    vendor: p.lane.vendor,
    model: p.lane.model,
    modelLabel: p.lane.modelLabel,
    tier: p.lane.tier,
    thinking: p.thinking,
    label: laneLabel(p),
    score: p.score,
    reasons: p.reasons,
    quota: p.quota,
  };
}

/** Metadata for an agent Faro routed, so cards and lists can say why. */
export function routeMeta(p: Pick, kind: TaskKind): Record<string, string> {
  return {
    [ROUTE_META.lane]: laneLabel(p),
    [ROUTE_META.kind]: kind,
    [ROUTE_META.why]: p.reasons.slice(0, 3).join("; ") || `best for ${KIND_LABEL[kind].toLowerCase()}`,
  };
}

function describe(result: RouteResult): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const lines = result.ranked.slice(0, 6).map((p, i) => {
    const q = p.quota ? `, ${p.quota.window} ${pct(p.quota.remaining)} left` : "";
    return `${i === 0 ? "→" : " "} ${laneLabel(p)} (${p.score}${q})${p.reasons.length ? `: ${p.reasons.join("; ")}` : ""}`;
  });
  return [
    `Kind: ${KIND_LABEL[result.kind]}.`,
    ...(lines.length ? ["Best first:", ...lines] : ["No provider available."]),
    ...(result.blocked.length ? ["Unavailable:", ...result.blocked.map((b) => `- ${b}`)] : []),
    lines.length ? `Config: ${JSON.stringify(pickConfig(result.ranked[0]!))}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The latest request and answer in an agent's timeline. */
export async function lastMessages(paseo: PaseoApi, agentId: string): Promise<{ request: string | null; answer: string | null }> {
  const { request, answer } = await latestExchange(paseo, agentId);
  return { request, answer };
}

const STATUS_TEXT: Record<string, string> = {
  idle: "done",
  error: "failed",
  permission: "waiting for the user",
  timeout: "still working",
};

const clipped = (text: string) => (text.length > 8000 ? `${text.slice(0, 8000)}\n…(clipped)` : text);

/** Files changed in `cwd` since `since`: still dirty, or in commits made after it. */
async function changedSince(cwd: string, since: string | null): Promise<string[]> {
  const dirty = await dirtyPaths(cwd);
  const committed = since ? (await git(cwd, ["log", `--since=${since}`, "--name-only", "--format="]).catch(() => "")).split("\n").map((l) => l.trim()).filter(Boolean) : [];
  return [...new Set([...dirty, ...committed])];
}

const WRITING_KINDS = new Set(["build", "debug", "ui", "quick"]);

/**
 * A subagent's claim checked by the daemon: its faro-result block against git, and (for writing
 * work that says DONE) the project check run here. Null for agents Faro didn't delegate.
 */
async function verifyWorker(snap: { cwd: string; metadata?: Record<string, unknown> | null } & Record<string, unknown>, answer: string | null, runIt: boolean): Promise<Verified | null> {
  if (typeof snap.metadata?.[DELEGATED_BY] !== "string") return null;
  const kind = typeof snap.metadata?.[ROUTE_META.kind] === "string" ? (snap.metadata[ROUTE_META.kind] as string) : null;
  const claim = parseWorkerResult(answer);
  // Its own changes: against the tree when it was created; without that snapshot, everything since then.
  const start = readSnapshot(snap.metadata?.[START_TREE_META]);
  const since = typeof snap.createdAt === "string" ? snap.createdAt : null;
  const changed = start
    ? await changedSinceSnapshot(snap.cwd, start).then((c) => [...new Set([...c.tracked, ...c.added])]).catch(() => [])
    : await changedSince(snap.cwd, since).catch(() => []);
  const run = runIt && claim?.status === "DONE" && !!kind && WRITING_KINDS.has(kind) && changed.length ? await runCheck(snap.cwd).catch(() => null) : null;
  return verifyClaim(claim, kind, changed, run?.command ? { ok: run.ok, excerpt: failureExcerpt(run.output, 1200) } : null);
}

/**
 * The longest one tool call may wait (1.22). An agent's call to a Faro tool is cut at 60 s ("The operation
 * timed out."), so a longer wait returned nothing. And `waitForFinish(0)` waits forever, so "0 only checks"
 * hung too. Each call now waits at most this long, 0 peeks, and the answer says to call again.
 */
export const TOOL_WAIT_MAX_S = 45;
export function toolWaitMs(seconds: number): number {
  return Math.max(1, Math.min(seconds, TOOL_WAIT_MAX_S) * 1000);
}

/** Waits for a delegated agent and reports its state and last answer. */
async function collect(paseo: PaseoApi, agentId: string, seconds: number, verify = true): Promise<{ text: string; status: string; isError: boolean; verified?: string }> {
  const handle = paseo.agents.ref(agentId);
  const result = await handle.waitForFinish(toolWaitMs(seconds));
  // An empty lastMessage is not an answer: read the timeline instead.
  const raw = result.lastMessage?.trim() || (await lastMessages(paseo, agentId)).answer;
  // ANSI codes, progress bars, repeated lines and passing tests stay out of the parent's context.
  const answer = raw ? cleanOutput(raw) : null;
  const snap = handle.current();
  const who = snap ? `${snap.title ?? agentId.slice(0, 8)} (${snap.provider}${snap.model ? `, ${snap.model}` : ""})` : agentId;
  const lines = [`Subagent ${who}: ${STATUS_TEXT[result.status] ?? result.status}.`];
  if (result.error) lines.push(`Error: ${result.error}`);
  if (result.status === "timeout") lines.push(`Call faro_result with agent "${agentId}" again to keep waiting.`);
  let verified: Verified | null = null;
  if (result.status === "idle" && snap) {
    verified = await verifyWorker(snap as never, raw ?? null, verify).catch(() => null);
    if (verified) {
      const said = parseWorkerResult(raw)?.status;
      lines.push(`Faro verified: ${verified.status}${said && said !== verified.status ? ` (it said ${said})` : ""}.`, ...verified.notes.map((n) => `- ${n}`));
    }
  }
  if (answer) lines.push("", "## Last answer", clipped(answer));
  return { text: lines.join("\n"), status: result.status, isError: result.status === "error", ...(verified ? { verified: verified.status } : {}) };
}

const KIND_HELP = "plan, build, debug, review, ui, explore or quick. Faro infers it if omitted.";

export type Convene = (
  paseo: PaseoApi,
  input: { question: string; workspaceId: string; size: number; parentAgentId?: string | null },
) => Promise<{ chairId: string; members: string[] }>;

async function councilOf(paseo: PaseoApi, chairId: string): Promise<CouncilState | null> {
  try {
    const result = await paseo.agents.ref(chairId).refresh();
    return readCouncil((result?.agent.metadata ?? {}) as Record<string, unknown>);
  } catch {
    return null;
  }
}

const STAGE_TEXT: Record<string, string> = {
  positions: "members are writing positions",
  rebuttals: "members are rebutting",
  synthesis: "the chair is deciding",
  done: "decided",
  failed: "no decision",
};

/** A chair sits idle until the synthesis, so waiting on a council means polling its state. */
async function collectCouncil(paseo: PaseoApi, chairId: string, ms: number): Promise<{ text: string; status: string; isError: boolean }> {
  const until = Date.now() + Math.min(ms, TOOL_WAIT_MAX_S * 1000);
  let state = await councilOf(paseo, chairId);
  while (state && state.stage !== "done" && state.stage !== "failed" && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 4000));
    state = (await councilOf(paseo, chairId)) ?? state;
  }
  if (!state) return { text: `No council found for ${chairId}.`, status: "error", isError: true };
  const finished = state.stage === "done" || state.stage === "failed";
  const lines = [`Council "${state.question.split(NL_CHAR)[0]!.slice(0, 80)}": ${STAGE_TEXT[state.stage] ?? state.stage}.`];
  for (const [i, m] of state.members.entries()) {
    const last = m.rounds[1] ?? m.rounds[0];
    const conf = last?.confidence != null ? ` (${last.confidence}%)` : "";
    lines.push(`- Member ${i + 1}, ${m.lens.split(":")[0]}, ${m.lane}: ${last?.failed ? "no answer" : (last?.stance ?? "pending")}${conf}`);
  }
  if (!finished) lines.push(`Call faro_result with agent "${chairId}" again to keep waiting.`);
  if (state.stage === "done") {
    const answer = (await lastMessages(paseo, chairId)).answer;
    if (answer) lines.push("", "## Decision", clipped(answer));
  }
  return { text: lines.join(NL_CHAR), status: finished ? (state.stage === "done" ? "idle" : "error") : "timeout", isError: state.stage === "failed" };
}

const NL_CHAR = String.fromCharCode(10);

/** Tools for the main agent: pick a model, delegate, collect, convene a council. */
export function routingTools(values: () => Promise<FaroValues | null>, convene?: Convene): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "faro_route",
      title: "Pick a model",
      description: "Recommends provider, model and effort for a task from its kind, load and remaining quota. Advice only; faro_delegate launches.",
      input: z.object({
        task: z.string().min(1).describe("What needs doing"),
        kind: taskKind.optional().describe(KIND_HELP),
        avoid: z.array(z.string()).optional().describe("Vendors to avoid: anthropic, openai, deepseek, google, opencode"),
        attempt: z.number().int().min(1).max(10).optional().describe("Attempt number. From 3, Faro steps up a tier."),
        escalate: z.boolean().optional().describe("Step up a tier now, as attempt 3 does"),
      }),
      async execute({ task, kind: given, avoid: avoided, attempt, escalate }, { agent, paseo }) {
        const current = await values();
        const kind = given ?? (await decideKind(task, current)).kind;
        const avoid = avoided ?? (kind === "review" ? [vendorOf(agent.provider, null)] : []);
        const result = await routeNow(paseo, current, { kind, avoidVendors: avoid, escalate: escalate === true || (attempt ?? 1) >= 3 }, agent.cwd);
        // Claude Code shows the model structuredContent instead of text when both exist: keep the report in it.
        const text = describe(result);
        return { text, structuredContent: { report: text, kind, picks: result.ranked.slice(0, 6).map(pickOut), blocked: result.blocked } };
      },
    }),
    defineAgentTool({
      name: "faro_delegate",
      title: "Delegate",
      description:
        "Starts a subagent in this workspace on the model Faro picks and gives it the brief. Returns its id at once; launch independent tasks together and collect each with faro_result. wait=true waits and returns its answer.",
      input: z.object({
        task: z.string().min(1).describe("Self-contained brief (the subagent can't see this chat): goal, files, limits, check, reply format"),
        title: z.string().max(70).optional(),
        kind: taskKind.optional().describe(KIND_HELP),
        model: z.string().max(40).optional().describe("Only with a reason: one word like 'sonnet', 'deepseek', 'codex', 'opus'"),
        avoid: z.array(z.string()).optional(),
        attempt: z.number().int().min(1).max(10).optional(),
        escalate: z.boolean().optional().describe("Use the strongest free tier, as attempt 3 does (a thread that fell short)"),
        wait: z.boolean().optional().describe("Wait for it and return its answer"),
        wait_seconds: z.number().int().min(10).max(1500).optional().describe(`Max wait with wait=true, at most ${TOOL_WAIT_MAX_S} per call (default ${TOOL_WAIT_MAX_S}); then collect it with faro_result`),
      }),
      async execute({ task, title: given, kind: givenKind, model, avoid: avoided, attempt, escalate, wait, wait_seconds }, { agent, paseo }) {
        const current = await values();
        const kind = givenKind ?? (await decideKind(task, current)).kind;
        const avoid = avoided ?? (kind === "review" ? [vendorOf(agent.provider, null)] : []);
        const result = await routeNow(paseo, current, { kind, avoidVendors: avoid, escalate: escalate === true || (attempt ?? 1) >= 3, prefer: model }, agent.cwd);
        const pick = result.picks[0];
        if (!pick || pick.score <= -5) return { isError: true, text: `Nobody to delegate to.\n${describe(result)}` };
        const title = (given ?? task.split("\n")[0] ?? "Thread").slice(0, 70);
        const options = {
          config: pickConfig(pick),
          prompt: task,
          title,
          parent: agent.id,
          metadata: { ...routeMeta(pick, kind), [DELEGATED_BY]: agent.id },
        };
        const child = agent.workspaceId
          ? await paseo.workspaces.ref(agent.workspaceId).agents.create(options)
          : await paseo.agents.create({ ...options, cwd: agent.cwd });
        insights.record("delegations");
        if (isWorkhorse(pick.lane, (await projectConfig(agent.cwd).catch(() => null))?.route.workhorses ?? prefsOf(current).workhorses)) insights.record("workhorse");
        const head = `Subagent ${child.id} started on ${laneLabel(pick)} (${KIND_LABEL[kind].toLowerCase()}). Why: ${pick.reasons.slice(0, 3).join("; ") || "top score"}.`;
        if (!wait) {
          const text = `${head}\nCollect it with faro_result (agent "${child.id}").`;
          return { text, structuredContent: { report: text, agentId: child.id, pick: pickOut(pick), kind } };
        }
        const done = await collect(paseo, child.id, wait_seconds ?? TOOL_WAIT_MAX_S, current?.verifyResults !== false);
        const text = `${head}\n\n${done.text}`;
        return { text, isError: done.isError, structuredContent: { report: text, agentId: child.id, pick: pickOut(pick), kind, status: done.status } };
      },
    }),
    defineAgentTool({
      name: "faro_result",
      title: "Collect result",
      description: `Waits up to ${TOOL_WAIT_MAX_S} s for a subagent or council you started and returns its state and last answer. Still working: call again, or do other work first.`,
      input: z.object({
        agent: z.string().min(1).describe("Id from faro_delegate or faro_council"),
        wait_seconds: z.number().int().min(0).max(1500).optional().describe(`Max wait, at most ${TOOL_WAIT_MAX_S} (default ${TOOL_WAIT_MAX_S}; 0 only checks)`),
      }),
      async execute({ agent: id, wait_seconds }, { paseo }) {
        const council = await councilOf(paseo, id);
        const done = council ? await collectCouncil(paseo, id, (wait_seconds ?? TOOL_WAIT_MAX_S) * 1000) : await collect(paseo, id, wait_seconds ?? TOOL_WAIT_MAX_S, (await values())?.verifyResults !== false);
        const verified = "verified" in done ? done.verified : undefined;
        return { text: done.text, isError: done.isError, structuredContent: { report: done.text, agentId: id, status: done.status, ...(verified ? { verified } : {}) } };
      },
    }),
    ...(convene
      ? [
          defineAgentTool({
            name: "faro_council",
            title: "Convene a council",
            description:
              "2–4 models from different vendors debate a hard decision; a chair decides with the dissent visible. Costly: use it for architecture, build vs buy or serious risk. wait=true returns the decision.",
            input: z.object({
              question: z.string().min(3).max(8000).describe("The decision with all the context they need (they can't see this chat): options, limits, relevant files"),
              members: z.number().int().min(2).max(4).optional().describe("How many (default 3)"),
              wait: z.boolean().optional().describe("Wait for the decision"),
              wait_seconds: z.number().int().min(30).max(1800).optional().describe(`Max wait with wait=true, at most ${TOOL_WAIT_MAX_S} per call; then collect it with faro_result`),
            }),
            async execute({ question, members: size, wait, wait_seconds }, { agent, paseo }) {
              if (!agent.workspaceId) return { isError: true, text: "A council needs a workspace." };
              const { chairId, members } = await convene(paseo, {
                question,
                workspaceId: agent.workspaceId,
                size: size ?? 3,
                parentAgentId: agent.id,
              });
              const head = `Council convened: chair ${chairId}, ${members.length} members.`;
              if (!wait) {
                const text = `${head}${NL_CHAR}Takes a few minutes. Collect it with faro_result (agent "${chairId}").`;
                return { text, structuredContent: { report: text, chairId, members } };
              }
              const done = await collectCouncil(paseo, chairId, (wait_seconds ?? TOOL_WAIT_MAX_S) * 1000);
              const text = `${head}${NL_CHAR}${NL_CHAR}${done.text}`;
              return { text, isError: done.isError, structuredContent: { report: text, chairId, members, status: done.status } };
            },
          }),
        ]
      : []),
  ];
}
