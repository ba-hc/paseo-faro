/**
 * "Look after this PR": per pull request, with your yes, Faro looks at it every couple of minutes
 * and handles what happens (CI finishes, a review lands, a timer is due) the way you set for each
 * kind: react (wake the thread, or queue the fix for the end of its turn), keep it as context, or
 * ignore it. While it is on, a thread that finished its turn says what it waits on. Two more
 * switches, both off until you turn them on for that PR: Merge when ready, and Archive on merge.
 *
 * Nothing here merges, archives or sends anything unless that PR's care is on and the switch for
 * it is on; a merge goes through `mergePrDetailed`, which refuses a draft, a conflict, a red or
 * running check and a skipped test nobody decided about.
 */
import type { PaseoApi } from "./paseo";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import { PR_EVENT_KIND, WAIT_KIND } from "../shared/review-contracts";
import {
  PRCONTEXT_META,
  PRWAIT_META,
  cleanCare,
  detect,
  eventText,
  isQuiet,
  modeFor,
  readyToMerge,
  snapOf,
  waitOn,
  wakesOf,
  DEFAULT_MODES,
  DEFAULT_TIMER_MIN,
  type CareEvent,
  type CareSettings,
  type PrSnap,
  type PrWait,
} from "../shared/prcare";
import { isHold } from "../shared/hardchecks";
import {
  fixCheckPrompt,
  fixThreadPrompt,
  jobExcerpts,
  mergePrDetailed,
  prStatus,
  readPendingFix,
  sendFix,
  threadKey,
  type FixDeps,
  type FixPart,
  type MergeResult,
  type PrStatus,
} from "./pr";

/** After Merge when ready merges, the thread archives this long later unless you undo it: archiving can't be undone from the plugin. */
export const ARCHIVE_GRACE_MS = 60_000;
/** Wakes that only bring review comments, counted from when the care was turned on: past this the thread isn't woken again and you are told (turn the care off and on to start over). */
export const COMMENT_WAKE_CAP = 10;
/** Logins that GitHub's GraphQL gives for apps without a "[bot]" suffix. */
const BOT_LOGINS = new Set(["claude", "codecov", "codecov-commenter", "codeflash-ai", "coderabbitai", "copilot", "copilot-pull-request-reviewer", "cursor", "deepsource-autofix", "dependabot", "ellipsis-dev", "gemini-code-assist", "github-actions", "graphite-app", "greptile-apps", "chatgpt-codex-connector", "linear", "mentatbot", "netlify", "qodo-merge-pro", "renovate", "sonarcloud", "sonarqubecloud", "sourcery-ai", "vercel"]);
/** Whether a review comment's author is a bot: a CI app, an AI reviewer, a dependency updater. Bots don't wake a thread by default. */
export function isBotAuthor(login: string): boolean {
  const name = login.trim().toLowerCase();
  return /\[bot\]$|[-_]bot$|^bot[-_]/.test(name) || BOT_LOGINS.has(name);
}
/** A tick is the minute timer's; a PR is read at most this often unless asked. */
const MIN_GAP_MS = 100_000;
const STORE = "prCare";

type Care = {
  cwd: string;
  agentId: string;
  pr: number | null;
  settings: CareSettings;
  /** Changes every time the care is turned on: a look or a turn that was under way for an older one never writes over it. */
  token: string;
  startedAt: string;
  seen: PrSnap | null;
  /** When the timer last fired (or the care began): the next one is `timerMin` later. */
  timerAt: number | null;
  /** The turn whose end put the banner in the chat. */
  turnAt: string | null;
  /** CI fix wakes since CI last passed: capped, so a fix that can't work doesn't loop. */
  wakes: number;
  /** Timer wakes since CI last passed, capped the same way but apart from `wakes`: a nudge about an open comment must not use up the fixes a later red CI is owed. Absent on a care saved before this. */
  timerWakes?: number;
  /** Wakes that only brought review comments since the care was turned on, capped at `COMMENT_WAKE_CAP` (one more once the cap's push went out). Absent on a care saved before 2.0. */
  commentWakes?: number;
  merged: boolean;
  archiveAt: number | null;
  /** The reason the last merge attempt was held, so it is said once. */
  held: string | null;
  lastTickAt: number | null;
};

