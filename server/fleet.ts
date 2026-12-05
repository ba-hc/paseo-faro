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
  exhaustKey,
  gatewayOf,
  hasOwnSource,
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
import { lastCheckRun, mayRunRepoCode, runCheck } from "./check";
import { dirtyPaths, git, gitHead, gitSummary, parseNumstat } from "./git";
import { changedSinceSnapshot, readSnapshot } from "./handback";
import { ASK_MODES, BYPASS_MODES, START_TREE_META, modeBase } from "../shared/contracts";
import { latestExchange } from "./timeline";
import { steering } from "./steer";
import { faroState } from "./state";
import { projectConfig, type ProjectConfig } from "./project";
import { capThinkingOption, classifyFlight, type Flight } from "../shared/flight";
import { sizeBucketOf, type SizeBucket } from "../shared/track";
import { runsOpencode } from "../shared/prices";
import { CriticFindings, parseStructuredReview, verifyReviewRepro, type CriticSummary, type ProvenFinding, type ReproExec, type StructuredFinding } from "./reviewer";
import { REVIEW_FORMAT_META, REVIEW_FORMAT_VALUE, REVIEW_MAX_FINDINGS, formatReproduced, reproducedOnly, withReviewFormat } from "../shared/review-format";
import { StrikeLedger, classifyTry, type Plan, type Verdict } from "../shared/strikes";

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
  bases = null;
}

const BASES_TTL_MS = 5 * 60_000;
const NO_BASES: ReadonlyMap<string, string> = new Map();
let bases: { at: number; map: ReadonlyMap<string, string> } | null = null;
let basesReading: Promise<ReadonlyMap<string, string>> | null = null;

/**
 * What each custom provider ultimately extends ("claude-lean" → "claude", a wrapper of OpenCode →
 * "opencode"), read from the daemon config: the provider snapshot doesn't say. A wrapper of OpenCode
 * serves the same paid gateways, so the router needs this to hold it to the spend rule. Kept five
 * minutes; past that the kept copy answers at once and a fresh read runs behind it. The first read
 * waits at most two seconds, and a config that can't be read leaves what was known.
 */
async function providerBases(paseo: PaseoApi): Promise<ReadonlyMap<string, string>> {
  const stale = !bases || Date.now() - bases.at >= BASES_TTL_MS;
  if (stale && !basesReading) {
    const generation = fleetGeneration;
    basesReading = (async () => {
      let map = bases?.map ?? NO_BASES;
      try {
        const { config } = (await paseo.config.get()) as { config?: Record<string, any> };
        const defs = (config?.agents?.providers ?? config?.providers ?? {}) as Record<string, { extends?: unknown } | null>;
        const root = (id: string, seen: Set<string>): string | null => {
          const next = defs[id]?.extends;
          if (typeof next !== "string" || !next || seen.has(id)) return null;
          seen.add(id);
          return root(next, seen) ?? next;
        };
        const next = new Map<string, string>();
        for (const id of Object.keys(defs)) {
          const base = root(id, new Set());
          // A provider that extends itself (or a loop) has no base to speak of.
          if (base && base !== id) next.set(id, base);
        }
        map = next;
      } catch {
        // A config blip forgets nothing.
      }
      if (generation === fleetGeneration) bases = { at: Date.now(), map };
      return map;
    })().finally(() => {
      basesReading = null;
    });
  }
  if (bases) return bases.map;
  const first = basesReading!;
  // Never hold the catalogue for a slow config: the read lands in `bases` when it finishes.
  return Promise.race([
    first,
    new Promise<ReadonlyMap<string, string>>((done) => {
      const timer = setTimeout(() => done(NO_BASES), 2_000);
      timer.unref?.();
    }),
  ]);
}

/** The provider a custom one extends, from the last config read; undefined for a built-in or when unknown. */
export function providerBase(provider: string): string | undefined {
  return bases?.map.get(provider);
}

/** The provider whose modes apply to `provider` ("claude-orq/claude-sonnet-5-5" → "claude"), from the last config read (2.0.1). */
export function modeBaseOf(provider: string): string {
  const head = provider.split("/")[0] ?? provider;
  return modeBase(head, providerBase(head));
}

/**
 * What the custom provider of `provider` extends, read now when no config read has happened yet (a
 * new agent right after a daemon start): at most two seconds, and only for a provider Faro doesn't know.
 */
