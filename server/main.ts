import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import type { PaseoApi } from "./paseo";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import {
  ARENA_KIND,
  JUDGE_META,
  arenaJudge,
  type ArenaWhy,
  COUNCIL_META,
  CWD_META,
  archiveWorktrees,
  attachContext,
  listWorktrees,
  projectTools,
  quickCommit,
  readInsights,
  runDoctor,
  verifyWorkspace,
  trustProject,
  readLogs,
  fileDiff,
  guardAction,
  reportPresence,
  answerWait,
  snoozeAgent,
  DELEGATION_KIND,
  LABEL_ROLE,
  ROLE_COUNCIL,
  ROLE_COUNCIL_CHAIR,
  ROUTE_META,
  SWARM_META,
  autoSweep,
  captainHome,
  councilAction,
  faroSettings,
  gitSummary,
  listProfiles,
  prepareFolder,
  readWallpaper,
  readScenery,
  readFleet,
  routeTask,
  limitAction,
  restartAgent,
  runCheck,
  sendDigest,
  startCouncil,
  sweepWorkspaces,
  wallpaperKey,
  worktreeStatus,
  worktreeSetup,
  startMode,
  readPr,
  prAction,
  autorunAction,
  handBack,
  readIssue,
  queueAction,
  archiveTree,
  runSchedule,
  readShot,
  visualAction,
  readClaims,
  readSpend,
  trustPreview,
  configureRepo,
  turnChanges,
  turnFileDiff,
  WORKER_ROLES,
  type FaroValues,
} from "../shared/contracts";
import * as faro from "./faro";
import { excludeScratch, sharedGitSummary } from "./git";
import { pushBody, pushTitle } from "../shared/push-i18n";
import { Arenas, arenaPrePass, judgeUnsure, readArena, startJudge, type Arena, type ArenaPick } from "./arena";
import { latestExchange } from "./timeline";
import { decideKind, resetDecider } from "./decider";
import { Limits, isLimitError } from "./limits";
import * as actions from "./actions";
import { insights } from "./insights";
import { doctor } from "./doctor";
import { archiveWorktrees as archiveWorktreeSpaces, listWorktrees as listWorktreeSpaces } from "./worktrees";
import { DELEGATED_BY, TOOL_WAIT_MAX_S, pickOut, prefsOf, readFleet as loadFleet, routeMeta, readProviders, routeNow, routingTools, setTrackSource, warmFleet } from "./fleet";
import { currentLanes, horseEffort, isWorkhorse, usableLanes } from "../shared/router";
import { DISCIPLINE, DISCIPLINE_LITE, LITE_KINDS, ROLE_PROMPTS } from "./roles";
import { projectConfig, rulesNote } from "./project";
import { claudeEnv, claudeProviders, closeQuestion, recordTurn, sweepThreads, turnEntries } from "./turns";
import { Guards } from "./guards";
import { Calm } from "./guard";
import { doneNote, failNote, finishPushOn, quietFinish } from "./done";
import { Digests, isNight } from "./digest";
import { asksUser } from "../shared/recap";
import { Councils } from "./council";
import { saveAdr } from "./adr";
import { pickConfig, laneLabel } from "../shared/router";
import { readSceneryImage } from "./scenery";
import { checkCommand, checkNote, fullCheckCommand, invalidateCheck, pendingRepoCommands, runCheck as runProjectCheck } from "./check";
import { allowCheck, enableTrust, forgetTrust, trustIfUnchanged, trustRepo } from "./trust";
import { faroState } from "./state";
import { capture, recentLogs } from "./log";
import { Restarts } from "./restart";
import { Waits } from "./waiting";
import { Interrupts, alertTypeOf, shellOf } from "./interrupt";
import { FAILED_META } from "../shared/waiting";
import { redactSecrets } from "../shared/redact";
import { PaceWatch } from "./pace";
import { Bootstrap, portEnv } from "./bootstrap";
import { PrWatch, mergePr, prStatus, reviewPrompt } from "./pr";
import { AutoRun, AUTORUN_META } from "./autorun";
import { Claims, claimTools } from "./claims";
import { handBack as sendHandBack, recordTurnEnd, snapshotTree } from "./handback";
import { readIssue as fetchIssue } from "./intake";
import { clearTurnEnding, markTurnEnding, onQueueTurn, queueAct } from "./queue";
import { archiveTree as archiveSubtree } from "./tree";
import { Schedules, SCHEDULE_META } from "./schedules";
import { emit } from "./events";
import { Visual, readShot as loadShot, registerPins, visualVerdict } from "./visual";
import { registerAccounts } from "./accounts";
import { Spend } from "./spend";
import { RESULT_BLOCK_HELP } from "../shared/worker";
import { nextTask, planProgress } from "../shared/plan";
import { HIVE_META } from "../shared/hive";
import { configureRepo as writeRepoConfig, trustPreview as readTrustPreview } from "./repofiles";
import { turnChanges as readTurnChanges, turnFileDiff as readTurnFileDiff } from "./lastturn";
import { registerReview } from "./review-wire";
import { registerPeek } from "./peek";
import { registerSyntax } from "./syntax"; // 1.19
import { registerSafety } from "./safety-wire";
import { CONTEXT_NOTE, contextTool } from "./context-tool";
import { registerProvenance, provenance } from "./provenance";
import { WHY_NOTE } from "./why-tool";
import { RIPPLE_NOTE, registerRipple } from "./ripple-tool";
import { readFile } from "node:fs/promises";
import { normPath } from "../shared/path";
import { registerComposer } from "./composer-wire";
import { registerContract } from "./contract-wire";
import { registerTurns } from "./turns-wire";
import { registerLab } from "./lab-wire";
import { registerCoverage } from "./coverage";
import { registerProblems } from "./problems"; // 1.16 A
import { AFFECTED_NOTE, registerAffected } from "./affected-tool"; // 1.16 B
import { registerBoot } from "./boot"; // 1.16 C
import { registerSize } from "./size"; // 1.17 A
import { registerMission } from "./mission-wire";
import { registerRadar } from "./radar-wire";
import { eventLog } from "./crew";
import { registerMemory } from "./memory-wire";
import { MEMORY_NOTE, memory } from "./memory";
import { track } from "./track";
import { trackForget, trackTableRpc } from "../shared/track-contracts";
import { registerHarvest } from "./harvest-wire";
import { Taint } from "./taint";
import { taintReset } from "../shared/taint-contracts";
import { LEAKED_TITLE, LEAK_TITLE, completedBody, sentenceOf } from "../shared/taint";
import { registerShip, radarHitsOf, type ShipWire } from "./ship";
import { registerEta } from "./eta";
import { registerProfile } from "./profile";
import { registerFragile } from "./fragile";
import { BREAKING_NOTE, registerBreaking } from "./breaking-tool"; // 1.17 C
import { registerHouse } from "./house"; // 1.17 D
// 1.18 imports
import { registerBench } from "./bench"; // 1.18 A
import { registerEnvs } from "./envs"; // 1.18 C
import { registerTwice } from "./twice"; // 1.18 B
import { TWICE_NOTE } from "./twice-tool"; // 1.18 B
import { registerStack } from "./stack"; // 1.18 D
import { BootLink, hostRequire, openBootApi } from "./boot-link"; // 1.21.1

/** 1.21.1: how long after load Faro waits for a hook before opening its own connection for the timers. */
const BOOT_DELAY_MS = 15_000;
const BOOT_RETRY_MS = 60_000;
const BOOT_TRIES = 5;
/** How long the boot connection stays open after the plugin's API arrives, for a timer run in flight. */
const BOOT_GRACE_MS = 30_000;
// end 1.18 imports

const SWEEP_THROTTLE_MS = 30 * 60 * 1000;
const RECONCILE_THROTTLE_MS = 60 * 1000;
const ANNOUNCE_THROTTLE_MS = 3 * 1000;

const NEWLINE = String.fromCharCode(10);

/** The main agent leads and delegates; Faro names the user's workhorses when it can. */
export function mainNote(workhorses: string[]): string {
  const horses = workhorses.length ? workhorses.join(" and ") : "the models Faro picks by task and quota";
  // The checks track must finish while the lead builds, and cheaply: Haiku when Claude is a workhorse.
  // In the 1.22 benchmark a max-effort gateway model took 18 minutes or never answered, and a Sonnet
  // checks writer was a third of a task's cost; Haiku is a twentieth of Sonnet's price per token.
  const quickHint = workhorses.some((w) => /claude|sonnet|haiku|opus/i.test(w)) ? `, \`model: "haiku"\` so it's quick and cheap` : "";
  return [
    "## Faro delegation",
    "You are the main agent: you lead, other models execute.",
    `- Workhorses: ${horses}. Faro sends them build, explore and quick work, spread by load and quota.`,
    `- Work in two tracks unless the job is a few lines. First, before planning in depth, start one \`faro_delegate\` (\`kind: build\`${quickHint}, no wait) that writes the checks from the spec alone: black-box tests or a check script for every stated rule, edge case and limit, with a brute-force oracle when one fits. Ask for one compact, table-driven file so it's back in a few minutes. Your code may not exist yet: its checks must load and fail only where behaviour is missing. Then build the rest yourself.`,
    "- Its checks are the test suite. Don't write test files, stress runs or brute-force comparisons of your own: a few quick runs while you build are enough. When your code is ready and its checks aren't, wait for them with `faro_result` instead of testing more.",
    "- When its checks and your code disagree, decide from the spec which one is wrong and fix that. Done is your code passing them and the project check.",
    `- Delegate other bounded work the same way: searches, mechanical edits, docs. Launch independent tasks together and collect each with \`faro_result\` (it waits up to ${TOOL_WAIT_MAX_S} s per call; do other work between calls).`,
    "- Keep for yourself: understanding the request, planning, architecture, the core code, hard bugs, integration, final verification.",
    "- Subagents can't see this chat. Every brief needs goal, files to write and files not to touch, limits, check and reply format.",
    "- You own what a subagent returns: read the diff and run the check.",
    "- When the problem has a known standard algorithm, use it instead of designing your own.",
    "- Stop when those checks and the project check pass: no extra tests, coverage hunting or mutation runs after that. Before you finish, delete placeholder tests the starter left and any note in the checks that says failures are expected. Measure speed only at the sizes the spec states; once they pass, stop: no bigger inputs, no extra seeds, no tuning past the stated limits.",
    "- For interface work, load a design skill first if your skills include one.",
    "- Reviews: `kind: review` goes to another vendor.",
    "- For a hard decision with defensible options, `faro_council` has several vendors debate it. It's costly.",
    "- Set `model` only with a reason.",
    "- Other agents may share this folder: `faro_claim` the files you will edit first, and check `faro_board` when unsure.",
  ].join(NEWLINE);
}

