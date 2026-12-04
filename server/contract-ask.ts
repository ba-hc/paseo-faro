/**
 * Questions that don't block, on the daemon.
 *
 * Two ways an agent asks without stopping the work. It ends an answer on lettered options, as it
 * always could, and with "Keep going" on Faro starts a clock for the default; or it calls
 * `faro_ask` with several questions at once. Either way the default stands only when you chose
 * "keep going" and the time you set ran out, never before push, merge, delete, migrations or paid
 * APIs, and never on a taste call. With the setting on "Wait" (today) nothing here sends anything.
 */
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { ASK_KIND } from "../shared/contract-rpc";
import {
  ASK_DECIDED_META,
  ASK_META,
  ASK_TIMER_META,
  afterMinutes,
  closingMessage,
  mayDefault,
  newSet,
  readQuestions,
  readSet,
  tasteOpen,
  type SoftSet,
} from "../shared/contract-ask";
import { answerFor, asksUser, defaultChoice, readRecap } from "../shared/recap";
import { faroState } from "./state";

const KEY = "ask-timers";

type Timer = { at: string; until: string; kind: "set" | "choices" };

/** Added to every agent's instructions that has Faro's discipline: what a taste call looks like, and the other kinds. */
export const QUESTION_NOTE = [
  "## Faro questions",
  "- A matter of taste (a name, a tone, a look, which of several equally good designs) is the user's call: write «(your call)» after the question, don't mark an option «(recommended)», give each option one line for it and one starting «But …», and put your lean on a last line of its own: «My pick: B, because …». A question with a right answer keeps «(recommended)».",
  "- «(pick any)» after the question lets the user tick several options; «(order them)» asks for an order; a line «Draft: …» offers a text to edit in place.",
].join("\n");

/** With "Keep going" on: the agent states a default and works on. */
export const ASK_NOTE = [
  "- If you are unsure and it isn't push, merge, delete, a migration or a paid API, don't stop: state the default you assume and keep working. Open questions go in one `faro_ask` call (kinds one, many, rank or draft; a taste call has taste: true and no default). The user answers when they can, or your defaults stand.",
].join("\n");

/** For the Captain: its helpers' taste calls are not its to settle. */
export const CAPTAIN_TASTE_NOTE = "Never settle a taste call for the user, and never answer one on their behalf, singly or in bulk: bring it to them as a «(your call)» question and carry on with the rest of the work.";

const askInput = z.object({
  questions: z
    .array(
      z.object({
        kind: z.enum(["one", "many", "rank", "draft"]).default("one"),
        header: z.string().min(1).max(140).describe("The question, short"),
        why: z.string().max(240).optional().describe("Why you ask, in a sentence"),
        options: z
          .array(z.object({ label: z.string().min(1).max(90), detail: z.string().max(160).optional(), but: z.string().max(180).optional().describe("Taste calls: what picking it costs") }))
          .max(8)
          .optional()
          .describe("Two or more for one, many and rank; none for draft"),
        default: z.union([z.number().int(), z.array(z.number().int()), z.string()]).optional().describe("The default you assume: an option index from 0, indexes for many, an order for rank, or the draft's text"),
        taste: z.boolean().optional().describe("Taste call: no default, the user decides"),
        lean: z.object({ option: z.number().int(), why: z.string().max(240).optional() }).optional().describe("Taste calls: the option you would pick; it stays hidden until the user asks"),
      }),
    )
    .min(1)
    .max(5),
});

/** The tool's input as questions the panel can show. Exported for tests. */
export function questionsFromInput(input: z.output<typeof askInput>) {
  return readQuestions(
    input.questions.map((q) => ({
      k: q.kind,
      h: q.header,
      why: q.why,
      opts: q.options?.map((o) => ({ name: o.label, detail: o.detail, but: o.but })),
      def: q.default,
      taste: q.taste,
      lean: q.lean ? { index: q.lean.option, why: q.lean.why } : undefined,
    })),
  );
}

type HookAgent = { id: string; cwd?: string; title?: string | null; metadata?: Readonly<Record<string, unknown>> | null; background?: boolean; parentAgentId?: string | null };

