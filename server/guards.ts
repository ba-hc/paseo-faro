import type { PaseoApi } from "./paseo";
import { track } from "./track";
import { CHECKPOINT_META, DELEGATED_BY, GUARD_DONE_META, GUARD_KIND, readGuardDone, type FaroValues } from "../shared/contracts";
import { vendorOf } from "../shared/router";
import { firstRequest, latestExchange } from "./timeline";
import {
  STEERS,
  Strikes,
  TOUCH_WINDOW_MS,
  Thrash,
  checkKey,
  coordinatePrompt,
  escalationReason,
  overlaps,
  PartialRewind,
  readCheckpoint,
  rewindTo,
  statusOf,
  takeCheckpoint,
  turnFacts,
  type Touch,
  type TurnFacts,
} from "./guard";
import { normPath } from "../shared/path";
import { knownRun } from "../shared/together";
import { git } from "./git";
import { invalidateCheck } from "./check";
import { runsOf, treeOf } from "./lab";
import type { TurnEntry } from "./turns";
import { recordSwitch } from "./modellog";

type HookAgent = {
  id: string;
  cwd: string;
  title: string | null;
  background: boolean;
  parentAgentId: string | null;
  metadata?: Readonly<Record<string, unknown>> | null;
};

const CHECKPOINT_WAIT_MS = 3_000;
/** Folders whose green tree is kept at once; past it the oldest goes. */
export const GREEN_TREES_MAX = 500;

/** The folder's current files as a tree id, bounded so a permission answer never waits long. */
const liveTree = (cwd: string): Promise<string | null> => treeOf(cwd, 5_000);

