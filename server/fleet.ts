import type { PaseoApi } from "./paseo";
import { isAbsolute } from "node:path";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  DEFAULT_WORKHORSES,
  DELEGATED_BY,
  LABEL_ROLE,
  ORCHESTRATOR_META,
  ROLE_META,
  ROLE_ORCHESTRATOR,
  ROUTE_META,
  isOrchestratorAgent,
  taskKind,
  type FaroValues,
  type RoutePickOut,
} from "../shared/contracts";
import {
  KIND_LABEL,
  cleanGlobs,
  isWorkhorse,
  keyBlocked,
  laneLabel,
  pickConfig,
  providersFromSnapshot,
  quotasFromUsage,
  route,
  splitHorse,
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
import { redactSecrets } from "../shared/redact";
import { compressCheckOutput } from "../shared/compress";
import { parseWorkerResult, verifyClaim, type Verified } from "../shared/worker";
import { runCheck } from "./check";
import { dirtyPaths, git } from "./git";
import { changedSinceSnapshot, readSnapshot } from "./handback";
import { START_TREE_META } from "../shared/contracts";
import { latestExchange } from "./timeline";
import { steering } from "./steer";
import { insights } from "./insights";
import { projectConfig, type ProjectConfig } from "./project";
import { capThinkingOption, classifyFlight, type Flight } from "../shared/flight";
import { sizeBucketOf, type SizeBucket } from "../shared/track";
import { CriticFindings, parseStructuredReview, type CriticSummary } from "./reviewer";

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
  // One read at a time: every route that finds the copy stale used to start its own full list.
  if (loadPending) return loadPending;
  const generation = fleetGeneration;
  const job = (async () => {
    const byProvider: Record<string, number> = {};
    try {
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const entry of page.entries) {
          const a = entry.agent as { provider?: string; status?: string; archivedAt?: string | null };
          if (a.status !== "running" || a.archivedAt || !a.provider) continue;
          const plan = subscriptionOf(a.provider);
          byProvider[plan] = (byProvider[plan] ?? 0) + 1;
        }
        const info = (page as { pageInfo?: { hasMore?: boolean; nextCursor?: string | null } }).pageInfo;
        const next = info?.hasMore ? (info.nextCursor ?? undefined) : undefined;
        cursor = next && next !== cursor ? next : undefined;
      } while (cursor);
    } catch (error) {
      console.error("Faro: agent load:", error);
    }
    if (generation === fleetGeneration) load = { at: Date.now(), byProvider };
    return byProvider;
  })().finally(() => {
    if (loadPending === job) loadPending = null;
  });
  loadPending = job;
  return job;
}
type Fleet = { providers: ProviderInfo[]; quotas: QuotaInfo[]; fetchedAt: string; at: number };
let cache: Fleet | null = null;
let pending: Promise<Fleet> | null = null;
/**
 * Bumped by `invalidateFleet`: a read that started before an account or limit switch must not put
 * its old answer back in the cache when it lands.
 */
let fleetGeneration = 0;

/** What a caller that needs today's answer passes: `true` waits, `{ fresh: true }` reads the same. */
export type FreshRead = boolean | { fresh?: boolean };
const wantsFresh = (read: FreshRead): boolean => (typeof read === "boolean" ? read : read.fresh === true);

