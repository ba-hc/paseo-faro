/**
 * The "Faro" source in the composer's + menu: another thread's result, as context for this one.
 * Paseo asks for matches as you type; each match carries the thread's recap (what it said, what it
 * suggests next), which Paseo hands to the agent along with your message. No model runs; the recap
 * is what Faro already wrote on the thread when its turn ended.
 */
import type { PaseoApi } from "./paseo";
import { NOTES_URL } from "../shared/notes";
import { readRecap } from "../shared/recap";

type Listed = { id: string; title?: string | null; cwd?: string; background?: boolean; lastActivityAt?: string; updatedAt?: string; metadata?: Record<string, unknown> | null };

const folder = (cwd: string | undefined) => (cwd ?? "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "";

export function threadText(agent: Listed): string {
  const recap = readRecap(agent.metadata);
  const where = folder(agent.cwd);
  const lines = [`Another thread's result: "${agent.title?.trim() || "Untitled"}"${where ? ` (in ${where})` : ""}.`];
  if (!recap) return `${lines[0]} It hasn't finished a turn yet, so there is nothing to carry over.`;
  if (recap.gist) lines.push(`It said: ${recap.gist}`);
  if (recap.question) lines.push(`It asked: ${recap.question}`);
  else if (recap.next) lines.push(`Its next step: ${recap.next}`);
  return lines.join("\n");
}

export async function searchThreads(paseo: PaseoApi, query: string) {
  const needle = query.trim().toLowerCase();
  const found: Listed[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ filter: { includeArchived: false }, page: { limit: 100, ...(cursor ? { cursor } : {}) } });
    for (const e of page.entries as Array<Record<string, unknown>>) {
      const a = (e.agent ?? e) as Listed;
      if (a.background || !a.title?.trim()) continue;
      if (needle && !`${a.title} ${folder(a.cwd)}`.toLowerCase().includes(needle)) continue;
      found.push(a);
    }
    cursor = page.pageInfo.hasMore && found.length < 60 ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  found.sort((a, b) => (b.lastActivityAt ?? b.updatedAt ?? "").localeCompare(a.lastActivityAt ?? a.updatedAt ?? ""));
  return {
    items: found.slice(0, 8).map((a) => ({
      id: a.id,
      identifier: folder(a.cwd) || "thread",
      title: a.title!.trim().slice(0, 100),
      ...(readRecap(a.metadata)?.gist ? { subtitle: readRecap(a.metadata)!.gist!.slice(0, 100) } : {}),
      url: NOTES_URL,
      text: threadText(a),
      resourceType: "thread",
    })),
  };
}