/** Agents faro_delegate started do the work themselves and report in a fixed shape. */
const WORKER_NOTE = [
  "## Faro subagent",
  "The main agent delegated this to you. Do it yourself, without delegating or asking. If something is ambiguous, pick the sensible option and note it.",
  "Verify with real commands and quote the output. Nothing irreversible, no push.",
  "Before editing, `faro_claim` the files you will change; if another agent holds one, work around it or say so.",
  "For searches, answer in under 300 words with paths and line numbers, no code dumps.",
  "Say what you changed, the check you ran with its result, and risks.",
  RESULT_BLOCK_HELP,
].join(NEWLINE);

const DIGEST_TICK_MS = 10 * 60_000;

type ThreadState = "running" | "done" | "failed";

/** The folder quick chats open in, or a folder inside it: no project, so no project tooling. */
function inChatsFolder(cwd: string, values: FaroValues | null): boolean {
  if (!values || !cwd) return false;
  try {
    const chats = faro.chatsFolder(values);
    const norm = normPath;
    const a = norm(cwd);
    const b = norm(chats);
    return a === b || a.startsWith(`${b}/`);
  } catch {
    return false;
  }
}

export default function contribute(host: PluginServerContext) {
  // Timers (schedules, the PR watch, the digest) have no context of their own: they use the API
  // from the latest hook or RPC. Every handler records it, so a daemon restart followed by any
  // activity (a panel poll, an agent opening) wakes them, not only the few that used to.
  let lastPaseo: PaseoApi | null = null;
  // 1.21: the first API (a hook's, or the boot connection's) warms the quotas and the Claude-like providers
  // behind it, so the first agent open or route after a daemon start finds them instead of waiting a second.
  let warmed = false;
  const warm = (paseo: PaseoApi) => {
    if (warmed) return;
    warmed = true;
    warmFleet(paseo);
    void claudeProviders(paseo);
  };
  // 1.21.1: with nothing reaching Faro a few seconds after it loads, the timers get a local connection of
  // their own (server/boot-link.ts), closed once a hook or RPC brings the plugin's API.
  const load = hostRequire();
  const boot = load
    ? new BootLink(() => openBootApi(load), {
        delayMs: BOOT_DELAY_MS,
        retryMs: BOOT_RETRY_MS,
        maxTries: BOOT_TRIES,
        hasPlugin: () => lastPaseo !== null,
        onOpen: warm,
        log: (line) => console.log(line),
      })
    : null;
  /** What the timers run on: the plugin's own API from the latest hook or RPC, else the boot connection. */
  const timerPaseo = () => {
    if (!lastPaseo) return boot?.paseo ?? null;
    // A handler that set the API without going through remember() still retires the boot connection.
    if (boot?.paseo) boot.release(BOOT_GRACE_MS);
    return lastPaseo;
  };
  boot?.start();
  const remember = (context: unknown) => {
    const paseo = (context as { paseo?: PaseoApi } | null | undefined)?.paseo;
    if (!paseo) return;
    if (!lastPaseo) {
      warm(paseo);
      boot?.release(BOOT_GRACE_MS);
    }
    lastPaseo = paseo;
  };
  const wrap =
    (fn: (...args: never[]) => unknown) =>
    (...args: unknown[]) => {
      remember(args[1]);
      return (fn as (...a: unknown[]) => unknown)(...args);
    };
  const server = new Proxy(host, {
    get(target, prop) {
      if (prop === "handle") return (contract: unknown, handler: (...args: never[]) => unknown) => target.handle(contract as never, wrap(handler) as never);
      if (prop === "addHook") return (name: unknown, handler: (...args: never[]) => unknown) => target.addHook(name as never, wrap(handler) as never);
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  // Faro's console lines also go to an in-memory ring that Settings → Diagnostics reads.
  const releaseLogs = capture();
  /** Paseo 0.18 added plugin notifications; on an older daemon Faro just skips them. */
  async function notify(note: Parameters<PluginServerContext["notifications"]["send"]>[0]): Promise<void> {
    const notifications = (server as Partial<PluginServerContext>).notifications;
    // Paseo refuses titles over 160 characters and bodies over 500.
    const fit = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
    if (!notifications) return;
    // In the language you picked: Faro's words translate, an agent's stay as written.
    const lang = (await valuesOrNull())?.pushLanguage ?? "en";
    await notifications.send({ ...note, title: fit(pushTitle(lang, note.title), 160), body: fit(pushBody(lang, note.body), 500) });
  }

  const settings = server.registerSettings(faroSettings);
  // A changed decider setting (or a key just configured) is picked up at once, not in 5 minutes.
  const unsubscribeSettings = settings.subscribe(() => resetDecider());
  // Faro Insights: local counters only, never sent anywhere.
  const faroHome = process.env.PASEO_HOME || join(homedir(), ".paseo");
  void insights.enable(join(faroHome, "faro-insights.json"));
  // Which repos' .faro/check and .faro/config.json you trusted, by content hash. Kept out of the repo.
  void enableTrust(join(faroHome, "faro-trust.json"));
  void faroState.enable(join(faroHome, "faro-state.json"));

  async function values(): Promise<FaroValues> {
    const current = await settings.read();
    if (current.status !== "ready") throw new Error("Faro settings are invalid.");
    return current.values;
  }
  async function valuesOrNull(): Promise<FaroValues | null> {
    try {
      return await values();
    } catch {
      return null;
    }
  }

  /** Night in the user's zone: news that can wait (finishes, threads, arenas) waits for the morning digest. */
  const quietNow = (current: FaroValues | null) => current?.digestQuiet !== false && isNight(Date.now(), current?.timeZone ?? "");

  // ── Auto-archive, throttled, run from hook and RPC contexts ──
  let lastSweep = 0;
  let sweeping = false;
  async function maybeSweep(paseo: PaseoApi): Promise<boolean> {
    lastPaseo = paseo;
    if (sweeping || Date.now() - lastSweep < SWEEP_THROTTLE_MS) return false;
    sweeping = true;
    try {
      const current = await values();
      if (!current.autoArchive && current.archiveThreadsAfterHours <= 0) return false;
      lastSweep = Date.now();
      if (current.autoArchive) {
        const { archived } = await faro.sweep(paseo, current, false);
        if (archived.length > 0) console.log(`Faro: archived ${archived.length} idle workspaces.`);
      }
      const threads = await sweepThreads(paseo, current.archiveThreadsAfterHours);
      if (threads.length > 0) console.log(`Faro: archived ${threads.length} finished threads.`);
      return true;
    } catch (error) {
      console.error("Faro: auto-archive:", error);
      return false;
    } finally {
      sweeping = false;
    }
  }

  // ── Interrupt less: levels, what a request runs, Always rules, the thread's own files, snoozes ──
  const presenceNow = () => ({ focused: calm.focused(), busy: calm.busy() });
  const interrupts = new Interrupts(async ({ paseo, agentId, title, type, workspaceId }) => {
    // A snooze ran out: the item is back in the inbox, and you hear about it at its own level (a
    // kind of notice you made passive stays off your phone).
    if (!(await interrupts.needsYou(paseo, type, { workspaceId }, await valuesOrNull(), presenceNow()))) return;
    await notify({ title: `${title ?? "An agent"} is back`, body: "Back from snooze. It still waits on you.", key: `wake:${agentId}:${Date.now()}`.slice(0, 128), open: { type: "agent", agentId } });
  });

  // ── Waits: open permission requests mirrored into agent metadata, where clients can see them ──
  const waits = new Waits((paseo, agentId, request, context) => interrupts.enrich(paseo, agentId, request, context));
  let lastReconcile = 0;
  let lastAnnounce = 0;
  /** `announce` when a client just loaded: it can't see marks set before it connected. */
  function reconcileWaits(paseo: PaseoApi, announce = false): void {
    const now = Date.now();
    if (announce ? now - lastAnnounce < ANNOUNCE_THROTTLE_MS : now - lastReconcile < RECONCILE_THROTTLE_MS) return;
    lastReconcile = now;
    if (announce) lastAnnounce = now;
    void waits.reconcile(paseo, announce).catch((error) => console.error("Faro: waiting marks:", error));
    // Snoozes live in timers too; they come back from agent metadata once after a restart.
    void interrupts.recover(paseo).catch((error) => console.error("Faro: snoozes:", error));
    // Auto-resumes live in timers; after a daemon restart re-arm them from agent metadata (once).
    void limits.recover(paseo).catch((error) => console.error("Faro: auto-resume recover:", error));
  }

  // ── RPCs ──
  server.handle(listProfiles, async (_input, { paseo }) => faro.readProfiles(paseo));
  server.handle(captainHome, async (_input, { paseo }) => faro.captainHome(paseo, await valuesOrNull()));
  server.handle(prepareFolder, async ({ kind, name }) => faro.prepareFolder(await values(), kind, name));
  server.handle(sweepWorkspaces, async ({ dryRun }, { paseo }) => faro.sweep(paseo, await values(), dryRun));
  // The sidebar calls this once each time the app loads.
  server.handle(autoSweep, async (_input, { paseo }) => {
    reconcileWaits(paseo, true);
    return { ran: await maybeSweep(paseo) };
  });
  server.handle(gitSummary, async ({ cwd }) => {
    const [summary, check, full, plan, untrusted] = await Promise.all([
      sharedGitSummary(cwd),
      checkCommand(cwd).catch(() => null),
      fullCheckCommand(cwd).catch(() => null),
      actions.readPlan(cwd).catch(() => null),
      pendingRepoCommands(cwd).catch(() => null),
    ]);
    const drift = actions.driftOf(
      summary.files.map((f) => f.path),
      plan,
    );
    return { ...summary, check: check?.command ?? null, fullCheck: full, drift, untrusted };
  });
  server.handle(trustProject, async ({ cwd, trust, hash, check }) => {
    if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
    let files: string[] = [];
    if (!trust) await forgetTrust(cwd);
    else if (check) {
      // Exactly the command the card showed, detected again here: never one the client names.
      invalidateCheck(cwd);
      const found = await checkCommand(cwd);
      if (!found?.detected || found.command !== check) throw new Error("The check changed since it was shown. Look at it again before allowing it.");
      await allowCheck(cwd, check);
    } else if (hash) {
      // Only what the card showed: an edit since then (an agent rewriting .faro/check) isn't trusted.
      const done = await trustIfUnchanged(cwd, hash);
      if (!done) throw new Error("The .faro files changed since they were shown. Look at them again before trusting.");
      files = done;
    } else files = await trustRepo(cwd);
    invalidateCheck(cwd);
    return { files };
  });
  server.handle(runCheck, async ({ cwd }) => {
    if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
    // You pressed Run check with the command in view.
    const run = await runProjectCheck(cwd, { asked: true });
    if (run.command) {
      insights.record("localChecks");
      if (run.ok) insights.record("localPasses");
    }
    return run;
  });
  server.handle(verifyWorkspace, async ({ cwd, agentId }, { paseo }) => {
    const result = await actions.verify(paseo, cwd, agentId ?? null);
    if (result.command && !result.ok) fire({ event: "onVerifyFail", cwd, title: `${result.command} fails`, detail: result.output.slice(-600), agentId: agentId ?? null, ok: false });
    return result;
  });
  server.handle(quickCommit, async (input, { paseo }) => actions.quickCommit(paseo, await valuesOrNull(), input));
  server.handle(attachContext, async ({ cwd, what }) => actions.attach(cwd, what));
  server.handle(fileDiff, async ({ cwd, path }) => actions.fileDiff(cwd, path));
  server.handle(projectTools, async ({ cwd }) => actions.projectTools(cwd));
  server.handle(listWorktrees, async (_input, { paseo }) => ({ worktrees: await listWorktreeSpaces(paseo) }));
  server.handle(archiveWorktrees, async ({ ids }, { paseo }) => archiveWorktreeSpaces(paseo, ids));
  server.handle(readInsights, async ({ days }) => {
    const n = days ?? 7;
    return { days: n, counts: insights.summary(n) };
  });
  server.handle(readLogs, async ({ limit }) => ({ entries: recentLogs(limit ?? 50) }));
  // Checkpoints, loops, stuck threads and overlapping edits; and finishes that wait for a quiet moment.
  const guards = new Guards(async (paseo, { kind, cwd, avoidVendors }) => {
    const pick = (await routeNow(paseo, await valuesOrNull(), { kind: kind as never, escalate: true, avoidVendors }, cwd)).picks[0];
    return pick && pick.score > -5 ? { config: pickConfig(pick) as Record<string, unknown>, metadata: routeMeta(pick, kind as never), label: laneLabel(pick) } : null;
  });
  guards.valuesOf = valuesOrNull;
  const calm = new Calm((note) => notify(note));
  server.handle(guardAction, async (input, { paseo }) => guards.act(paseo, input));
  server.handle(reportPresence, async ({ client, focused, busy }, { paseo }) => {
    const wasAway = !calm.focused();
    calm.presence(client, focused, busy ?? false);
    // Back at a window: "when I'm back" snoozes end, and the inbox shows them.
    if (focused && wasAway) interrupts.back(paseo);
    return { ok: true };
  });
  // Answers from a Faro card: once, with a rule, denied, or "archive instead".
  server.handle(answerWait, async (input, { paseo }) => interrupts.answer(paseo, input));
  server.handle(snoozeAgent, async ({ agentId, wake }, { paseo }) => {
    await interrupts.snooze(paseo, agentId, wake);
    return { ok: true };
  });
  server.handle(runDoctor, async ({ cwd }, { paseo }) => ({ items: await doctor(paseo, await valuesOrNull(), cwd) }));
  server.handle(readWallpaper, async () => faro.readWallpaper(await values()));
  server.handle(readScenery, async ({ key }) => ({ dataUrl: await readSceneryImage(key) }));
  server.handle(readFleet, async ({ force }, { paseo }) => {
    const fleet = await loadFleet(paseo, !!force);
    return { providers: fleet.providers, quotas: fleet.quotas, fetchedAt: fleet.fetchedAt };
  });
  server.handle(routeTask, async ({ kind, text, avoidVendors, count, escalate, cheap }, { paseo }) => {
    const current = await valuesOrNull();
    const result = await routeNow(paseo, current, { kind: kind ?? (await decideKind(text ?? "", current)).kind, avoidVendors, count, escalate, cheap });
    return { kind: result.kind, picks: result.picks.map(pickOut), ranked: result.ranked.slice(0, 8).map(pickOut), blocked: result.blocked };
  });
  // The council is created further down; the tool only runs once an agent calls it.
  const tools = routingTools(valuesOrNull, async (paseo, input) => councils.start(paseo, await valuesOrNull(), input));

  /** "Sonnet 5.5 (Claude)" for each workhorse the host can run now, newest of each family. */
  async function workhorseNames(paseo: PaseoApi, current: FaroValues | null): Promise<string[]> {
    try {
      const prefs = prefsOf(current);
      // Models only, no quotas: a new agent's prompt never waits for the daemon's slow usage read.
      return currentLanes(usableLanes(await readProviders(paseo), prefs))
        .filter((l) => isWorkhorse(l, prefs.workhorses))
        .map((l) => {
          const effort = horseEffort(l, prefs.workhorses);
          return `${l.modelLabel ?? l.model ?? l.key} (${l.providerLabel}${effort ? `, ${effort} effort` : ""})`;
        });
    } catch {
      return [];
    }
  }

  // ── Quota limits: Faro owns the fallback, since neither Codex nor Claude Code switches on a 429 ──
  // A limit push follows its level in the project, Quiet and Send to phone, like a failure. It
  // isn't held at night: the hand-off it offers can't wait for the morning.
  const limits = new Limits(async ({ paseo, workspaceId, title, body, key, agentId }) => {
    if (!(await interrupts.needsYou(paseo, "limit", { workspaceId }, await valuesOrNull(), presenceNow()))) return;
    await notify({ title, body, key, open: { type: "agent", agentId } });
  });
  // The card's buttons live in Limits.act: a hand-off onto a model that bills extra credits is refused there unless the request says you confirmed it.
  server.handle(limitAction, async (input, { paseo }) => limits.act(paseo, input, await valuesOrNull()));
  server.handle(wallpaperKey, async () => faro.wallpaperKey(await values()));

  // ── Council: several vendors debate a decision; the daemon runs the rounds from turn hooks ──
  const councils = new Councils(async ({ title, body, key, agentId, canWait }) => {
    if (canWait && quietNow(await valuesOrNull())) return;
    await notify({ title, body, key, open: { type: "agent", agentId } });
  });
  server.handle(startCouncil, async (input, { paseo }) => councils.start(paseo, await valuesOrNull(), input));
  server.handle(councilAction, async ({ chairId, action }, { paseo }) => {
    if (action === "force") return { message: await councils.force(paseo, chairId), agentId: null, path: null };
    if (action === "retry") {
      const again = await councils.retry(paseo, await valuesOrNull(), chairId);
      return { message: again.message, agentId: again.chairId, path: null };
    }
    const { state, text } = await councils.decision(paseo, chairId);
    const handle = paseo.agents.ref(chairId);
    await handle.refresh();
    const chair = handle.current();
    if (!chair) throw new Error("The council's chair is gone.");
    const rel = (path: string) => path.slice(chair.cwd.length + 1).replace(/\\/g, "/");
    // Each follow-up runs once, wherever it is pressed: the card on another device, or after a reload.
    const done = state.followUps ?? {};
    const record = (patch: Partial<typeof done>) =>
      handle.setMetadata({ [COUNCIL_META.state]: { ...state, followUps: { ...done, ...patch } } }).catch((error) => console.error("Faro: council follow-up:", error));
    if (action === "adr") {
      if (done.adr) return { message: `Already saved as ${rel(done.adr)}.`, agentId: null, path: done.adr };
      const path = await saveAdr(chair.cwd, state, text);
      await record({ adr: path });
      // 1.13 M: the decision's record in project memory gets the ADR file it was saved to.
      void memoryWire.adrSaved({ id: chairId, cwd: chair.cwd }, state.question, text, path);
      return { message: `Saved ${rel(path)}.`, agentId: null, path };
    }
    if (action === "implement" && done.built) return { message: "Already building this decision.", agentId: done.built, path: null };
    const brief = ["A council of models from different vendors decided this. Act on it.", "", "## Question", state.question, "", "## Decision", text].join("\n");
    if (action === "captain") {
      const parent = (chair as { parentAgentId?: string | null }).parentAgentId ?? null;
      if (!parent) throw new Error("Nobody convened this council from a chat. Use Implement instead.");
      if (done.captain) return { message: "Already sent to the captain.", agentId: parent, path: null };
      await paseo.agents.ref(parent).send(brief);
      await record({ captain: true });
      return { message: "Sent to the captain.", agentId: parent, path: null };
    }
    const current = await valuesOrNull();
    const pick = (await routeNow(paseo, current, { kind: "build" })).picks[0];
    if (!pick) throw new Error("No model is available to build it.");
    const options = {
      config: pickConfig(pick),
      prompt: `${brief}\n\nImplement the decision. Start with a short plan, then build it and prove it works.`,
      title: `Build · ${state.question.split("\n")[0]!.slice(0, 60)}`.slice(0, 70),
      metadata: { ...routeMeta(pick, "build"), "faro.council.from": chairId },
    };
    const created = chair.workspaceId
      ? await paseo.workspaces.ref(chair.workspaceId).agents.create(options)
      : await paseo.agents.create({ ...options, cwd: chair.cwd });
    await record({ built: created.id });
    return { message: `Building on ${laneLabel(pick)}.`, agentId: created.id, path: null };
  });

  // ── Digest: a roll-up push every few hours, only when something changed ──
  const digests = new Digests(
    async (note) => {
      await notify(note);
    },
    Date.now,
    faroState,
  );
  void faroState.loaded.then(() => digests.restore());
  server.handle(sendDigest, async ({ force }, { paseo }) => {
    lastPaseo = paseo;
    return digests.tick(paseo, await valuesOrNull(), force ?? true);
  });
  const pace = new PaceWatch();
  const digestTimer = setInterval(() => {
    const paseo = timerPaseo();
    if (!paseo) return;
    reconcileWaits(paseo);
    // A council whose member died without ending its turn moves on instead of waiting forever.
    councils.watch(paseo);
    void valuesOrNull()
      .then((current) => digests.tick(paseo, current))
      .catch((error) => console.error("Faro: digest:", error));
    // Quota pace: one push per window that will run dry before its reset.
    void (async () => {
      const current = await valuesOrNull();
      if (current?.notifyPace === false || quietNow(current)) return;
      const fleet = await loadFleet(paseo);
      for (const alert of pace.pending(fleet.quotas)) await notify({ title: alert.title, body: alert.body, key: alert.key });
    })().catch((error) => console.error("Faro: pace:", error));
  }, DIGEST_TICK_MS);

  // ── Restart fresh: progress file, then a new agent from it ──
  const restarts = new Restarts(async ({ title, body, key, agentId }) => {
    await notify({ title, body, key, open: { type: "agent", agentId } });
  });
  server.handle(restartAgent, async ({ agentId }, { paseo }) => restarts.request(paseo, agentId, await valuesOrNull()));

  // ── 1.7.0: worktree bootstrap, PR loop, Auto-Run, claims, handback, intake, queue, schedules ──
  const pushTo = async (title: string, body: string, key: string, agentId: string | null) => {
    await notify({ title, body, key: key.slice(0, 128), ...(agentId ? { open: { type: "agent" as const, agentId } } : {}) });
  };
  const bootstrap = new Bootstrap((rec) => {
    if (rec.setup?.state === "failed") void pushTo("Worktree setup failed", `${rec.setup.command} in ${rec.path.split(/[\\/]/).pop()}`, `setup:${rec.path}`, null);
  });
  server.handle(worktreeStatus, async ({ cwd }) => {
    const rec = bootstrap.status(cwd);
    return { record: rec ? { path: rec.path, source: rec.source, branch: rec.branch, port: rec.port, copied: rec.copied, missing: rec.missing, setup: rec.setup, createdAt: rec.createdAt } : null };
  });
  server.handle(worktreeSetup, async ({ cwd }) => {
    const rec = bootstrap.status(cwd);
    if (!rec) throw new Error("Faro didn't set up this worktree.");
    const job = bootstrap.runSetup(rec.path);
    if (!job) throw new Error("This worktree has no setup command.");
    return { message: "Setup started." };
  });

  const prWatch = new PrWatch(async ({ title, body, key, agentId }) => {
    if ((await valuesOrNull())?.notifyNeedsYou === false) return;
    await pushTo(title, body, key, agentId);
  });
  server.handle(readPr, async ({ cwd }) => prStatus(cwd));
  server.handle(prAction, async ({ cwd, agentId, action }, { paseo }) => {
    lastPaseo = paseo;
    if (action === "merge") return { message: await mergePr(cwd) };
    if (action === "unwatch") return { message: prWatch.unwatch(cwd) ? "Stopped watching." : "Wasn't watching." };
    if (!agentId) throw new Error("No agent here to send it to.");
    if (action === "fix") return { message: await prWatch.fix(paseo, cwd, agentId) };
    if (action === "review") {
      const s = await prStatus(cwd);
      if (!s.pr) return { message: s.reason ?? "No pull request for this branch." };
      if (!s.threads.length) return { message: "No unresolved review comments." };
      await paseo.agents.ref(agentId).send(reviewPrompt(s.pr, s.threads));
      return { message: `Sent ${s.threads.length} review comment${s.threads.length === 1 ? "" : "s"}.` };
    }
    const max = (await valuesOrNull())?.prWatchMax ?? 3;
    prWatch.watch(cwd, agentId, max);
    void prWatch.tick(paseo).catch((error) => console.error("Faro: PR watch:", error));
    return { message: `Watching: up to ${max} fixes, then a push.` };
  });

  const autorun = new AutoRun(async ({ title, body, key, agentId }) => {
    await pushTo(title, body, key, agentId);
  });
  void faroState.loaded.then(() => autorun.recover());
  server.handle(autorunAction, async ({ cwd, workspaceId, action }, { paseo }) => {
    if (!isAbsolute(cwd)) throw new Error("The folder must be an absolute path.");
    if (action === "start") {
      if (!workspaceId) throw new Error("Auto-Run needs a workspace.");
      const current = await valuesOrNull();
      await autorun.start(paseo, current, cwd, workspaceId, current?.autorunRetries ?? 2);
    } else if (action === "stop") autorun.stop(cwd);
    const raw = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => null);
    const task = raw ? nextTask(raw) : null;
    const progress = raw ? planProgress(raw) : null;
    return {
      state: autorun.status(cwd),
      plan: progress && progress.total ? { done: progress.done, total: progress.total, next: task?.text ?? null, human: !!task?.human } : null,
    };
  });

  const claims = new Claims();
  const claimToolset = claimTools(claims);
  server.handle(readClaims, async ({ cwd }) => ({ claims: claims.board(cwd) }));

  server.handle(handBack, async ({ agentId, note }, { paseo }) => sendHandBack(paseo, agentId, note));
  server.handle(readIssue, async ({ url, cwd }) => {
    const issue = await fetchIssue(url, cwd);
    return { number: issue.number, url: issue.url, title: issue.title, labels: issue.labels, kind: issue.kind, prompt: issue.prompt };
  });
  server.handle(queueAction, async (input, { paseo }) => queueAct(paseo, input));
  server.handle(archiveTree, async ({ rootId, finishedOnly }, { paseo }) => archiveSubtree(paseo, rootId, finishedOnly));

  const schedules = new Schedules();
  server.handle(runSchedule, async ({ id }, { paseo }) => {
    const current = await valuesOrNull();
    const s = current?.schedules.find((x) => x.id === id);
    if (!s) throw new Error("No such schedule.");
    const run = await schedules.run(paseo, current, s);
    return { message: `Started on ${run.lane}.`, agentId: run.agentId };
  });

  const visual = new Visual();
  server.handle(readShot, async ({ cwd, file }) => ({ dataUrl: await loadShot(cwd, file) }));
  server.handle(visualAction, async ({ agentId, id, verdict, note }, { paseo }) => {
    const message = await visualVerdict(paseo, agentId, id, verdict, note);
    // A rejected before/after says the turn missed: it counts against that model for this kind of task.
    if (verdict === "reject") track.mark(agentId, "rejected");
    return { message };
  });

  const spend = new Spend();
  server.handle(readSpend, async ({ days }) => {
    const n = days ?? 7;
    return { days: n, rows: spend.rows(n) };
  });

  server.handle(trustPreview, async ({ cwd }) => readTrustPreview(cwd));
  server.handle(configureRepo, async ({ cwd }) => writeRepoConfig(cwd));
  server.handle(turnChanges, async ({ cwd, agentId }, { paseo }) => readTurnChanges(paseo, agentId, cwd));
  server.handle(turnFileDiff, async ({ cwd, agentId, path }, { paseo }) => readTurnFileDiff(paseo, agentId, cwd, path));

  /** Event hooks and the webhook, with the Settings webhook as fallback. */
  const fire = (e: Parameters<typeof emit>[0]) => void valuesOrNull().then((current) => emit(e, current?.webhookUrl || null));
  councils.onSettled = ({ chairId, question, decided }) => {
    const paseo = lastPaseo;
    void (async () => {
      const handle = paseo?.agents.ref(chairId);
      await handle?.refresh();
      const cwd = handle?.current()?.cwd ?? "";
      fire({ event: "onCouncilDone", cwd, title: decided ? "The council decided" : "The council couldn't decide", detail: question.slice(0, 300), agentId: chairId, ok: decided });
    })().catch(() => undefined);
  };

  // Schedules every minute; the PR watch every other minute.
  let minute = 0;
  const minuteTimer = setInterval(() => {
    const paseo = timerPaseo();
    if (!paseo) return;
    minute++;
    void valuesOrNull()
      .then((current) => schedules.tick(paseo, current))
      .catch((error) => console.error("Faro: schedules:", error));
    // 1.13 H: with Use quota that would expire on, a plan about to reset with plenty left takes the oldest Someday task.
    void valuesOrNull().then((current) => harvestWire.tick(paseo, current)).catch((error) => console.error("Faro: harvest:", error));
    if (minute % 2 === 0) void prWatch.tick(paseo).catch((error) => console.error("Faro: PR watch:", error));
    // Snoozes "after the checks" and "when #N merges".
    void interrupts.tickPrs(paseo).catch((error) => console.error("Faro: snooze PR:", error));
  }, 60_000);

  const removers: Array<() => void> = [];

  // ── Modes: read-only helpers ask before acting; others get full access only when you chose it ──
  removers.push(
    server.addHook("agent.create.before", async ({ request }) => {
      // A worktree with its own ports: the agent's processes see them from the start.
      const ports = portEnv(String(request.config.cwd ?? ""));
      // Screenshots, progress notes and ledgers this agent may write stay out of git status.
      if (request.config.cwd) void excludeScratch(String(request.config.cwd));
      const withPorts = Object.keys(ports).length ? { ...request, env: { ...(request.env ?? {}), ...ports } } : request;
      const bypassByDefault = !!(await valuesOrNull())?.bypassByDefault;
      const modeId = startMode(String(request.config.provider), request.config.modeId, request.metadata?.["faro.role"], bypassByDefault);
      return modeId ? { ...withPorts, config: { ...request.config, modeId } } : withPorts;
    }),
  );

  // ── Worktrees: copy ignored files, give ports, run setup; teardown on archive ──
  removers.push(
    server.addHook("worktree.create.after", async ({ worktree }) => {
      await bootstrap.created(worktree).catch((error) => console.error("Faro: worktree setup:", error));
    }),
  );
  removers.push(
    server.addHook("workspace.archive.after", async ({ workspace }) => {
      void bootstrap.archived(workspace.cwd).catch((error) => console.error("Faro: worktree teardown:", error));
    }),
  );
  removers.push(
    server.addHook("terminal.create.before", async ({ request }) => {
      const ports = portEnv(request.cwd);
      if (!Object.keys(ports).length) return undefined;
      return { ...request, env: { ...ports, ...request.env } };
    }),
  );

  // ── Role instructions for captains, critics, judges and arena candidates, plus Faro's discipline ──
  removers.push(
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      const role = request.labels?.[LABEL_ROLE];
      // Fixed order, static text first, nothing time-dependent: DISCIPLINE → role → check → repo
      // rules → notes. The same prefix on every turn keeps the providers' prompt cache warm.
      const extra: string[] = [];
      const rolePrompt = role ? ROLE_PROMPTS[role] : undefined;
      const interactive = !request.background && request.purpose === "interactive";
      const settings = request.purpose === "interactive" ? await valuesOrNull() : null;
      const current = interactive ? settings : null;
      // A chat with no project, or a quick/explore task: two lines of discipline and no routing
      // tools, instead of the full rules and tool schemas on every turn.
      const kind = typeof request.metadata?.[ROUTE_META.kind] === "string" ? (request.metadata[ROUTE_META.kind] as string) : null;
      const plainChat = inChatsFolder(request.cwd, current);
      const lite = !role && (plainChat || (!!kind && LITE_KINDS.has(kind)));
      const delegated = typeof request.metadata?.[DELEGATED_BY] === "string";
      const worker = delegated || (!!role && WORKER_ROLES.has(role));
      const withTools = !!current?.routeTools && !worker && !plainChat;
      const inProject = !!current?.routeTools && !plainChat;
      const gitAsk = { cwd: request.cwd, role, kind };
      // 1.21: every read the prompt below needs starts here, at once, and the answers are put in the
      // fixed order after. They used to run one after another: about 150 ms on a cold folder, and a
      // second more whenever the quota copy was stale. None of them rejects, so none can go unhandled.
      const no = Promise.resolve(false);
      const checkP =
        current?.discipline && role !== ROLE_COUNCIL && role !== ROLE_COUNCIL_CHAIR && !plainChat && kind !== "explore"
          ? Promise.all([checkCommand(request.cwd).catch(() => null), fullCheckCommand(request.cwd).catch(() => null)])
          : null;
      const repoP = current && !plainChat ? projectConfig(request.cwd).catch(() => null) : Promise.resolve(null);
      const claudeP = claudeProviders(paseo);
      const horsesP = withTools ? workhorseNames(paseo, current) : Promise.resolve([] as string[]);
      const affectedP = current?.affectedTool && inProject ? affectedWire.wants(gitAsk).catch(() => false) : no;
      const houseP = current?.houseChecks
        ? repoP.then((repo) => houseWire.note({ cwd: request.cwd, role, kind, plainChat, checks: repo?.checks })).catch(() => null)
        : Promise.resolve(null);
      const breakingP = current?.breakingTool && inProject ? breakingWire.wants(gitAsk).catch(() => false) : no;
      const twiceP = current?.twiceTool && inProject ? twiceWire.wants(gitAsk).catch(() => false) : no;
      if (current?.discipline) extra.push(lite ? DISCIPLINE_LITE : DISCIPLINE);
      if (rolePrompt) extra.push(rolePrompt);
      // The project's own "done" command, so every agent in a workspace holds the same bar.
      if (checkP) {
        const [check, full] = await checkP;
        if (check) extra.push(checkNote(check, full));
      }
      // The repo's own rules from .faro/config.json, for every agent that works in it.
      const repo = await repoP;
      if (repo?.rules.length) extra.push(rulesNote(repo.rules));
      // Claude Code's context budget: compact earlier and cap single reads (helpers too).
      // The open request names no model: the lane Faro routed it to (every swarm worker has one) says whether it is a Haiku.
      const modelHint = `${request.provider} ${typeof request.metadata?.[ROUTE_META.lane] === "string" ? request.metadata[ROUTE_META.lane] : ""}`;
      const env = { ...((await claudeP).has(request.provider.split("/")[0] ?? request.provider) ? claudeEnv(settings, modelHint, { unattended: worker }) : {}), ...portEnv(request.cwd) };
      const withEnv = Object.keys(env).length > 0;
      if (current?.routeTools && delegated) extra.push(WORKER_NOTE);
      if (withTools) extra.push(mainNote(await horsesP));
      // Claims for everyone who edits in a project: the lead and its subagents alike.
      const withClaims = !!current?.routeTools && !plainChat && (withTools || delegated);
      // 1.13: tools and notes for agents that work in a project (memory, context, ...). Each feature
      // pushes into `more` (tools) and `extra` (static instructions, after everything above).
      const more: AgentToolDefinition[] = [];
      // 1.13 tools
      // 1.13 S: `faro_context` for agents that work in a project, while its setting is on.
      if (current?.contextTool && current.routeTools && !plainChat) {
        more.push(contextTool);
        extra.push(CONTEXT_NOTE);
      }
      // 1.13 M: `faro_recall` and `faro_note`, for the lead and for delegated threads, while Project memory is on.
      if (withClaims && current?.memory) {
        more.push(...memoryWire.tools());
        extra.push(MEMORY_NOTE);
      }
      // end 1.13 tools
      // 1.14 tools
      // 1.14 C: `faro_why` for agents that work in a project, while Provenance is on.
      if (current?.provenance && current.routeTools && !plainChat) {
        more.push(...provenanceWire.tools());
        extra.push(WHY_NOTE);
      }
      // end 1.14 tools
      // 1.15 tools
      // 1.15 C: `faro_ripple` for agents that work in a project, while its setting is on.
      if (current?.rippleTool && current.routeTools && !plainChat) {
        more.push(...rippleWire.tools());
        extra.push(RIPPLE_NOTE);
      }
      // end 1.15 tools
      // 1.16 tools
      // 1.16 B: `faro_affected` for agents in a git project (not plain chats, council seats or read-only helpers), while its setting is on.
      if (await affectedP) {
        more.push(...affectedWire.tools());
        extra.push(AFFECTED_NOTE);
      }
      // 1.16 D: one note naming the files that broke often here, for agents that change code in a project, while its setting is
      // on. From what is kept only: a repository not read yet gets no note this time and a read starts in the background.
      if (current && current.fragileNote && fragileWire.wants({ role, kind, plainChat })) {
        const fragile = fragileWire.note(request.cwd);
        if (fragile) extra.push(fragile);
      }
      // end 1.16 tools
      // 1.17 tools
      // 1.17 D: one line naming the house checks (`checks` in the trusted .faro/config.json) for agents in a git project, while its
      // setting is on. Not for plain chats, council seats or other read-only helpers.
      const house = await houseP;
      if (house) extra.push(house);
      // 1.17 C: `faro_contract_changes` for agents in a git project (not plain chats, council seats or read-only helpers), while its
      // setting is on.
      if (await breakingP) {
        more.push(...breakingWire.tools());
        extra.push(BREAKING_NOTE);
      }
      // end 1.17 tools
      // 1.18 tools
      // 1.18 B: `faro_similar_code` for agents in a git project (not plain chats, council seats or read-only helpers), while its
      // setting is on.
      if (await twiceP) {
        more.push(...twiceWire.tools());
        extra.push(TWICE_NOTE);
      }
      // end 1.18 tools
      if (extra.length === 0 && !withEnv && more.length === 0) return undefined;
      const faroTools = [...(withTools ? tools : []), ...(withClaims ? claimToolset : []), ...more];
      return {
        ...request,
        ...(withEnv ? { env: { ...request.env, ...env } } : {}),
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...extra],
        ...(faroTools.length ? { tools: [...request.tools.filter((t) => !t.name.startsWith("faro_")), ...faroTools] } : {}),
      };
    }),
  );

  // ── Arenas: when every model in a best-of-N run finishes, a judge compares them ──
  const arenas = new Arenas();
  /** The push line when the check picked a candidate (1.20). */
  const ARENA_PICKED: Record<ArenaWhy, string> = {
    "only-pass": "Only one passes the check: Faro picked it, no judge needed.",
    closest: "None passes the check: Faro picked the closest.",
    same: "The ones that pass made the same change: Faro picked one.",
  };
  async function settleArena(agent: Parameters<Arenas["track"]>[0], failed: boolean, paseo: PaseoApi) {
    if (typeof agent.metadata?.[SWARM_META.id] !== "string") return;
    const arena = await arenas.settle(paseo, agent, failed);
    if (arena) await arenaDone(arena, paseo);
  }
  async function arenaDone(arena: Arena, paseo: PaseoApi) {
    const current = await valuesOrNull();
    const all = [...arena.candidates.values()];
    const total = all.filter((c) => c.state !== "archived").length;
    const errors = all.filter((c) => c.state === "failed").length;
    // Every candidate archived: the user dropped the arena, nothing to judge or announce.
    if (total === 0) return;
    fire({ event: "onArenaDone", cwd: arena.root ?? "", title: `Arena "${arena.title}" finished`, detail: `${total - errors} of ${total} finished.`, ok: errors === 0 });
    let judge: { agentId: string } | null = null;
    let pick: ArenaPick | null = null;
    // A judge needs at least two finished attempts to compare.
    if (current?.autoJudge && total - errors >= 2) {
      try {
        // 1.20: what the check already decides needs no judge; the card keeps "Judge anyway".
        const read = await readArena(arena);
        pick = arenaPrePass(read.rows);
        if (pick) {
          arenas.remember(arena);
          await appendArenaCard(paseo, pick.agentId, arena, pick);
        } else {
          judge = await startJudge(paseo, arena, current, { read });
          if (judge) await appendArenaCard(paseo, judge.agentId, arena);
        }
      } catch (error) {
        console.error("Faro: judge:", error);
      }
    }
    if (!current?.notifySwarmDone || quietNow(current)) return;
    const open = pick?.agentId ?? judge?.agentId ?? null;
    try {
      await notify({
        title: `Arena "${arena.title}" finished`,
        body: [`${total - errors} of ${total} finished.`, pick ? ARENA_PICKED[pick.why] : judge ? "The judge is comparing them." : "Open it to compare."].join(" "),
        key: `arena:${arena.id}`,
        ...(open ? { open: { type: "agent" as const, agentId: open } } : {}),
      });
    } catch (error) {
      console.error("Faro: arena notice:", error);
    }
  }
  /** The arena card: in the judge's chat, or in the picked candidate's when the check decided. */
  async function appendArenaCard(paseo: PaseoApi, agentId: string, arena: Arena, pick?: ArenaPick): Promise<void> {
    await paseo.agents
      .ref(agentId)
      .timeline.append({ type: "plugin", id: `arena-${arena.id}`, kind: ARENA_KIND, version: 1, data: { swarmId: arena.id, title: arena.title, ...(pick ? { pick } : {}) } })
      .catch((error: unknown) => console.error("Faro: arena card:", error));
  }
  /**
   * A mid-tier judge that ended `CONFIDENCE: low` hands the arena to a max-tier one, once (1.20).
   * From `agent.turn.after` for a completed turn of a judge.
   */
  async function judgeTurn(paseo: PaseoApi, agent: { id: string; metadata?: Record<string, unknown> | null }): Promise<void> {
    const swarmId = agent.metadata?.["faro.arena"];
    if (typeof swarmId !== "string" || agent.metadata?.[JUDGE_META.tier] !== "std" || agent.metadata?.[JUDGE_META.handed]) return;
    if (!judgeUnsure((await latestExchange(paseo, agent.id)).answer)) return;
    await paseo.agents.ref(agent.id).setMetadata({ [JUDGE_META.handed]: true });
    const { arena } = await arenas.load(paseo, swarmId);
    if (!arena) return;
    const current = await valuesOrNull();
    const next = await startJudge(paseo, arena, current, { escalate: true, after: agent.id });
    if (!next) return;
    await appendArenaCard(paseo, next.agentId, arena);
    if (!current?.notifySwarmDone || quietNow(current)) return;
    await notify({
      title: `Arena "${arena.title}": a second judge`,
      body: "The first judge wasn't sure. A stronger one is comparing them.",
      key: `arena2:${arena.id}`,
      open: { type: "agent" as const, agentId: next.agentId },
    });
  }
  // "Judge anyway", on a card where the check decided: a judge after all, once.
  server.handle(arenaJudge, async ({ swarmId }, { paseo }) => {
    const { arena, judges } = await arenas.load(paseo, swarmId);
    if (judges[0]) return { ok: true, agentId: judges[0], message: "A judge is already comparing them." };
    if (!arena) return { ok: false, agentId: null, message: "This arena's candidates are gone." };
    const judge = await startJudge(paseo, arena, await valuesOrNull());
    if (!judge) return { ok: false, agentId: null, message: "No candidate is left to compare." };
    await appendArenaCard(paseo, judge.agentId, arena);
    return { ok: true, agentId: judge.agentId, message: "The judge is comparing them." };
  });

  /** The composer has no cwd; the folder on the agent's metadata lets Tools find its repo. */
  function stampCwd(paseo: PaseoApi, agent: { id: string; cwd?: string | null; metadata?: Record<string, unknown> | null; background?: boolean }): void {
    if (agent.background || !agent.cwd || !isAbsolute(agent.cwd) || agent.metadata?.[CWD_META] === agent.cwd) return;
    void paseo.agents
      .ref(agent.id)
      .setMetadata({ [CWD_META]: agent.cwd })
      .catch(() => undefined);
  }

  // ── Threads: a card in the parent's chat, and a push when the whole swarm is done ──
  const threads = new Map<string, Map<string, ThreadState>>();
  const parentOf = new Map<string, string>();
  const titles = new Map<string, string>();

  removers.push(
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
      arenas.track(agent);
      stampCwd(paseo, agent);
      // A subagent's claim is checked against what it changed, not what was already dirty.
      if (typeof agent.metadata?.[DELEGATED_BY] === "string" && agent.cwd) {
        void snapshotTree(agent.cwd)
          .then((snap) => (snap ? paseo.agents.ref(agent.id).setMetadata({ "faro.startTree": snap }) : undefined))
          .catch((error) => console.error("Faro: start snapshot:", error));
      }
      if (!agent.parentAgentId || agent.background) return;
      // Council members are drawn by the council card, not as loose threads.
      if (typeof agent.metadata?.[COUNCIL_META.id] === "string") return;
      parentOf.set(agent.id, agent.parentAgentId);
      const siblings = threads.get(agent.parentAgentId) ?? new Map<string, ThreadState>();
      siblings.set(agent.id, "running");
      threads.set(agent.parentAgentId, siblings);
      if (agent.title) titles.set(agent.id, agent.title);
      if (!(await valuesOrNull())?.chatCards) return;
      try {
        await paseo.agents.ref(agent.parentAgentId).timeline.append({
          type: "plugin",
          id: `thread-${agent.id}`,
          kind: DELEGATION_KIND,
          version: 1,
          data: {
            childId: agent.id,
            title: agent.title ?? null,
            provider: agent.provider,
            role: typeof agent.metadata?.["faro.role"] === "string" ? (agent.metadata["faro.role"] as string) : null,
            route: typeof agent.metadata?.[ROUTE_META.why] === "string" ? (agent.metadata[ROUTE_META.why] as string) : null,
          },
        });
      } catch (error) {
        console.error("Faro: thread card:", error);
      }
    }),
  );

  removers.push(
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
      // A new turn (by hand or by the timer) makes a pending auto-resume moot and settles its card.
      limits.turnStarted(paseo, agent);
      // Someone answered it: a snooze has nothing left to wait for.
      interrupts.event(paseo, agent.id, "started");
      // The error card from the last turn goes once a new one starts.
      if (!agent.background && agent.metadata?.[FAILED_META]) void paseo.agents.ref(agent.id).setMetadata({ [FAILED_META]: null }).catch(() => undefined);
      // and answers the question the last turn ended on.
      void closeQuestion(paseo, agent).catch((error) => console.error("Faro: recap:", error));
      const parent = parentOf.get(agent.id);
      if (parent) threads.get(parent)?.set(agent.id, "running");
      spend.turnStarted(agent.id);
      void valuesOrNull()
        .then((current) => visual.before(agent, current?.visualChecks !== false))
        .catch((error) => console.error("Faro: visual:", error));
      // A silent checkpoint of the tree, so this turn can be rewound.
      await guards.before(paseo, agent, await valuesOrNull()).catch((error) => console.error("Faro: checkpoint:", error));
    }),
  );

  removers.push(
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      // The queue's RPC holds off until this hook has read the turn and run the queue.
      if (!agent.background) markTurnEnding(agent.id);
      void maybeSweep(paseo);
      void waits.settle(paseo, agent.id, agent.metadata).catch((error) => console.error("Faro: waiting mark:", error));
      // The turn may have changed package.json or .faro/check; the next read re-detects.
      if (agent.cwd) invalidateCheck(agent.cwd);
      stampCwd(paseo, agent);
      // A snooze "until its next turn ends" wakes now, and that notice stands in for the finish's.
      const snoozedBefore = interrupts.isSnoozed(agent.id);
      if (outcome.kind === "completed") interrupts.event(paseo, agent.id, "ended");
      else if (outcome.kind === "failed") interrupts.event(paseo, agent.id, "failed");
      if (outcome.kind === "completed") {
        void valuesOrNull()
          .then(async (current) => {
            // One timeline read serves the recap and the guard.
            const entries = await turnEntries(paseo, agent.id, turnId);
            void guards.after(paseo, agent, outcome, entries, current).catch((error) => console.error("Faro: guard:", error));
            // 1.12 F: evidence under the answer, hard checks, PR care.
            void review.afterTurn(paseo, agent, turnId, entries, current).catch((error) => console.error("Faro: review:", error));
            // 1.12 C: which threads edited the same files.
            mission.afterTurn(agent, entries);
            const recap = await recordTurn(paseo, agent, turnId, current, entries);
            // 1.13 turn: features that read a finished turn (entries and recap are already read).
            // A swarm worker's record comes from Faro's own look at its step (server/hive.ts), so it isn't counted twice.
            const hiveWorker = (agent.metadata?.[HIVE_META] as { role?: unknown } | undefined)?.role === "worker";
            if (current?.learnRouting !== false && !hiveWorker) void track.turn(paseo, agent, entries).catch((error) => console.error("Faro: track:", error));
            // 1.13 R: the workspace whose agent just finished is read again for collisions (about 20 s later).
            radarWire.afterTurn(paseo, agent, current);
            // 1.13 P: with "Prove after turns" on, a turn that changed tests and code is proven in the background.
            lab.afterTurn(paseo, agent, turnId, current);
            // 1.13 M: what this turn asked and found goes into the project's memory (nothing waits on it).
            void memoryWire.afterTurn(agent, turnId, entries, recap, current).catch((error) => console.error("Faro: memory:", error));
            // 1.13 T: the legs this turn's calls added; a turn that completed all three without asking tells you once.
            void taint.turn(paseo, agent, entries, current).catch((error) => console.error("Faro: rule of two:", error));
            // end 1.13 turn
            // 1.14 turn
            // end 1.14 turn
            // 1.15 turn
            // end 1.15 turn
            // 1.16 turn
            // end 1.16 turn
            // 1.17 turn
            // end 1.17 turn
            // 1.18 turn
            // end 1.18 turn
            if (!agent.background) {
              // Hand back works with the main agent; threads don't need a snapshot every turn.
              if (!agent.parentAgentId) void recordTurnEnd(paseo, agent).catch((error) => console.error("Faro: turn end:", error));
              void onQueueTurn(paseo, agent, "completed", asksUser(recap)).catch((error) => console.error("Faro: queue:", error));
              void visual.after(paseo, agent).catch((error) => console.error("Faro: visual:", error));
              if (!quietFinish(agent)) fire({ event: "onTurnAfter", cwd: agent.cwd ?? "", title: `${agent.title ?? "An agent"} finished`, detail: recap?.gist ?? undefined, agentId: agent.id, ok: true });
            }
            if (agent.metadata?.[SCHEDULE_META]) void schedules.settle(paseo, agent).catch((error) => console.error("Faro: schedule:", error));
            // 1.13 H: a Someday run is archived when it changed nothing, checked when it did.
            if (agent.metadata?.["faro.harvest"]) void harvestWire.settle(paseo, agent).catch((error) => console.error("Faro: harvest:", error));
            // 1.20: a mid-tier judge that ended unsure hands the arena to a stronger one.
            if (agent.metadata?.["faro.arena"]) void judgeTurn(paseo, agent).catch((error) => console.error("Faro: second judge:", error));
            if (!current || quietFinish(agent) || snoozedBefore) return;
            // A question needs you now; a plain finish can wait for the morning digest.
            const asks = asksUser(recap);
            if (!finishPushOn(current, asks)) return;
            if (!asks && quietNow(current)) return;
            // Its level (yours, if you set one) and where you are decide: phone, or the inbox only.
            // Looking at Paseo, it already shows the finish.
            const level = interrupts.levelOf(asks ? "question" : "finished", await interrupts.project(paseo, agent), current);
            if (!interrupts.pushes(level, current, presenceNow())) return;
            const note = doneNote(agent.title, agent.cwd, recap);
            // Paseo drops a repeated key for 60 s; one key per turn keeps quick follow-ups.
            const key = `done:${agent.id}:${turnId ?? recap?.at ?? Date.now()}`.slice(0, 128);
            const full = { ...note, key, open: { type: "agent" as const, agentId: agent.id } };
            // A burst of finishes goes out as one push; a question doesn't wait.
            if (current.calmPush && !asks) calm.add(full);
            else await notify(full);
          })
          .catch((error) => {
            clearTurnEnding(agent.id);
            console.error("Faro: recap:", error);
          });
      } else if (outcome.kind === "failed") {
        void valuesOrNull()
          .then((current) => guards.after(paseo, agent, outcome, null, current))
          .catch((error) => console.error("Faro: guard:", error));
      }
      if (outcome.kind !== "completed" && !agent.background) {
        void onQueueTurn(paseo, agent, outcome.kind, false).catch((error) => console.error("Faro: queue:", error));
        visual.forget(agent.id);
      }
      // A subagent's work ends with its turn: its claims go back.
      if (typeof agent.metadata?.[DELEGATED_BY] === "string" && agent.cwd) claims.release(agent.id, agent.cwd);
      if (!agent.background) {
        const turns = spend.turnEnded(agent);
        void valuesOrNull()
          .then(async (current) => {
            const budget = current?.turnBudget ?? 0;
            if (!spend.overBudget(agent.id, turns, budget) || agent.metadata?.[AUTORUN_META]) return;
            await pushTo(`${agent.title ?? "An agent"} passed ${budget} turns`, "Worth a look: a restart fresh or a narrower brief usually costs less than more turns.", `budget:${agent.id}`, agent.id);
          })
          .catch((error) => console.error("Faro: budget:", error));
      }
      void valuesOrNull().then((current) => councils.onTurn(paseo, agent, turnId, outcome, current));
      // Cheap when nothing is pending: it only looks at an in-memory map and the agent's metadata.
      void restarts.onTurn(paseo, agent, outcome.kind === "completed").catch((error) => console.error("Faro: restart:", error));
      if (outcome.kind === "failed" && !agent.background && isLimitError(outcome.error.message)) {
        fire({ event: "onLimit", cwd: agent.cwd ?? "", title: `${agent.title ?? "An agent"} hit a quota limit`, detail: outcome.error.message.slice(0, 300), agentId: agent.id, ok: false });
        void valuesOrNull()
          .then((current) => limits.onLimit(paseo, agent, outcome.error.message, current, typeof agent.metadata?.[SWARM_META.id] === "string"))
          .catch((error) => console.error("Faro: limit:", error));
      } else if (outcome.kind === "failed" && !quietFinish(agent)) {
        // Threads, seats and candidates fail into their parent or card; a top-level failure needs you.
        void valuesOrNull()
          .then(async (current) => {
            // 1.12 E: a vendor outage that Faro retries or hands on quietly is no failure that needs you yet.
            if (await turnsWire.outage(paseo, agent, outcome.error.message, current).catch(() => false)) return;
            // What it failed on, for the inbox card (secrets masked).
            await paseo.agents
              .ref(agent.id)
              .setMetadata({ [FAILED_META]: { message: redactSecrets(outcome.error.message).slice(0, 600), at: new Date().toISOString() } })
              .catch(() => undefined);
            if (!(await interrupts.needsYou(paseo, "failure", agent, current, presenceNow()))) return;
            const note = failNote(agent.title, agent.cwd, outcome.error.message);
            await notify({ ...note, key: `failed:${agent.id}:${turnId ?? Date.now()}`.slice(0, 128), open: { type: "agent", agentId: agent.id } });
          })
          .catch((error) => console.error("Faro: failure notice:", error));
      }
      if (outcome.kind !== "canceled") void settleArena(agent, outcome.kind === "failed", paseo).catch((error) => console.error("Arena:", error));
      if (agent.title) titles.set(agent.id, agent.title);
      const parent = parentOf.get(agent.id) ?? agent.parentAgentId ?? null;
      if (!parent || agent.background) return;
      const siblings = threads.get(parent);
      if (!siblings) return;
      siblings.set(agent.id, outcome.kind === "failed" ? "failed" : "done");
      const states = [...siblings.values()];
      if (states.some((s) => s === "running")) return;
      const current = await valuesOrNull();
      if (!current?.notifySwarmDone || quietNow(current) || (current.calmPush && calm.focused())) return;
      const failed = states.filter((s) => s === "failed").length;
      const total = states.length;
      try {
        await notify({
          title: failed ? `Threads done, ${failed} failed` : `All ${total} threads done`,
          body: [...siblings.keys()]
            .map((id) => `${siblings.get(id) === "failed" ? "✕" : "✓"} ${titles.get(id) ?? id.slice(0, 8)}`)
            .join("\n"),
          key: `swarm:${parent}:${total}`,
          open: { type: "agent", agentId: parent },
        });
      } catch (error) {
        console.error("Faro: threads notice:", error);
      }
    }),
  );

  removers.push(
    server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
      if (agent.background) return;
      lastPaseo = paseo;
      // 1.12 D: a limit of the agent's mission refuses the request first, before a rule of yours could allow it.
      if (await contractWire.enforce(paseo, agent, request as never)) return;
      const current = await valuesOrNull();
      await interrupts.note(paseo, agent, request).catch((error) => console.error("Faro: request:", error));
      // 1.13 T: a request that would complete untrusted content, a secret and a way to send data out is answered for nobody.
      const leak = await taint.gate(paseo, agent, request as never, current).catch((error) => (console.error("Faro: rule of two:", error), null));
      // Covered by an Always rule of yours, or only the thread's own files: answered before you see it.
      if (!leak && (await interrupts.autoAllow(paseo, agent, request, current))) return;
      // 1.12 F: Approve for me (only with its setting and this thread's switch on).
      if (!leak && (await review.approve(paseo, agent, request as never, current).catch((error) => (console.error("Faro: approve:", error), false)))) return;
      // A snoozed agent asking again wakes early; this notice speaks for it.
      interrupts.event(paseo, agent.id, "asked");
      void waits.request(paseo, agent.id, request, { cwd: agent.cwd, workspaceId: agent.workspaceId }).catch((error) => console.error("Faro: waiting mark:", error));
      // The third leg is as loud as a command that can't be undone: critical, whatever your levels say.
      const type = leak ? "destructive" : alertTypeOf(request, agent.cwd);
      if (!(await interrupts.needsYou(paseo, type, agent, current, presenceNow()))) return;
      const kind = (request as { kind?: string }).kind;
      const what =
        type === "destructive" ? "wants to run something that can't be undone" : kind === "question" ? "has a question" : kind === "plan" ? "wants plan approval" : "needs permission";
      // A shell request says what it runs (secrets masked); anything else, its own title.
      const shell = shellOf(request);
      try {
        await notify({
          title: leak ? LEAK_TITLE.replace("{name}", agent.title ?? "An agent") : `${agent.title ?? "An agent"} ${what}`,
          body: leak
            ? [sentenceOf(leak), shell ? redactSecrets(shell.command) : ""].filter(Boolean).join("\n")
            : shell
              ? redactSecrets(shell.command)
              : ((request as { title?: string; description?: string }).title ?? "Open it to answer."),
          // One key per request: Paseo drops a repeated key for 60 s, and a second request is news.
          key: `needs:${agent.id}:${(request as { id?: string }).id ?? Date.now()}`.slice(0, 128),
          open: { type: "agent", agentId: agent.id },
        });
      } catch (error) {
        console.error("Faro: permission notice:", error);
      }
    }),
  );

  removers.push(
    server.addHook("agent.permission.after", async ({ agent, requestId, resolution }, { paseo }) => {
      if (agent.background) return;
      // An allowed write or mkdir makes those files the thread's own.
      interrupts.settled(agent.id, requestId, resolution?.behavior === "allow");
      void waits.resolve(paseo, agent.id, requestId).catch((error) => console.error("Faro: waiting mark:", error));
    }),
  );

  removers.push(
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      waits.forget(agent.id);
      interrupts.forget(agent.id);
      parentOf.delete(agent.id);
      threads.delete(agent.id);
      // An archived candidate no longer holds its arena open; the judge may start now.
      void arenas
        .forget(paseo, agent.id)
        .then((arena) => (arena ? arenaDone(arena, paseo) : undefined))
        .catch((error) => console.error("Faro: arena:", error));
      limits.cancel(agent.id, paseo);
      councils.forget(agent.id);
      restarts.forget(agent.id);
      guards.forget(agent.id);
      claims.release(agent.id);
      spend.forget(agent.id);
      visual.forget(agent.id);
      for (const siblings of threads.values()) siblings.delete(agent.id);
    }),
  );

  // ── 1.12 A composer ──
  // Steer and interrupt, the side chat, Run on shell blocks, which agent a composer belongs to.
  const composerWire = registerComposer(server, { values: valuesOrNull });
  removers.push(() => composerWire.dispose());

  // ── 1.12 F review ──
  const review = registerReview(server, {
    values: valuesOrNull,
    push: pushTo,
    paseo: () => lastPaseo,
    // Mission's "Resolved without you" lists what Approve for me and Merge when ready did.
    decided: (agentId, what, how) => mission.decision({ agentId, what, how }),
  });

  // ── 1.12 D contract ──
  // The mission contract and its checker, drift and limits; the critic before Auto-Run; parallel
  // builds and split PRs; questions that don't block. Its `enforce` runs first in the permission hook above.
  // 1.14 D: "Checked by Faro" for a mission's draft PR. The ship wire is registered further down and set here then.
  let shipBlock: ShipWire["block"] | null = null;
  const contractWire = registerContract(server, {
    values: valuesOrNull,
    push: pushTo,
    needsYou: async (paseo, type, agent, current) => interrupts.needsYou(paseo, type, agent as never, current, presenceNow()),
    autorun,
    plainChat: (cwd, current) => inChatsFolder(cwd, current),
    paseo: () => lastPaseo,
    evidence: async (paseo, cwd, agentId) => (shipBlock ? await shipBlock(paseo, cwd, agentId) : ""),
  });

  // ── 1.12 B attention ──
  const peeks = registerPeek(server);
  registerSyntax(server);

  // ── 1.12 G pins + accounts ──
  // Pins on the before/after card: kept on the agent, sent with the marked frames, a fresh shot to pin on.
  registerPins(server, visual);
  // Other accounts and paid credits on the limit card: the accounts you named, what a stopped thread may continue on, the tap.
  registerAccounts(server, { values: valuesOrNull, cancelResume: (agentId, paseo) => void limits.cancel(agentId, paseo) });

  // ── 1.12 C mission ──
  // Pull requests on cards, the same files, the event log, CREW.md and linked tasks.
  const mission = registerMission(server, {
    values: valuesOrNull,
    push: pushTo,
    plainChat: (cwd, current) => inChatsFolder(cwd, current),
    coordinate: (paseo, agentId, otherId) => guards.act(paseo, { agentId, action: "coordinate", otherId }),
  });
  interrupts.onAuto = (decision) => mission.decision(decision);
  void eventLog.enable(join(faroHome, "faro-events.jsonl"));

  // ── 1.12 E turns ──
  // What each answer used, a mission's budget (asks at 80 %, stops at 100 %), the checkpoints behind
  // Restore and Branch, the handoff sheet, a line on a model change, and a vendor that is down.
  const turnsWire = registerTurns(server, {
    values: valuesOrNull,
    needsYou: async (paseo, type, agent, current) => interrupts.needsYou(paseo, type, agent as never, current, presenceNow()),
    push: pushTo,
    limits,
    paseo: () => lastPaseo,
  });

  // ── 1.13 P proof lab ──
  // Prove the tests (red, then green, in throwaway copies), which turn broke it, and a log of check runs.
  const lab = registerLab(server, { values: valuesOrNull });
  // end 1.13 P

  // ── 1.13 R collision radar ──
  // Which branches will conflict when merged, measured with local git; "Tell both" goes only on your tap
  // (or with the radarTell setting, off by default).
  const radarWire = registerRadar(server, { values: valuesOrNull, paseo: () => lastPaseo, gate: lab.gate });
  removers.push(() => radarWire.dispose());
  // end 1.13 R

  // ── 1.13 S safety and context ──
  // Keep a secret, hidden characters or a lookalike package with a reason; Check the registry; Scan the agent files.
  // The findings themselves ride in `faro.review.hard-checks`, and the merge paths read the safety setting through this.
  const safetyWire = registerSafety(server, { values: valuesOrNull });
  // end 1.13 S

  // ── 1.13 M project memory ──
  // What each finished turn asked and found, on this machine and found by BM25 (no model): `faro_recall`
  // and `faro_note` for agents, Recall for you, and a correction you made in two threads offered for CREW.md.
  memory.enable(join(faroHome, "faro-memory.jsonl"));
  const memoryWire = registerMemory(server, { values: valuesOrNull, plainChat: (cwd, current) => inChatsFolder(cwd, current) });
  memoryWire.watchCouncils(councils, () => lastPaseo);
  // end 1.13 M

  // ── 1.13 L learned routing ──
  // What worked for you: an outcome per turn that changed files, read from its own evidence, and a
  // bad one when you restore, reject or the guard catches a loop. Auto reads it as a small nudge.
  void track.enable(join(faroHome, "faro-track.json"));
  setTrackSource(() => track.nudges());
  server.handle(trackTableRpc, async () => ({ rows: track.rows(), outcomes: track.count() }));
  server.handle(trackForget, async () => {
    track.forget();
    return { ok: true };
  });
  // end 1.13 L

  // ── 1.13 H quota harvest ──
  // Someday: small tasks that wait for spare quota. With "Use quota that would expire" on (off by default),
  // a plan about to reset with plenty left starts the oldest one in its own worktree; it never pushes.
  const harvestWire = registerHarvest(server, { values: valuesOrNull, file: join(faroHome, "faro-someday.json") });
  // end 1.13 H

  // ── 1.13 T rule of two ──
  // What each agent did: read a stranger's words, touched a secret, sent data out. The request that would make
  // all three is answered for nobody, comes critical, and is allowed only with a hold. "Rule of Two: Off" runs none of it.
  const taint = new Taint();
  interrupts.leak = async (paseo, agentId, request, cwd, fresh) => taint.gate(paseo, { id: agentId, cwd }, request, await valuesOrNull(), fresh);
  // No request ever reached Faro (full access): a turn that completed the three tells you once.
  taint.onComplete = async (paseo, agent, state) => {
    const current = await valuesOrNull();
    if (current?.chatCards !== false) await taint.card(paseo, agent.id, state).catch((error) => console.error("Faro: rule of two card:", error));
    if (!(await interrupts.needsYou(paseo, "destructive", agent, current, presenceNow()))) return;
    await notify({ title: LEAKED_TITLE.replace("{name}", agent.title ?? "An agent"), body: completedBody(state.legs), key: `leaked:${agent.id}:${state.warned}`.slice(0, 128), open: { type: "agent", agentId: agent.id } });
  };
  server.handle(taintReset, async ({ agentId }, { paseo }) => {
    await taint.reset(paseo, agentId);
    // An open request's card drops its banner at once.
    await waits.refresh(paseo, agentId).catch(() => undefined);
    return { ok: true };
  });
  removers.push(server.addHook("agent.archive.after", async ({ agent }, { paseo }) => taint.forget(paseo, agent.id)));
  // end 1.13 T

  // ── 1.14 A mutation probe ──
  // end 1.14 A

  // ── 1.14 B break together ──
  // end 1.14 B

  // ── 1.14 C provenance ──
  // Which thread made each commit: HEAD when a turn starts, the commits it made when it ends, kept in
  // `faro-provenance.jsonl` (and, with "Write a git note", under refs/notes/faro: local, never pushed).
  // `faro_why` for agents, "Why" and the commit rows for you. Nothing in your repository changes by default.
  provenance.enable(join(faroHome, "faro-provenance.jsonl"));
  const provenanceWire = registerProvenance(server, { values: valuesOrNull });
  // end 1.14 C

  // ── 1.14 D proof in the PR ──
  // "Checked by Faro": `faro.ship.evidence` reads what Faro knows about a branch (the check on these exact files, the proof
  // lab, hard checks and safety, the radar's last look, which models worked on it) for Open PR's description. Read-only.
  const shipWire = registerShip(server, { values: valuesOrNull, radarFor: async (who) => radarHitsOf(radarWire.radar.state, who) });
  shipBlock = shipWire.block;
  // "Usually about 6 min": the last 40 durations per project, kind of work and model, on this computer (`faro-eta.json`).
  const etaWire = registerEta(server, { values: valuesOrNull, file: join(faroHome, "faro-eta.json") });
  // end 1.14 D

  // ── 1.15 A diff coverage ──
  // "Lines no test ran": your coverage command (`coverage` in the trusted .faro/config.json, or a setup found in the repo's own files)
  // run once in a throwaway copy, only on your tap; which of the lines the change added no test ran. Nothing is pushed or sent.
  const coverageWire = registerCoverage(server, { gate: lab.gate });
  removers.push(() => coverageWire.dispose());
  // end 1.15 A

  // ── 1.15 B turn profile ──
  // "Where the time went": a completed turn's time split into checks, commands, reading, editing, web, subagents, waiting for
  // you and thinking, with what cost the most. On the agent as `faro.profile` and, per project, the last 200 turns in
  // `faro-profile.json` (on this computer; no model). Its own turn hooks; the `profile` setting off records nothing new.
  const profileWire = registerProfile(server, { values: valuesOrNull, plainChat: (cwd, current) => inChatsFolder(cwd, current), file: join(faroHome, "faro-profile.json") });
  // end 1.15 B

  // ── 1.15 C ripple ──
  // "Callers not updated": the public functions the branch renamed, removed or gave other parameters, and the uses
  // still written for the old shape, found by name with `git grep` (no model, nothing sent). `faro_ripple` for agents,
  // the Changes tab's card for you; "Tell the agent" queues the list to the lead, on your tap only.
  const rippleWire = registerRipple(server, { values: valuesOrNull });
  // end 1.15 C

  // ── 1.15 D conflict preview ──
  // end 1.15 D

  // ── 1.16 A new problems ──
  // "New problems": the repo's own type checker and linters (`problems` in the trusted .faro/config.json, or tsconfig, ESLint, ruff, mypy,
  // pyright, go vet, cargo check found in the repo's own files) run on the old code and on your files, each in a throwaway copy, only on
  // your tap; which problems are new, which were fixed, which were already there. Nothing is installed, pushed or sent.
  const problemsWire = registerProblems(server, { gate: lab.gate });
  removers.push(() => problemsWire.dispose());
  // end 1.16 A

  // ── 1.16 B affected tests ──
  // "Tests for this change": which test files import the code the last turn or the branch changed, read from the repo's own
  // imports (no model, nothing sent), with the command that runs just those. `faro_affected` for agents; the Checks tab's card
  // for you, where Run these runs that command once in a throwaway copy behind the lab's gate, only on your tap.
  const affectedWire = registerAffected(server, { values: valuesOrNull, gate: lab.gate });
  // end 1.16 B

  // ── 1.16 C does it start ──
  // "Does it start?": your app's own start command (`boot` in the trusted .faro/config.json, a package.json dev or start script, or Django's
  // runserver) run once from a throwaway copy on a free port, only on your tap, and asked for a page on this computer; when it doesn't
  // start, the same on the change's base. Nothing is pushed or sent by Faro, and every process the app started is killed.
  const bootWire = registerBoot(server, { gate: lab.gate });
  removers.push(() => bootWire.dispose());
  // end 1.16 C

  // ── 1.16 D fragile files ──
  // "Handle with care": the files this repository's own history says broke most often after changes (fixes, reverts, fixes
  // within a week of a change), read once per commit with `git log` (no model, nothing sent). The Changes tab's card and
  // "Tell the agent" (on your tap only); a note for agents opening in the repository, from what is kept, never waiting on git.
  const fragileWire = registerFragile(server);
  // end 1.16 D

  // ── 1.17 A build size ──
  // "Build size": the project's build (`size` in the trusted .faro/config.json, or a package.json build script) run twice, once on the old
  // code and once on your files, each in a throwaway copy, only on your tap; what the builds wrote, gzipped file by file, compared by name
  // with the hash taken out. Nothing is installed, pushed or sent. "Tell the agent" queues the files that grew, on your tap only.
  const sizeWire = registerSize(server, { gate: lab.gate });
  removers.push(() => sizeWire.dispose());
  // end 1.17 A

  // ── 1.17 B data at risk ──
  // end 1.17 B

  // ── 1.17 C breaking for clients ──
  // "Breaking for clients": the API contract files the branch changed (OpenAPI or Swagger, GraphQL schemas, protobuf), read at the
  // branch's base and now with git (no model, nothing sent), and which differences break a client built for the old one.
  // `faro_contract_changes` for agents; the Changes tab's card for you, where "Tell the agent" queues the list to the lead, once,
  // on your tap only.
  const breakingWire = registerBreaking(server, { values: valuesOrNull });
  // end 1.17 C

  // ── 1.17 D house checks ──
  // "House checks": your team's own pattern checks (`checks` in the trusted .faro/config.json) run on the lines the branch adds, read with
  // git (no model, nothing sent); the Changes tab's card, "Tell the agent" on your tap, and a line for agents in a git project. The review
  // notes you send the lead are kept in `faro-house.jsonl` (200 per repository), and a note you keep writing becomes a suggested rule.
  const houseWire = registerHouse(server, { values: valuesOrNull, file: join(faroHome, "faro-house.jsonl") });
  // end 1.17 D

  // ── 1.18 A benchmarks ──
  // "Faster or slower": the repo's benchmarks (`bench` in the trusted .faro/config.json, or Go, criterion, pytest-benchmark, vitest bench or a
  // package.json bench script, found in the repo) run on the old code and on your files, each in a throwaway copy, old, new, new, old for
  // every round, only on your tap; each benchmark's median, a 95 % bootstrap interval and a noise gate say slower, faster, the same or too
  // noisy. Nothing is installed, pushed or sent. "Tell the agent" queues the slower ones, on your tap only.
  const benchWire = registerBench(server, { gate: lab.gate });
  // end 1.18 A

  // ── 1.18 B written twice ──
  // "Written twice": new code that repeats code the repository already had, or that the branch writes twice. The code at the commit the
  // branch forked from is read with git (`ls-tree` and a few `cat-file --batch` calls), tokenized and fingerprinted into an index kept in
  // memory for that commit, in chunks that give the daemon back; the branch's added lines are looked up in it and in each other. No model,
  // nothing sent. `faro_similar_code` for agents; the Changes tab's card for you, where "Tell the agent" queues the best few repeats to the
  // lead, once, on your tap only.
  const twiceWire = registerTwice(server, { values: valuesOrNull });
  // end 1.18 B

  // ── 1.18 C settings the change needs ──
  // "Settings the change needs": the environment variables the branch starts or stops reading, and whether each is declared where this
  // repository declares its settings (an example .env file, compose, a Dockerfile, CI, deploy files, the docs). Read with git and files on
  // this computer (no model, nothing sent). The Changes tab's card; "Tell the agent" queues the list to the lead, once, on your tap only.
  // With `envsLocalNames` on, a new name with no default is also checked against the names in your own .env files: names only, never a value.
  const envsWire = registerEnvs(server, { values: valuesOrNull });
  // end 1.18 C

  // ── 1.18 D split into a stack ──
  // "Split into a stack": a big branch (over 600 changed lines or 20 files) planned as a stack of small branches, each one reviewable alone
  // and building on the one before, from the branch's commits with git (no model, nothing sent). The Changes tab's card for you: on your tap it
  // runs the project's own check on each piece in a throwaway copy behind the lab's gate, and on your tap, after you confirm the names, makes
  // local branches, one commit each, with git's plumbing and a temporary index. Faro never pushes, never touches your working tree, index or
  // HEAD, and never overwrites or deletes a branch.
  const stackWire = registerStack(server, { values: valuesOrNull, gate: lab.gate });
  // end 1.18 D

  return () => {
    // 1.13 dispose
    safetyWire.dispose();
    memoryWire.dispose();
    setTrackSource(null);
    track.dispose();
    lab.dispose();
    interrupts.leak = null;
    // end 1.13 dispose
    // 1.14 dispose
    etaWire.dispose();
    provenanceWire.dispose();
    // end 1.14 dispose
    // 1.15 dispose
    rippleWire.dispose();
    profileWire.dispose();
    // end 1.15 dispose
    // 1.16 dispose
    affectedWire.dispose();
    fragileWire.dispose();
    // end 1.16 dispose
    // 1.17 dispose
    breakingWire.dispose();
    houseWire.dispose();
    // end 1.17 dispose
    // 1.18 dispose
    benchWire.dispose();
    envsWire.dispose(); // 1.18 C
    twiceWire.dispose(); // 1.18 B
    stackWire.dispose(); // 1.18 D
    // end 1.18 dispose
    turnsWire.dispose();
    peeks.dispose();
    mission.dispose();
    interrupts.onAuto = null;
    contractWire.dispose();
    review.dispose();
    releaseLogs();
    unsubscribeSettings();
    clearInterval(digestTimer);
    clearInterval(minuteTimer);
    void boot?.stop();
    calm.dispose();
    interrupts.dispose();
    limits.dispose();
    for (const remove of removers) remove();
  };
}