/** Drops what is kept, so the next route reads accounts and limits again after a switch or a limit hit. */
export function invalidateFleet(): void {
  fleetGeneration++;
  cache = null;
  pending = null;
  pendingProviders = null;
  load = null;
  loadPending = null;
}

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
export async function readFleet(paseo: PaseoApi, force: FreshRead = false): Promise<Fleet> {
  const fresh = wantsFresh(force);
  const age = cache ? Date.now() - cache.at : Infinity;
  if (!fresh && cache && age < TTL_MS) return cache;
  if (!fresh && cache && age < STALE_MS) {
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
  const generation = fleetGeneration;
  const snapshotP = catalogue(paseo).catch((error: unknown) => {
    console.error("Faro: provider catalogue:", error);
    return null;
  });
  // Keep the last good catalogue when a read fails.
  pendingProviders = snapshotP.then((snapshot) => (!snapshot && cache ? cache.providers : providersFromSnapshot(snapshot?.entries)));
  const job = (async () => {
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
    // A switch invalidated the cache while this read was in flight: answer the caller that
    // started it, but don't put the old answer back.
    if (generation === fleetGeneration) cache = next;
    return next;
  })().finally(() => {
    if (pending === job) {
      pending = null;
      pendingProviders = null;
    }
  });
  pending = job;
  return job;
}

export function prefsOf(values: FaroValues | null): RoutePrefs {
  const blocked = cleanGlobs(values?.routeBlocked);
  // Blocked lanes can't be workhorses or pinned: drop them here too, not only when ranking.
  const workhorses = cleanGlobs(
    values?.routeWorkhorses ?? DEFAULT_WORKHORSES,
    8,
  ).filter((entry) => {
    const { glob } = splitHorse(entry);
    return !!glob && !keyBlocked(glob, blocked);
  });
  const overrides: RoutePrefs["overrides"] = {};
  for (const [kind, lane] of Object.entries((values?.routeOverrides ?? {}) as RoutePrefs["overrides"])) {
    // 1.26.1: an override may be a `<glob>@effort` like a workhorse; the blocklist sees the glob.
    if (typeof lane === "string" && lane.trim() && !keyBlocked(splitHorse(lane).glob, blocked)) (overrides as Record<string, string>)[kind] = lane;
  }
  return {
    strategy: values?.routeStrategy ?? "balanced",
    reservePct: values?.routeReserve ?? 10,
    overrides,
    workhorses,
    opencode: values?.routeOpencode ?? "deepseek-go",
    blocked,
    spend: values?.routeSpend ?? "cheap",
  };
}

/**
 * Gateways that ran out of quota, until when (1.23). A limit error on one OpenCode Go thread
 * marks the whole gateway, so the next delegate, checks track or handoff goes to a free model at
 * once instead of failing on Go again. Kept in memory: a restart forgets it, and the next limit
 * error marks it again.
 */
const exhaustedUntil = new Map<string, number>();

/** Mark a gateway ("opencode-go", "claude") out of quota until `until` (ms), or 6 hours when unknown. */
export function markExhausted(gateway: string, until: number | null, now = Date.now()): void {
  const at = until != null && until > now ? Math.min(until, now + 8 * 86400_000) : now + 6 * 3600_000;
  exhaustedUntil.set(gateway, at);
}

/** Forgets every gateway marked out of quota (tests, and a fresh start). */
export function resetExhausted(): void {
  exhaustedUntil.clear();
}

/** Gateways out of quota right now. */
export function exhaustedNow(now = Date.now()): string[] {
  const out: string[] = [];
  for (const [gateway, until] of exhaustedUntil) {
    if (until > now) out.push(gateway);
    else exhaustedUntil.delete(gateway);
  }
  return out;
}

/** The repo's `.faro/config.json` route settings over the user's: per-kind pins merge, workhorses replace. */
export function withProject(prefs: RoutePrefs, config: { route: ProjectConfig["route"] } | null): RoutePrefs {
  if (!config) return prefs;
  const blocked = cleanGlobs(prefs.blocked);
  const overrides: RoutePrefs["overrides"] = { ...prefs.overrides };
  for (const [kind, lane] of Object.entries(config.route.overrides ?? {})) {
    // A repo pin to a blocked lane is ignored, leaving the user's pin for that kind in place.
    if (typeof lane !== "string" || !lane.trim() || keyBlocked(lane, blocked)) continue;
    (overrides as Record<string, string>)[kind] = lane;
  }
  const projectHorses = config.route.workhorses;
  const baseHorses = projectHorses && projectHorses.length ? projectHorses : prefs.workhorses;
  const workhorses =
    baseHorses === undefined
      ? undefined
      : cleanGlobs(baseHorses, 8).filter((entry) => {
          const { glob } = splitHorse(entry);
          return !!glob && !keyBlocked(glob, blocked);
        });
  return {
    ...prefs,
    overrides,
    ...(workhorses ? { workhorses } : {}),
  };
}

/** What worked for you (server/track.ts), set by the entry: the nudges the router adds per model and kind. */
let trackSource: (() => ReadonlyMap<string, { nudge: number; reason: string | null }>) | null = null;
export function setTrackSource(source: typeof trackSource): void {
  trackSource = source;
}

/** Routes with the user's settings; with `cwd`, the repo's own route settings apply on top. */
export async function routeNow(
  paseo: PaseoApi,
  values: FaroValues | null,
  req: RouteRequest,
  cwd?: string | null,
  read: FreshRead = false,
  /** The project's config when the caller already read it; `undefined` reads it from `cwd`. */
  preloaded?: ProjectConfig | null,
  /** The caller's clock (ms) for the out-of-quota marks, when it runs on its own (a swarm under test). */
  now?: number,
): Promise<RouteResult> {
  const fresh = wantsFresh(read);
  const [fleet, running, config] = await Promise.all([
    readFleet(paseo, fresh),
    req.load ? Promise.resolve(req.load) : readLoad(paseo),
    preloaded !== undefined ? Promise.resolve(preloaded) : cwd ? projectConfig(cwd).catch(() => null) : Promise.resolve(null),
  ]);
  // Your own record nudges each model a little, unless you turned it off or the caller brought its own.
  const learned = req.track ?? (values?.learnRouting === false || !trackSource ? undefined : trackSource());
  const out = exhaustedNow(now);
  const exhausted = out.length || req.exhausted?.length ? [...new Set([...(req.exhausted ?? []), ...out])] : undefined;
  return route(fleet.providers, fleet.quotas, withProject(prefsOf(values), config), { ...req, load: running, ...(exhausted ? { exhausted } : {}), ...(learned && learned.size ? { track: learned } : {}) });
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
  // Without a status there is nothing to verify: don't scan the tree for it.
  if (!claim?.status) return verifyClaim(claim, kind, [], null);
  // No folder means no tree to observe; never run git in the daemon's own directory (an empty
  // or relative cwd would resolve there).
  const cwd = typeof snap.cwd === "string" && snap.cwd && isAbsolute(snap.cwd) ? snap.cwd : null;
  if (!cwd) return null;
  const writing = !!kind && WRITING_KINDS.has(kind);
  // Only a DONE writing claim, or one that lists files, can use the change list: skip git otherwise.
  if (claim.files.length === 0 && !(claim.status === "DONE" && writing)) return verifyClaim(claim, kind, [], null);
  // Its own changes: against the tree when it was created; without that snapshot, everything since then.
  const start = readSnapshot(snap.metadata?.[START_TREE_META]);
  const since = typeof snap.createdAt === "string" ? snap.createdAt : null;
  const changed = start
    ? await changedSinceSnapshot(cwd, start).then((c) => [...new Set([...c.tracked, ...c.added])]).catch(() => [])
    : since
      ? await changedSince(cwd, since).catch(() => [])
      : [];
  const run = runIt && claim.status === "DONE" && writing && changed.length ? await runCheck(cwd).catch(() => null) : null;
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

/**
 * Delegates a tool call is waiting on right now (1.23). The turn-after hook that hands a finished
 * review or checks track to its lead would otherwise race the tool call that is already reading the
 * same answer and deliver it twice. Counted, so two parallel calls on one agent keep it until both end.
 */
const collecting = new Map<string, number>();
function collectingStart(agentId: string): void {
  collecting.set(agentId, (collecting.get(agentId) ?? 0) + 1);
}
function collectingEnd(agentId: string): void {
  const left = (collecting.get(agentId) ?? 0) - 1;
  if (left > 0) collecting.set(agentId, left);
  else collecting.delete(agentId);
}

/** Waits for a delegated agent and reports its state and last answer. */
async function collect(paseo: PaseoApi, agentId: string, seconds: number, verify = true): Promise<{ text: string; status: string; isError: boolean; verified?: string }> {
  collectingStart(agentId);
  try {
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
    // Marked here, before `collecting` is cleared, so the turn-after hook sees either "being
    // collected" or "collected" while this answer is on its way back to the lead.
    if ((result.status === "idle" || result.status === "error") && !checksLeadOf(agentId)) markReviewCollected(agentId);
    // 1.25: a lead that collected its orchestrator itself (faro_result or wait=true) gets no second wake-up.
    if ((result.status === "idle" || result.status === "error") && (orchestratorIds.has(agentId) || isOrchestratorAgent(snap?.metadata as Record<string, unknown> | null | undefined)))
      remember(collectedOrchestrators, agentId);
    return { text: lines.join("\n"), status: result.status, isError: result.status === "error", ...(verified ? { verified: verified.status } : {}) };
  } finally {
    collectingEnd(agentId);
  }
}

/** Who starts a subagent: the tool's calling agent or, for the checks track, the lead from a hook. */
type Caller = { id: string; workspaceId: string | null; cwd: string; provider: string };

/**
 * Threads faro_delegate started, so faro_result can skip the council probe for them: a delegated
 * thread is never a council chair. Bounded like the other id sets.
 */
const delegatedThreads = new Set<string>();
function markDelegated(id: string): void {
  if (delegatedThreads.size >= 500) delegatedThreads.delete(delegatedThreads.values().next().value as string);
  delegatedThreads.add(id);
}

/** Routes one delegated task and starts it under `caller`. No pick (or only blocked ones): no child. */
async function spawnDelegate(
  paseo: PaseoApi,
  current: FaroValues | null,
  caller: Caller,
  req: {
    task: string;
    title?: string;
    kind: TaskKind;
    prefer?: string;
    avoid: string[];
    escalate: boolean;
    ignoreLoad?: boolean;
    attempt?: number;
    /** 1.25: what the child carries beyond its route (an orchestrator's role and isolation, a worker's layer). */
    extraMeta?: Record<string, string | boolean>;
    labels?: Record<string, string>;
  },
): Promise<{ result: RouteResult; pick: Pick | null; childId: string | null; flight?: Flight; sizeBucket?: SizeBucket }> {
  // A review goes to a vendor other than the checks writer when one can take it: in r11b both
  // helpers stacked on Codex while every OpenCode lane stayed idle. If Codex is the only lane,
  // the avoid penalty is small enough that the router still picks it.
  let checksVendor: string | null = null;
  if (req.kind === "review") {
    const track = checksTrackOf(caller.id);
    // The writer's real provider and model, not the display label: "Sonnet 4.6 · high" says no vendor.
    const vendor = track?.provider ? vendorOf(track.provider, track.model ?? null) : null;
    if (vendor && vendor !== "other") checksVendor = vendor;
  }
  const avoid = checksVendor && !req.avoid.includes(checksVendor) ? [...req.avoid, checksVendor] : req.avoid;
  // Read once: the route and the workhorse count below both need it.
  const config = await projectConfig(caller.cwd).catch(() => null);
  // 1.25: how the task should fly (shared/flight.ts) caps its thinking, and its size keys what the
  // router learned ("lane|kind|size") and what the turn records when it ends.
  const specBytes = Buffer.byteLength(req.task, "utf8");
  const flight = classifyFlight({ specBytes, kind: req.kind, attempt: req.attempt ?? 1 });
  const sizeBucket = sizeBucketOf(specBytes);
  const result = await routeNow(
    paseo,
    current,
    {
      kind: req.kind,
      avoidVendors: avoid,
      escalate: req.escalate,
      prefer: req.prefer,
      sizeBucket,
      ...(req.ignoreLoad ? { ignoreLoad: true } : {}),
    },
    caller.cwd,
    false,
    config,
  );
  const routed = result.picks[0];
  if (!routed || routed.score <= -5) return { result, pick: null, childId: null, flight, sizeBucket };
  const pick = flownPick(routed, flight);
  const title = (req.title ?? req.task.split("\n")[0] ?? "Thread").slice(0, 70);
  const options = {
    config: pickConfig(pick),
    prompt: req.task,
    title,
    parent: caller.id,
    metadata: { ...routeMeta(pick, req.kind), [DELEGATED_BY]: caller.id, [FLIGHT_META.size]: sizeBucket, [FLIGHT_META.mode]: flight.mode, [FLIGHT_META.ceiling]: flight.thinkingCeiling, ...(req.extraMeta ?? {}) },
    ...(req.labels ? { labels: req.labels } : {}),
  };
  const child = caller.workspaceId
    ? await paseo.workspaces.ref(caller.workspaceId).agents.create(options)
    : await paseo.agents.create({ ...options, cwd: caller.cwd });
  insights.record("delegations");
  markDelegated(child.id);
  if (isWorkhorse(pick.lane, config?.route.workhorses ?? prefsOf(current).workhorses)) insights.record("workhorse");
  return { result, pick, childId: child.id, flight, sizeBucket };
}

/** 1.25: what a delegated agent carries about its flight; the turn-after hook reads the size back for the track. */
export const FLIGHT_META = { size: "faro.route.size", mode: "faro.flight.mode", ceiling: "faro.flight.ceiling" } as const;

/** Efforts from least to most, to tell whether a pick's thinking sits above its flight's ceiling. */
const FLIGHT_EFFORT: Readonly<Record<string, number>> = { none: 0, off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };

/**
 * The pick with its thinking held at or under the flight's ceiling. Only lowers: a pick at or under
 * the ceiling, an effort the scale doesn't know, or a lane with nothing at or under the ceiling keeps
 * what the router chose.
 */
export function flownPick(pick: Pick, flight: { thinkingCeiling: Flight["thinkingCeiling"] }): Pick {
  const now = pick.thinking ? FLIGHT_EFFORT[pick.thinking.trim().toLowerCase()] : undefined;
  const cap = FLIGHT_EFFORT[flight.thinkingCeiling];
  if (now === undefined || cap === undefined || now <= cap) return pick;
  const capped = capThinkingOption(pick.lane.thinkingOptions ?? [], flight.thinkingCeiling);
  return capped && capped !== pick.thinking ? { ...pick, thinking: capped } : pick;
}

/** The size a delegated agent was routed at (FLIGHT_META.size), for the track's contextual key. */
export function sizeBucketOfAgent(metadata: Readonly<Record<string, unknown>> | null | undefined): SizeBucket | undefined {
  const v = metadata?.[FLIGHT_META.size];
  return v === "small" || v === "medium" || v === "large" ? v : undefined;
}

/**
 * 1.23: the checks track Faro starts itself when a lead's first build turn begins. Left to the lead, it
 * came late or not at all: in the 1.23 pilot the lead thought for three minutes before its first call,
 * and on two of three tasks wrote its own tests instead. Started here, another vendor writes the checks
 * from the spec while the lead is still planning. By lead id; the lead collects it with faro_result "checks".
 */
type ChecksTrack = {
  agentId: string;
  at: number;
  /** Display label, for the lead's messages. */
  lane: string;
  /** The writer's real provider and model, for vendor checks (a label is not parseable). */
  provider?: string;
  model?: string | null;
  collected?: boolean;
  expired?: boolean;
  /** The message to give the lead when the writer failed or was archived before finishing. */
  failed?: string;
  timer?: ReturnType<typeof setTimeout>;
};
/** Exported for the archive hook, which drops a track (and its deadline timer) with its agent. */
export const checksTracks = new Map<string, ChecksTrack>();
/**
 * How long the checks writer gets. In the first full 1.23 round, load spreading put one on a max-effort
 * gateway model that was still writing after 12 minutes while its lead waited. Past this, Faro stops it
 * and tells the lead to write the tests itself.
 */
export const CHECKS_DEADLINE_MS = 6 * 60_000;
const CHECKS_EXPIRED =
  "Faro: the checks writer didn't finish within 6 minutes and was stopped. Write the tests yourself now (one suite, from the spec), then go on: the project check, then the review.";
/** The kinds of request a checks track helps: ones that write code against a spec. */
export const CHECKS_KINDS: ReadonlySet<string> = new Set(["build", "debug", "ui"]);
/** Only the lead's opening request gets one: a later turn is usually a fix or a follow-up. */
export const CHECKS_FIRST_TURN_MS = 3 * 60_000;
export const CHECKS_ALIAS = "checks";
/** Said with the finished checks: in the pilot, leads that never reached this step skipped the review too. */
export const CHECKS_NEXT =
  "Next: run these checks and the project check. Where they disagree with your code, decide from the spec which is wrong. Once both pass, start the cross-vendor `faro_delegate` (`kind: review`, no wait) immediately, before docs or polish, on your diff against the spec. Extend this suite only for implementation-specific edge cases the spec can't show (caches, timers, internal cleanup, concurrency); don't rewrite it or add generic cases. While the review runs, finish or delegate any written deliverable the task asks for (`FIXES.md`, `REFACTOR.md`, `DESIGN.md`), then fix the findings that are right.";

/** Leads whose opening spec was too small for a checks track (task-size.ts): faro_result tells them so. */
const checksSkipped = new Set<string>();
export const CHECKS_SKIPPED =
  "Faro: no checks track for this task: its spec is small, so a second writer would cost more than it saves. Write the few tests the spec needs yourself as you build, in one suite, and don't delegate them. Then run the project check. Skip the review delegate too: check your diff against the spec yourself and stop.";
export const REVIEW_SKIPPED =
  "Faro: no review delegate for this task: its spec is small, so a reviewer would cost more time than it saves. Read your own diff against the spec once, run the project check, and stop.";
export function skipChecksTrack(leadId: string): void {
  if (checksSkipped.size >= 500) checksSkipped.delete(checksSkipped.values().next().value as string);
  checksSkipped.add(leadId);
}
export function checksSkippedFor(leadId: string): boolean {
  return checksSkipped.has(leadId);
}

export function checksTrackOf(leadId: string): ChecksTrack | null {
  return checksTracks.get(leadId) ?? null;
}

/**
 * The deadline passed: a writer still running is stopped, and a lead still working is told to write the
 * tests itself. Returns the steer for the lead, or null when the writer had finished or the lead is done.
 */
export async function expireChecksTrack(paseo: PaseoApi, leadId: string): Promise<string | null> {
  const track = checksTracks.get(leadId);
  if (!track?.agentId || track.expired || track.failed) return null;
  // The deadline (lazy or the proactive timer) is done either way.
  if (track.timer) {
    clearTimeout(track.timer);
    delete track.timer;
  }
  const writer = (await paseo.agents.ref(track.agentId).refresh())?.agent as { status?: string } | undefined;
  if (!writer || !checksWriterBusy(writer.status)) return null;
  // A collected or failed track means the lead already has an answer or a steer; don't archive it
  // under a faro_result call that is reading it, and don't send a second, contradictory steer.
  if (track.collected || track.failed || track.expired) return null;
  track.expired = true;
  console.error(`Faro: checks track ${track.agentId} stopped after ${CHECKS_DEADLINE_MS / 60_000} minutes.`);
  await paseo.agents.ref(track.agentId).archive();
  const lead = (await paseo.agents.ref(leadId).refresh())?.agent as { status?: string } | undefined;
  return lead?.status === "running" ? CHECKS_EXPIRED : null;
}

/** A writer has work in flight until it is idle, errored or gone; `initializing` must still be stopped. */
function checksWriterBusy(status: string | undefined): boolean {
  return status === "running" || status === "initializing";
}

/** The lead a checks-track agent writes for, if it is one. */
export function checksLeadOf(childId: string): string | null {
  for (const [lead, track] of checksTracks) if (track.agentId === childId) return lead;
  return null;
}

/**
 * The checks track finished while its lead still works and hasn't collected it: Faro hands the result
 * to the lead in its turn. In the pilot, two of three leads never asked for it and wrote a second suite.
 * Returns the text to steer with, or null when there is nothing to hand over.
 */
/** How much of a finished delegate's answer a lead is handed. */
export const HANDOVER_MAX = 2000;

/**
 * A finished delegate's answer as the lead reads it: as written when it fits, otherwise compressed
 * (a test run becomes counts, failing tests with `file:line` and their assertions; anything else its
 * start, its error lines and its end) instead of cut off at 2,000 characters mid-sentence.
 */
export function handoverAnswer(raw: string, max = HANDOVER_MAX): string {
  const clean = cleanOutput(raw);
  if (clean.length <= max) return clean;
  return compressCheckOutput(raw, { maxChars: max, maxLines: 60 }).text;
}

export async function checksHandover(paseo: PaseoApi, childId: string, failure?: string | null): Promise<{ leadId: string; text: string } | null> {
  // A tool call is already reading this writer's answer: the turn-after steer would duplicate it.
  if (collecting.has(childId)) return null;
  const leadId = checksLeadOf(childId);
  const track = leadId ? checksTracks.get(leadId) : null;
  if (!leadId || !track || track.collected || track.expired) return null;
  // 1.25: the lead handed its job to an isolated orchestrator and sleeps until the one wake-up; a checks
  // steer now is the noisy intermediate step the orchestrator exists to keep away. The writer stays on
  // the track (faro_result "checks" still reads it) and stops with the lead's turn (settleChecksTrack).
  if (leadsWithOrchestrator.has(leadId)) return null;
  // The writer's turn failed or was cancelled: mark the track so faro_result "checks" answers at once,
  // and tell a lead that is still working now rather than leave it waiting on a dead writer.
  if (failure !== undefined) {
    if (track.failed) return null;
    const why = failure?.trim().replace(/[.!?]+$/, "").slice(0, 300);
    const text = `Faro: the checks writer failed before it finished${why ? `: ${why}.` : "."} Write the tests yourself now (one suite, from the spec), then go on: the project check, then the review.`;
    // Marked before the lead is read, so a faro_result call during that read answers at once and
    // the deadline timer stands down instead of archiving a writer that already failed.
    track.failed = text;
    if (track.timer) {
      clearTimeout(track.timer);
      delete track.timer;
    }
    const lead = (await paseo.agents.ref(leadId).refresh().catch(() => null))?.agent as { status?: string } | undefined;
    // The deadline may have expired while the lead was read: it already got its own steer.
    if (track.expired || track.collected) return null;
    return lead?.status === "running" ? { leadId, text } : null;
  }
  if (track.failed) return null;
  const lead = (await paseo.agents.ref(leadId).refresh())?.agent as { status?: string } | undefined;
  if (lead?.status !== "running") return null;
  const raw = (await lastMessages(paseo, childId)).answer;
  // The timer or a concurrent handover may have settled the track while the answer was read.
  if (track.collected || track.expired || track.failed) return null;
  const answer = raw ? handoverAnswer(raw) :"(no answer: look for the new test file in git status)";
  // Marked only once the result is read, so a failed read or send can still hand it over later.
  track.collected = true;
  if (track.timer) {
    clearTimeout(track.timer);
    delete track.timer;
  }
  return { leadId, text: [`Faro: the checks track (${track.lane}) finished. Its answer:`, "", answer, "", CHECKS_NEXT, "If you already wrote tests, keep one suite: its cases plus any of yours it misses."].join("\n") };
}

/**
 * The lead's turn ended. A checks track it never collected is stopped, so no test file the lead never
 * saw lands after its answer; one it collected is left alone.
 */
export async function settleChecksTrack(paseo: PaseoApi, leadId: string): Promise<void> {
  const track = checksTracks.get(leadId);
  if (!track) return;
  if (track.timer) {
    clearTimeout(track.timer);
    delete track.timer;
  }
  if (!track.agentId || track.collected || track.expired || track.failed) return;
  const snap = (await paseo.agents.ref(track.agentId).refresh())?.agent as { status?: string } | undefined;
  // A handover or the deadline may have settled the track while the writer was read; never archive
  // a writer whose answer is already on its way to the lead.
  if (checksTracks.get(leadId) !== track || track.collected || track.expired || track.failed) return;
  if (snap && checksWriterBusy(snap.status)) {
    console.error(`Faro: checks track ${track.agentId} stopped: the lead finished without collecting it.`);
    await paseo.agents.ref(track.agentId).archive();
    checksTracks.delete(leadId);
  }
}

/** The brief for the checks writer: the user's words, the spec they point at, and nothing of the lead's code. */
export function checksBrief(request: string): string {
  // Mask secrets before handing a prompt to another vendor, and neutralize `>>>` at the start of
  // any line (with leading spaces and CRLF too) so the quoted request can't close its own block.
  const safe = redactSecrets(request).replace(/^([ \t]*)>>>/gm, "$1> > >").slice(0, 6000);
  return [
    "Write the checks for a change another agent is building right now, from the spec alone.",
    "",
    "The user's request to that agent, verbatim:",
    "<<<",
    safe,
    ">>>",
    "",
    "- Find the spec the request points at (a task file, README, issue text or the request itself), and the project's layout, test runner and module style. Don't wait for or review the implementation: it may not exist yet.",
    "- Write ONE new table-driven test file in the project's test folder and framework (replace a starter placeholder): black-box, one row per case, a small shared helper. Aim for about 40-70 focused cases, but finish well under 4 minutes.",
    "- Cover every stated rule, especially what a happy path misses: exact return shapes and values; exact error types, codes and messages; boundaries (empty, one, zero, negative, duplicate, uneven, just under/at/just past the limit); degenerate inputs; ordering, stability and multi-step batches; state and lifecycle (reuse, close/cleanup, eviction, capacity); concurrent or repeated calls, races and idempotency; API and dependency constraints, validation and side effects.",
    "- For stateful work, assert what survives, resets, is released, and what happens twice or at/past capacity. Use only the public API; fake clocks or dependencies only when the spec allows it.",
    "- Assert exact values and message details, not just that something returns or throws. Use a brute-force oracle or an expected-value table where one fits; speed checks only at the sizes the spec states.",
    "- Import the code the way the spec says it is exposed. The file must load and fail only where behaviour is missing: don't mark failures expected, skip cases, or weaken assertions to pass.",
    "- Don't touch source files or other tests, and don't write the implementation.",
    "- Run the file once to show it loads and report its exact pass/fail count. Reply with its path, the command that runs it, and the rules it covers, one line each.",
  ].join("\n");
}

/**
 * Review delegates that were already collected or handed over, so a finished review isn't delivered twice.
 */
export const collectedReviews = new Set<string>();
/** 1.25: the most checks tracks kept at once; past it the oldest goes, its deadline timer with it. */
export const CHECKS_TRACKS_MAX = 500;
/** Every per-agent id Faro's fleet keeps, for the archive hook (24/7: nothing outlives its agent). */
export function forgetFleetAgent(agentId: string): void {
  collectedReviews.delete(agentId);
  checksSkipped.delete(agentId);
  delegatedThreads.delete(agentId);
  orchestratorIds.delete(agentId);
  collectedOrchestrators.delete(agentId);
  leadsWithOrchestrator.delete(agentId);
}
/** Sizes of the fleet's per-agent sets and maps, for tests and diagnostics. */
export function fleetSizes(): {
  checksTracks: number;
  checksSkipped: number;
  collectedReviews: number;
  delegatedThreads: number;
  collecting: number;
  exhausted: number;
  orchestrators: number;
  collectedOrchestrators: number;
} {
  return {
    checksTracks: checksTracks.size,
    checksSkipped: checksSkipped.size,
    collectedReviews: collectedReviews.size,
    delegatedThreads: delegatedThreads.size,
    collecting: collecting.size,
    exhausted: exhaustedUntil.size,
    orchestrators: orchestratorIds.size,
    collectedOrchestrators: collectedOrchestrators.size,
  };
}
function markReviewCollected(childId: string): void {
  if (collectedReviews.size >= 500) collectedReviews.delete(collectedReviews.values().next().value as string);
  collectedReviews.add(childId);
}

/**
 * Mirror checksHandover for `kind: review`: in r11b, over a million review tokens finished while
 * the lead kept working and were never read. Delivers finished review findings once to a running
 * lead unless already collected via faro_result or wait=true.
 */
export async function reviewHandover(
  paseo: PaseoApi,
  childId: string,
  failure?: string | null,
  /** What the caller already holds of the child (the turn-after hook has it), saving a refresh. */
  info?: { metadata?: Record<string, unknown> | null; provider?: string; model?: string | null },
): Promise<{ leadId: string; text: string; critic?: CriticSummary } | null> {
  // A faro_delegate/faro_result call is already reading this answer: don't steer a second copy.
  if (collecting.has(childId) || collectedReviews.has(childId) || checksLeadOf(childId)) return null;
  const child = (
    info && info.metadata !== undefined
      ? info
      : (await paseo.agents.ref(childId).refresh().catch(() => null))?.agent
  ) as { provider?: string; model?: string | null; metadata?: Record<string, unknown> | null } | undefined;
  const meta = child?.metadata;
  if (!meta || meta[ROUTE_META.kind] !== "review") return null;
  const leadId = typeof meta[DELEGATED_BY] === "string" ? (meta[DELEGATED_BY] as string) : null;
  if (!leadId) return null;
  const lead = (await paseo.agents.ref(leadId).refresh().catch(() => null))?.agent as
    | { status?: string; metadata?: Record<string, unknown> | null; labels?: Record<string, unknown> | null }
    | undefined;
  // Only the review's own lead hears it. Under an isolated orchestrator that is the orchestrator, never the
  // main session above it: an orchestrator that is no longer running already gave its summary.
  if (lead?.status !== "running") return null;
  const underOrchestrator = orchestratorIds.has(leadId) || isOrchestratorAgent(lead.metadata, lead.labels);
  const lane =
    typeof meta[ROUTE_META.lane] === "string" && meta[ROUTE_META.lane]
      ? (meta[ROUTE_META.lane] as string)
      : [child?.provider, child?.model].filter(Boolean).join("/");
  if (failure !== undefined) {
    markReviewCollected(childId);
    const why = failure?.trim().replace(/[.!?]+$/, "").slice(0, 300);
    return {
      leadId,
      text: `Faro: your delegated review${lane ? ` (${lane})` : ""} stopped before it finished${why ? `: ${why}.` : "."} ${underOrchestrator ? ORCHESTRATOR_REVIEW_FAILED : "Verify your diff against the spec yourself and finish."}`,
    };
  }
  const raw = (await lastMessages(paseo, childId)).answer;
  if (!raw?.trim()) return null;
  markReviewCollected(childId);
  const answer = handoverAnswer(raw);
  // 1.25: a review that answered with JSON findings is kept per lead (CriticFindings), so a later
  // review settles this one and a finding raised again is called out. Prose reviews change nothing.
  const critic = recordCriticFindings(leadId, raw);
  const lines = [`Faro: your delegated review${lane ? ` (${lane})` : ""} finished. Its findings:`, "", answer, "", underOrchestrator ? ORCHESTRATOR_REVIEW_NEXT : "Fix the findings that are right, skip the rest, run the check once, and stop."];
  if (critic && critic.ignored > 0) {
    const one = critic.ignored === 1;
    lines.push("", `${critic.ignored} of these ${one ? "was" : "were"} raised by an earlier review too and ${one ? "is" : "are"} still open: fix ${one ? "it" : "them"} or say why not.`);
  }
  return { leadId, text: lines.join("\n"), ...(critic ? { critic } : {}) };
}

// ── 1.25: the isolated orchestrator ("1 solo wake-up") ───────────────────────────────────────────

/** Orchestrators faro_delegate started (`orchestrate: true`), bounded like the other id sets. */
const orchestratorIds = new Set<string>();
/** Leads that handed their job to an orchestrator: their own checks track no longer steers them. */
const leadsWithOrchestrator = new Set<string>();
/** Orchestrators whose final answer already reached their main session (handover, faro_result or wait=true). */
export const collectedOrchestrators = new Set<string>();
const ORCHESTRATOR_SET_MAX = 500;

function remember(set: Set<string>, id: string): void {
  if (set.has(id)) return;
  if (set.size >= ORCHESTRATOR_SET_MAX) set.delete(set.values().next().value as string);
  set.add(id);
}

/** Whether `agentId` is an isolated orchestrator this daemon started: its sub-tree's notices stay with it. */
export function isSilentOrchestrator(agentId: string | null | undefined): boolean {
  return !!agentId && orchestratorIds.has(agentId);
}

export const ORCHESTRATOR_REVIEW_NEXT =
  "Fix the findings that reproduce with one surgical fix delegate, run the checks once more, then end with your final summary for the main session.";
const ORCHESTRATOR_REVIEW_FAILED = "Read that slice's diff against the contract yourself, run the checks, and go on to your final summary.";
/** How much of the orchestrator's final summary the main session wakes up to. */
export const ORCHESTRATOR_HANDOVER_MAX = 4000;

/**
 * An isolated orchestrator ended its turn (or failed): its main session gets exactly one wake-up with the
 * final summary, unless it already collected it with faro_result or wait=true. The id is claimed before
 * the main session is read, so two turn ends (or a retry) never wake the main session twice. Returns what
 * to send to `mainId`, or null.
 */
export async function orchestratorHandover(
  paseo: PaseoApi,
  childId: string,
  failure?: string | null,
  /** What the caller already holds of the orchestrator (the turn-after hook has it), saving a refresh. */
  info?: { metadata?: Record<string, unknown> | null; labels?: Record<string, unknown> | null; title?: string | null },
): Promise<{ mainId: string; text: string } | null> {
  if (collecting.has(childId) || collectedOrchestrators.has(childId)) return null;
  const child = (info && info.metadata !== undefined ? info : (await paseo.agents.ref(childId).refresh().catch(() => null))?.agent) as
    | { metadata?: Record<string, unknown> | null; labels?: Record<string, unknown> | null; title?: string | null }
    | undefined;
  const meta = child?.metadata;
  if (!meta || !(orchestratorIds.has(childId) || isOrchestratorAgent(meta, child?.labels))) return null;
  const mainId = typeof meta[DELEGATED_BY] === "string" ? (meta[DELEGATED_BY] as string) : null;
  if (!mainId) return null;
  // The refresh above may have raced a faro_result call or another turn end.
  if (collecting.has(childId) || collectedOrchestrators.has(childId)) return null;
  remember(collectedOrchestrators, childId);
  const main = (await paseo.agents.ref(mainId).refresh().catch(() => null))?.agent as { archivedAt?: string | null } | undefined;
  if (!main || main.archivedAt) return null;
  const name = child?.title?.trim() ? ` "${child.title.trim().slice(0, 70)}"` : "";
  const last = (await lastMessages(paseo, childId).catch(() => ({ answer: null as string | null }))).answer;
  if (failure !== undefined) {
    const why = failure?.trim().replace(/[.!?]+$/, "").slice(0, 300);
    const lines = [`Faro: your orchestrator${name} (${childId}) stopped before it finished${why ? `: ${why}.` : "."}`];
    if (last?.trim()) lines.push("", "Its last answer:", "", handoverAnswer(last, ORCHESTRATOR_HANDOVER_MAX));
    lines.push("", "Look at what its workers changed (git status), then finish the job or tell the user what is left.");
    return { mainId, text: lines.join(NL_CHAR) };
  }
  const summary = last?.trim() ? handoverAnswer(last, ORCHESTRATOR_HANDOVER_MAX) : "(no final summary: read its thread and git status)";
  return { mainId, text: [`Faro: your orchestrator${name} (${childId}) finished. Its final summary:`, "", summary, "", "Check the claims you need, then answer the user."].join(NL_CHAR) };
}

/**
 * 1.25: what each lead's critics said, across reviews (server/reviewer.ts). Kept with Faro's state,
 * bounded there (200 threads, 100 findings each) and dropped when the lead is archived.
 */
export const criticFindings = new CriticFindings();

/** Records a review's structured findings for `leadId`; null when the review had none (plain prose). */
export function recordCriticFindings(leadId: string, review: string | null | undefined, store: CriticFindings = criticFindings): CriticSummary | null {
  const findings = parseStructuredReview(review);
  if (!findings.length) return null;
  try {
    store.record(leadId, findings);
    return store.summary(leadId);
  } catch (error) {
    console.error("Faro: critic findings:", error);
    return null;
  }
}

/**
 * Starts the checks track for a lead's opening build request, on another vendor than the lead when one
 * is free. Null when it doesn't apply or nobody can take it; at most one per lead.
 */
export async function startChecksTrack(paseo: PaseoApi, current: FaroValues | null, lead: Caller, request: string): Promise<string | null> {
  if (checksTracks.has(lead.id)) return null;
  // Claimed before the first await: two turn starts can both get past the check above, and the
  // one that yields in `decideKind` must not let the other spawn a second writer.
  const claim: ChecksTrack = { agentId: "", at: Date.now(), lane: "" };
  checksTracks.set(lead.id, claim);
  while (checksTracks.size > CHECKS_TRACKS_MAX) {
    const [oldest, old] = checksTracks.entries().next().value as [string, ChecksTrack];
    if (old.timer) clearTimeout(old.timer);
    checksTracks.delete(oldest);
  }
  try {
    const kind = (await decideKind(request, current)).kind;
    if (!CHECKS_KINDS.has(kind)) {
      if (checksTracks.get(lead.id) === claim) checksTracks.delete(lead.id);
      return null;
    }
    // Bound the map (and its deadline timers); the newest claim must not evict itself. A writer
    // that loses its entry would otherwise keep writing tests no lead can collect: stop it too.
    while (checksTracks.size > 200) {
      const oldest = checksTracks.keys().next().value as string | undefined;
      if (!oldest || oldest === lead.id) break;
      const old = checksTracks.get(oldest);
      if (old?.timer) clearTimeout(old.timer);
      checksTracks.delete(oldest);
      if (old?.agentId) void paseo.agents.ref(old.agentId).archive().catch((error) => console.error("Faro: checks track stop:", error));
    }
    const task = checksBrief(request);
    // On the lead's critical path: the best lane for the job, not the least busy one.
    const base = { task, title: "Checks from the spec", kind: "build" as TaskKind, escalate: false, ignoreLoad: true };
    let spawned = await spawnDelegate(paseo, current, lead, { ...base, avoid: [vendorOf(lead.provider, null)] });
    if (!spawned.childId) spawned = await spawnDelegate(paseo, current, lead, { ...base, avoid: [] });
    if (!spawned.childId || !spawned.pick) {
      if (checksTracks.get(lead.id) === claim) checksTracks.delete(lead.id);
      return null;
    }
    const childId = spawned.childId;
    // The lead may have been archived while the route resolved: no one is left to collect this
    // writer, so don't install a track (and its timer) for a dead lead. Stop it instead.
    if (checksTracks.get(lead.id) !== claim) {
      await paseo.agents.ref(childId).archive().catch((error) => console.error("Faro: checks track stop:", error));
      return null;
    }
    const track: ChecksTrack = {
      agentId: childId,
      at: Date.now(),
      lane: laneLabel(spawned.pick),
      provider: spawned.pick.lane.provider,
      model: spawned.pick.lane.model ?? null,
    };
    // The lead may be busy elsewhere when the writer reaches the deadline: stop it and steer the lead now,
    // instead of waiting for the lead's next faro_result call to notice.
    const timer = setTimeout(() => {
      const live = checksTracks.get(lead.id);
      if (!live || live.agentId !== childId || live.timer !== timer) return;
      void expireChecksTrack(paseo, lead.id)
        .then((text) => (text ? steering.send(paseo, { agentId: lead.id, text, mode: "steer", hold: false }, 0) : undefined))
        .catch((error) => console.error("Faro: checks deadline:", error));
    }, CHECKS_DEADLINE_MS);
    (timer as { unref?: () => void }).unref?.();
    track.timer = timer;
    checksTracks.set(lead.id, track);
    return childId;
  } catch (error) {
    if (checksTracks.get(lead.id) === claim) checksTracks.delete(lead.id);
    throw error;
  }
}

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

/** faro_delegate's input for every lead. Its fields and bounds are a contract (tests/token-budget.test.mjs). */
const delegateInput = z.object({
  task: z.string().min(1).max(32_000).describe("Self-contained brief"),
  title: z.string().max(70).optional(),
  kind: taskKind.optional(),
  model: z.string().max(40).optional(),
  avoid: z.array(z.string().max(80)).max(16).optional(),
  attempt: z.number().int().min(1).max(10).optional(),
  escalate: z.boolean().optional(),
  wait: z.boolean().optional(),
  wait_seconds: z.number().int().min(10).max(1500).optional(),
});
/** 1.25, Orchestrator leads only: hand the whole job to an isolated orchestrator that wakes the lead once. */
const delegateLayered = delegateInput.extend({
  orchestrate: z.boolean().optional().describe("Lead-tier orchestrator runs it all, wakes you once"),
});
const waitSecondsInput = z.number().int().min(0).max(1500).optional().describe("0 peeks");
/** faro_result's input for every lead (one agent). */
const resultInput = z.object({
  agent: z.string().min(1).describe(`Id or "${CHECKS_ALIAS}"`),
  wait_seconds: waitSecondsInput,
});
/** 1.25, Orchestrator leads and orchestrators: several agents collected in one held-open call. */
const resultBatch = z.object({
  agent: z.string().min(1).max(120).optional().describe(`Id or "${CHECKS_ALIAS}"`),
  agents: z.array(z.string().min(1).max(120)).max(16).optional().describe("Ids, collected together"),
  wait_seconds: waitSecondsInput,
});

/**
 * 1.25: `faro_delegate({ orchestrate: true })`. Starts the isolated orchestrator on a lead-tier lane (routed
 * as `plan`, the best lane for the job rather than the least busy or a fast worker), tagged so its own
 * workers, checks and reviews report to it and only its final summary reaches the lead, once.
 */
async function startOrchestrator(
  paseo: PaseoApi,
  current: FaroValues | null,
  lead: Caller,
  req: { task: string; title?: string; model?: string; avoid: string[]; wait: boolean; wait_seconds?: number },
): Promise<{ text: string; isError?: boolean; structuredContent?: unknown }> {
  const { result, pick, childId } = await spawnDelegate(paseo, current, lead, {
    task: req.task,
    title: req.title ?? `Orchestrator · ${req.task.split("\n")[0] ?? ""}`.slice(0, 70),
    kind: "plan",
    prefer: req.model,
    avoid: req.avoid,
    escalate: false,
    ignoreLoad: true,
    extraMeta: { [ROLE_META]: ROLE_ORCHESTRATOR, [ORCHESTRATOR_META.silent]: true, [ORCHESTRATOR_META.layer]: "orchestrator" },
    labels: { [LABEL_ROLE]: ROLE_ORCHESTRATOR },
  });
  if (!pick || !childId) return { isError: true, text: `Nobody to orchestrate.\n${describe(result)}` };
  remember(orchestratorIds, childId);
  remember(leadsWithOrchestrator, lead.id);
  const head = `Orchestrator ${childId} started on ${laneLabel(pick)}. It runs the whole job (workers, checks, reviews) and wakes you once with its verified summary.`;
  if (!req.wait) {
    const text = `${head}\nDon't poll it: end your turn now, or collect it with faro_result (agent "${childId}").`;
    return { text, structuredContent: { report: text, agentId: childId, pick: pickOut(pick), kind: "orchestrate" } };
  }
  const done = await collect(paseo, childId, req.wait_seconds ?? TOOL_WAIT_MAX_S, current?.verifyResults !== false);
  const text = `${head}\n\n${done.text}`;
  return { text, isError: done.isError, structuredContent: { report: text, agentId: childId, pick: pickOut(pick), kind: "orchestrate", status: done.status } };
}

/**
 * 1.25: which variant of the tools an agent gets. Absent: a normal lead, whose Turn-1 schemas stay as
 * they were. "lead": an Orchestrator lead (Home → Orchestrator), which may also delegate with
 * `orchestrate: true` and collect in batches. "orchestrator": the isolated orchestrator itself, which
 * batches but never starts another orchestrator.
 */
export type ToolLayer = "lead" | "orchestrator";

/** How much of one agent's report a batch keeps, so sixteen answers don't flood the caller. */
const BATCH_TEXT_MAX = 24_000;

/** `isError` is absent where faro_result never set it (a skipped or stopped checks track): its answers keep their shape. */
type ResultOne = { agentId: string; text: string; isError?: boolean; status: string; verified?: string };

/** Tools for the main agent: pick a model, delegate, collect, convene a council. */
export function routingTools(values: () => Promise<FaroValues | null>, convene?: Convene, layer?: ToolLayer): AgentToolDefinition[] {
  /** One faro_result answer: the checks alias, a council, or a subagent. */
  async function resultOne(given: string, wait_seconds: number | undefined, agent: { id: string }, paseo: PaseoApi): Promise<ResultOne> {
    let id = given;
    const track = checksTrackOf(agent.id);
    if (given.trim().toLowerCase() === CHECKS_ALIAS) {
      if (track?.failed) return { agentId: track.agentId, text: track.failed, isError: true, status: "failed" };
      if (track?.expired) return { agentId: track.agentId, text: CHECKS_EXPIRED, status: "stopped" };
      if (!track && checksSkipped.has(agent.id)) return { agentId: "", text: CHECKS_SKIPPED, status: "skipped" };
      if (!track?.agentId) {
        // A claimed track is routing its writer right now: saying "none" would send the lead
        // to start a second one, so name the short wait instead.
        const text = track
          ? "Faro is starting the checks track now: call faro_result again in a few seconds, before writing tests of your own."
          : "No checks track was started for this turn. If the job is more than a few lines, start one with faro_delegate as your notes say.";
        return { agentId: "", text, status: track ? "starting" : "none" };
      }
      id = track.agentId;
    }
    if (track && track.agentId === id) {
      // A writer that already failed answers at once, not with a wait on a dead agent.
      if (track.failed) return { agentId: id, text: track.failed, isError: true, status: "failed" };
      if (track.expired) return { agentId: id, text: CHECKS_EXPIRED, status: "stopped" };
      // A lead waiting on a writer past its deadline gets told to write the tests itself.
      if (Date.now() - track.at > CHECKS_DEADLINE_MS) {
        const stopped = await expireChecksTrack(paseo, agent.id).catch(() => null);
        if (stopped !== null) return { agentId: id, text: stopped, status: "stopped" };
      }
    }
    // Only a thread that could be a council chair is probed: the checks writer and threads
    // faro_delegate started never are, and the probe is a refresh RPC per call.
    const knownThread = (track && track.agentId === id) || delegatedThreads.has(id) || checksLeadOf(id) !== null;
    const council = knownThread ? null : await councilOf(paseo, id);
    const done = council ? await collectCouncil(paseo, id, (wait_seconds ?? TOOL_WAIT_MAX_S) * 1000) : await collect(paseo, id, wait_seconds ?? TOOL_WAIT_MAX_S, (await values())?.verifyResults !== false);
    // The timer may have stopped the writer while this call waited on it.
    if (track && track.agentId === id) {
      if (track.failed) return { agentId: id, text: track.failed, isError: true, status: "failed" };
      if (track.expired) return { agentId: id, text: CHECKS_EXPIRED, status: "stopped" };
      // Delivered (or dead): the deadline timer has nothing left to watch. A peek or timeout keeps it.
      if (done.status === "idle" || done.status === "error") {
        track.collected = true;
        if (track.timer) {
          clearTimeout(track.timer);
          delete track.timer;
        }
      }
    }
    const verified = "verified" in done ? (done.verified as string | undefined) : undefined;
    // The checks are in: the next step of the playbook, said when it applies rather than once at the start.
    const text = track?.agentId === id && done.status === "idle" ? `${done.text}\n\n${CHECKS_NEXT}` : done.text;
    return { agentId: id, text, isError: done.isError, status: done.status, ...(verified ? { verified } : {}) };
  }

  /** 1.25: several agents in ONE held-open call: all waited on at once, one consolidated report. */
  async function resultBatchOf(ids: string[], wait_seconds: number | undefined, agent: { id: string }, paseo: PaseoApi) {
    const settled = await Promise.allSettled(ids.map((id) => resultOne(id, wait_seconds, agent, paseo)));
    const results: ResultOne[] = settled.map((s, i) =>
      s.status === "fulfilled"
        ? s.value
        : { agentId: ids[i]!, text: `Subagent ${ids[i]}: could not be read: ${s.reason instanceof Error ? s.reason.message : String(s.reason)}`, isError: true, status: "error" },
    );
    const count = (pred: (r: ResultOne) => boolean) => results.filter(pred).length;
    const done = count((r) => r.status === "idle");
    const failed = count((r) => r.isError || r.status === "error" || r.status === "failed");
    const waiting = results.filter((r) => r.status === "timeout" || r.status === "starting").map((r) => r.agentId || "checks");
    const per = Math.max(2000, Math.floor(BATCH_TEXT_MAX / Math.max(1, results.length)));
    const lines = [`Batch of ${results.length}: ${done} done, ${failed} failed, ${waiting.length} still working.`];
    if (waiting.length) lines.push(`Still working: call faro_result again with agents ${JSON.stringify(waiting)}.`);
    results.forEach((r, i) => {
      const body = r.text.length > per ? `${r.text.slice(0, per)}\n…(clipped)` : r.text;
      lines.push("", `### ${i + 1}/${results.length} · ${r.agentId || ids[i]}`, body);
    });
    const text = lines.join(NL_CHAR);
    return {
      text,
      isError: results.length > 0 && failed === results.length,
      structuredContent: {
        report: text,
        results: results.map((r, i) => ({ agentId: r.agentId || ids[i]!, status: r.status, isError: r.isError === true, ...(r.verified ? { verified: r.verified } : {}) })),
        pending: waiting,
      },
    };
  }

  return [
    defineAgentTool({
      name: "faro_route",
      title: "Pick a model",
      description: "Advice only: best model and effort for a task.",
      input: z.object({
        task: z.string().min(1).max(32_000),
        kind: taskKind.optional(),
        avoid: z.array(z.string().max(80)).max(16).optional(),
        attempt: z.number().int().min(1).max(10).optional(),
        escalate: z.boolean().optional(),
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
        "Starts a subagent; returns its id for faro_result, or its answer with wait=true.",
      // A normal lead's schema is unchanged; only an Orchestrator lead sees `orchestrate` (the cast is for
      // the types: the schema decides at run time, and `orchestrate` is undefined without it).
      input: (layer === "lead" ? delegateLayered : delegateInput) as typeof delegateLayered,
      async execute({ task, title: given, kind: givenKind, model, avoid: avoided, attempt, escalate, wait, wait_seconds, orchestrate }, { agent, paseo }) {
        const current = await values();
        const callerIsOrchestrator = orchestratorIds.has(agent.id) || isOrchestratorAgent(agent.metadata);
        if (orchestrate === true) {
          if (callerIsOrchestrator) return { isError: true, text: "You are the orchestrator: delegate workers, not another orchestrator." };
          return startOrchestrator(paseo, current, agent, { task, title: given, model, avoid: avoided ?? [], wait: wait === true, wait_seconds });
        }
        const kind = givenKind ?? (await decideKind(task, current)).kind;
        // A small spec (task-size.ts): in the 1.23 bench a max-effort review there took 3-5 minutes the
        // lead then waited out, on tasks a plain agent finished in 7-10. Answer at once instead.
        if (kind === "review" && checksSkipped.has(agent.id)) {
          return { text: REVIEW_SKIPPED, structuredContent: { report: REVIEW_SKIPPED, agentId: null, status: "skipped", kind } };
        }
        const avoid = avoided ?? (kind === "review" ? [vendorOf(agent.provider, null)] : []);
        const { result, pick, childId } = await spawnDelegate(paseo, current, agent, {
          task,
          title: given,
          kind,
          prefer: model,
          avoid,
          escalate: escalate === true || (attempt ?? 1) >= 3,
          // 1.23: a review is the lead's last wait: the best other-vendor reviewer, not the least busy lane.
          ignoreLoad: kind === "review",
          attempt: attempt ?? 1,
          // 1.25: what an orchestrator starts is the swimlane's worker layer.
          ...(callerIsOrchestrator ? { extraMeta: { [ORCHESTRATOR_META.layer]: "worker" } } : {}),
        });
        if (!pick || !childId) return { isError: true, text: `Nobody to delegate to.\n${describe(result)}` };
        const head = `Subagent ${childId} started on ${laneLabel(pick)} (${KIND_LABEL[kind].toLowerCase()}). Why: ${pick.reasons.slice(0, 3).join("; ") || "top score"}.`;
        if (!wait) {
          const text = `${head}\nCollect it with faro_result (agent "${childId}").`;
          return { text, structuredContent: { report: text, agentId: childId, pick: pickOut(pick), kind } };
        }
        const done = await collect(paseo, childId, wait_seconds ?? TOOL_WAIT_MAX_S, current?.verifyResults !== false);
        const text = `${head}\n\n${done.text}`;
        return { text, isError: done.isError, structuredContent: { report: text, agentId: childId, pick: pickOut(pick), kind, status: done.status } };
      },
    }),
    defineAgentTool({
      name: "faro_result",
      title: "Collect result",
      description: `Waits up to ${TOOL_WAIT_MAX_S} s per call for a subagent or council.`,
      // A normal lead's schema is unchanged (one required `agent`); Orchestrator leads and orchestrators
      // also get `agents`. The cast is for the types only.
      input: (layer ? resultBatch : resultInput) as typeof resultBatch,
      async execute({ agent: given, agents: many, wait_seconds }, { agent, paseo }) {
        if (many?.length) {
          // Dedupe, keep order; a single `agent` beside the list joins it.
          const ids = [...new Set([...many, ...(given ? [given] : [])].map((s) => s.trim()).filter(Boolean))].slice(0, 16);
          if (ids.length) return resultBatchOf(ids, wait_seconds, agent, paseo);
        }
        if (!given?.trim()) {
          const text = 'Name the subagent: `agent: "<id>"` (or `agents: [...]` for several at once).';
          return { isError: true, text, structuredContent: { report: text, agentId: null, status: "error" } };
        }
        const one = await resultOne(given, wait_seconds, agent, paseo);
        return {
          text: one.text,
          ...(one.isError !== undefined ? { isError: one.isError } : {}),
          structuredContent: { report: one.text, agentId: one.agentId || null, status: one.status, ...(one.verified ? { verified: one.verified } : {}) },
        };
      },
    }),
    ...(convene
      ? [
          defineAgentTool({
            name: "faro_council",
            title: "Convene a council",
            description:
              "Costly: 2–4 vendors debate a hard decision, a chair decides. wait=true returns it.",
            input: z.object({
              question: z.string().min(3).max(8000).describe("Self-contained: options, limits, files"),
              members: z.number().int().min(2).max(4).optional(),
              wait: z.boolean().optional(),
              wait_seconds: z.number().int().min(30).max(1800).optional(),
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
