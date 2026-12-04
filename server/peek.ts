/**
 * What a thread is doing right now, read from its timeline (1.12 peek, 1.14 glyphs, 3.8 stall).
 * Two feeds come from it: the peek (one thread's now line and last three steps, live while its card
 * is open) and the pulse (every working thread's phase, running tool and last output, for the
 * sidebar's glyphs and the "No output for 1:05" line). Both read only; secrets in a command or a
 * path are masked before anything leaves the daemon. The reductions are pure, so tests can run them.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi } from "./paseo";
import { redactSecrets } from "../shared/redact";
import { watchPeek, watchPulse, type PeekNow, type PeekState, type PeekStep, type Phase, type PulseAgent } from "../shared/attention";

/** The slice of a timeline item this reads. */
export type Item = {
  type: string;
  text?: string;
  status?: string;
  name?: string;
  callId?: string;
  detail?: { type?: string; command?: string; filePath?: string; query?: string; url?: string; description?: string; label?: string; text?: string };
};
export type Entry = { item: unknown; timestamp?: string };

const TEXT_MAX = 90;

/** One line, secrets masked, cut. */
function clean(text: string | undefined): string {
  const flat = redactSecrets(String(text ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > TEXT_MAX ? `${flat.slice(0, TEXT_MAX - 1).trimEnd()}…` : flat;
}

/** A path as its last two parts: `client/ui.tsx`, wherever the checkout is. */
function tail(path: string | undefined): string {
  const parts = String(path ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  return parts.slice(-2).join("/");
}

type Kind = PeekStep["kind"];

/** What a tool call acts on, and which kind of step it is. */
function targetOf(item: Item): { kind: Kind; text: string } | null {
  if (item.type !== "tool_call") return null;
  const d = item.detail ?? {};
  switch (d.type) {
    case "shell":
      return { kind: "run", text: clean(d.command) };
    case "read":
      return { kind: "read", text: tail(d.filePath) };
    case "edit":
    case "write":
      return { kind: "edit", text: tail(d.filePath) };
    case "search":
      return { kind: "search", text: clean(d.query) };
    case "fetch":
      return { kind: "fetch", text: clean(d.url) };
    case "sub_agent":
      return { kind: "agent", text: clean(d.description) };
    case "plan":
      return { kind: "plan", text: clean(d.text) };
    case "plain_text":
      return { kind: "note", text: clean(d.label ?? d.text) };
    default:
      return { kind: "note", text: clean(item.name) };
  }
}

const stateOf = (status: string | undefined): PeekStep["state"] => (status === "running" ? "running" : status === "failed" ? "failed" : "done");

const isItem = (v: unknown): v is Item => !!v && typeof v === "object" && typeof (v as Item).type === "string";

/** The verb and thing for what the newest item says it is doing, and the phase that gives its glyph. */
function nowOf(item: Item | undefined): { now: PeekNow | null; phase: Phase } {
  if (!item) return { now: null, phase: "run" };
  const t = targetOf(item);
  if (t && item.status === "running") return { now: { kind: t.kind === "note" ? "work" : t.kind, text: t.text }, phase: "run" };
  switch (item.type) {
    case "reasoning":
      return { now: { kind: "think", text: "" }, phase: "think" };
    case "assistant_message":
      return { now: { kind: "write", text: "" }, phase: "think" };
    case "todo":
      return { now: { kind: "plan", text: "" }, phase: "think" };
    case "compaction":
      return item.status === "loading" ? { now: { kind: "compact", text: "" }, phase: "compact" } : { now: { kind: "think", text: "" }, phase: "think" };
    case "user_message":
      return { now: { kind: "start", text: "" }, phase: "think" };
    case "tool_call":
      // A step just ended: it reads the result and decides.
      return { now: { kind: "think", text: "" }, phase: "think" };
    default:
      return { now: { kind: "work", text: "" }, phase: "run" };
  }
}

// ── The peek: a thread's now line and last three steps ────────────────────────────────────────

/**
 * From the tail of a timeline (oldest first): the line for what it does now, its phase, the tool
 * that runs and since when, when it last wrote anything, and the last three steps of this turn.
 * Items Faro itself appended (cards) are not the agent's output and are left out.
 */
export function summarize(entries: readonly Entry[]): PeekState {
  const own = entries.filter((e) => isItem(e.item) && e.item.type !== "plugin");
  // This turn starts after the last thing you said.
  let from = 0;
  for (let i = own.length - 1; i >= 0; i--) {
    if ((own[i]!.item as Item).type === "user_message") {
      from = i;
      break;
    }
  }
  const turn = own.slice(from);
  const items = turn.map((e) => e.item as Item);
  const steps: PeekStep[] = [];
  for (const item of items) {
    const t = targetOf(item);
    if (t && t.text) steps.push({ kind: t.kind, text: t.text, state: stateOf(item.status) });
  }
  const last = items[items.length - 1];
  const running = [...items].reverse().find((i) => i.type === "tool_call" && i.status === "running");
  const target = running ? targetOf(running) : null;
  const lastEntry = turn[turn.length - 1];
  const { now, phase } = nowOf(running ?? last);
  const startedAt = running ? turn.find((e) => (e.item as Item).callId && (e.item as Item).callId === running.callId)?.timestamp : undefined;
  return {
    phase: own.length === 0 ? "idle" : phase,
    now,
    tool: target?.text || null,
    toolSince: target ? (startedAt ?? lastEntry?.timestamp ?? null) : null,
    lastOutputAt: lastEntry?.timestamp ?? null,
    steps: steps.slice(-3),
  };
}

/** The peek's state for one thread, from a small read of its timeline. */
export async function readPeek(paseo: PaseoApi, agentId: string): Promise<PeekState> {
  const page = (await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 16 })) as unknown as { entries?: Entry[] };
  return summarize(page.entries ?? []);
}

/**
 * Serves one open peek: its state now, then again each time the thread writes (at most every 700 ms),
 * until the card closes. The subscription is the daemon's own, so it costs nothing while nothing happens.
 */
export function servePeek(paseo: PaseoApi, agentId: string, push: (state: PeekState) => Promise<void>, signal: AbortSignal, gap = 700): void {
  // A card that closed before its feed opened: subscribing now would leave a poll and a
  // timeline subscription behind with no abort event left to release them.
  if (signal.aborted) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = 0;
  let dead = false;
  let stop: (() => void) | null = null;
  const abort = () => {
    dead = true;
    if (timer) clearTimeout(timer);
    timer = null;
    const release = stop;
    stop = null;
    try {
      release?.();
    } catch {
      // Already released.
    }
  };
  const send = async () => {
    timer = null;
    last = Date.now();
    try {
      const state = await readPeek(paseo, agentId);
      if (!dead) await push(state);
    } catch (error) {
      if (!dead) console.error("Faro: peek:", error);
    }
  };
  const later = () => {
    if (dead || timer) return;
    timer = setTimeout(() => void send(), Math.max(0, gap - (Date.now() - last)));
  };
  signal.addEventListener("abort", abort, { once: true });
  void send();
  try {
    stop = paseo.agents.ref(agentId).timeline.subscribe(() => later()) as unknown as () => void;
  } catch (error) {
    console.error("Faro: peek subscribe:", error);
  }
  // An abort between the check above and the listener or the subscribe: release it now.
  if (signal.aborted) abort();
}

// ── The pulse: every working thread, from the stream ──────────────────────────────────────────

/** What the stream says about one working thread so far. */
export type Live = { phase: Phase; tool: string | null; toolSince: string | null; callId: string | null; lastOutputAt: string | null };

const START: Live = { phase: "think", tool: null, toolSince: null, callId: null, lastOutputAt: null };

/**
 * Folds one stream event into what is known. A turn ending returns null (idle: nothing to say).
 * Faro's own appended cards don't count as output, so a card can't hide a stall.
 */
export function reduceEvent(live: Live | null, event: { type?: string; item?: unknown }, at: string): Live | null {
  switch (event.type) {
    case "turn_started":
      return { ...START, lastOutputAt: at };
    case "turn_completed":
    case "turn_failed":
    case "turn_canceled":
      return null;
    case "timeline": {
      if (!isItem(event.item) || event.item.type === "plugin") return live;
      const item = event.item;
      const base = live ?? START;
      if (item.type === "tool_call") {
        const t = targetOf(item);
        if (item.status === "running" && t) {
          const same = base.callId !== null && base.callId === (item.callId ?? null);
          return { phase: "run", tool: t.text || item.name || null, toolSince: same ? base.toolSince : at, callId: item.callId ?? null, lastOutputAt: at };
        }
        // A step ended: it reads the result and decides.
        return { phase: "think", tool: null, toolSince: null, callId: null, lastOutputAt: at };
      }
      if (item.type === "compaction") return { ...base, phase: item.status === "loading" ? "compact" : "think", lastOutputAt: at };
      return { ...base, phase: base.tool ? "run" : "think", lastOutputAt: at };
    }
    default:
      return live;
  }
}

/** A live state as the wire shape. */
export const pulseOf = (l: Live): PulseAgent => ({ phase: l.phase, tool: l.tool, toolSince: l.toolSince, lastOutputAt: l.lastOutputAt });

type Handle = (() => void) & { ready?: Promise<void> };

/**
 * Watches every working top-level thread while at least one app is listening. Turn hooks start and
 * stop the watches as turns come and go; the first listener finds the turns already under way. With
 * nobody listening there are no subscriptions at all.
 */
export class Pulses {
  private readonly live = new Map<string, Live>();
  private readonly watching = new Map<string, Handle>();
  private readonly changed = new Set<(onlyOutput: boolean) => void>();
  private listeners = 0;
  private readonly now: () => string;

  constructor(now: () => string = () => new Date().toISOString()) {
    this.now = now;
  }

  snapshot(): Record<string, PulseAgent> {
    return Object.fromEntries([...this.live].map(([id, l]) => [id, pulseOf(l)]));
  }

  /**
   * `fn` runs when anything changed (the caller throttles); `onlyOutput` when all that moved is when a
   * thread last said something (an answer streaming in). Returns the cleanup.
   */
  onChange(fn: (onlyOutput: boolean) => void): () => void {
    this.changed.add(fn);
    return () => {
      this.changed.delete(fn);
    };
  }

  private emit(onlyOutput = false): void {
    for (const fn of Array.from(this.changed)) fn(onlyOutput);
  }

  /** A turn began. Only watched while somebody listens. */
  turnStarted(paseo: PaseoApi, agent: { id: string; background?: boolean; parentAgentId?: string | null }): void {
    if (this.listeners === 0 || agent.background || agent.parentAgentId) return;
    this.watch(paseo, agent.id, { ...START, lastOutputAt: this.now() });
  }

  turnEnded(agentId: string): void {
    this.unwatch(agentId);
  }

  /** An app starts listening: watch what already works. Returns the cleanup that stops it. */
  listen(paseo: PaseoApi, running: () => Promise<string[]>): () => void {
    this.listeners++;
    if (this.listeners === 1) {
      void running()
        .then((ids) => {
          if (this.listeners === 0) return;
          for (const id of ids) if (!this.watching.has(id)) this.watch(paseo, id, { ...START, lastOutputAt: this.now() });
        })
        .catch((error) => console.error("Faro: pulse:", error));
    }
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.listeners--;
      if (this.listeners === 0) this.stopAll();
    };
  }

  private watch(paseo: PaseoApi, id: string, seed: Live): void {
    if (this.watching.has(id)) return;
    this.live.set(id, seed);
    this.emit();
    let handle: Handle | null = null;
    try {
      handle = paseo.agents.ref(id).timeline.subscribe((payload: unknown) => {
        const ev = (payload as { event?: { type?: string; item?: unknown; timestamp?: string } }).event;
        if (!ev) return;
        const next = reduceEvent(this.live.get(id) ?? null, ev, ev.timestamp ?? this.now());
        if (next === null) this.unwatch(id);
        else {
          const was = this.live.get(id);
          if (next === was) return;
          this.live.set(id, next);
          this.emit(!!was && was.phase === next.phase && was.tool === next.tool && was.toolSince === next.toolSince && was.callId === next.callId);
        }
      }) as unknown as Handle;
    } catch (error) {
      console.error("Faro: pulse watch:", error);
      // The seed above was already announced. Removing it without telling the listeners would
      // leave a row working forever in the last snapshot they received.
      if (this.live.delete(id)) this.emit();
      return;
    }
    handle.ready?.catch(() => this.unwatch(id));
    this.watching.set(id, handle);
  }

  private unwatch(id: string): void {
    const handle = this.watching.get(id);
    this.watching.delete(id);
    try {
      handle?.();
    } catch {
      // Already released.
    }
    if (this.live.delete(id)) this.emit();
  }

  private stopAll(): void {
    for (const id of [...this.watching.keys()]) this.unwatch(id);
    this.live.clear();
  }
}