let careSeq = 0;
/** Unique per start, even when a care is turned on again in the same millisecond. */
const careToken = (): string => `${Date.now().toString(36)}-${(++careSeq).toString(36)}`;

export type CareDeps = {
  status: (cwd: string) => Promise<PrStatus>;
  excerpts: (cwd: string, head: string) => Promise<Record<string, string>>;
  fix: FixDeps;
  append: (agentId: string, id: string, kind: string, data: Record<string, unknown>) => Promise<void>;
  setMeta: (agentId: string, patch: Record<string, unknown>) => Promise<void>;
  push: (title: string, body: string, key: string, agentId: string | null) => Promise<void>;
  merge: (cwd: string) => Promise<MergeResult>;
  archive: (agentId: string) => Promise<void>;
  /** CI fix wakes allowed per failing streak. */
  wakeCap: () => number;
  now: () => number;
  /** "15:30" for a moment, in the host's time. */
  clock: (ms: number) => string;
  /** Faro merged for you (Merge when ready): Mission's "Resolved without you". */
  decided?: (agentId: string, what: string) => void;
};

/** A look's read of GitHub or of the thread may take this long: the looks and turns of all repos run one at a time, and one hung call must not hold them for ever. */
export const CARE_CALL_MS = 30_000;

/** `job`, or a rejection once `ms` has passed (the job itself is left to finish or fail on its own). */
function within<T>(job: Promise<T>, what: string, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took more than ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`}`)), ms);
  });
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
}