export async function providerBaseNow(paseo: PaseoApi, provider: string): Promise<string | undefined> {
  const head = provider.split("/")[0] ?? provider;
  if (Object.prototype.hasOwnProperty.call(BYPASS_MODES, head) || Object.prototype.hasOwnProperty.call(ASK_MODES, head)) return undefined;
  return (await providerBases(paseo).catch(() => NO_BASES)).get(head);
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
  const basesP = providerBases(paseo).catch(() => NO_BASES);
  // Keep the last good catalogue when a read fails.
  pendingProviders = Promise.all([snapshotP, basesP]).then(([snapshot, known]) => (!snapshot && cache ? cache.providers : providersFromSnapshot(snapshot?.entries, known)));
  const job = (async () => {
    const [snapshot, usage, known] = await Promise.all([
      snapshotP,
      paseo.providers.listUsage().catch((error: unknown) => {
        console.error("Faro: usage:", error);
        return null;
      }),
      basesP,
    ]);
    const next: Fleet = {
      providers: providersFromSnapshot(snapshot?.entries, known),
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
 * once instead of failing on Go again. 2.0.3: the real quota stops (not a swarm's soft 429 hints)
 * are kept in `faroState` under "exhausted", so a daemon restart doesn't send the next task
 * straight back to a spent gateway.
 */
const exhaustedUntil = new Map<string, { at: number; soft: boolean }>();
const EXHAUSTED_KEY = "exhausted";

/** Writes the hard marks still running to `faroState`; only once a file backs it, so tests stay clean. */
function saveExhausted(now = Date.now()): void {
  if (!faroState.enabled) return;
  const out: Record<string, number> = {};
  for (const [gateway, held] of exhaustedUntil) if (!held.soft && held.at > now) out[gateway] = held.at;
  faroState.set(EXHAUSTED_KEY, out);
}

/**
 * Loads the hard marks kept in `faroState` that haven't run out (after a restart). A fresher mark
 * already in memory wins, and the file is rewritten without what ran out. Returns how many were restored.
 */
export function restoreExhausted(now = Date.now()): number {
  const raw = faroState.get<Record<string, number>>(EXHAUSTED_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return 0;
  let n = 0;
  for (const [gateway, at] of Object.entries(raw)) {
    if (typeof at !== "number" || !Number.isFinite(at) || at <= now) continue;
    // Never longer than markExhausted would hold one.
    const until = Math.min(at, now + 8 * 86400_000);
    const held = exhaustedUntil.get(gateway);
    if (held && held.at > now && (!held.soft || held.at >= until)) continue;
    exhaustedUntil.set(gateway, { at: until, soft: false });
    n++;
  }
  // The file then holds what memory holds: expired and malformed entries go, a fresher mark stays.
  saveExhausted(now);
  return n;
}

/**
 * Mark a gateway or login ("opencode-go", "claude", "claude-work": see `exhaustKeyFor`) out of quota
 * until `until` (ms), or 6 hours when unknown. `soft` is a swarm's "this provider keeps
 * rate-limiting": the router steers around it but may still use it (`RouteRequest.cooling`), and it
 * never softens a real quota stop that is still running.
 */
export function markExhausted(gateway: string, until: number | null, now = Date.now(), soft = false): void {
  const at = until != null && until > now ? Math.min(until, now + 8 * 86400_000) : now + 6 * 3600_000;
  const held = exhaustedUntil.get(gateway);
  if (soft && held && !held.soft && held.at > now) return;
  exhaustedUntil.set(gateway, { at, soft });
  // A soft hint stays in memory; replacing an old hard mark with it still rewrites the file.
  if (!soft || held?.soft === false) saveExhausted(now);
}

/**
 * What a limit on this lane marks: the login itself when the usage reports have a source for it, so
 * a second login of one vendor stays usable; its plan's gateway otherwise (shared/router.ts).
 */
export function exhaustKeyFor(provider: string, model: string | null): string {
  return exhaustKey(cache?.quotas ?? [], provider, model, providerBase(provider));
}

/**
 * A turn completed on this lane, so its quota works: the mark it was under goes, instead of
 * skipping the lane until the guessed reset. Free when nothing is marked (every turn calls it).
 */
export function clearExhaustedFor(provider: string, model: string | null): void {
  if (exhaustedUntil.size === 0) return;
  const base = providerBase(provider);
  const before = exhaustedUntil.size;
  if (runsOpencode(provider, base)) {
    exhaustedUntil.delete(gatewayOf(provider, model, base));
  } else {
    exhaustedUntil.delete(provider);
    // A plan-level mark belongs to logins with no usage source of their own; with the reports not at
    // hand it is left, since a sibling login's own mark must not be wiped by this one's success.
    if (cache && !hasOwnSource(cache.quotas, provider)) exhaustedUntil.delete(subscriptionOf(provider));
  }
  if (exhaustedUntil.size !== before) saveExhausted();
}

/** Forgets every gateway marked out of quota (tests, and a fresh start). */
export function resetExhausted(): void {
  exhaustedUntil.clear();
  saveExhausted();
}

/** Gateways marked out right now: every one, or only the real quota stops (`hard`) or only a swarm's rate-limit hints (`soft`). */
export function exhaustedNow(now = Date.now(), kind: "all" | "hard" | "soft" = "all"): string[] {
  const out: string[] = [];
  for (const [gateway, held] of exhaustedUntil) {
    if (held.at <= now) exhaustedUntil.delete(gateway);
    else if (kind === "all" || (kind === "soft") === held.soft) out.push(gateway);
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
  const out = exhaustedNow(now, "hard");
  const exhausted = out.length || req.exhausted?.length ? [...new Set([...(req.exhausted ?? []), ...out])] : undefined;
  const soft = exhaustedNow(now, "soft");
  const cooling = soft.length || req.cooling?.length ? [...new Set([...(req.cooling ?? []), ...soft])] : undefined;
  return route(fleet.providers, fleet.quotas, withProject(prefsOf(values), config), { ...req, load: running, ...(exhausted ? { exhausted } : {}), ...(cooling ? { cooling } : {}), ...(learned && learned.size ? { track: learned } : {}) });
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

/** What the daemon saw of a finished worker: the claim, what git shows it changed, and Faro's own check run. */
type Inspected = { verified: Verified | null; claim: ReturnType<typeof parseWorkerResult>; changed: string[]; check: { ok: boolean; excerpt: string } | null };

/**
 * A subagent's claim checked by the daemon: its faro-result block against git, and (for writing
 * work that says DONE) the project check run here. `verified` is null for agents Faro didn't delegate.
 */
async function inspectWorker(snap: { cwd: string; metadata?: Record<string, unknown> | null } & Record<string, unknown>, answer: string | null, runIt: boolean): Promise<Inspected | null> {
  if (typeof snap.metadata?.[DELEGATED_BY] !== "string") return null;
  const kind = typeof snap.metadata?.[ROUTE_META.kind] === "string" ? (snap.metadata[ROUTE_META.kind] as string) : null;
  const claim = parseWorkerResult(answer);
  // Without a status there is nothing to verify: don't scan the tree for it.
  if (!claim?.status) return { verified: verifyClaim(claim, kind, [], null), claim, changed: [], check: null };
  // No folder means no tree to observe; never run git in the daemon's own directory (an empty
  // or relative cwd would resolve there).
  const cwd = typeof snap.cwd === "string" && snap.cwd && isAbsolute(snap.cwd) ? snap.cwd : null;
  if (!cwd) return { verified: null, claim, changed: [], check: null };
  const writing = !!kind && WRITING_KINDS.has(kind);
  // Only a DONE writing claim, or one that lists files, can use the change list: skip git otherwise.
  if (claim.files.length === 0 && !(claim.status === "DONE" && writing)) return { verified: verifyClaim(claim, kind, [], null), claim, changed: [], check: null };
  // Its own changes: against the tree when it was created; without that snapshot, everything since then.
  const start = readSnapshot(snap.metadata?.[START_TREE_META]);
  const since = typeof snap.createdAt === "string" ? snap.createdAt : null;
  const changed = start
    ? await changedSinceSnapshot(cwd, start).then((c) => [...new Set([...c.tracked, ...c.added])]).catch(() => [])
    : since
      ? await changedSince(cwd, since).catch(() => [])
      : [];
  const run = runIt && claim.status === "DONE" && writing && changed.length ? await runCheck(cwd).catch(() => null) : null;
  const check = run?.command ? { ok: run.ok, excerpt: failureExcerpt(run.output, 1200) } : null;
  return { verified: verifyClaim(claim, kind, changed, check), claim, changed, check };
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

// ── 2.0: the strike ledger, reproduced-only review and the orchestrator's caps ───────────────────

/**
 * What Faro remembers of the delegates an Orchestrator-mode lead or an isolated orchestrator starts
 * (shared/strikes.ts): which try failed on its own and on which vendor, so a retry is counted by the
 * daemon, kept off that vendor and escalated, and a fourth try is refused.
 */
export const strikes = new StrikeLedger();

/** A provider's quota, rate limit or outage is never the worker's doing. Loaded on use: limits.ts imports this file. */
async function providerStopped(text: string | null | undefined): Promise<boolean> {
  if (!text) return false;
  const [{ isLimitError }, { isOutageError }] = await Promise.all([import("./limits"), import("./outage")]);
  return isLimitError(text) || isOutageError(text);
}

type Finished = { metadata?: Record<string, unknown> | null };

/** Strike, neutral or clean for a delegate that ended, from what the daemon saw of it (shared/strikes.ts has the rule). */
async function tryVerdict(snap: Finished, status: string, error: string | null, answer: string | null, inspected: Inspected | null): Promise<Verdict> {
  const kind = typeof snap.metadata?.[ROUTE_META.kind] === "string" ? (snap.metadata[ROUTE_META.kind] as string) : null;
  const claim = inspected?.claim ?? null;
  // A provider that stopped the turn says so in the error; one that answered with its limit text has no status block.
  const providerStop = await providerStopped(status === "idle" ? (claim?.status ? null : answer) : (error ?? answer));
  return classifyTry({
    ended: status === "idle" ? "idle" : status === "error" ? "error" : "other",
    providerStop,
    kind,
    said: claim?.status ?? null,
    checkPassedSaid: claim?.checkPassed ?? null,
    verified: inspected?.verified?.status ?? null,
    changed: inspected?.changed ?? [],
    check: inspected?.check ?? null,
    blocker: claim?.blockers[0] ?? null,
  });
}

/** A delegate the ledger tracks has ended: judge it now. Untracked agents (a normal lead's) cost one lookup. */
async function settleTry(agentId: string, snap: Finished, status: string, error: string | null, answer: string | null, inspected: Inspected | null): Promise<void> {
  const tracked = strikes.entry(agentId);
  if (!tracked || tracked.outcome !== "pending") return;
  strikes.settle(agentId, await tryVerdict(snap, status, error, answer, inspected));
}

/** What Paseo's error says when an agent isn't there any more, as against a read that failed. */
const GONE = /not found|no such agent|unknown agent|does not exist|archived/i;

/**
 * Before a retry: the earlier delegate's outcome, known to the ledger (collect settled it) or worked out now
 * from the agent itself, cheaply: its claim against git, no check run. A try still running stays pending (the
 * ledger refuses a second writer on the task). Returns the id the ledger knows it by, or null when it isn't one
 * of this thread's delegates; "unreadable" when the agent couldn't be read this time (it may still be running).
 */
async function settleEarlier(paseo: PaseoApi, thread: string, retryOf: string): Promise<string | null | "unreadable"> {
  const known = strikes.taskOf(retryOf, thread)?.entries.find((e) => e.id === retryOf);
  if (known && known.outcome !== "pending") return retryOf;
  let read: { agent?: unknown } | null;
  try {
    read = await paseo.agents.ref(retryOf).refresh();
  } catch (error) {
    // Only an agent Paseo says is gone is settled below; a read that merely failed says nothing about whether it still runs.
    if (!GONE.test(error instanceof Error ? error.message : String(error))) return "unreadable";
    read = null;
  }
  const agent = read?.agent as
    | { status?: string; provider?: string; model?: string | null; cwd?: string; createdAt?: string; metadata?: Record<string, unknown> | null }
    | undefined;
  if (!agent) {
    // Gone before anyone read it: it can't be running, and nothing says it was the worker's fault.
    if (known) strikes.settle(retryOf, { outcome: "neutral", reason: "its agent can't be read any more" });
    return known ? retryOf : null;
  }
  if (agent.metadata?.[DELEGATED_BY] !== thread) return null;
  if (agent.status === "running" || agent.status === "initializing") return known ? retryOf : null;
  const status = agent.status === "idle" ? "idle" : agent.status === "error" ? "error" : "other";
  const answer = status === "idle" ? (await lastMessages(paseo, retryOf).catch(() => ({ answer: null as string | null }))).answer : null;
  const inspected = status === "idle" ? await inspectWorker(agent as never, answer, false).catch(() => null) : null;
  const verdict = await tryVerdict(agent, status, null, answer, inspected);
  if (known) {
    strikes.settle(retryOf, verdict);
    return retryOf;
  }
  const kind = agent.metadata?.[ROUTE_META.kind];
  const lane = typeof agent.metadata?.[ROUTE_META.lane] === "string" ? (agent.metadata[ROUTE_META.lane] as string) : [agent.provider, agent.model].filter(Boolean).join("/");
  return strikes.adopt(thread, retryOf, { role: kind === "review" ? "review" : "write", lane, vendor: agent.provider ? vendorOf(agent.provider, agent.model ?? null) : "other", verdict });
}

/** What re-running a formatted review's commands gave. */
export type ReviewProof =
  | { checked: true; text: string; reproduced: ProvenFinding[]; dropped: ProvenFinding[] }
  | { checked: false; note: string; findings: StructuredFinding[] };
/** Test seams: how a repro command runs, and whether Faro may run the folder's own code (`mayRunRepoCode`). */
export type ReproDeps = { exec?: ReproExec; trusted?: (cwd: string) => Promise<boolean> };

/** One repro command may run this long, and one review's commands this long in all: the lead is waiting. */
export const REVIEW_REPRO_TIMEOUT_MS = 15_000;
export const REVIEW_REPRO_BUDGET_MS = 25_000;
/** Said when the commands ran and none failed: nothing to fix, so no fix round. */
const REVIEW_NOTHING_REPRODUCED = "Don't start a fix for this review: run the checks once and go on.";

// ── 2.0 Loop 3: what a reproduced finding can teach ──────────────────────────────────────────────

/** A review whose findings reproduced: the thread that asked for it, the folder they ran in, and the findings that failed as claimed. */
export type ReviewLesson = { thread: string; review: string; cwd: string; reproduced: readonly ProvenFinding[] };
type LessonSink = (lesson: ReviewLesson) => void | Promise<void>;
const lessonSinks = new Set<LessonSink>();
const lessonJobs = new Set<Promise<void>>();

/**
 * Registers who hears about reproduced findings (project memory keeps them as rule candidates). Called once per review
 * that was proven in a trusted repo, never for a review in prose or one that proved nothing. Returns how to stop.
 */
export function onReviewReproduced(sink: LessonSink): () => void {
  lessonSinks.add(sink);
  return () => void lessonSinks.delete(sink);
}

/** Resolves once every sink has finished with what it was told so far; for tests and shutdown. */
export async function lessonsSettled(): Promise<void> {
  while (lessonJobs.size) await Promise.all([...lessonJobs]);
}

/** Tells the sinks without making the lead wait: a sink that throws or is slow costs the review nothing. */
function teach(lesson: ReviewLesson): void {
  for (const sink of lessonSinks) {
    const job: Promise<void> = (async () => sink(lesson))()
      .catch((error) => console.error("Faro: review lesson:", error instanceof Error ? error.message : error))
      .finally(() => void lessonJobs.delete(job));
    lessonJobs.add(job);
  }
}

async function runProof(id: string, lead: string | null, cwd: string | null, raw: string, deps: ReproDeps): Promise<ReviewProof | null> {
  const found = parseStructuredReview(raw);
  if (!found.length) return null;
  const folder = cwd && isAbsolute(cwd) ? cwd : null;
  // A repro runs the repo's own scripts: only where you trusted its .faro files or allowed its check (a fresh clone has neither).
  const trusted = folder ? await (deps.trusted ?? mayRunRepoCode)(folder).catch(() => false) : false;
  if (!folder || !trusted) {
    return { checked: false, findings: found, note: `Faro did not re-run these findings' commands (${folder ? "you haven't trusted this repo's command files or allowed its check" : "no folder to run them in"}): treat them as unproven.` };
  }
  const started = Date.now();
  const memo = new Map<string, ProvenFinding>();
  const out: ProvenFinding[] = [];
  for (const [i, f] of found.entries()) {
    if (i >= REVIEW_MAX_FINDINGS) {
      out.push({ ...f, proven: null, reason: "not run: past the finding cap" });
      continue;
    }
    const cmd = f.repro_cmd?.trim() ?? "";
    let hit = cmd ? memo.get(cmd) : undefined;
    if (!hit) {
      const left = REVIEW_REPRO_BUDGET_MS - (Date.now() - started);
      hit =
        !cmd || left >= 1000
          ? await verifyReviewRepro(folder, f, { trusted: true, timeoutMs: Math.min(REVIEW_REPRO_TIMEOUT_MS, left), ...(deps.exec ? { exec: deps.exec } : {}) })
          : { ...f, proven: null, reason: "not run: out of time" };
      if (cmd) memo.set(cmd, hit);
    }
    out.push({ ...f, proven: hit.proven, reason: hit.reason, ...(hit.proof ? { proof: hit.proof } : {}) });
  }
  const { reproduced, dropped } = reproducedOnly(out);
  if (lead) strikes.noteFindings(lead, reproduced.length, dropped.length);
  // Only what failed as claimed in a trusted repo is evidence a lesson can stand on; nothing is written to the repo from here.
  if (reproduced.length) teach({ thread: lead ?? id, review: id, cwd: folder, reproduced });
  return { checked: true, text: formatReproduced(reproduced, dropped), reproduced, dropped };
}

/** Proofs by review id, so a second read of a finished review (a peek, a retried call, the hook) never re-runs or re-counts. */
const reviewProofs = new Map<string, Promise<ReviewProof | null>>();

/**
 * A review's findings with their commands re-run where Faro may run the repo's own code (`mayRunRepoCode`: the
 * daemon's check, not the reviewer's word): only reproduced ones come back as text, with a count of the rest. Null
 * for a review in prose, which is forwarded as it is. Nothing trusted or allowed, or no folder: nothing runs, and
 * the proof says so.
 */
export function proveReview(id: string, lead: string | null, cwd: string | null, raw: string, deps: ReproDeps = {}): Promise<ReviewProof | null> {
  const hit = reviewProofs.get(id);
  if (hit) return hit;
  const job = runProof(id, lead, cwd, raw, deps);
  reviewProofs.set(id, job);
  while (reviewProofs.size > 200) reviewProofs.delete(reviewProofs.keys().next().value as string);
  job.catch(() => {
    if (reviewProofs.get(id) === job) reviewProofs.delete(id);
  });
  return job;
}

/** `proveReview` for a review delegate that was asked for the format; null for any other agent. */
async function proveFormatted(agentId: string, snap: { cwd?: string; metadata?: Record<string, unknown> | null }, raw: string): Promise<ReviewProof | null> {
  const meta = snap.metadata;
  if (meta?.[REVIEW_FORMAT_META] !== REVIEW_FORMAT_VALUE || meta[ROUTE_META.kind] !== "review") return null;
  return proveReview(agentId, typeof meta[DELEGATED_BY] === "string" ? (meta[DELEGATED_BY] as string) : null, snap.cwd ?? null, raw);
}

/** Waits for a delegated agent and reports its state and last answer. */
async function collect(paseo: PaseoApi, agentId: string, seconds: number, verify = true): Promise<{ text: string; status: string; isError: boolean; verified?: string }> {
  collectingStart(agentId);
  try {
    const handle = paseo.agents.ref(agentId);
    const result = await handle.waitForFinish(toolWaitMs(seconds));
    // The answer is for an agent whose turn ended; a timeout or a permission wait has only what it said so far, which is no answer.
    const ended = result.status === "idle" || result.status === "error";
    // An empty lastMessage is not an answer: read the timeline instead.
    const raw = ended ? result.lastMessage?.trim() || (await lastMessages(paseo, agentId)).answer : null;
    // ANSI codes, progress bars, repeated lines and passing tests stay out of the parent's context.
    const answer = raw ? cleanOutput(raw) : null;
    const snap = handle.current();
    const who = snap ? `${snap.title ?? agentId.slice(0, 8)} (${snap.provider}${snap.model ? `, ${snap.model}` : ""})` : agentId;
    const lines = [`Subagent ${who}: ${STATUS_TEXT[result.status] ?? result.status}.`];
    if (result.error) lines.push(`Error: ${result.error}`);
    if (result.status === "timeout") lines.push(`Call faro_result with agent "${agentId}" again to keep waiting.`);
    let verified: Verified | null = null;
    let inspected: Inspected | null = null;
    if (result.status === "idle" && snap) {
      inspected = await inspectWorker(snap as never, raw ?? null, verify).catch(() => null);
      verified = inspected?.verified ?? null;
      if (verified) {
        const said = parseWorkerResult(raw)?.status;
        lines.push(`Faro verified: ${verified.status}${said && said !== verified.status ? ` (it said ${said})` : ""}.`, ...verified.notes.map((n) => `- ${n}`));
      }
    }
    // 2.0: a review that was asked for findings with commands is read back with only the ones that reproduce.
    const proof = answer && verify && result.status === "idle" && snap ? await proveFormatted(agentId, snap as never, raw ?? "").catch(() => null) : null;
    if (answer) lines.push("", "## Last answer", proof?.checked ? clipped(proof.text) : clipped(answer), ...(proof && !proof.checked ? ["", proof.note] : []));
    // 2.0: a delegate the strike ledger tracks has ended: judge it now, from what the daemon just saw.
    if ((result.status === "idle" || result.status === "error") && snap) await settleTry(agentId, snap as never, result.status, result.error ?? null, answer, inspected).catch(() => undefined);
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
    /** 2.0: ask a review for findings with commands (shared/review-format.ts); only these are filtered when they finish. */
    reviewFormat?: boolean;
    /**
     * 2.0: text Faro adds after the lead's task (a retry's evidence, shared/strikes.ts healBrief). Not part of the spec
     * the flight and the size bucket are judged on: a retry must not change mode because the evidence is long.
     */
    addendum?: string;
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
  const formatted = req.reviewFormat === true && req.kind === "review";
  const brief = req.addendum ? `${req.task}\n\n${req.addendum}` : req.task;
  const options = {
    config: pickConfig(pick),
    prompt: formatted ? withReviewFormat(brief) : brief,
    title,
    parent: caller.id,
    metadata: { ...routeMeta(pick, req.kind), [DELEGATED_BY]: caller.id, [FLIGHT_META.size]: sizeBucket, [FLIGHT_META.mode]: flight.mode, [FLIGHT_META.ceiling]: flight.thinkingCeiling, ...(formatted ? { [REVIEW_FORMAT_META]: REVIEW_FORMAT_VALUE } : {}), ...(req.extraMeta ?? {}) },
    ...(req.labels ? { labels: req.labels } : {}),
  };
  const child = caller.workspaceId
    ? await paseo.workspaces.ref(caller.workspaceId).agents.create(options)
    : await paseo.agents.create({ ...options, cwd: caller.cwd });
  markDelegated(child.id);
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
  // 2.0: a thread's counters and tasks go with it; a finished review's proof with the review.
  strikes.forget(agentId);
  reviewProofs.delete(agentId);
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
  strikeTasks: number;
  strikeThreads: number;
  reviewProofs: number;
} {
  return {
    strikeTasks: strikes.sizes().tasks,
    strikeThreads: strikes.sizes().threads,
    reviewProofs: reviewProofs.size,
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
  /** Test seams for re-running a review's commands. */
  deps?: ReproDeps,
): Promise<{ leadId: string; text: string; critic?: CriticSummary; repro?: { reproduced: number; dropped: number } } | null> {
  // A faro_delegate/faro_result call is already reading this answer: don't steer a second copy.
  if (collecting.has(childId) || collectedReviews.has(childId) || checksLeadOf(childId)) return null;
  const child = (
    info && info.metadata !== undefined
      ? info
      : (await paseo.agents.ref(childId).refresh().catch(() => null))?.agent
  ) as { provider?: string; model?: string | null; cwd?: string; metadata?: Record<string, unknown> | null } | undefined;
  const meta = child?.metadata;
  if (!meta || meta[ROUTE_META.kind] !== "review") return null;
  const leadId = typeof meta[DELEGATED_BY] === "string" ? (meta[DELEGATED_BY] as string) : null;
  if (!leadId) return null;
  const lead = (await paseo.agents.ref(leadId).refresh().catch(() => null))?.agent as
    | { status?: string; cwd?: string; metadata?: Record<string, unknown> | null; labels?: Record<string, unknown> | null }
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
    // 2.0: a review that stopped isn't a verdict on anyone's work; it doesn't use up the task's reviews.
    strikes.settle(childId, { outcome: "neutral", reason: "the review stopped before it finished" });
    const why = failure?.trim().replace(/[.!?]+$/, "").slice(0, 300);
    return {
      leadId,
      text: `Faro: your delegated review${lane ? ` (${lane})` : ""} stopped before it finished${why ? `: ${why}.` : "."} ${underOrchestrator ? ORCHESTRATOR_REVIEW_FAILED : "Verify your diff against the spec yourself and finish."}`,
    };
  }
  const raw = (await lastMessages(paseo, childId)).answer;
  if (!raw?.trim()) return null;
  markReviewCollected(childId);
  strikes.settle(childId, { outcome: "clean", reason: "review finished" });
  const answer = handoverAnswer(raw);
  // 2.0: a review that was asked for findings with commands is read back with only the ones that reproduce, in
  // the lead's folder and only in a trusted repo. A review in prose, or one that wasn't asked, goes as it is.
  const folder = [child?.cwd, lead.cwd].find((c): c is string => typeof c === "string" && isAbsolute(c)) ?? null;
  const formatted = meta[REVIEW_FORMAT_META] === REVIEW_FORMAT_VALUE;
  const proof = formatted ? await proveReview(childId, leadId, folder, raw, deps).catch(() => null) : null;
  // 1.25: a review that answered with JSON findings is kept per lead (CriticFindings), so a later
  // review settles this one and a finding raised again is called out. Prose reviews change nothing.
  // A finding that didn't reproduce was never shown to the lead, so it isn't kept as open either.
  const critic = proof?.checked ? recordCriticList(leadId, proof.reproduced) : recordCriticFindings(leadId, raw);
  const next = proof?.checked && !proof.reproduced.length ? REVIEW_NOTHING_REPRODUCED : underOrchestrator ? ORCHESTRATOR_REVIEW_NEXT : "Fix the findings that are right, skip the rest, run the check once, and stop.";
  const lines = [`Faro: your delegated review${lane ? ` (${lane})` : ""} finished. Its findings:`, "", proof?.checked ? proof.text : answer, ...(proof && !proof.checked ? ["", proof.note] : []), "", next];
  if (critic && critic.ignored > 0) {
    const one = critic.ignored === 1;
    lines.push("", `${critic.ignored} of these ${one ? "was" : "were"} raised by an earlier review too and ${one ? "is" : "are"} still open: fix ${one ? "it" : "them"} or say why not.`);
  }
  return { leadId, text: lines.join("\n"), ...(critic ? { critic } : {}), ...(proof?.checked ? { repro: { reproduced: proof.reproduced.length, dropped: proof.dropped.length } } : {}) };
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
  "Fix the findings that reproduce with one surgical fix delegate (`retry_of` that slice's worker), run the checks once more, then end with your final summary for the main session.";
const ORCHESTRATOR_REVIEW_FAILED = "Read that slice's diff against the contract yourself, run the checks, and go on to your final summary.";
/** How much of the orchestrator's final summary the main session wakes up to. */
export const ORCHESTRATOR_HANDOVER_MAX = 4000;
/** How long the measured footer may take before the main session is woken without it. */
export const FOOTER_BUDGET_MS = 15_000;

const clock = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};

/** Files and lines the folder changed since the job began (committed or not, new files included); null when git can't say. */
async function diffSince(cwd: string, base: string | null): Promise<{ files: number; added: number; removed: number } | null> {
  const summary = await gitSummary(cwd).catch(() => null);
  if (!summary?.isRepo) return null;
  // Tracked files against where the job began (committed work counts); new files from the status.
  const counts = parseNumstat(await git(cwd, ["diff", base ?? "HEAD", "--numstat", "-z", "-M"]).catch(() => ""));
  const fresh = summary.files.filter((f) => !counts.has(f.path));
  let added = 0;
  let removed = 0;
  for (const c of counts.values()) {
    added += c.additions;
    removed += c.deletions;
  }
  for (const f of fresh) {
    added += f.additions;
    removed += f.deletions;
  }
  return { files: counts.size + fresh.length, added, removed };
}

/**
 * The footer of an orchestrator's one wake-up, measured by the daemon and not said by the orchestrator: the
 * last project check Faro saw in its folder (run by a worker's verification, never re-run here: it can take
 * minutes), the folder's diff since the job began, the workers started, retried, escalated and refused, the
 * review findings that reproduced and the ones dropped, and the wall time. Null for a thread Faro kept nothing on.
 */
export async function measuredFooter(orchestratorId: string, now = Date.now()): Promise<string | null> {
  const stats = strikes.stats(orchestratorId);
  if (!stats) return null;
  const lines = ["Faro measured (the daemon's numbers, not the orchestrator's):"];
  if (stats.cwd) {
    const last = lastCheckRun(stats.cwd);
    if (last && Date.parse(last.at) >= stats.bornAt) lines.push(`- Check: ${last.ok ? "passed" : "FAILED"}${last.command ? ` (\`${last.command}\`, ${clock(now - Date.parse(last.at))} ago)` : ""}, the last run Faro saw in this folder.`);
    else lines.push("- Check: Faro ran none in this folder during the job.");
    const diff = await diffSince(stats.cwd, stats.baseHead);
    if (diff) lines.push(`- Diff: ${diff.files ? `${diff.files} file${diff.files === 1 ? "" : "s"}, +${diff.added} -${diff.removed}` : "no files changed"} in the folder.`);
  }
  lines.push(
    `- Workers: ${stats.spawned} started, ${stats.retried} retried (${stats.repaired} repaired), ${stats.escalated} escalated, ${stats.refused} refused. Review findings: ${stats.reproduced} reproduced, ${stats.dropped} dropped. Wall time ${clock(now - stats.bornAt)}.`,
  );
  return lines.join(NL_CHAR);
}

/** `measuredFooter` within `FOOTER_BUDGET_MS`: a slow git or a stuck read says so instead of holding the wake-up. */
async function footerWithin(orchestratorId: string): Promise<string | null> {
  if (!strikes.stats(orchestratorId)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("Faro measured: not available in time (the folder reads were slow)."), FOOTER_BUDGET_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([measuredFooter(orchestratorId).catch(() => null), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * An isolated orchestrator ended its turn (or failed): its main session gets exactly one wake-up with the
 * final summary, unless it already collected it with faro_result or wait=true. The id is claimed before
 * the main session is read, so two turn ends (or a retry) never wake the main session twice; a claim whose
 * read of the main session failed is given back, so the next call can still deliver the one wake-up.
 * Returns what to send to `mainId`, or null.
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
  // A read that failed is no answer: the claim goes back, or nothing would ever wake the main session. An archived one is final.
  if (!main) {
    collectedOrchestrators.delete(childId);
    return null;
  }
  if (main.archivedAt) return null;
  const name = child?.title?.trim() ? ` "${child.title.trim().slice(0, 70)}"` : "";
  const last = (await lastMessages(paseo, childId).catch(() => ({ answer: null as string | null }))).answer;
  // 2.0: what the daemon measured goes beside the summary, so the claims and the numbers read side by side.
  const footer = await footerWithin(childId).catch(() => null);
  if (failure !== undefined) {
    const why = failure?.trim().replace(/[.!?]+$/, "").slice(0, 300);
    const lines = [`Faro: your orchestrator${name} (${childId}) stopped before it finished${why ? `: ${why}.` : "."}`];
    if (last?.trim()) lines.push("", "Its last answer:", "", handoverAnswer(last, ORCHESTRATOR_HANDOVER_MAX));
    if (footer) lines.push("", footer);
    lines.push("", "Look at what its workers changed (git status), then finish the job or tell the user what is left.");
    return { mainId, text: lines.join(NL_CHAR) };
  }
  const summary = last?.trim() ? handoverAnswer(last, ORCHESTRATOR_HANDOVER_MAX) : "(no final summary: read its thread and git status)";
  return { mainId, text: [`Faro: your orchestrator${name} (${childId}) finished. Its final summary:`, "", summary, ...(footer ? ["", footer] : []), "", "Check the claims you need, then answer the user."].join(NL_CHAR) };
}

/**
 * 1.25: what each lead's critics said, across reviews (server/reviewer.ts). Kept with Faro's state,
 * bounded there (200 threads, 100 findings each) and dropped when the lead is archived.
 */
export const criticFindings = new CriticFindings();

/** Records a review's structured findings for `leadId`; null when the review had none (plain prose). */
export function recordCriticFindings(leadId: string, review: string | null | undefined, store: CriticFindings = criticFindings): CriticSummary | null {
  return recordCriticList(leadId, parseStructuredReview(review), store);
}

/** `recordCriticFindings` for findings already parsed (2.0: the ones that reproduced). */
export function recordCriticList(leadId: string, findings: readonly StructuredFinding[], store: CriticFindings = criticFindings): CriticSummary | null {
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
const DELEGATE_TASK_MAX = 32_000;
const delegateInput = z.object({
  task: z.string().min(1).max(DELEGATE_TASK_MAX).describe("Self-contained brief"),
  title: z.string().max(70).optional(),
  kind: taskKind.optional(),
  model: z.string().max(40).optional(),
  avoid: z.array(z.string().max(80)).max(16).optional(),
  attempt: z.number().int().min(1).max(10).optional(),
  escalate: z.boolean().optional(),
  wait: z.boolean().optional(),
  wait_seconds: z.number().int().min(10).max(1500).optional(),
});
/**
 * 2.0, Orchestrator leads and orchestrators only (a normal lead's schema and Turn-1 tokens stay as they were):
 * `retry_of` ties a retry, a fix or a review to the task of an earlier delegate, so the daemon counts the strikes.
 */
const delegateRetry = delegateInput.extend({
  retry_of: z.string().max(120).optional(),
});
/** 1.25, Orchestrator leads only: hand the whole job to an isolated orchestrator that wakes the lead once. */
const delegateLayered = delegateRetry.extend({
  orchestrate: z.boolean().optional().describe("Runs it all, wakes you once"),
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
    extraMeta: { [ROLE_META]: ROLE_ORCHESTRATOR, [ORCHESTRATOR_META.silent]: true },
    labels: { [LABEL_ROLE]: ROLE_ORCHESTRATOR },
  });
  if (!pick || !childId) return { isError: true, text: `Nobody to orchestrate.\n${describe(result)}` };
  remember(orchestratorIds, childId);
  remember(leadsWithOrchestrator, lead.id);
  // 2.0: where it works and the commit it begins from, for the footer's diff; its start is the footer's clock.
  strikes.seed(childId, { cwd: lead.cwd, baseHead: await gitHead(lead.cwd).catch(() => null) });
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
      // A normal lead's schema is unchanged; only an Orchestrator lead sees `orchestrate` and `retry_of`, and an
      // orchestrator `retry_of` (the cast is for the types: the schema decides at run time, and a field the
      // schema lacks is undefined).
      input: (layer === "lead" ? delegateLayered : layer === "orchestrator" ? delegateRetry : delegateInput) as typeof delegateLayered,
      async execute({ task, title: given, kind: givenKind, model, avoid: avoided, attempt, escalate, wait, wait_seconds, orchestrate, retry_of }, { agent, paseo }) {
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
        let avoid = avoided ?? (kind === "review" ? [vendorOf(agent.provider, null)] : []);
        // 2.0: in Orchestrator mode the daemon keeps the strikes (shared/strikes.ts). The model's own `attempt`
        // only raises the thinking ceiling; the try number, the vendors to keep off, the escalation and the caps
        // come from the ledger. A normal lead's delegates run as they always did.
        const orchestrated = layer !== undefined || callerIsOrchestrator;
        let plan: Extract<Plan, { ok: true }> | null = null;
        let strangers = "";
        if (orchestrated) {
          const earlier = retry_of?.trim() ? await settleEarlier(paseo, agent.id, retry_of.trim()).catch(() => "unreadable" as const) : null;
          if (earlier === "unreadable") {
            // Like the ledger's "running" refusal: a try that can't be read may still be writing, and a second writer would overwrite it.
            const text = `Faro: can't read ${retry_of!.trim().slice(0, 40)} right now, try again in a moment. Starting a second worker on the task while the first may still run would overwrite it.`;
            strikes.refused(agent.id);
            return { isError: true, text, structuredContent: { report: text, agentId: null, status: "refused", reason: "unreadable", kind } };
          }
          const decided = strikes.plan({ thread: agent.id, kind, retryOf: earlier, capThread: callerIsOrchestrator });
          if (!decided.ok) {
            strikes.refused(agent.id);
            return { isError: true, text: decided.text, structuredContent: { report: decided.text, agentId: null, status: "refused", reason: decided.reason, kind } };
          }
          plan = decided;
          avoid = [...new Set([...avoid, ...decided.avoid])];
          // A retry_of that names no delegate of this thread starts a task of its own: say so, once.
          if (retry_of?.trim() && !earlier) strangers = `Faro: ${retry_of.trim().slice(0, 40)} is not one of your delegates, so this starts a new task (no strikes carried over).`;
        }
        // 2.0: a write retry after a strike starts with the evidence the daemon holds (the check's tail or the
        // blocker, the files changed), so the lead pastes nothing. It never grows the task past what a lead may
        // send: the brief is rebuilt smaller, or dropped, before the lead's own text is touched.
        const room = DELEGATE_TASK_MAX - task.length - 2;
        const heal = plan?.heal ? (plan.heal.length <= room ? plan.heal : plan.root ? strikes.heal(plan.root, room) : null) : null;
        let spawned: Awaited<ReturnType<typeof spawnDelegate>>;
        try {
          spawned = await spawnDelegate(paseo, current, agent, {
            task,
            title: given,
            kind,
            prefer: model,
            avoid,
            escalate: plan ? escalate === true || plan.escalate : escalate === true || (attempt ?? 1) >= 3,
            // 1.23: a review is the lead's last wait: the best other-vendor reviewer, not the least busy lane.
            ignoreLoad: kind === "review",
            attempt: plan ? Math.max(plan.attempt, attempt ?? 1) : (attempt ?? 1),
            ...(heal ? { addendum: heal } : {}),
            // 2.0: an orchestrated review is asked for findings with commands, and read back with the ones that reproduce.
            ...(plan && kind === "review" ? { reviewFormat: true } : {}),
          });
        } catch (error) {
          if (plan) strikes.release(plan.reservation);
          throw error;
        }
        const { result, pick, childId } = spawned;
        if (!pick || !childId) {
          if (plan) strikes.release(plan.reservation);
          return { isError: true, text: `Nobody to delegate to.\n${describe(result)}` };
        }
        if (plan) strikes.confirm(plan.reservation, { id: childId, lane: laneLabel(pick), vendor: pick.lane.vendor });
        const head = `Subagent ${childId} started on ${laneLabel(pick)} (${KIND_LABEL[kind].toLowerCase()}). Why: ${pick.reasons.slice(0, 3).join("; ") || "top score"}.${plan?.note ? `\n${plan.note}` : ""}${heal ? `\nFaro gave the worker the earlier try's evidence (${heal.split("\n").length} lines).` : ""}${strangers ? `\n${strangers}` : ""}`;
        if (!wait) {
          const text = `${head}\nCollect it with faro_result (agent "${childId}").`;
          return { text, structuredContent: { report: text, agentId: childId, pick: pickOut(pick), kind, ...(plan ? { attempt: plan.attempt, strikes: plan.strikes } : {}) } };
        }
        const done = await collect(paseo, childId, wait_seconds ?? TOOL_WAIT_MAX_S, current?.verifyResults !== false);
        const text = `${head}\n\n${done.text}`;
        return { text, isError: done.isError, structuredContent: { report: text, agentId: childId, pick: pickOut(pick), kind, status: done.status, ...(plan ? { attempt: plan.attempt, strikes: plan.strikes } : {}) } };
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