// ── Wiring ────────────────────────────────────────────────────────────────────────────────────

/** The ids of the top-level threads working now, for the first listener. */
async function runningIds(paseo: PaseoApi): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries) {
      const a = entry.agent as unknown as { id: string; status?: string; background?: boolean; parentAgentId?: string | null };
      if (a.status === "running" && !a.background && !a.parentAgentId) ids.push(a.id);
    }
    const next = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
    // A paging answer that repeats its cursor must not spin here forever.
    cursor = next && next !== cursor ? next : undefined;
  } while (cursor);
  return ids;
}

/** How soon after a change the pulse is sent: bursts of stream events become one message. */
const PULSE_GAP_MS = 400;
/**
 * The same when only "last output" moved, a token at a time: the rows show it in whole seconds and
 * the stall at a minute, so every 2 s is plenty, and each send redraws the streaming rows.
 */
const PULSE_OUTPUT_GAP_MS = 2_000;

/** Serves `faro.peek` and `faro.pulse`, and starts and stops the pulse's watches from the turn hooks. */
export function registerPeek(server: PluginServerContext): { dispose(): void } {
  const pulses = new Pulses();
  server.handle(watchPeek, ({ agentId }, { paseo, push, signal }) => {
    servePeek(paseo, agentId, push, signal);
  });
  server.handle(watchPulse, (_input, { paseo, push, signal }) => {
    // A client that left before the feed opened: no listener, no timer, no watches.
    if (signal.aborted) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let due = 0;
    const send = () => {
      timer = null;
      void push({ agents: pulses.snapshot() }).catch(() => undefined);
    };
    const off = pulses.onChange((onlyOutput) => {
      const at = Date.now() + (onlyOutput ? PULSE_OUTPUT_GAP_MS : PULSE_GAP_MS);
      // A send already due sooner covers this; a real change (a tool, a phase) brings a later one forward.
      if (timer) {
        if (due <= at) return;
        clearTimeout(timer);
      }
      due = at;
      timer = setTimeout(send, at - Date.now());
    });
    let stop: (() => void) | null = null;
    const abort = () => {
      off();
      const release = stop;
      stop = null;
      release?.();
      if (timer) clearTimeout(timer);
      timer = null;
    };
    signal.addEventListener("abort", abort, { once: true });
    stop = pulses.listen(paseo, () => runningIds(paseo));
    // An abort that landed between the check above and the subscription is not replayed.
    if (signal.aborted) abort();
    else send();
  });
  const hooks = [
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => pulses.turnStarted(paseo, agent)),
    server.addHook("agent.turn.after", async ({ agent }) => pulses.turnEnded(agent.id)),
    // An archived thread will never send its turn-end event: drop its subscription and row now.
    server.addHook("agent.archive.after", async ({ agent }) => pulses.turnEnded(agent.id)),
  ];
  return {
    dispose() {
      for (const off of hooks) off();
    },
  };
}