const TEMP_PATH = /(?:^|[\s"'=(])(?:\/tmp\/|\/var\/tmp\/|\$\{?TMPDIR\}?\/|%TEMP%[\\/]|\$env:TEMP[\\/])\S*/gi;
const AD_HOC = /stress|fuzz|mutant|mutat|bench|soak|hammer|repeat|loop|flaky|torture/i;
const SHELL_LOOP = /(?:^|[;&|(]\s*)(?:for\s+(?:\w+\s+in\b|\(\()|while\s+(?:true\b|:|\[)|until\s)/;
const RUNS_SOMETHING = /\b(?:npm|pnpm|yarn|bun|npx|node|deno|python3?|pytest|cargo|go|vitest|jest|mocha|hyperfine|time)\b|\.\/\S+|\/tmp\//;

/**
 * An ad-hoc loop after the checks passed (1.24): a stress, fuzz, mutant or benchmark script under a
 * temp folder, or a shell `for`/`while` loop that runs a test, a script or a benchmark. On a green,
 * unchanged tree it only burns the turn's time. Pure, for tests.
 */
export function isPostGreenLoop(command: string | null | undefined): boolean {
  const c = command?.trim();
  if (!c) return false;
  for (const m of c.match(TEMP_PATH) ?? []) if (AD_HOC.test(m)) return true;
  return SHELL_LOOP.test(c) && /\bdo\b/.test(c) && RUNS_SOMETHING.test(c);
}

/** How an escalated thread is placed: the strongest lane free for this kind of task, away from `avoid`. */
export type EscalateRoute = (
  paseo: PaseoApi,
  input: { kind: string; cwd: string; avoidVendors: string[] },
) => Promise<{ config: Record<string, unknown>; metadata: Record<string, string>; label: string } | null>;

/**
 * The post-green guard: the files a turn's passing check was run on, remembered per folder. Once
 * that same check runs again on that same tree, the agent is told to stop once instead of looping
 * on more checks and stress scripts after the work is already done.
 */
export class GreenState {
  /** Folder -> the content id its check last passed on. Bounded (oldest folder first). */
  private trees = new Map<string, string>();
  /** Agent -> the trees it was already denied on, so one denial per tree can't trap it forever. */
  private denied = new Map<string, Set<string>>();

  /** Remembers the tree only when this turn ended on a passing check (not when none ran). */
  async note(cwd: string, facts: Pick<TurnFacts, "passed" | "failing">): Promise<void> {
    if (!facts.passed || facts.failing) return;
    const tree = await treeOf(cwd, 5_000).catch(() => null);
    if (!tree) return;
    const key = normPath(cwd);
    this.trees.delete(key);
    this.trees.set(key, tree);
    while (this.trees.size > GREEN_TREES_MAX) this.trees.delete(this.trees.keys().next().value as string);
  }

  /** Forgets a folder's green tree (its files changed since). */
  clear(cwd: string): void {
    this.trees.delete(normPath(cwd));
  }

  /**
   * True for the project check on the tree it last passed on, unless this agent was denied there
   * already. This reads only what was stored: `isPostGreenLive` also checks that the folder still
   * holds that tree, and is what a permission answer uses.
   */
  isPostGreen(cwd: string, command: string | null, agentId?: string): boolean {
    if (!command) return false;
    const key = checkKey(command);
    if (!key || key !== command.trim()) return false;
    const tree = this.trees.get(normPath(cwd));
    if (!tree || knownRun(runsOf(cwd), tree, key) !== "pass") return false;
    return !agentId || !this.denied.get(agentId)?.has(tree);
  }

  /**
   * What the guard answers on (1.24, the early-stopping verifier): `"check"` for a re-run of the
   * passing check, `"loop"` for an ad-hoc stress, fuzz or benchmark loop started after it, null
   * otherwise. Both only while the folder's live files are still the tree the check passed on: an
   * edit since (by this agent or another) drops the stored tree instead of denying a real check.
   */
  async isPostGreenLive(
    cwd: string,
    command: string | null,
    agentId?: string,
    readTree: (cwd: string) => Promise<string | null> = liveTree,
  ): Promise<"check" | "loop" | null> {
    if (!command) return null;
    const key = normPath(cwd);
    const stored = this.trees.get(key);
    if (!stored) return null;
    const check = this.isPostGreen(cwd, command, agentId);
    const loop =
      !check &&
      isPostGreenLoop(command) &&
      runsOf(cwd).some((r) => r.tree === stored && r.ok === true) &&
      !(agentId && this.denied.get(agentId)?.has(`loop:${stored}`));
    if (!check && !loop) return null;
    const live = await readTree(cwd).catch(() => null);
    if (!live) return null;
    if (live !== stored) {
      // The files moved on since the check passed: that green says nothing about them any more.
      if (this.trees.get(key) === stored) this.trees.delete(key);
      return null;
    }
    return check ? "check" : "loop";
  }

  /** Notes that this agent was told to stop on the tree in `cwd`: one denial per tree for the check, one for a loop. */
  deny(cwd: string, agentId: string, what: "check" | "loop" = "check"): void {
    const tree = this.trees.get(normPath(cwd));
    if (!tree) return;
    const trees = this.denied.get(agentId) ?? new Set<string>();
    trees.add(what === "loop" ? `loop:${tree}` : tree);
    this.denied.set(agentId, trees);
  }

  /** Drops an agent's denials (a new episode may stop it again). */
  forget(agentId: string): void {
    this.denied.delete(agentId);
  }
}

/** Per-daemon memory of turns: streaks, strikes and who touched what. Lost on restart, which is fine. */
export class Guards {
  private thrash = new Thrash();
  private strikes = new Strikes();
  private touches = new Map<string, Touch>();
  private raised = new Set<string>();
  /** The trees each folder's check last passed on, for the post-green guard. */
  readonly green = new GreenState();
  /** Per agent: the last write to its done marks, so two marks in a row both land. */
  private marking = new Map<string, Promise<void>>();
  private readonly route: EscalateRoute | null;
  /** Faro's settings, for the switch line an escalation leaves (set by the entry). */
  valuesOf: () => Promise<FaroValues | null> = async () => null;

  constructor(route: EscalateRoute | null = null) {
    this.route = route;
  }

  /** Threads report to whoever delegated them; Faro's own seats and candidates are left alone. */
  private parentOf(agent: HookAgent): string | null {
    const by = agent.metadata?.[DELEGATED_BY];
    return typeof by === "string" ? by : null;
  }

  private topLevel(agent: HookAgent): boolean {
    return !agent.background && !agent.parentAgentId && !this.parentOf(agent);
  }

  /** True when this card has not been raised yet. Bounded, so a long-lived daemon keeps no key forever. */
  private remember(key: string): boolean {
    if (this.raised.has(key)) return false;
    this.raised.add(key);
    if (this.raised.size > 5_000) {
      // A Set keeps insertion order: drop the oldest half, not the card just raised.
      let drop = 2_500;
      for (const old of this.raised) {
        this.raised.delete(old);
        if (--drop <= 0) break;
      }
    }
    return true;
  }

  /** Forgets the cards raised for a thread, so a new episode can raise one again. */
  private clearRaised(agentId: string, kind?: "escalate" | "overlap"): void {
    if (!this.raised.size) return;
    for (const key of this.raised) {
      if (key.startsWith(`escalate:${agentId}:`)) {
        if (!kind || kind === "escalate") this.raised.delete(key);
        continue;
      }
      if (!key.startsWith("overlap:")) continue;
      if (kind === "escalate") continue;
      // overlap:<raisedBy>:<others>:<files>; the first two fields never contain a comma or a colon.
      const [, raisedBy, others] = key.split(":");
      if (raisedBy === agentId || others?.split(",").includes(agentId)) this.raised.delete(key);
    }
  }

  /**
   * Checkpoint before a top-level turn. Waits up to 3 s so the first edit lands after it. A repo
   * too slow for that gets no checkpoint this turn: one finished after the turn started could hold
   * its first edits, and the last turn's would rewind too far. Rewind then says there is none.
   */
  async before(paseo: PaseoApi, agent: HookAgent, values: FaroValues | null): Promise<void> {
    if (values?.guardTurns === false || !this.topLevel(agent) || !agent.cwd) return;
    const ref = paseo.agents.ref(agent.id);
    let state: "pending" | "taken" | "late" = "pending";
    const job = takeCheckpoint(agent.cwd).then(async (cp) => {
      if (state === "late") return;
      state = "taken";
      // No checkpoint this turn (git failed, no HEAD yet): the last turn's must not stand in for it.
      try {
        await ref.setMetadata({ [CHECKPOINT_META]: cp ?? null });
      } catch (error) {
        console.error("Faro: checkpoint:", error);
        // If the new mark couldn't be written, clear the old one: a stale checkpoint would rewind the wrong turn.
        await ref.setMetadata({ [CHECKPOINT_META]: null }).catch((again) => console.error("Faro: checkpoint:", again));
      }
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timer = null;
        if (state === "pending") {
          state = "late";
          void ref.setMetadata({ [CHECKPOINT_META]: null }).catch((error) => console.error("Faro: checkpoint:", error));
        }
        resolve();
      }, CHECKPOINT_WAIT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    try {
      await Promise.race([job.catch((error) => console.error("Faro: checkpoint:", error)), timeout]);
    } finally {
      // A checkpoint that landed in time leaves no 3 s timer behind.
      if (timer) clearTimeout(timer);
    }
  }

  /** After a turn: escalation for threads; streaks and overlaps for top-level agents. */
  async after(
    paseo: PaseoApi,
    agent: HookAgent,
    outcome: { kind: string; error?: { message: string } },
    entries: readonly TurnEntry[] | null,
    values: FaroValues | null,
  ): Promise<void> {
    if (values?.guardTurns === false || agent.background || values?.chatCards === false) return;
    const facts: TurnFacts = entries ? turnFacts(entries as never, agent.cwd) : { text: null, edited: [], failing: null, passed: null };
    // A green turn marks the tree: the next request to run that check on it can be refused once.
    void this.green.note(agent.cwd, facts).catch(() => undefined);
    const parent = this.parentOf(agent);
    if (parent) {
      await this.thread(paseo, agent, parent, outcome, facts);
      return;
    }
    if (agent.parentAgentId || outcome.kind !== "completed") return;
    const at = new Date().toISOString();
    if (this.thrash.push(agent.id, facts)) {
      await this.card(paseo, agent.id, {
        at,
        variant: "thrash",
        title: "Going in circles?",
        body: `Three turns on the same ${facts.edited.length === 1 ? "file" : `${facts.edited.length} files`} and ${facts.failing && facts.failing !== "(said still failing)" ? `\`${facts.failing}\` still red` : "the check still failing"}.`,
        files: facts.edited.slice(0, 12),
        otherId: null,
      });
    }
    if (!facts.edited.length || !agent.cwd) return;
    const mine: Touch = { agentId: agent.id, title: agent.title ?? agent.id.slice(0, 8), cwd: agent.cwd, files: facts.edited, at: Date.now() };
    // Forget edits too old to collide: the map would otherwise grow for the daemon's whole life.
    for (const [id, touch] of this.touches) if (Math.abs(mine.at - touch.at) > TOUCH_WINDOW_MS) this.touches.delete(id);
    const hits = overlaps(mine, this.touches.values());
    this.touches.set(agent.id, mine);
    if (!hits.length) return;
    const files = [...new Set(hits.flatMap((h) => h.files))].sort();
    const key = `overlap:${agent.id}:${hits.map((h) => h.agentId).sort().join(",")}:${files.join(",")}`;
    if (!this.remember(key)) return;
    const names = hits.map((h) => `"${h.title}"`).join(", ");
    await this.card(paseo, agent.id, {
      at,
      variant: "overlap",
      title: `Same files as ${names}`,
      body: "Both agents edited these in the last half hour, in the same folder. One may overwrite the other.",
      files: files.slice(0, 12),
      otherId: hits[0]!.agentId,
    });
  }

  /**
   * Answers a shell permission from the post-green guard: the project check already passed on this
   * exact tree, so deny it once and say why. False leaves the request to the normal flow.
   */
  async respondToPermission(
    paseo: PaseoApi,
    agentId: string,
    request: { id: string; command: string | null; cwd: string },
  ): Promise<boolean> {
    // Against the live files, not only the stored tree: an edit since the check passed is a new attempt.
    const what = await this.green.isPostGreenLive(request.cwd, request.command, agentId);
    if (!what) return false;
    const message =
      what === "loop"
        ? "The project check already passed on this exact tree and nothing changed since. An ad-hoc stress, fuzz or benchmark loop now only burns time: stop here and report (post-green guard)."
        : "The project check already passed on this exact tree. Stop here (post-green guard).";
    await paseo.agents.ref(agentId).respondToPermission({ requestId: request.id, response: { behavior: "deny", message } });
    this.green.deny(request.cwd, agentId, what);
    return true;
  }

  private async thread(paseo: PaseoApi, agent: HookAgent, parent: string, outcome: { kind: string; error?: { message: string } }, facts: TurnFacts): Promise<void> {
    if (outcome.kind === "canceled") return;
    const failures = outcome.kind === "failed" ? this.strikes.fail(agent.id) : 0;
    const status = outcome.kind === "completed" ? statusOf(facts.text) : null;
    if (status === "DONE") {
      this.strikes.clear(agent.id);
      // A thread that got unstuck can be flagged again if it later gets stuck.
      this.clearRaised(agent.id, "escalate");
    }
    const reason = escalationReason(status, failures);
    if (!reason) return;
    const key = `escalate:${agent.id}:${reason}`;
    if (!this.remember(key)) return;
    const title = agent.title ?? "A thread";
    const detail = outcome.kind === "failed" ? (outcome.error?.message.split(/\r?\n/)[0] ?? "") : (concerns(facts.text) ?? "");
    await this.card(paseo, parent, {
      at: new Date().toISOString(),
      variant: "escalate",
      title: `${title} ${reason}`,
      body: detail || "Send it to the strongest model, with the current diff.",
      files: facts.edited.slice(0, 12),
      otherId: agent.id,
    });
  }

  private async card(paseo: PaseoApi, agentId: string, data: { at: string; variant: "thrash" | "escalate" | "overlap"; title: string; body: string; files: string[]; otherId: string | null }): Promise<void> {
    // 1.13: what the guard caught counts against that model for this kind of task ("What worked for you").
    if (data.variant === "thrash") track.mark(agentId, "loop");
    else if (data.variant === "escalate" && data.otherId) track.mark(data.otherId, "escalated");
    await paseo.agents.ref(agentId).timeline.append({ type: "plugin", id: `guard-${data.variant}-${data.at}`, kind: GUARD_KIND, version: 1, data });
  }

  /** A card's button, or Rewind from the panel. A card that worked is marked done on its agent. */
  async act(
    paseo: PaseoApi,
    input: { agentId: string; action: "premise" | "rethink" | "escalate" | "coordinate" | "rewind" | "dismiss"; otherId?: string | null; at?: string },
  ): Promise<{ ok: boolean; message: string; agentId?: string | null }> {
    if (input.action === "dismiss") {
      if (!input.at) return { ok: false, message: "No card to dismiss." };
      await this.markDone(paseo, input.agentId, `x:${input.at}`);
      return { ok: true, message: "Dismissed." };
    }
    const result = await this.run(paseo, { ...input, action: input.action });
    if (result.ok && input.at) await this.markDone(paseo, input.agentId, input.at).catch((error) => console.error("Faro: guard mark:", error));
    return result;
  }

  /** Read, add and write the agent's marks, one write at a time per agent. */
  private markDone(paseo: PaseoApi, agentId: string, at: string): Promise<void> {
    const write = async () => {
      const ref = paseo.agents.ref(agentId);
      const agent = (await ref.refresh())?.agent as { metadata?: Record<string, unknown> | null } | undefined;
      const done = readGuardDone(agent?.metadata?.[GUARD_DONE_META]).filter((x) => x !== at);
      await ref.setMetadata({ [GUARD_DONE_META]: [...done, at].slice(-20) });
    };
    const next = (this.marking.get(agentId) ?? Promise.resolve()).then(write, write);
    const settled = next.catch(() => undefined);
    this.marking.set(agentId, settled);
    void settled.then(() => {
      if (this.marking.get(agentId) === settled) this.marking.delete(agentId);
    });
    return next;
  }

  private async run(
    paseo: PaseoApi,
    input: { agentId: string; action: "premise" | "rethink" | "escalate" | "coordinate" | "rewind"; otherId?: string | null },
  ): Promise<{ ok: boolean; message: string; agentId?: string | null }> {
    const ref = paseo.agents.ref(input.agentId);
    if (input.action === "premise" || input.action === "rethink") {
      await ref.send(STEERS[input.action], { activeTurnBehavior: "steer" });
      this.thrash.forget(input.agentId);
      return { ok: true, message: input.action === "premise" ? "Asked it to attack the premise." : "Asked it to stop and rethink." };
    }
    if (input.action === "escalate") {
      if (!input.otherId) return { ok: false, message: "No thread to escalate." };
      return this.escalate(paseo, input.agentId, input.otherId);
    }
    if (input.action === "coordinate") {
      const other = input.otherId ? this.touches.get(input.otherId) : undefined;
      const mine = this.touches.get(input.agentId);
      const shared = other && mine ? other.files.filter((f) => mine.files.includes(f)) : (other?.files ?? []);
      await ref.send(coordinatePrompt([{ title: other?.title ?? "another agent", files: shared }]), { activeTurnBehavior: "steer" });
      return { ok: true, message: "Asked it to coordinate before editing those files again." };
    }
    const agent = (await ref.refresh())?.agent as { status?: string; cwd?: string; metadata?: Record<string, unknown> | null } | undefined;
    if (agent?.status === "running" || agent?.status === "initializing") return { ok: false, message: "Stop the agent first: it is still working." };
    const cp = readCheckpoint(agent?.metadata?.[CHECKPOINT_META]);
    if (!cp) return { ok: false, message: "No checkpoint for this agent yet." };
    // A checkpoint names the folder it was taken in; never reset a different repo from a moved or forged mark.
    if (agent?.cwd && normPath(agent.cwd) !== normPath(cp.cwd)) {
      await ref.setMetadata({ [CHECKPOINT_META]: null }).catch(() => undefined);
      return { ok: false, message: "That checkpoint belongs to another folder." };
    }
    try {
      const message = await rewindTo(cp);
      await ref.setMetadata({ [CHECKPOINT_META]: null });
      invalidateCheck(cp.cwd);
      this.thrash.forget(input.agentId);
      return { ok: true, message };
    } catch (error) {
      // Past the reset the tree has moved: this checkpoint can't be applied again as it was.
      if (error instanceof PartialRewind) {
        await ref.setMetadata({ [CHECKPOINT_META]: null }).catch(() => undefined);
        invalidateCheck(cp.cwd);
        this.thrash.forget(input.agentId);
        return { ok: false, message: `Rewound only partly. ${error.message}` };
      }
      return { ok: false, message: `Rewind failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /**
   * Starts the thread again on the strongest free model, under the same parent: its original task,
   * what the first attempt answered, and the current diff. Falls back to asking the parent to
   * re-delegate when Faro can't route it itself.
   */
  private async escalate(paseo: PaseoApi, parentId: string, threadId: string): Promise<{ ok: boolean; message: string; agentId?: string | null }> {
    type ThreadAgent = { title?: string | null; cwd?: string; workspaceId?: string | null; provider?: string; model?: string | null; status?: string; metadata?: Record<string, unknown> | null };
    const thread = (await paseo.agents.ref(threadId).refresh())?.agent as ThreadAgent | undefined;
    if (!thread?.cwd) return { ok: false, message: "That thread is gone." };
    // The card may be pressed after the thread was resumed: escalating it again would run the task twice.
    if (thread.status === "running" || thread.status === "initializing") return { ok: false, message: "That thread is still working: stop it before escalating." };
    const title = thread.title?.trim() || threadId.slice(0, 8);
    const stat = (await git(thread.cwd, ["diff", "--stat", "HEAD"]).catch(() => "")).trim().split("\n").slice(-25).join("\n");
    const { answer, page } = await latestExchange(paseo, threadId);
    const task = await firstRequest(paseo, threadId, page);
    this.strikes.clear(threadId);
    const kind = typeof thread.metadata?.["faro.route.kind"] === "string" ? (thread.metadata["faro.route.kind"] as string) : "build";
    // The vendor behind the model, not the runner: DeepSeek through OpenCode is DeepSeek.
    const vendor = thread.provider ? vendorOf(thread.provider, thread.model ?? null) : "";
    const placed = task && this.route ? await this.route(paseo, { kind, cwd: thread.cwd, avoidVendors: vendor ? [vendor] : [] }).catch(() => null) : null;
    if (!task || !placed) {
      await paseo.agents
        .ref(parentId)
        .send(
          [
            `The delegated thread "${title}" needs a stronger model.`,
            `Re-delegate the same task with faro_delegate and escalate: true${vendor ? `, avoid: ["${vendor}"]` : ""}. Pass it the thread's last answer and the current diff, and say what the first attempt got wrong.`,
            stat ? `Current diff:\n${stat}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          { activeTurnBehavior: "steer" },
        );
      return { ok: true, message: "Asked the parent to re-delegate on the strongest model.", agentId: null };
    }
    const prompt = [
      task,
      "",
      "## A first attempt fell short",
      `Another model tried this and stopped. Its last answer:\n${(answer ?? "(no answer)").slice(0, 3000)}`,
      stat ? `\nThe working tree now (git diff --stat):\n${stat}` : "",
      "\nStart from what is already there: check what it got wrong before changing anything.",
    ].join("\n");
    const options = {
      config: placed.config as never,
      prompt,
      title: `↑ ${title}`.slice(0, 70),
      parent: parentId,
      metadata: { ...placed.metadata, [DELEGATED_BY]: parentId, "faro.escalatedFrom": threadId },
    };
    const child = thread.workspaceId ? await paseo.workspaces.ref(thread.workspaceId).agents.create(options) : await paseo.agents.create({ ...options, cwd: thread.cwd });
    // The new thread's chat says where it came from (modellog.ts; off with the setting).
    const from = thread.model ?? thread.provider ?? "";
    void this.valuesOf()
      .then((values) => recordSwitch(paseo, child.id, { from, to: placed.label, why: "the guard flagged a loop" }, values))
      .catch(() => undefined);
    return { ok: true, message: `Escalated to ${placed.label}.`, agentId: child.id };
  }

  forget(agentId: string): void {
    this.thrash.forget(agentId);
    this.strikes.clear(agentId);
    this.touches.delete(agentId);
    this.clearRaised(agentId);
    this.green.forget(agentId);
  }
}

/** The concerns or blocker a thread wrote after its status, first line only. */
function concerns(text: string | null): string | null {
  if (!text) return null;
  const m = /^\s*(?:[-*]\s+)?(?:\*\*|__)?(?:Risks?|Concerns?|Blocker|Riesgos?)(?:\*\*|__)?\s*[:：]\s*(.+)$/im.exec(text);
  const line = m?.[1]?.replace(/\*\*|__|`/g, "").trim();
  return line ? (line.length > 200 ? `${line.slice(0, 199)}…` : line) : null;
}
