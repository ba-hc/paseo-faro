/**
 * What Mission Control asks the daemon for (1.12 C): the colour of each card's pull request, which
 * threads share files, tasks linked to a working thread and the event log. Each is one cheap read
 * on a slow clock; the daemon caches what it reads from GitHub, so a card never costs a call of
 * its own. Nothing here writes.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { z } from "zod";
import { linkList, missionEvents, missionOverlaps, missionPrs, type linkSchema, type pairSchema, type prChipSchema, type talkEventSchema } from "../shared/mission-rpc";

export type CardPr = z.output<typeof prChipSchema>;
export type Pair = z.output<typeof pairSchema>;
export type LinkRow = z.output<typeof linkSchema>;
export type EventRow = z.output<typeof talkEventSchema>;

const NO_PRS: Readonly<Record<string, CardPr | null>> = {};
const NO_PAIRS: readonly Pair[] = [];
const NO_LINKS: readonly LinkRow[] = [];
const NO_EVENTS: readonly EventRow[] = [];

/** The most folders one read asks about (the daemon's own limit too). */
const PR_MAX = 60;

/**
 * The PR of each folder, by folder. A folder the daemon hasn't read yet is missing until it has; it
 * asks again every few seconds while any are pending, then once a minute.
 */
export function useCardPrs(hostId: string, cwds: readonly string[]): Readonly<Record<string, CardPr | null>> {
  const read = useRpc(missionPrs);
  // Sorted: the same folders in another order are the same query, not a new one.
  const list = cwds.slice(0, PR_MAX).sort();
  const q = useQuery({
    queryKey: ["faro-card-prs", hostId, list.join("|")],
    enabled: list.length > 0,
    queryFn: () => read({ items: list.map((cwd) => ({ cwd })) }),
    refetchInterval: (query) => ((query.state.data as { pending?: number } | undefined)?.pending ? 4_000 : 60_000),
    staleTime: 20_000,
    placeholderData: keepPreviousData,
  });
  return q.data?.prs ?? NO_PRS;
}

/** Threads that edited the same files in the same folder lately. */
export function useOverlaps(hostId: string): readonly Pair[] {
  const read = useRpc(missionOverlaps);
  const q = useQuery({ queryKey: ["faro-overlaps", hostId], queryFn: () => read({}), refetchInterval: 15_000, staleTime: 8_000, placeholderData: keepPreviousData });
  return q.data?.pairs ?? NO_PAIRS;
}

/** Tasks waiting for a thread to finish, and a way to read them again right after a change. */
export function useLinks(hostId: string): { links: readonly LinkRow[]; refresh: () => Promise<void> } {
  const read = useRpc(linkList);
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["faro-links", hostId], queryFn: () => read({}), refetchInterval: 10_000, staleTime: 5_000, placeholderData: keepPreviousData });
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: ["faro-links", hostId] }), [client, hostId]);
  return { links: q.data?.links ?? NO_LINKS, refresh };
}

/** The newest events of the log, oldest first, and the file they are kept in. */
export function useEvents(hostId: string, kind: "all" | "decision", limit: number, every = 20_000): { events: readonly EventRow[]; path: string; refresh: () => void } {
  const read = useRpc(missionEvents);
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["faro-events", hostId, kind, limit], queryFn: () => read({ limit, kind }), refetchInterval: every, staleTime: every / 2, placeholderData: keepPreviousData });
  const refresh = useCallback(() => void client.invalidateQueries({ queryKey: ["faro-events", hostId] }), [client, hostId]);
  return { events: q.data?.events ?? NO_EVENTS, path: q.data?.path ?? "", refresh };
}
