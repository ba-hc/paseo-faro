import type { PaseoApi } from "./paseo";
import { CHOICES_KIND, type FaroValues } from "../shared/contracts";
import { RECAP_META, answered, asksUser, readRecap, recapOf, type Recap } from "../shared/recap";
import { DELEGATED_BY } from "./fleet";

/**
 * What Faro does after each turn and on its sweep, without calling any model:
 * a recap of the answer on the agent's metadata, option buttons under a multiple-choice question,
 * and archiving delegated threads once their work is long collected.
 */

type HookAgent = { id: string; background: boolean; parentAgentId: string | null };

export type TurnEntry = { item: { type: string; text?: string; status?: string; detail?: Record<string, any> }; turnId?: string | null };

/** This turn's timeline entries; empty when a newer turn already started. One read serves the recap and the guard. */
export async function turnEntries(paseo: PaseoApi, agentId: string, turnId: string | null): Promise<TurnEntry[]> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  const entries = page.entries as TurnEntry[];
  return turnId ? entries.filter((e) => e.turnId === undefined || e.turnId === turnId) : entries;
}

/** The final answer of this turn, or null when a newer turn already started. */
function finalAnswer(entries: readonly TurnEntry[]): string | null {
  const last = [...entries].reverse().find((e) => e.item.type === "assistant_message");
  return last?.item.text?.trim() || null;
}

async function contextShare(paseo: PaseoApi, agentId: string): Promise<number | null> {
  try {
    const result = await paseo.agents.ref(agentId).refresh();
    const usage = result?.agent.lastUsage;
    const used = usage?.contextWindowUsedTokens;
    const max = usage?.contextWindowMaxTokens;
    return typeof used === "number" && typeof max === "number" && max > 0 ? Math.min(1, used / max) : null;
  } catch {
    return null;
  }
}

/** Recap on the agent; a row of options in the chat when the answer ends on a lettered question. */
export async function recordTurn(
  paseo: PaseoApi,
  agent: HookAgent,
  turnId: string | null,
  values: FaroValues | null,
  entries?: readonly TurnEntry[],
): Promise<Recap | null> {
  const text = finalAnswer(entries ?? (await turnEntries(paseo, agent.id, turnId)));
  if (!text) return null;
  const recap = recapOf(text, agent.id, await contextShare(paseo, agent.id));
  const ref = paseo.agents.ref(agent.id);
  await ref.setMetadata({ [RECAP_META]: recap });
  if (!recap.choices || agent.background || values?.chatCards === false) return recap;
  await ref.timeline.append({
    type: "plugin",
    id: `choices-${turnId ?? recap.at}`,
    kind: CHOICES_KIND,
    version: 1,
    data: { at: recap.at, question: recap.question, choices: recap.choices },
  });
  return recap;
}

/**
 * A new turn answers the question the last one ended on. Without this, a turn you stop right
 * after answering would leave the old question, and its option buttons, looking open.
 */
export async function closeQuestion(paseo: PaseoApi, agent: { id: string; metadata?: Readonly<Record<string, unknown>> | null }): Promise<void> {
  const recap = readRecap(agent.metadata);
  if (!recap || !asksUser(recap)) return;
  await paseo.agents.ref(agent.id).setMetadata({ [RECAP_META]: answered(recap) });
}

const HOUR_MS = 60 * 60 * 1000;
const QUIET = new Set(["idle", "error", "closed"]);

type ListedAgent = {
  id: string;
  status?: string;
  archivedAt?: string | null;
  parentAgentId?: string | null;
  lastActivityAt?: string;
  updatedAt?: string;
  metadata?: Record<string, unknown> | null;
  pendingPermissions?: unknown[] | null;
  activeTurn?: unknown;
};

/**
 * Threads `faro_delegar` started, quiet for `hours`, whose parent is not mid-turn: their answer
 * has been collected (or never will be), so they only crowd the lists. Archive only; nothing is
 * deleted, and a thread can be reopened from the archive.
 */
