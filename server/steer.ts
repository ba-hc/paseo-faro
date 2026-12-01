/**
 * Steer and Interrupt from the composer, and the mark they leave in the chat.
 *
 * An interrupt goes at once. A steer waits a few seconds on the agent's metadata, where every
 * device can see it and cancel it, edit it or send it now; when the time is up the daemon sends it,
 * so closing the window can't lose it. A message sent while a turn runs leaves a small "Steered" or
 * "Interrupted" line under it (a send made in Paseo's own composer is not seen by Faro, so it has
 * no mark). Both send paths are the daemon's own: nothing here talks to a model.
 */
import type { PaseoApi } from "./paseo";
import { MARK_KIND } from "../shared/contracts";
import { HOLD_STALE_MS, STEER_META, holdMs, mergeHold, newSteerId, readSteer, type SendMode, type SteerHold } from "../shared/steer";

type Timer = ReturnType<typeof setTimeout>;
export type SteerDeps = {
  now: () => number;
  schedule: (fn: () => void, ms: number) => Timer;
  cancel: (timer: Timer) => void;
  log: (message: string, error: unknown) => void;
};

const real: SteerDeps = {
  now: () => Date.now(),
  schedule: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    (timer as { unref?: () => void }).unref?.();
    return timer;
  },
  cancel: (timer) => clearTimeout(timer),
  log: (message, error) => console.error(`Faro: ${message}`, error),
};

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 200);

export function createSteer(deps: SteerDeps = real) {
  const timers = new Map<string, Timer>();
  const chains = new Map<string, Promise<unknown>>();
  let recovered = false;

  /** One operation at a time per agent, so a send and a cancel can't pass each other. */
  function serial<T>(agentId: string, job: () => Promise<T>): Promise<T> {
    const run = (chains.get(agentId) ?? Promise.resolve()).then(job, job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    chains.set(agentId, tail);
    void tail.then(() => {
      if (chains.get(agentId) === tail) chains.delete(agentId);
    });
    return run;
  }

  const stop = (agentId: string) => {
    const timer = timers.get(agentId);
    if (timer) deps.cancel(timer);
    timers.delete(agentId);
  };

  async function readHold(paseo: PaseoApi, agentId: string): Promise<{ hold: SteerHold | null; running: boolean; turn: string | null }> {
    const handle = paseo.agents.ref(agentId);
    await handle.refresh();
    const snap = handle.current();
    if (!snap) throw new Error("Agent not found.");
    return { hold: readSteer(snap.metadata as Record<string, unknown> | null), running: snap.status === "running", turn: snap.activeTurn?.turnId ?? null };
  }

  const write = (paseo: PaseoApi, agentId: string, hold: SteerHold | null) =>
    paseo.agents.ref(agentId).setMetadata({ [STEER_META]: (hold ?? null) as never });

  /** Sends, then marks the chat. The hold is cleared first so a slow send can't go twice. */
  async function deliver(paseo: PaseoApi, agentId: string, hold: Pick<SteerHold, "id" | "text" | "mode" | "at">, running: boolean, turn: string | null): Promise<void> {
    stop(agentId);
    const handle = paseo.agents.ref(agentId);
    await write(paseo, agentId, null).catch(() => undefined);
    try {
      await handle.send(hold.text, { activeTurnBehavior: hold.mode });
    } catch (error) {
      // Put it back, waiting for you, so a failed send isn't a lost message.
      await write(paseo, agentId, { ...hold, until: 0, error: message(error) }).catch(() => undefined);
      throw error;
    }
    if (!running) return;
    // A provider that can't take a steer stops the turn and starts a new one: then it was an
    // interrupt, and the mark says so instead of promising the message joined the turn.
    let mode = hold.mode;
    if (mode === "steer" && turn) {
      await handle.refresh().catch(() => null);
      const now = handle.current()?.activeTurn?.turnId ?? null;
      if (now && now !== turn) mode = "interrupt";
    }
    await handle.timeline
      .append({ type: "plugin", id: `mark-${hold.id}`, kind: MARK_KIND, version: 1, data: { mode } })
      .catch((error: unknown) => deps.log("steer mark:", error));
  }

  function arm(paseo: PaseoApi, agentId: string, id: string, ms: number): void {
    stop(agentId);
    timers.set(
      agentId,
      deps.schedule(() => {
        timers.delete(agentId);
        void fire(paseo, agentId, id).catch((error) => deps.log("steer:", error));
      }, ms + 40),
    );
  }

  /** The window is over: send, unless it was cancelled or replaced meanwhile. */
  function fire(paseo: PaseoApi, agentId: string, id: string): Promise<void> {
    return serial(agentId, async () => {
      const { hold, running, turn } = await readHold(paseo, agentId);
      if (!hold || hold.id !== id || hold.error) return;
      await deliver(paseo, agentId, hold, running, turn);
    });
  }

  return {
    /** A message sent while the agent works. `hold` false (or an interrupt) goes now. */
    send(paseo: PaseoApi, input: { agentId: string; text: string; mode: SendMode; hold: boolean }, seconds: number | undefined): Promise<{ held: boolean }> {
      const text = input.text.trim();
      if (!text) return Promise.reject(new Error("Nothing to send."));
      return serial(input.agentId, async () => {
        const { hold: current, running, turn } = await readHold(paseo, input.agentId);
        const merged = mergeHold(current, text, input.mode);
        const ms = input.hold && merged.mode === "steer" ? holdMs(seconds) : 0;
        const at = new Date(deps.now()).toISOString();
        if (ms <= 0) {
          await deliver(paseo, input.agentId, { id: current?.id ?? newSteerId(), at, ...merged }, running, turn);
          return { held: false };
        }
        const hold: SteerHold = { id: newSteerId(), at, until: deps.now() + ms, ...merged };
        await write(paseo, input.agentId, hold);
        arm(paseo, input.agentId, hold.id, ms);
        return { held: true };
      });
    },

    /** Now sends the held steer; Cancel drops it and hands back its text (Edit puts that in the composer). */
    act(paseo: PaseoApi, input: { agentId: string; action: "now" | "cancel" }): Promise<{ text: string | null }> {
      return serial(input.agentId, async () => {
        const { hold, running, turn } = await readHold(paseo, input.agentId);
        if (!hold) return { text: null };
        if (input.action === "now") {
          await deliver(paseo, input.agentId, hold, running, turn);
          return { text: null };
        }
        stop(input.agentId);
        await write(paseo, input.agentId, null);
        return { text: hold.text };
      });
    },

    /** After a daemon restart: holds still on agents count down again; stale ones are dropped. Once per run. */
    async recover(paseo: PaseoApi): Promise<void> {
      if (recovered) return;
      recovered = true;
      let cursor: string | undefined;
      do {
        const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
        for (const e of page.entries as Array<Record<string, unknown>>) {
          const a = (e.agent ?? e) as { id: string; metadata?: Record<string, unknown> | null };
          const hold = readSteer(a.metadata);
          if (!hold || hold.error || timers.has(a.id)) continue;
          if (deps.now() - Date.parse(hold.at) > HOLD_STALE_MS) await write(paseo, a.id, null).catch(() => undefined);
          else arm(paseo, a.id, hold.id, Math.max(500, hold.until - deps.now()));
        }
        cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
      } while (cursor);
    },

    /** Timers waiting, for tests. */
    pending: (): number => timers.size,
  };
}

export const steering = createSteer();
