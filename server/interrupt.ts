/**
 * Interrupt less, and better (the daemon's side): which open requests are safe to answer for you,
 * what a card needs to answer the rest in place, when a notice goes to your phone, and snoozes.
 *
 * Paseo shows its own prompt for every permission and a plugin can't hold it back, so "answering
 * for you" means responding the moment the request opens: the prompt closes before you see it.
 */
import { existsSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import type { PaseoApi } from "./paseo";
import { faroState } from "./state";
import { prStatus } from "./pr";
import {
  broadPattern,
  classifyCommand,
  commandParts,
  deliver,
  levelFor,
  ownFilesOnly,
  ruleCovers,
  ruleMatches,
  rulePattern,
  spansLines,
  wakeLabel,
  type AlertType,
  type AllowRule,
  type Label,
  type Level,
  type LevelDefaults,
  type LevelRule,
  type PhoneMode,
  type Wake,
} from "../shared/interrupt";
import { redactSecrets } from "../shared/redact";
import { AUTO_META, SNOOZE_META, readAuto, readFailed, readSnooze, readWaiting, type WaitingDetail } from "../shared/waiting";
import type { Request, WaitContext } from "./waiting";
import type { Decision } from "../shared/mission";
import type { Verdict } from "../shared/taint";

/** The settings this module reads (a slice of FaroValues). */
export type InterruptValues = {
  quiet: boolean;
  holdWhileBusy: boolean;
  phoneMode: PhoneMode;
  pretendAway: boolean;
  allowOwnFiles: boolean;
  levelDefaults: Record<string, "passive" | "active" | "urgent">;
  levelRules: ReadonlyArray<LevelRule>;
  allowRules: ReadonlyArray<AllowRule>;
  /** Calm pushes off: you asked for pushes even while Paseo has focus. */
  calmPush?: boolean;
  /** Notify when needed: off, nothing that waits on you pushes. */
  notifyNeedsYou?: boolean;
};

export type Project = { id: string; name: string };
export type Presence = { focused: boolean; busy: boolean };
export type AgentLike = { id: string; cwd?: string | null; workspaceId?: string | null; title?: string | null; metadata?: Readonly<Record<string, unknown>> | null };

type Detail = { type?: string; command?: string; cwd?: string; filePath?: string };
type Action = { id?: unknown; label?: unknown; behavior?: unknown };
type Pending = Request & { input?: unknown };

const COMMAND_MAX = 600;
const RULE_MAX = 400;
const PAST_KEY = "interruptPast";
const PAST_MS = 7 * 86_400_000;
const PAST_MAX = 200;
const PROJECT_TTL_MS = 10 * 60_000;
/** setTimeout keeps 32-bit delays; a longer snooze re-arms when this one fires. */
const MAX_TIMER_MS = 2_000_000_000;
/** A provider's own "always" or "this session" answer grants more than you asked for here. */
const WIDER = /always|session|don.?t ask|remember|siempre|sesi[oó]n/i;
const FILE_OPS = /^(?:rm|rmdir|unlink|mv|cp|touch|truncate)$/;
const MAKES = /^(?:mkdir|touch)$/;
/** Tokens a plain path never has: globs, variables, quotes, home, redirects. */
const NOT_A_PATH = /[*?$`~{}<>|;&"'\\]/;

/** What "Archive instead" tells the agent. */
export const INSTEAD =
  "Don't delete it. Move what you were going to delete into an archive folder inside the project (for example .archive/), then tell me where it went.";

const detailOf = (request: Pending): Detail => (request.detail && typeof request.detail === "object" ? (request.detail as Detail) : {});
// Absolute paths are resolved too: "/repo/tmp/x/../../src/a.ts" must not pass for a file under
// "/repo/tmp/x" when Faro checks whether a request only touches files the thread made.
const abs = (path: string, cwd: string | null | undefined) => (isAbsolute(path) ? resolve(path) : !cwd ? path : resolve(cwd, path));

/** The shell line a request runs, if it runs one. */
export function shellOf(request: Pending): { command: string; cwd: string | null } | null {
  const d = detailOf(request);
  if (d.type === "shell" && typeof d.command === "string" && d.command.trim()) return { command: d.command.trim(), cwd: d.cwd ?? null };
  // Some providers carry the command in the input only.
  const input = request.input && typeof request.input === "object" ? (request.input as { command?: unknown }) : null;
  if (typeof input?.command === "string" && input.command.trim() && /bash|shell|exec|command|terminal/i.test(request.name ?? "")) return { command: input.command.trim(), cwd: null };
  return null;
}

/** The file an edit or write touches. */
export function fileOf(request: Pending, cwd: string | null | undefined): string | null {
  const d = detailOf(request);
  if ((d.type === "edit" || d.type === "write") && typeof d.filePath === "string" && d.filePath) return abs(d.filePath, cwd);
  return null;
}

export function alertTypeOf(request: Pending, cwd: string | null | undefined): AlertType {
  if (request.kind === "plan") return "plan";
  if (request.kind === "question") return "question";
  const shell = shellOf(request);
  if (shell && classifyCommand(shell.command, shell.cwd ?? cwd).risk === "destructive") return "destructive";
  return "permission";
}

/** The allow action that answers this request once; never the provider's wider "always". */
export function onceAction(actions: unknown): string | undefined {
  const list = Array.isArray(actions) ? (actions as Action[]) : [];
  const hit = list.find((a) => a?.behavior === "allow" && typeof a.id === "string" && !WIDER.test(`${a.id} ${String(a.label ?? "")}`));
  return hit ? (hit.id as string) : undefined;
}

export function denyAction(actions: unknown): string | undefined {
  const list = Array.isArray(actions) ? (actions as Action[]) : [];
  const hit = list.find((a) => a?.behavior === "deny" && typeof a.id === "string");
  return hit ? (hit.id as string) : undefined;
}

/** Paths a plain file command (rm, mv, cp, touch) touches, or null when it does anything else. */
export function fileOpPaths(command: string, cwd: string | null | undefined): string[] | null {
  const out: string[] = [];
  for (const part of commandParts(command)) {
    const words = part.split(/\s+/);
    if (!FILE_OPS.test(words[0] ?? "")) return null;
    for (const w of words.slice(1)) {
      if (w.startsWith("-")) continue;
      if (NOT_A_PATH.test(w) || w.split(/[\\/]/).includes("..")) return null;
      out.push(abs(w, cwd));
    }
  }
  return out.length ? out : null;
}

/** New paths a mkdir or touch would create. */
export function madeBy(command: string, cwd: string | null | undefined, exists: (p: string) => boolean = existsSync): string[] {
  const out: string[] = [];
  for (const part of commandParts(command)) {
    const words = part.split(/\s+/);
    if (!MAKES.test(words[0] ?? "")) continue;
    for (const w of words.slice(1)) {
      if (w.startsWith("-") || NOT_A_PATH.test(w) || w.split(/[\\/]/).includes("..")) continue;
      const p = abs(w, cwd);
      if (!exists(p)) out.push(p);
    }
  }
  return out;
}

/** A snooze that ran out, with what the notice about it needs: the kind of item, and where it lives. */
export type Woke = { paseo: PaseoApi; agentId: string; title: string | null; label: Label; type: AlertType; workspaceId: string | null };

/** The in-memory side of a snooze, with the fields a later notice needs after the agent's refresh. */
type Snoozed = { wake: Wake; at: string; title: string | null; cwd: string | null };

const shorten = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

export class Interrupts {
  private projects = new Map<string, { project: Project | null; at: number }>();
  /** Files each agent created in this daemon's life, with when. */
  private created = new Map<string, Map<string, number>>();
  /** Requests that would create files, by request id, until you answer them. */
  private creating = new Map<string, { agentId: string; paths: string[] }>();
  private snoozed = new Map<string, Snoozed>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** One snooze change at a time per agent, so a wake can't clear a snooze set a moment later. */
  private snoozeChains = new Map<string, Promise<unknown>>();
  /** Bumped when an agent is archived: a snooze request still in flight must not revive it. */
  private snoozeGen = new Map<string, number>();
  private lastPrTick = 0;
  private recovered = false;
  private recovering = false;
  private readonly now: () => number;
  private readonly onWake: (wake: Woke) => Promise<void>;
  /** Faro allowed a request for you (an Always rule, or the thread's own files): Mission's "Resolved without you". */
  onAuto: ((decision: Decision) => void) | null = null;
  /**
   * Rule of Two (server/taint.ts): does this request complete untrusted content, a secret and a way
   * to send data out? `fresh` reads the turn so far first. Unset, no request is held back.
   */
  leak: ((paseo: PaseoApi, agentId: string, request: Pending, cwd: string | null, fresh: boolean) => Promise<Verdict | null>) | null = null;

  constructor(onWake: (wake: Woke) => Promise<void>, now: () => number = Date.now) {
    this.onWake = onWake;
    this.now = now;
  }

  /** One operation at a time per agent, so a wake and a new snooze can't pass each other. */
  private serial<T>(agentId: string, job: () => Promise<T>): Promise<T> {
    const run = (this.snoozeChains.get(agentId) ?? Promise.resolve()).then(job, job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.snoozeChains.set(agentId, tail);
    void tail.then(() => {
      if (this.snoozeChains.get(agentId) === tail) this.snoozeChains.delete(agentId);
    });
    return run;
  }

  // ── Projects ──

  /** The agent's project, which rules are kept per. Cached a few minutes. */
  async project(paseo: PaseoApi, agent: WaitContext): Promise<Project | null> {
    const id = agent.workspaceId;
    if (!id) return null;
    const hit = this.projects.get(id);
    if (hit && this.now() - hit.at < PROJECT_TTL_MS) return hit.project;
    let project: Project | null = null;
    try {
      const ws = (await paseo.workspaces.ref(id).refresh()) as { projectId?: string; projectDisplayName?: string; projectRootPath?: string } | null;
      if (ws?.projectId) project = { id: ws.projectId, name: ws.projectDisplayName || basename(ws.projectRootPath ?? "") || ws.projectId };
    } catch {
      project = hit?.project ?? null;
    }
    this.projects.set(id, { project, at: this.now() });
    return project;
  }

  // ── Levels and delivery ──

  levelOf(type: AlertType, project: Project | null, values: InterruptValues | null): Level {
    return levelFor(type, project?.id, values?.levelRules ?? [], (values?.levelDefaults ?? {}) as LevelDefaults).level;
  }

  /** Does a notice at this level go to your phone now? */
  pushes(level: Level, values: InterruptValues | null, presence: Presence): boolean {
    if (!values) return level !== "passive" && !presence.focused;
    // Calm pushes off means "push even while I'm here", as it did before levels.
    const away = values.pretendAway || values.calmPush === false || !presence.focused;
    return deliver(level, { quiet: values.quiet, busy: values.holdWhileBusy && presence.busy, away }, values.phoneMode).phone;
  }

  /**
   * Does something that waits on you (a permission, a question, a failure, a quota limit) go to
   * your phone now? Notify when needed, then its level in the agent's project, then Quiet, Send
   * to phone and where you are.
   */
  async needsYou(paseo: PaseoApi, type: AlertType, agent: WaitContext, values: InterruptValues | null, presence: Presence): Promise<boolean> {
    if (!values?.notifyNeedsYou) return false;
    return this.pushes(this.levelOf(type, await this.project(paseo, agent), values), values, presence);
  }

  // ── Requests ──

  /** Called as a request opens: what it would create, and the command for "matches N this week". */
  async note(paseo: PaseoApi, agent: AgentLike, request: Pending): Promise<void> {
    const cwd = agent.cwd ?? null;
    const paths: string[] = [];
    const file = fileOf(request, cwd);
    if (file && !existsSync(file)) paths.push(file);
    const shell = shellOf(request);
    if (shell) paths.push(...madeBy(shell.command, shell.cwd ?? cwd));
    if (paths.length) this.creating.set(request.id, { agentId: agent.id, paths });
    if (shell) {
      const project = await this.project(paseo, agent);
      if (project) this.remember(project.id, shell.command);
    }
  }

  /** You (or Faro) answered: an allowed request created its files, and the thread owns them. */
  settled(agentId: string, requestId: string, allowed: boolean): void {
    const pending = this.creating.get(requestId);
    this.creating.delete(requestId);
    if (!pending || !allowed || pending.agentId !== agentId) return;
    let mine = this.created.get(agentId);
    if (!mine) this.created.set(agentId, (mine = new Map()));
    for (const p of pending.paths) mine.set(p, this.now());
  }

  private createdBy(agentId: string): Set<string> {
    return new Set(this.created.get(agentId)?.keys() ?? []);
  }

  private remember(project: string, command: string): void {
    const all = { ...((faroState.get(PAST_KEY) as unknown as Record<string, Array<[string, number]>> | undefined) ?? {}) };
    const now = this.now();
    const list = (all[project] ?? []).filter(([, at]) => now - at < PAST_MS);
    const pattern = rulePattern(command);
    // Only what a rule could cover counts toward "matches N this week".
    if (pattern.length <= RULE_MAX && !spansLines(command)) list.push([pattern, now]);
    all[project] = list.slice(-PAST_MAX);
    faroState.set(PAST_KEY, all as never);
  }

  private past(project: string): string[] {
    const all = (faroState.get(PAST_KEY) as unknown as Record<string, Array<[string, number]>> | undefined) ?? {};
    const now = this.now();
    return (all[project] ?? []).filter(([, at]) => now - at < PAST_MS).map(([c]) => c);
  }

  /** What a card needs to answer the request in place. Waits calls it for the request it shows. */
  async enrich(paseo: PaseoApi, agentId: string, request: Pending, context: WaitContext): Promise<WaitingDetail | null> {
    const cwd = context.cwd ?? null;
    // The third leg of the Rule of Two is as loud as a command that can't be undone, and no rule covers it.
    const leak = this.leak ? await this.leak(paseo, agentId, request, cwd, false).catch(() => null) : null;
    const out: WaitingDetail = { id: request.id, type: leak ? "destructive" : alertTypeOf(request, cwd) };
    if (leak) out.taint = leak;
    if (request.name) out.tool = request.name.slice(0, 80);
    const shell = shellOf(request);
    if (shell) {
      const risk = classifyCommand(shell.command, shell.cwd ?? cwd);
      out.command = shorten(redactSecrets(shell.command), COMMAND_MAX);
      out.risk = risk.risk;
      if (risk.notes.length) out.notes = risk.notes.slice(0, 6);
      const exact = rulePattern(shell.command);
      if (risk.risk !== "destructive" && !leak && exact.length <= RULE_MAX && !spansLines(shell.command)) {
        const project = await this.project(paseo, context);
        const past = project ? this.past(project.id) : [];
        out.exact = exact;
        out.exactN = ruleMatches(exact, past);
        const broad = broadPattern(shell.command);
        if (broad) {
          out.broad = broad;
          out.broadN = ruleMatches(broad, past);
        }
      }
    }
    const file = fileOf(request, cwd);
    if (file) out.file = shorten(file, 400);
    return out;
  }

  /**
   * Answers a request for you when a rule of yours covers it, or it only touches files this
   * thread created. Returns false when it should ask you (or the answer didn't go through).
   */
  async autoAllow(paseo: PaseoApi, agent: AgentLike, request: Pending, values: InterruptValues | null): Promise<boolean> {
    if (!values || (request.kind && request.kind !== "tool" && request.kind !== "other")) return false;
    const cwd = agent.cwd ?? null;
    let why: "rule" | "own" | null = null;
    let rule: string | undefined;
    let what = "";
    const shell = shellOf(request);
    if (shell) {
      what = shorten(redactSecrets(shell.command), 200);
      const project = values.allowRules.length ? await this.project(paseo, agent) : null;
      const hit = project ? values.allowRules.find((r) => r.project === project.id && ruleCovers(r.pattern, shell.command)) : undefined;
      if (hit) {
        why = "rule";
        rule = hit.pattern;
      } else if (values.allowOwnFiles && classifyCommand(shell.command, shell.cwd ?? cwd).risk !== "destructive") {
        // A recursive delete asks even inside the thread's own folder: something else may live there now.
        const paths = fileOpPaths(shell.command, shell.cwd ?? cwd);
        if (paths && ownFilesOnly(paths, this.createdBy(agent.id))) why = "own";
      }
    } else if (values.allowOwnFiles) {
      const file = fileOf(request, cwd);
      if (file && ownFilesOnly([file], this.createdBy(agent.id))) {
        why = "own";
        what = shorten(cwd && file.startsWith(cwd) ? file.slice(cwd.length).replace(/^[\\/]+/, "") : file, 200);
      }
    }
    if (!why) return false;
    const selected = onceAction(request.actions);
    // The hook runs as the request opens; the daemon may register it a beat later.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await paseo.agents.ref(agent.id).respondToPermission({ requestId: request.id, response: { behavior: "allow", ...(selected ? { selectedActionId: selected } : {}) } });
        const prev = readAuto(agent.metadata);
        void paseo.agents
          .ref(agent.id)
          .setMetadata({ [AUTO_META]: { what, why, ...(rule ? { rule } : {}), at: new Date(this.now()).toISOString(), n: (prev?.n ?? 0) + 1 } })
          .catch(() => undefined);
        this.settled(agent.id, request.id, true);
        this.noteAuto(paseo, agent, what, why, rule);
        return true;
      } catch (error) {
        if (attempt === 2) console.error(`Faro: allow ${agent.id.slice(0, 8)}:`, error);
        else await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
    return false;
  }

  /** Tells Mission what was answered for you. Never lets a failure here touch the answer itself. */
  private noteAuto(paseo: PaseoApi, agent: AgentLike, what: string, why: "rule" | "own", pattern: string | undefined): void {
    const tell = this.onAuto;
    if (!tell || !what) return;
    void this.project(paseo, agent as WaitContext)
      .catch(() => null)
      .then((project) => tell({ agentId: agent.id, title: agent.title ?? null, cwd: agent.cwd ?? null, proj: project?.id ?? null, what, how: why, pattern: pattern ?? null }))
      .catch(() => undefined);
  }

  /** Answers an open permission from a card: once, with a rule, denied, or "archive instead". */
  async answer(
    paseo: PaseoApi,
    input: { agentId: string; requestId: string; action: "allow" | "deny" | "instead"; held?: boolean; always?: string; message?: string },
  ): Promise<{ ok: boolean; message: string; rule: { project: string; name: string; pattern: string } | null }> {
    const handle = paseo.agents.ref(input.agentId);
    await handle.refresh();
    const request = ((handle.pendingPermissions ?? []) as Pending[]).find((r) => r.id === input.requestId);
    if (!request) throw new Error("It was already answered.");
    if (request.kind === "plan" || request.kind === "question") throw new Error("Open the chat to answer this one.");
    const cwd = handle.cwd ?? null;
    const shell = shellOf(request);
    const risk = shell ? classifyCommand(shell.command, shell.cwd ?? cwd).risk : "write";
    if (input.action === "allow") {
      if (risk === "destructive" && !input.held) throw new Error("Press and hold to run a command that can't be undone.");
      // The third leg of the Rule of Two: asked fresh, so the turn so far counts, and never a rule.
      const leak = this.leak ? await this.leak(paseo, input.agentId, request, cwd, true).catch(() => null) : null;
      if (leak && !input.held) throw new Error("Press and hold to allow a request that completes all three risks.");
      let rule: { project: string; name: string; pattern: string } | null = null;
      if (input.always) {
        if (!shell || risk === "destructive" || leak || spansLines(shell.command)) throw new Error("This one can't become a rule.");
        const offered = [rulePattern(shell.command), broadPattern(shell.command)].filter((p): p is string => !!p && p.length <= RULE_MAX);
        if (!offered.includes(input.always)) throw new Error("The rule changed since it was shown. Look at it again.");
        const project = await this.project(paseo, { workspaceId: handle.workspaceId, cwd });
        if (!project) throw new Error("This agent has no project to keep a rule in.");
        rule = { project: project.id, name: project.name, pattern: input.always };
      }
      const selected = onceAction(request.actions);
      await handle.respondToPermission({ requestId: request.id, response: { behavior: "allow", ...(selected ? { selectedActionId: selected } : {}) } });
      return { ok: true, message: rule ? "Allowed. The rule is in Settings." : "Allowed once.", rule };
    }
    const message = input.action === "instead" ? INSTEAD : input.message?.trim() || undefined;
    const selected = denyAction(request.actions);
    await handle.respondToPermission({ requestId: request.id, response: { behavior: "deny", ...(selected ? { selectedActionId: selected } : {}), ...(message ? { message } : {}) } });
    return { ok: true, message: input.action === "instead" ? "Asked it to archive instead." : "Denied.", rule: null };
  }

  // ── Snoozes ──

  isSnoozed(agentId: string): boolean {
    return this.snoozed.has(agentId);
  }

  async snooze(paseo: PaseoApi, agentId: string, wake: Wake | null): Promise<void> {
    if (!wake) {
      await this.wake(paseo, agentId, false, true);
      return;
    }
    return this.serial(agentId, async () => {
      const gen = this.snoozeGen.get(agentId) ?? 0;
      const handle = paseo.agents.ref(agentId);
      await handle.refresh().catch(() => null);
      const snap = handle.current() as { archivedAt?: string | null } | null;
      if ((this.snoozeGen.get(agentId) ?? 0) !== gen || snap?.archivedAt) return;
      const at = new Date(this.now()).toISOString();
      await handle.setMetadata({ [SNOOZE_META]: { wake, at, v: 1 } });
      // Archived while that write was in flight: don't resurrect a card that is gone.
      if ((this.snoozeGen.get(agentId) ?? 0) !== gen) {
        this.snoozed.delete(agentId);
        await handle.setMetadata({ [SNOOZE_META]: null }).catch(() => undefined);
        return;
      }
      this.snoozed.set(agentId, { wake, at, title: handle.current()?.title ?? null, cwd: handle.cwd ?? null });
      this.arm(paseo, agentId);
    });
  }

  private arm(paseo: PaseoApi, agentId: string): void {
    const s = this.snoozed.get(agentId);
    const old = this.timers.get(agentId);
    if (old) clearTimeout(old);
    this.timers.delete(agentId);
    if (!s || s.wake.kind !== "time") return;
    const at = Date.parse(s.wake.at);
    const ms = at - this.now();
    // A malformed time can't be waited on; wake now rather than schedule NaN.
    if (!Number.isFinite(ms) || ms <= 0) {
      void this.wake(paseo, agentId, true, false, s);
      return;
    }
    const timer = setTimeout(() => {
      // A newer snooze may have replaced this timer while this callback sat in the queue.
      if (this.timers.get(agentId) !== timer) return;
      this.timers.delete(agentId);
      if (this.snoozed.get(agentId) !== s) return;
      if (at - this.now() > 1000) this.arm(paseo, agentId);
      else void this.wake(paseo, agentId, true, false, s);
    }, Math.min(ms, MAX_TIMER_MS));
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(agentId, timer);
  }

  /** Ends a snooze: the item is back in the inbox. `announce` sends a notice when you'd get one. */
  async wake(paseo: PaseoApi, agentId: string, announce: boolean, force = false, only?: Snoozed): Promise<void> {
    await this.serial(agentId, async () => {
      const s = this.snoozed.get(agentId);
      // A timer or PR check may have read an old snooze before you set a new one. Only that snooze
      // (when `only` is given) is allowed to end; a newer one stays.
      if (only ? s !== only : !s && !force) return;
      const had = s ?? null;
      this.snoozed.delete(agentId);
      const timer = this.timers.get(agentId);
      if (timer) clearTimeout(timer);
      this.timers.delete(agentId);
      try {
        await paseo.agents.ref(agentId).setMetadata({ [SNOOZE_META]: null });
      } catch (error) {
        console.error(`Faro: snooze ${agentId.slice(0, 8)}:`, error);
      }
      if (!announce || !had) return;
      // The notice goes at the item's own level, so read what it waits on now.
      const handle = paseo.agents.ref(agentId);
      await handle.refresh().catch(() => null);
      const snap = handle.current() as { metadata?: Record<string, unknown> | null; archivedAt?: string | null } | null;
      // Archived while the metadata write was in flight: the card is gone, so is its notice.
      if (snap?.archivedAt) return;
      const metadata = snap?.metadata ?? null;
      const waiting = readWaiting(metadata);
      const type: AlertType = waiting
        ? (waiting.type ?? (waiting.kind === "plan" ? "plan" : waiting.kind === "question" ? "question" : "permission"))
        : readFailed(metadata)
          ? "failure"
          : "finished";
      const label = wakeLabel(had.wake, new Date(this.now()));
      await this.onWake({ paseo, agentId, title: had.title, label, type, workspaceId: handle.workspaceId ?? null }).catch(() => undefined);
    });
  }

  /**
   * Something happened to a snoozed agent. It wakes early when it asks again or fails (that
   * notice speaks for itself) and quietly when a new turn starts (you, or someone, answered).
   * "When its next turn ends" wakes with a notice.
   */
  event(paseo: PaseoApi, agentId: string, kind: "asked" | "failed" | "started" | "ended"): void {
    const s = this.snoozed.get(agentId);
    if (!s) return;
    if (kind === "ended") {
      if (s.wake.kind === "turn") void this.wake(paseo, agentId, true, false, s);
      return;
    }
    // A turn starting is the answer for everything but "when its next turn ends".
    if (kind === "started" && s.wake.kind === "turn") return;
    void this.wake(paseo, agentId, false, false, s);
  }

  /** You're back at a Faro window: snoozes until then end; the inbox shows them. */
  back(paseo: PaseoApi): void {
    for (const [id, s] of this.snoozed) if (s.wake.kind === "back") void this.wake(paseo, id, false, false, s);
  }

  /** Pull-request wakes: looked at every couple of minutes from the daemon's timer. */
  async tickPrs(paseo: PaseoApi, force = false): Promise<void> {
    const due = [...this.snoozed.entries()].filter(([, s]) => (s.wake.kind === "merge" || s.wake.kind === "checks") && s.cwd);
    if (!due.length || (!force && this.now() - this.lastPrTick < 110_000)) return;
    this.lastPrTick = this.now();
    const byCwd = new Map<string, Array<[string, Snoozed]>>();
    for (const [id, s] of due) byCwd.set(s.cwd!, [...(byCwd.get(s.cwd!) ?? []), [id, s]]);
    for (const [cwd, items] of byCwd) {
      const status = await prStatus(cwd).catch(() => null);
      const pr = status?.pr;
      if (!pr) continue;
      for (const [id, s] of items) {
        if (s.wake.kind === "merge" && pr.number === s.wake.pr && pr.state !== "OPEN") await this.wake(paseo, id, true, false, s);
        if (s.wake.kind === "checks" && (s.wake.pr === null || pr.number === s.wake.pr) && !status.checks.pending) await this.wake(paseo, id, true, false, s);
      }
    }
  }

  /** After a daemon restart, snoozes come back from agent metadata (once). */
  async recover(paseo: PaseoApi): Promise<void> {
    if (this.recovered || this.recovering) return;
    this.recovering = true;
    try {
      await this.recoverAll(paseo);
      this.recovered = true;
    } finally {
      this.recovering = false;
    }
  }

  private async recoverAll(paseo: PaseoApi): Promise<void> {
    let cursor: string | undefined;
    do {
      const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
      for (const entry of page.entries) {
        const a = entry.agent as { id: string; title?: string | null; cwd?: string | null; metadata?: Record<string, unknown> | null };
        const s = readSnooze(a.metadata);
        if (!s || this.snoozed.has(a.id)) continue;
        this.snoozed.set(a.id, { wake: s.wake, at: s.at, title: a.title ?? null, cwd: a.cwd ?? null });
        this.arm(paseo, a.id);
      }
      cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
    } while (cursor);
  }

  forget(agentId: string): void {
    this.snoozeGen.set(agentId, (this.snoozeGen.get(agentId) ?? 0) + 1);
    this.created.delete(agentId);
    this.snoozed.delete(agentId);
    const timer = this.timers.get(agentId);
    if (timer) clearTimeout(timer);
    this.timers.delete(agentId);
    for (const [id, c] of this.creating) if (c.agentId === agentId) this.creating.delete(id);
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.snoozed.clear();
    this.snoozeChains.clear();
    this.snoozeGen.clear();
  }
}