const plain = <T>(v: T): never => JSON.parse(JSON.stringify(v)) as never;

export class Asks {
  private readonly values: () => Promise<FaroValues | null>;
  private readonly now: () => number;
  /** The recap each agent's clock was started for, so a turn doesn't start it twice. */
  private armedFor = new Map<string, string>();
  private chains = new Map<string, Promise<unknown>>();

  constructor(values: () => Promise<FaroValues | null>, now: () => number = Date.now) {
    this.values = values;
    this.now = now;
  }

  private timers(): Record<string, Timer> {
    return { ...((faroState.get(KEY) as unknown as Record<string, Timer> | undefined) ?? {}) };
  }

  private setTimers(all: Record<string, Timer>): void {
    faroState.set(KEY, JSON.parse(JSON.stringify(all)));
  }

  private arm(agentId: string, timer: Timer): void {
    const all = this.timers();
    all[agentId] = timer;
    this.setTimers(all);
  }

  private disarm(agentId: string): void {
    const all = this.timers();
    if (all[agentId]) {
      delete all[agentId];
      this.setTimers(all);
    }
  }

  private serial<T>(agentId: string, job: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(agentId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    const settled = next.catch(() => undefined);
    this.chains.set(agentId, settled);
    void settled.then(() => {
      if (this.chains.get(agentId) === settled) this.chains.delete(agentId);
    });
    return next;
  }

  forget(agentId: string): void {
    this.disarm(agentId);
    this.armedFor.delete(agentId);
  }

  /** `faro_ask`: the questions go on the agent and a card in its chat; the agent is told what happens next. */
  async ask(paseo: PaseoApi, agent: HookAgent, input: z.output<typeof askInput>): Promise<{ text: string; isError?: boolean }> {
    const qs = questionsFromInput(input);
    if (!qs.length) return { text: "None of those questions could be asked: each needs a header, and options for every kind but draft.", isError: true };
    const values = await this.values();
    const waits = values?.askMode !== "go";
    const after = afterMinutes(values?.askDefaultAfter ?? 5);
    const set = newSet(qs, { waits, afterMin: after, now: this.now() });
    const ref = paseo.agents.ref(agent.id);
    await ref.setMetadata(plain({ [ASK_META]: set, ...(set.until ? { [ASK_TIMER_META]: { at: set.at, until: set.until, set: true } } : { [ASK_TIMER_META]: null }) }));
    if (set.until) this.arm(agent.id, { at: set.at, until: set.until, kind: "set" });
    else this.disarm(agent.id);
    await ref.timeline.append({ type: "plugin", id: `ask-${set.at}`, kind: ASK_KIND, version: 1, data: { at: set.at } }).catch((e: unknown) => console.error("Faro: ask card:", e));
    const taste = tasteOpen(set);
    const open = taste.length ? ` ${taste.length === 1 ? "One is" : `${taste.length} are`} the user's call, with no default: don't decide ${taste.length === 1 ? "it" : "them"}.` : "";
    return {
      text: waits
        ? `Questions sent.${open} Stop here and wait: the user will answer, and their answers arrive as a message.`
        : `Questions sent. Keep working with the defaults you stated.${open} The user's answers, or a note that your defaults stand${after ? ` after ${after} minutes` : ""}, arrive as a message. Don't wait for them.`,
    };
  }

  /** What you did on a set or on a lettered question: answer, keep the defaults, save a draft of your answers, reopen. */
  async act(
    paseo: PaseoApi,
    input: { agentId: string; at: string; action: "answer" | "defaults" | "reopen" | "keep" | "save"; vals?: unknown[]; before?: boolean },
  ): Promise<{ ok: boolean; message: string }> {
    return this.serial(input.agentId, async () => {
      const ref = paseo.agents.ref(input.agentId);
      const fresh = (await ref.refresh().catch(() => null))?.agent as { metadata?: Record<string, unknown> | null } | undefined;
      const meta = fresh?.metadata ?? {};
      if (input.action === "keep") {
        const recap = readRecap(meta);
        if (!recap || recap.at !== input.at) return { ok: false, message: "That question was already answered." };
        const choice = defaultChoice(recap);
        if (!choice) return { ok: false, message: "This one waits for you." };
        this.disarm(input.agentId);
        await ref.setMetadata({ [ASK_TIMER_META]: null }).catch(() => undefined);
        await ref.send(`${answerFor(choice)} (the default)`);
        return { ok: true, message: `Went with ${choice.letter}.` };
      }
      const set = readSet(meta);
      if (!set || set.at !== input.at) return { ok: false, message: "That set of questions is gone." };
      const withVals = (s: SoftSet): SoftSet => readSet({ [ASK_META]: { ...s, vals: input.vals ?? s.vals } }) ?? s;
      if (input.action === "save") {
        if (set.st !== "open") return { ok: false, message: "It is closed. Change the answers first." };
        await ref.setMetadata(plain({ [ASK_META]: withVals(set) }));
        return { ok: true, message: "Saved." };
      }
      if (input.action === "reopen") {
        if (set.st === "open") return { ok: true, message: "It is open." };
        this.disarm(input.agentId);
        await ref.setMetadata(plain({ [ASK_META]: { ...set, st: "open", until: null, waits: true }, [ASK_TIMER_META]: null }));
        return { ok: true, message: "Reopened. Send your changes when you are ready." };
      }
      if (set.st !== "open" && !set.closedAt) return { ok: false, message: "That was already answered." };
      const answeringAgain = !!set.closedAt;
      const closed: SoftSet = input.action === "answer" ? { ...withVals(set), st: "ans" } : { ...set, st: "def" };
      closed.closedAt = new Date(this.now()).toISOString();
      closed.until = null;
      this.disarm(input.agentId);
      const patch: Record<string, unknown> = { [ASK_META]: closed, [ASK_TIMER_META]: null };
      // A taste call records whether you chose before or after seeing the agent's lean.
      if (input.action === "answer" && set.qs.some((q) => q.taste)) patch[ASK_DECIDED_META] = { at: set.at, before: input.before !== false };
      await ref.setMetadata(plain(patch));
      const note = closingMessage(closed, input.action === "answer" ? "ans" : "def", answeringAgain);
      await ref.send(note, { activeTurnBehavior: "steer" });
      return { ok: true, message: input.action === "answer" ? "Answers sent." : "Kept the defaults." };
    });
  }

  /**
   * After a turn that ended on a question: with "Keep going" and a time set, starts the clock for
   * its default. Looks a few times, since the recap is written a moment after the turn ends.
   */
  watchTurn(paseo: PaseoApi, agent: HookAgent): void {
    if (agent.background || agent.parentAgentId) return;
    const tries = [1500, 4000, 9000];
    // Nothing to look for unless you chose "Keep going" with a time: Wait (today's default) does no work here.
    const wanted = async () => {
      const values = await this.values();
      return values?.askMode === "go" && afterMinutes(values.askDefaultAfter) > 0;
    };
    const look = (i: number) => {
      setTimeout(() => {
        void this.armChoices(paseo, agent.id)
          .then((armed) => {
            if (!armed && i + 1 < tries.length) look(i + 1);
          })
          .catch((e) => console.error("Faro: question clock:", e));
      }, tries[i]).unref?.();
    };
    void wanted().then((yes) => {
      if (yes) look(0);
    });
  }

  /** Starts the clock for the recap's default. True when there is one running for it now. */
  async armChoices(paseo: PaseoApi, agentId: string): Promise<boolean> {
    const values = await this.values();
    const after = afterMinutes(values?.askDefaultAfter ?? 5);
    if (values?.askMode !== "go" || !after) return false;
    const ref = paseo.agents.ref(agentId);
    const meta = ((await ref.refresh().catch(() => null))?.agent.metadata ?? {}) as Record<string, unknown>;
    const recap = readRecap(meta);
    if (!recap || !asksUser(recap)) return false;
    if (this.armedFor.get(agentId) === recap.at) return true;
    const choice = defaultChoice(recap);
    if (!choice) return false;
    const until = new Date(this.now() + after * 60_000).toISOString();
    this.armedFor.set(agentId, recap.at);
    this.arm(agentId, { at: recap.at, until, kind: "choices" });
    try {
      await ref.setMetadata({ [ASK_TIMER_META]: { at: recap.at, until, letter: choice.letter } });
    } catch (error) {
      // Nothing was written on the agent, so the in-memory clock would fire a default the card never showed.
      if (this.armedFor.get(agentId) === recap.at) this.armedFor.delete(agentId);
      if (this.timers()[agentId]?.at === recap.at) this.disarm(agentId);
      throw error;
    }
    return true;
  }

  /** Every few seconds: a clock that ran out sends its default, if it still may. */
  async tick(paseo: PaseoApi): Promise<number> {
    const all = this.timers();
    const due: Array<[string, Timer]> = [];
    for (const [agentId, timer] of Object.entries(all)) {
      // A corrupt entry would never be due: drop it instead of keeping it for the life of the daemon.
      if (!timer || typeof timer !== "object" || typeof timer.until !== "string" || !Number.isFinite(Date.parse(timer.until))) {
        this.disarm(agentId);
        continue;
      }
      if (Date.parse(timer.until) <= this.now()) due.push([agentId, timer]);
    }
    if (!due.length) return 0;
    const values = await this.values();
    let sent = 0;
    for (const [agentId, timer] of due) {
      // Answers and ticks share one queue per agent: a clock takes its default only if it is still
      // the current clock when its turn comes, so a tap that answered first is never overwritten.
      const one = await this.serial(agentId, async () => {
        const current = this.timers()[agentId];
        if (!current || current.at !== timer.at || current.until !== timer.until) return 0;
        this.disarm(agentId);
        const ref = paseo.agents.ref(agentId);
        const fresh = (await ref.refresh().catch(() => null))?.agent as { status?: string; metadata?: Record<string, unknown> | null } | undefined;
        const meta = fresh?.metadata ?? {};
        // The setting may have changed since the clock started: "Wait" means wait.
        if (values?.askMode !== "go") {
          await ref.setMetadata({ [ASK_TIMER_META]: null }).catch(() => undefined);
          return 0;
        }
        if (timer.kind === "set") {
          const set = readSet(meta);
          if (!set || set.at !== timer.at || !mayDefault(set)) {
            await ref.setMetadata({ [ASK_TIMER_META]: null }).catch(() => undefined);
            return 0;
          }
          const closed: SoftSet = { ...set, st: "def", until: null, closedAt: new Date(this.now()).toISOString() };
          await ref.setMetadata(plain({ [ASK_META]: closed, [ASK_TIMER_META]: null }));
          await ref.send(closingMessage(closed, "def"), { activeTurnBehavior: "steer" });
          return 1;
        }
        const recap = readRecap(meta);
        const choice = recap && recap.at === timer.at ? defaultChoice(recap) : null;
        // Only an agent that is still waiting on it: a question you already answered by hand is over.
        if (!recap || !choice || !asksUser(recap) || fresh?.status === "running") {
          await ref.setMetadata({ [ASK_TIMER_META]: null }).catch(() => undefined);
          return 0;
        }
        await ref.setMetadata({ [ASK_TIMER_META]: null }).catch(() => undefined);
        await ref.send(`${answerFor(choice)} (the default: the user didn't answer in time)`);
        return 1;
      }).catch((error) => {
        console.error(`Faro: default for ${agentId.slice(0, 8)}:`, error);
        return 0;
      });
      sent += one;
    }
    return sent;
  }
}

/** `faro_ask`: several questions at once, none of them blocking. */
export function askTools(asks: Asks): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "faro_ask",
      title: "Ask without stopping",
      description:
        "Ask the user up to five questions at once without stopping your work. Each has a kind (one, many, rank, draft), the default you assume, and why you ask. A matter of taste has taste: true and no default. The answers, or a note that your defaults stand, reach you as a message.",
      input: askInput,
      async execute(input, { agent, paseo }) {
        return asks.ask(paseo, agent as unknown as HookAgent, input);
      },
    }),
  ];
}
