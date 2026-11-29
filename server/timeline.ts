/**
 * Small timeline reads. A long chat's tail is mostly tool calls with large payloads; reading 400
 * or 1000 entries to find one message moves megabytes. These read whole turns from the end, and
 * the first request from the head by cursor, so a read costs a few entries.
 */
import type { PaseoApi } from "./paseo";

export type TimelineItem = { type: string; text?: string };
type Page = {
  entries: Array<{ item: unknown; turnId?: string | null }>;
  epoch?: string;
  window?: { minSeq?: number };
  hasOlder?: boolean;
};

/** The items of the last `turns` whole turns, oldest first. */
export async function recentItems(paseo: PaseoApi, agentId: string, turns = 2): Promise<{ items: TimelineItem[]; page: Page }> {
  const page = (await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: turns, wholeTurns: true })) as unknown as Page;
  return { items: page.entries.map((e) => e.item as TimelineItem), page };
}

const lastOf = (items: readonly TimelineItem[], type: string) =>
  [...items].reverse().find((i) => i.type === type && !!i.text?.trim())?.text?.trim() ?? null;

/** The latest request and answer, from the last couple of turns. */
export async function latestExchange(paseo: PaseoApi, agentId: string): Promise<{ request: string | null; answer: string | null; page: Page | null }> {
  try {
    const { items, page } = await recentItems(paseo, agentId, 2);
    return { request: lastOf(items, "user_message"), answer: lastOf(items, "assistant_message"), page };
  } catch (error) {
    console.error("Faro: timeline:", error);
    return { request: null, answer: null, page: null };
  }
}

/**
 * The chat's first request (its goal). Read from the head with a cursor from the tail page; when
 * the daemon gives no cursor, a wide tail read as before.
 */
export async function firstRequest(paseo: PaseoApi, agentId: string, tail: Page | null): Promise<string | null> {
  const timeline = paseo.agents.ref(agentId).timeline;
  if (tail && tail.hasOlder === false) return firstAsk(tail);
  try {
    if (tail?.epoch && typeof tail.window?.minSeq === "number") {
      const head = (await timeline.refetch({
        direction: "after",
        cursor: { epoch: tail.epoch, seq: Math.max(0, tail.window.minSeq - 1) },
        limit: 8,
      })) as unknown as Page;
      const found = firstAsk(head);
      if (found) return found;
    }
  } catch {
    // Fall through to the wide read.
  }
  try {
    const wide = (await timeline.refetch({ direction: "tail", limit: 1000 })) as unknown as Page;
    return firstAsk(wide);
  } catch {
    return null;
  }
}

function firstAsk(page: Page): string | null {
  return page.entries.map((e) => e.item as TimelineItem).find((i) => i.type === "user_message" && !!i.text?.trim())?.text?.trim() ?? null;
}