/** The real dependencies, made from one call's Paseo API. */
export function careDeps(paseo: PaseoApi, extra: { push: CareDeps["push"]; wakeCap: () => number; queue: FixDeps["queue"]; decided?: CareDeps["decided"]; callMs?: number }): CareDeps {
  const ms = extra.callMs ?? CARE_CALL_MS;
  return {
    ...(extra.decided ? { decided: extra.decided } : {}),
    status: (cwd) => within(prStatus(cwd), "the PR read", ms),
    excerpts: (cwd, head) => jobExcerpts(cwd, head),
    fix: {
      agent: async (agentId) => {
        const ref = paseo.agents.ref(agentId);
        await within(ref.refresh(), "the thread read", ms);
        const snap = ref.current();
        return snap ? { status: snap.status, metadata: (snap.metadata ?? null) as Record<string, unknown> | null, archived: !!(snap as { archivedAt?: string | null }).archivedAt } : null;
      },
      send: (agentId, text) => paseo.agents.ref(agentId).send(text),
      queue: extra.queue,
      setPending: (agentId, value) => paseo.agents.ref(agentId).setMetadata({ "faro.prfix": value as never }),
    },
    append: async (agentId, id, kind, data) => {
      await paseo.agents.ref(agentId).timeline.append({ type: "plugin", id, kind, version: 1, data: data as never });
    },
    setMeta: (agentId, patch) => paseo.agents.ref(agentId).setMetadata(patch as never),
    push: extra.push,
    merge: (cwd) => mergePrDetailed(cwd),
    archive: async (agentId) => {
      await paseo.agents.ref(agentId).archive();
    },
    wakeCap: extra.wakeCap,
    now: Date.now,
    clock: (ms) => {
      const d = new Date(ms);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    },
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

export type CareState = {
  agentId: string;
  settings: CareSettings;
  merged: boolean;
  archiveAt: string | null;
  held: string | null;
  checkedAt: string | null;
};

export class PrCare {
  private ticking = false;
  /** Ticks run one at a time: a forced "Check now" waits for one in flight instead of racing its writes. */
  private queue: Promise<void> = Promise.resolve();
  private readonly make: (paseo: PaseoApi) => CareDeps;

  constructor(make: (paseo: PaseoApi) => CareDeps) {
    this.make = make;
  }

  private all(): Record<string, Care> {
    return { ...((faroState.get(STORE) as unknown as Record<string, Care> | undefined) ?? {}) };
  }

  private save(all: Record<string, Care>): void {
    faroState.set(STORE, JSON.parse(JSON.stringify(all)));
  }

  private put(care: Care): void {
    const all = this.all();
    all[normPath(care.cwd)] = care;
    this.save(all);
  }

  private drop(cwd: string): void {
    const all = this.all();
    delete all[normPath(cwd)];
    this.save(all);
  }

  /**
   * Whether this care is still the one saved for its folder. Turning the care off (or on again for
   * another thread) replaces or removes it; an await that finishes afterwards must not write it back.
   * When it is, `care` also takes the settings as saved now: you change them while a look or a turn
   * waits on GitHub, and what it writes (or merges by) afterwards must not be the copy it read before.
   */
  private isCurrent(care: Care): boolean {
    const now = this.all()[normPath(care.cwd)];
    if (!now) return false;
    if (!(care.token ? now.token === care.token : now.startedAt === care.startedAt && now.agentId === care.agentId)) return false;
    care.settings = now.settings;
    // What `set` clears with a switch turned off.
    if (!care.settings.autoMerge) care.held = null;
    if (!care.settings.archiveOnMerge) care.archiveAt = null;
    return true;
  }

  /** Saves only while this care still owns its folder; false when it was stopped or replaced meanwhile. */
  private putIfCurrent(care: Care): boolean {
    if (!this.isCurrent(care)) return false;
    this.put(care);
    return true;
  }

  /** What the panel shows for a folder: null when nobody looks after its PR. */
  view(cwd: string): CareState | null {
    const care = this.all()[normPath(cwd)];
    return care ? { agentId: care.agentId, settings: care.settings, merged: care.merged, archiveAt: care.archiveAt ? iso(care.archiveAt) : null, held: care.held, checkedAt: care.lastTickAt ? iso(care.lastTickAt) : null } : null;
  }

  /**
   * 2.0, Home's decisions: the PRs under care that wait on you, from the last look (no call to GitHub). Ready to merge
   * with Merge when ready off; a merge Merge when ready held back; or red with nobody fixing it, because that event
   * doesn't wake the agent or its wakes ran out (`cap` CI wakes, COMMENT_WAKE_CAP comment wakes).
   */
  waiting(cap: number): Array<{ cwd: string; agentId: string; number: number; state: "ready" | "held" | "red"; failed: string[]; threads: number; held: string | null }> {
    const out: Array<{ cwd: string; agentId: string; number: number; state: "ready" | "held" | "red"; failed: string[]; threads: number; held: string | null }> = [];
    for (const care of Object.values(this.all())) {
      const pr = care.seen;
      if (!pr || care.merged || pr.state !== "OPEN") continue;
      const threads = pr.threadsKnown ? pr.threads.length : 0;
      const ciStuck = pr.checks === "fail" && (care.settings.modes.ci === "ignore" || care.wakes >= cap);
      const commentsStuck = threads > 0 && (care.settings.modes.review === "ignore" || (care.commentWakes ?? 0) >= COMMENT_WAKE_CAP);
      const base = { cwd: care.cwd, agentId: care.agentId, number: pr.number, failed: pr.failed.slice(0, 8), threads };
      if (ciStuck || commentsStuck) out.push({ ...base, state: "red", held: null });
      else if (care.settings.autoMerge && care.held) out.push({ ...base, state: "held", held: care.held });
      else if (!care.settings.autoMerge && pr.threadsKnown && !threads && (pr.checks === "pass" || pr.checks === "none") && !pr.draft && pr.mergeable === "MERGEABLE" && pr.review !== "CHANGES_REQUESTED")
        out.push({ ...base, state: "ready", held: null });
    }
    return out;
  }

  /** Turn the care on for this folder's PR. Merge when ready and Archive on merge start off. */
  async start(paseo: PaseoApi, cwd: string, agentId: string, patch: Parameters<typeof cleanCare>[0] = null): Promise<CareState> {
    const deps = this.make(paseo);
    const care: Care = {
      cwd,
      agentId,
      pr: null,
      settings: cleanCare(patch, { modes: DEFAULT_MODES, timerMin: DEFAULT_TIMER_MIN, autoMerge: false, archiveOnMerge: false }),
      token: careToken(),
      startedAt: iso(deps.now()),
      seen: null,
      timerAt: deps.now(),
      turnAt: null,
      wakes: 0,
      commentWakes: 0,
      merged: false,
      archiveAt: null,
      held: null,
      lastTickAt: null,
    };
    this.put(care);
    await this.tick(paseo, { cwd, force: true });
    return this.view(cwd)!;
  }

  /** Changes what each event does or the two merge switches. Anything but a literal true is a no for those. */
  async set(paseo: PaseoApi, cwd: string, patch: Parameters<typeof cleanCare>[0]): Promise<CareState | null> {
    const care = this.all()[normPath(cwd)];
    if (!care) return null;
    care.settings = cleanCare(patch, care.settings);
    // Turning the merge switch back off drops a held message and a pending archive nobody wanted.
    if (!care.settings.autoMerge) care.held = null;
    if (!care.settings.archiveOnMerge) care.archiveAt = null;
    this.put(care);
    await this.refreshWait(this.make(paseo), care, care.seen, false);
    return this.view(cwd);
  }

  /** Stops looking after it, and puts the thread's "waiting" mark away. */
  async stop(paseo: PaseoApi, cwd: string): Promise<boolean> {
    const care = this.all()[normPath(cwd)];
    if (!care) return false;
    this.drop(cwd);
    await this.make(paseo).setMeta(care.agentId, { [PRWAIT_META]: null }).catch(() => undefined);
    return true;
  }

  /** Undo for Archive on merge: the thread stays, and the switch goes off. */
  cancelArchive(cwd: string): boolean {
    const care = this.all()[normPath(cwd)];
    if (!care || !care.archiveAt) return false;
    care.archiveAt = null;
    care.settings = { ...care.settings, archiveOnMerge: false };
    // Nothing is left to look after once a PR is merged and its thread stays.
    if (care.merged) this.drop(cwd);
    else this.put(care);
    return true;
  }

  /** Every watched PR, or one folder's (Check now). */
  async tick(paseo: PaseoApi, opts: { cwd?: string; force?: boolean } = {}): Promise<void> {
    if (this.ticking && !opts.force) return;
    // A forced tick queues behind one in flight: both read and save the same care records.
    const job = this.queue.then(() => this.runTick(paseo, opts));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async runTick(paseo: PaseoApi, opts: { cwd?: string; force?: boolean }): Promise<void> {
    if (this.ticking && !opts.force) return;
    this.ticking = true;
    try {
      const deps = this.make(paseo);
      for (const care of Object.values(this.all())) {
        if (opts.cwd && normPath(opts.cwd) !== normPath(care.cwd)) continue;
        await this.look(deps, care, !!opts.force).catch((error) => console.error("Faro: PR care:", error));
      }
    } finally {
      this.ticking = false;
    }
  }

  /**
   * A thread's turn ended: if its PR is looked after, say what it waits on, in the chat and on the
   * agent. It runs through the same queue as a look: a tick in flight may end (merge, close) or
   * replace this care, and the turn must not write an ended one back.
   */
  async afterTurn(paseo: PaseoApi, agent: { id: string; cwd?: string | null }): Promise<void> {
    if (!agent.cwd) return;
    const job = this.queue.then(() => this.runAfterTurn(paseo, agent));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async runAfterTurn(paseo: PaseoApi, agent: { id: string; cwd?: string | null }): Promise<void> {
    if (!agent.cwd) return;
    const care = this.all()[normPath(agent.cwd)];
    if (!care || care.agentId !== agent.id || care.merged) return;
    const deps = this.make(paseo);
    const status = await deps.status(care.cwd).catch(() => null);
    if (!this.isCurrent(care)) return;
    const snap = status ? snapOf(status) : null;
    if (!snap || snap.state !== "OPEN") return;
    care.turnAt = iso(deps.now());
    care.seen ??= snap;
    care.pr = snap.number;
    this.put(care);
    await this.refreshWait(deps, care, snap, false);
    if (!this.isCurrent(care)) return;
    await deps.append(care.agentId, `prwait-${care.agentId}-${care.turnAt}`, WAIT_KIND, { pr: snap.number, turnAt: care.turnAt }).catch((error) => console.error("Faro: PR wait card:", error));
  }

  // ── One look ──────────────────────────────────────────────────────────────────────────────────

  private async look(deps: CareDeps, care: Care, force: boolean): Promise<void> {
    if (!this.isCurrent(care)) return;
    const now = deps.now();
    // Merged and waiting out the archive grace period: nothing to read from GitHub, and the
    // minute's "read at most this often" gap must not delay the archive by another minute.
    if (care.merged) {
      await this.archiveIfDue(deps, care, now);
      return;
    }
    if (!force && care.lastTickAt !== null && now - care.lastTickAt < MIN_GAP_MS) return;
    const agent = await deps.fix.agent(care.agentId);
    if (!this.isCurrent(care)) return;
    // `archived`: the thread that looked after it is out of the sidebar, so nothing will act on a wake.
    if (!agent || agent.archived) {
      this.drop(care.cwd);
      if (agent) await deps.setMeta(care.agentId, { [PRWAIT_META]: null }).catch(() => undefined);
      await deps.push("Stopped looking after the PR", "The thread that looked after it is gone.", `care:${care.cwd}:gone`, null).catch(() => undefined);
      return;
    }
    const status = await deps.status(care.cwd).catch(() => null);
    if (!this.isCurrent(care)) return;
    care.lastTickAt = now;
    const snap = status ? snapOf(status) : null;
    if (!status || !snap) {
      // GitHub's plain answer (not a failed read): the branch has no PR left to look after.
      if (status && !status.pr && status.available && !status.reason) {
        this.drop(care.cwd);
        await deps.setMeta(care.agentId, { [PRWAIT_META]: null }).catch(() => undefined);
        await deps.push("Stopped looking after the PR", "There's no pull request for this branch anymore.", `care:${care.cwd}:nopr`, null).catch(() => undefined);
        return;
      }
      this.putIfCurrent(care);
      return;
    }
    const events = detect(care.seen, snap, { now, timerMin: care.settings.timerMin, timerAt: care.timerAt });
    let fixQueued = false;
    let failed = false;
    for (const event of events) {
      let queued: boolean;
      try {
        queued = await this.handle(deps, care, status, snap, event, agent.status === "running" || agent.status === "initializing");
      } catch (error) {
        // Don't mark this snapshot as seen: a send that failed (the daemon busy, the agent gone
        // for a moment) is tried again at the next look instead of losing the fix for this head.
        console.error("Faro: PR event:", error);
        failed = true;
        break;
      }
      if (event.kind === "timer") care.timerAt = now;
      fixQueued = fixQueued || queued;
    }
    if (failed) {
      this.putIfCurrent(care);
      return;
    }
    care.seen = snap;
    care.pr = snap.number;
    // The pending fix still in the agent's queue counts as handled.
    const pending = readPendingFix(agent.metadata);
    if (pending && (await deps.fix.queue.read(care.agentId).catch(() => [] as string[])).includes(pending.combined)) fixQueued = true;
    // A merge already saved the care (waiting out the archive grace period) or dropped it.
    if (events.some((e) => e.kind === "merged")) return;
    if (events.some((e) => e.kind === "closed")) {
      if (!this.isCurrent(care)) return;
      this.drop(care.cwd);
      await deps.setMeta(care.agentId, { [PRWAIT_META]: null }).catch(() => undefined);
      return;
    }
    if (!this.putIfCurrent(care)) return;
    await this.refreshWait(deps, care, snap, fixQueued);
    await this.maybeMerge(deps, care, snap, agent.status);
  }

  /** Returns whether a fix was queued behind a running turn. */
  private async handle(deps: CareDeps, care: Care, status: PrStatus, snap: PrSnap, event: CareEvent, agentBusy: boolean): Promise<boolean> {
    const at = iso(deps.now());
    const card = (code: string, tone: "ok" | "bad" | "note" | "warn", vars: Record<string, string | number>, how: "woke" | "queued" | "context" | "asked" | "you" | null) =>
      deps.append(care.agentId, `pr-${snap.number}-${deps.now()}-${code}`, PR_EVENT_KIND, { at, tone, code, vars, how }).catch((error) => console.error("Faro: PR card:", error));
    const n = snap.number;
    if (event.kind === "merged") {
      await this.merged(deps, care, snap, null);
      return false;
    }
    if (event.kind === "closed") {
      await card("closed", "note", { n }, null);
      return false;
    }
    const mode = modeFor(event, care.settings.modes);
    if (isQuiet(event)) {
      if (event.kind === "ci") {
        care.wakes = 0;
        care.timerWakes = 0;
      }
      if (mode !== "ignore") await card(event.kind === "ci" ? "ci-passed" : "approved", "ok", { n }, null);
      return false;
    }
    if (mode === "ignore" || mode === null) return false;
    const names = event.kind === "ci" ? event.failed : [];
    const what = event.kind === "ci" ? names.slice(0, 3).join(", ") || "a check" : event.kind === "review" ? (event.fresh.length ? `${event.fresh.length}` : "changes requested") : snap.checks === "pending" ? "checks still running" : snap.checks === "fail" ? "a check failed" : snap.review === "APPROVED" ? "ready to merge" : "no review yet";
    const code = event.kind === "ci" ? "ci-failed" : event.kind === "review" ? (event.fresh.length ? "review-comments" : "changes-requested") : "timer";
    const vars: Record<string, string | number> = event.kind === "review" && event.fresh.length ? { n, k: event.fresh.length } : { n, what };
    const tone = event.kind === "timer" ? "note" : "bad";
    // A bot's comments (an AI reviewer, a CI app) don't wake the thread: they are kept for its next turn, and "Fix" in the panel still sends them.
    // A person asking for changes (a new decision) is not a bot's comment, whoever else commented with it.
    const bots = new Set(status.threads.filter((t) => isBotAuthor(t.author)).map(threadKey));
    const botsOnly = event.kind === "review" && event.fresh.length > 0 && event.fresh.every((k) => bots.has(k)) && !(snap.review === "CHANGES_REQUESTED" && care.seen?.review !== "CHANGES_REQUESTED");
    if (mode === "context" || botsOnly) {
      if (!this.isCurrent(care)) return false;
      await this.keepContext(deps, care, eventText(code, vars).slice(0, 300), code, vars);
      await card(code, tone, vars, "context");
      return false;
    }
    // React. A timer only wakes the thread when something is open (a bot's comment alone isn't) and nothing is running.
    if (event.kind === "timer" && ((snap.checks !== "fail" && status.threads.every((t) => bots.has(threadKey(t)))) || agentBusy)) {
      await card(code, "note", vars, null);
      return false;
    }
    // The timer's wakes and CI's are counted apart, each against the same cap.
    const tried = event.kind === "timer" ? (care.timerWakes ?? 0) : care.wakes;
    if (event.kind !== "review" && tried >= Math.max(1, deps.wakeCap())) {
      await card("capped", "warn", { n, k: tried }, "you");
      await deps.push(`PR #${n} is still red`, `${tried} fixes tried and it still needs you.`, `care:${care.cwd}:capped:${snap.head}`, care.agentId).catch(() => undefined);
      return false;
    }
    const commentWakes = care.commentWakes ?? 0;
    if (event.kind === "review" && commentWakes >= COMMENT_WAKE_CAP) {
      await card("comments-capped", "warn", { n, k: COMMENT_WAKE_CAP }, "you");
      // One push, the first time; comments after that only leave the card.
      if (commentWakes === COMMENT_WAKE_CAP) {
        care.commentWakes = commentWakes + 1;
        await deps.push(`PR #${n} keeps getting comments`, `${COMMENT_WAKE_CAP} wakes for review comments and it still needs you.`, `care:${care.cwd}:comments-capped`, care.agentId).catch(() => undefined);
      }
      return false;
    }
    const parts = await this.partsFor(deps, care, status, snap, event);
    // The care may have been turned off while the log or the comments were being read.
    if (!this.isCurrent(care)) return false;
    if (!parts.length) {
      await card(code, tone, vars, "you");
      return false;
    }
    const sent = await sendFix(care.agentId, parts, deps.fix);
    if (event.kind === "review") care.commentWakes = (care.commentWakes ?? 0) + 1;
    else if (event.kind === "timer") care.timerWakes = (care.timerWakes ?? 0) + 1;
    else care.wakes++;
    await card(code, tone, vars, sent.queued ? "queued" : "woke");
    return sent.queued;
  }

  /** The fix messages for an event, from what GitHub says now: failing checks with their log, open comments. */
  private async partsFor(deps: CareDeps, care: Care, status: PrStatus, snap: PrSnap, event: CareEvent): Promise<FixPart[]> {
    const pr = status.pr;
    if (!pr) return [];
    const parts: FixPart[] = [];
    const wantChecks = event.kind === "ci" || event.kind === "timer";
    const wantThreads = event.kind === "review" || event.kind === "timer";
    if (wantChecks && snap.checks === "fail") {
      const jobs = await deps.excerpts(care.cwd, pr.head).catch(() => ({}) as Record<string, string>);
      for (const c of status.failedChecks ?? []) parts.push({ key: `check:${c.name}`, text: fixCheckPrompt(pr, { name: c.name, workflow: c.workflow }, jobs[c.name] ?? null) });
    }
    if (wantThreads) {
      const fresh = event.kind === "review" && event.fresh.length ? new Set(event.fresh) : null;
      for (const t of status.threads) {
        if (fresh && !fresh.has(threadKey(t))) continue;
        parts.push({ key: `thread:${threadKey(t)}`, text: fixThreadPrompt(pr, t) });
      }
      if (event.kind === "review" && !parts.length && event.decision === "CHANGES_REQUESTED") {
        parts.push({ key: "review:changes", text: `A reviewer asked for changes on PR #${pr.number}: ${pr.url}\nRead the review, address what it asks, run the project check, then commit and push to this branch.` });
      }
    }
    return parts.slice(0, 8);
  }

  /** "As context": the event is kept on the agent for its next turn, and a card in the chat says so. */
  private async keepContext(deps: CareDeps, care: Care, text: string, code: string, vars: Record<string, string | number>): Promise<void> {
    if (!this.isCurrent(care)) return;
    const agent = await deps.fix.agent(care.agentId);
    if (!this.isCurrent(care)) return;
    const raw = agent?.metadata?.[PRCONTEXT_META] as { items?: Array<{ at: string; text: string; code: string; vars: Record<string, string | number> }> } | undefined;
    const items = [...(Array.isArray(raw?.items) ? raw.items : []), { at: iso(deps.now()), text, code, vars }].slice(-5);
    await deps.setMeta(care.agentId, { [PRCONTEXT_META]: { items } }).catch(() => undefined);
  }

  private async merged(deps: CareDeps, care: Care, snap: PrSnap, anyway: string | null): Promise<void> {
    if (!this.isCurrent(care)) return;
    const at = iso(deps.now());
    const n = snap.number;
    await deps.append(care.agentId, `pr-${n}-merged`, PR_EVENT_KIND, { at, tone: "ok", code: anyway ? "merged-anyway" : "merged", vars: anyway ? { n, why: anyway } : { n }, how: null }).catch(() => undefined);
    await deps.setMeta(care.agentId, { [PRWAIT_META]: null }).catch(() => undefined);
    if (!this.isCurrent(care)) return;
    care.merged = true;
    care.held = null;
    if (care.settings.archiveOnMerge) {
      care.archiveAt = deps.now() + ARCHIVE_GRACE_MS;
      await deps.append(care.agentId, `pr-${n}-archive`, PR_EVENT_KIND, { at, tone: "note", code: "archive-soon", vars: { n, s: Math.round(ARCHIVE_GRACE_MS / 1000) }, how: null }).catch(() => undefined);
      this.putIfCurrent(care);
    } else this.drop(care.cwd);
  }

  private async archiveIfDue(deps: CareDeps, care: Care, now: number): Promise<void> {
    if (!this.isCurrent(care)) return;
    if (!care.archiveAt) {
      this.drop(care.cwd);
      return;
    }
    if (now < care.archiveAt) return;
    // Drop the record first: a failed archive isn't retried every minute for ever.
    this.drop(care.cwd);
    await deps.archive(care.agentId).catch((error) => console.error("Faro: archive on merge:", error));
  }

  /** Merge when ready, only with that switch on for this PR and only when every condition holds. */
  private async maybeMerge(deps: CareDeps, care: Care, snap: PrSnap, agentStatus: string | undefined): Promise<void> {
    if (!this.isCurrent(care) || !care.settings.autoMerge || care.merged) return;
    if (!readyToMerge(snap)) {
      if (care.held) {
        care.held = null;
        this.putIfCurrent(care);
      }
      return;
    }
    // A thread still working may push again: wait for it.
    if (agentStatus === "running" || agentStatus === "initializing") return;
    let result: MergeResult;
    try {
      result = await deps.merge(care.cwd);
    } catch (error) {
      if (!this.isCurrent(care)) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== care.held) {
        care.held = message;
        this.putIfCurrent(care);
        // A hold you can act on is worth one push; a transient refusal isn't.
        if (isHold(message)) await deps.push(`#${snap.number} is held`, message, `care:${care.cwd}:held:${snap.head}`, care.agentId).catch(() => undefined);
      }
      return;
    }
    if (!result.merged) return;
    deps.decided?.(care.agentId, `merge #${snap.number}`);
    await this.merged(deps, care, snap, null);
    await deps.push(`Merged #${snap.number}`, "Checks passed and the review was approved, so Faro squashed it.", `care:${care.cwd}:merged:${snap.number}`, care.agentId).catch(() => undefined);
  }

  /** The thread's mark: what it waits on, and what wakes it. */
  private async refreshWait(deps: CareDeps, care: Care, snap: PrSnap | null, fixQueued: boolean): Promise<void> {
    if (!this.isCurrent(care)) return;
    if (!snap || snap.state !== "OPEN" || care.merged) {
      await deps.setMeta(care.agentId, { [PRWAIT_META]: null }).catch(() => undefined);
      return;
    }
    const due = care.settings.modes.timer !== "ignore" && care.timerAt !== null ? care.timerAt + care.settings.timerMin * 60_000 : null;
    const wait: PrWait = {
      v: 1,
      pr: snap.number,
      what: waitOn(snap, { fixQueued }),
      wakes: wakesOf(care.settings.modes, due !== null ? deps.clock(due) : null),
      at: iso(deps.now()),
      turnAt: care.turnAt,
      timerAt: due !== null ? iso(due) : null,
    };
    await deps.setMeta(care.agentId, { [PRWAIT_META]: wait as unknown as Record<string, unknown> }).catch(() => undefined);
  }
}