export async function sweepThreads(paseo: PaseoApi, hours: number, dryRun = false): Promise<string[]> {
  if (hours <= 0) return [];
  const cutoff = Date.now() - hours * HOUR_MS;
  const agents: ListedAgent[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const entry of page.entries) agents.push(entry.agent as ListedAgent);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const archived: string[] = [];
  for (const a of agents) {
    // Delegated threads and council members: their answer lives on in whoever asked.
    const thread = typeof a.metadata?.[DELEGATED_BY] === "string" || typeof a.metadata?.["faro.council.id"] === "string";
    if (!thread || a.archivedAt) continue;
    if (!QUIET.has(a.status ?? "") || a.activeTurn || (a.pendingPermissions?.length ?? 0) > 0) continue;
    const last = Date.parse(a.lastActivityAt ?? a.updatedAt ?? "");
    if (!Number.isFinite(last) || last > cutoff) continue;
    const parent = a.parentAgentId ? byId.get(a.parentAgentId) : undefined;
    if (parent && parent.status === "running") continue;
    // A thread that started threads of its own waits for them.
    if (agents.some((b) => b.parentAgentId === a.id && !b.archivedAt)) continue;
    if (!dryRun) {
      try {
        await paseo.agents.ref(a.id).archive();
      } catch (error) {
        console.error(`Faro: archive thread ${a.id.slice(0, 8)}:`, error);
        continue;
      }
    }
    archived.push(a.id);
  }
  return archived;
}

// ── Context budget for Claude Code ────────────────────────────────────────────────────────────

/**
 * Claude Code compacts near the end of the window it is told about. On a 1M model that means
 * carrying up to ~950K tokens through every request; models also get worse well before that.
 * Telling it the window is smaller makes it compact there instead, and capping a single Read keeps
 * one huge file from filling the context. Both apply at the next session open.
 *
 * Haiku 5.5 is billed five times over for a whole request whose prompt passes 100K tokens ($0.10 →
 * $0.50 in, $0.50 → $2.50 out; cache reads count), so a Haiku thread is told its window is 90K, at
 * most, and compacts before the line (1.21). A long cheap swarm worker stays cheap.
 */
export const HAIKU_WINDOW_K = 90;
/**
 * Prompt cache lifetime (1.22). Claude Code writes 1-hour cache entries for subscribers, billed at
 * twice the input price; 5-minute ones cost 1.25 times. The hour pays off only when a thread pauses
 * longer than five minutes and then goes on, which is what a person's own thread does. Threads that
 * run unattended (delegated work, swarm workers, Claude Code's in-process subagents) call the model
 * every few seconds until they finish, so Faro gives them the 5-minute cache: about 12% less per
 * thread in the 1.22 benchmark. The lead keeps the hour. A TTL set in the daemon's own environment wins.
 */
export const SHORT_CACHE_TTL = "5m";
export function claudeEnv(
  values: FaroValues | null,
  model?: string | null,
  opts: { unattended?: boolean; inherited?: Record<string, string | undefined> } = {},
): Record<string, string> {
  if (!values) return {};
  const env: Record<string, string> = {};
  const haiku = typeof model === "string" && /haiku/i.test(model);
  const window = haiku ? Math.min(values.claudeCompactAt > 0 ? values.claudeCompactAt : HAIKU_WINDOW_K, HAIKU_WINDOW_K) : values.claudeCompactAt;
  if (window > 0) env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(window * 1000);
  if (values.claudeReadCap > 0) env.CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS = String(values.claudeReadCap * 1000);
  if (values.claudeShortCache !== false) {
    const own = opts.inherited ?? process.env;
    if (own.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL === undefined) env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL = SHORT_CACHE_TTL;
    if (opts.unattended && own.CLAUDE_CODE_PROMPT_CACHE_TTL === undefined) env.CLAUDE_CODE_PROMPT_CACHE_TTL = SHORT_CACHE_TTL;
  }
  return env;
}

let claudeLike: { at: number; ids: Set<string> } | null = null;
let claudeReading: Promise<Set<string>> | null = null;

/**
 * "claude" and every custom provider that extends it, read from the daemon config. Kept 5 minutes;
 * after that the kept set answers at once and a fresh read runs behind it (an agent open never waits).
 */
export async function claudeProviders(paseo: PaseoApi): Promise<Set<string>> {
  if (claudeLike && Date.now() - claudeLike.at < 5 * 60_000) return claudeLike.ids;
  claudeReading ??= (async () => {
    const ids = new Set(["claude"]);
    try {
      const { config } = (await paseo.config.get()) as { config?: Record<string, any> };
      const providers = config?.agents?.providers ?? config?.providers ?? {};
      for (const [id, def] of Object.entries(providers as Record<string, { extends?: unknown }>)) {
        if (def && def.extends === "claude") ids.add(id);
      }
    } catch {
      // The built-in provider is enough.
    }
    claudeLike = { at: Date.now(), ids };
    return ids;
  })().finally(() => {
    claudeReading = null;
  });
  return claudeLike ? claudeLike.ids : claudeReading;
}
