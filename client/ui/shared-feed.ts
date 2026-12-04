/**
 * One live query, however many surfaces read it (1.25). The sidebar's Inbox item, the chime, the
 * attention watcher, the island and the caught-up notice all want the same inbox, projects and
 * review load; each calling the query hooks itself ran four to six copies of the same filter on
 * every agent change. A feed keeps the value in a small store; reading it costs one
 * useSyncExternalStore. Slots can be mounted wherever a reader might live (they are cheap): the
 * first one to mount runs the real hooks and publishes, the rest stand by and take over, in mount
 * order, when it goes.
 *
 * The store is per module copy, and a window runs one Faro copy per host, so each host has its own.
 */
import { createElement, useLayoutEffect, useRef, useSyncExternalStore, type FunctionComponent, type ReactElement } from "react";

export type FeedStats<T> = { value: T; slots: number; live: boolean; publishes: number; readers: number };

/** The store and the slot election, with no React in them (tests drive this directly). */
export type FeedCore<T> = {
  read: () => T;
  subscribe: (fn: () => void) => () => void;
  /** Hands a new value to every reader; the same value (Object.is) notifies nobody. */
  publish: (next: T) => void;
  /** A slot mounts: queued in mount order. */
  claim: (id: symbol) => void;
  /** A slot unmounts: if it was live, the next in line takes over. */
  release: (id: symbol) => void;
  isLeader: (id: symbol) => boolean;
  subscribeSlots: (fn: () => void) => () => void;
  stats: () => FeedStats<T>;
};

export function createFeedCore<T>(initial: T): FeedCore<T> {
  let value = initial;
  let publishes = 0;
  const readers = new Set<() => void>();
  /** Every mounted slot, in mount order; the first is the live one. */
  const slots: symbol[] = [];
  const slotListeners = new Set<() => void>();
  const notifySlots = () => {
    for (const fn of Array.from(slotListeners)) fn();
  };
  return {
    read: () => value,
    subscribe(fn) {
      readers.add(fn);
      return () => {
        readers.delete(fn);
      };
    },
    publish(next) {
      if (Object.is(next, value)) return;
      value = next;
      publishes++;
      for (const fn of Array.from(readers)) fn();
    },
    claim(id) {
      if (slots.includes(id)) return;
      slots.push(id);
      if (slots[0] === id) notifySlots();
    },
    release(id) {
      const i = slots.indexOf(id);
      if (i < 0) return;
      slots.splice(i, 1);
      if (i === 0) notifySlots();
    },
    isLeader: (id) => slots[0] === id,
    subscribeSlots(fn) {
      slotListeners.add(fn);
      return () => {
        slotListeners.delete(fn);
      };
    },
    stats: () => ({ value, slots: slots.length, live: slots.length > 0, publishes, readers: readers.size }),
  };
}

export type Feed<T> = {
  /** The current value, read through the store. */
  use: () => T;
  /** Where the live query may run; only the elected slot runs it. */
  Slot: FunctionComponent;
  /** For tests and diagnostics: who is live, how many stand by, how often it published. */
  peek: () => FeedStats<T>;
  core: FeedCore<T>;
};

export function createFeed<T>(name: string, useSource: () => T, initial: T): Feed<T> {
  const core = createFeedCore(initial);

  /** Runs the real hooks and hands their value to the store after each commit. */
  function Live(): null {
    const v = useSource();
    useLayoutEffect(() => core.publish(v), [v]);
    return null;
  }
  Live.displayName = `FeedLive(${name})`;

  function Slot(): ReactElement | null {
    const id = useRef<symbol | null>(null);
    if (!id.current) id.current = Symbol(name);
    const me = id.current;
    useLayoutEffect(() => {
      core.claim(me);
      return () => core.release(me);
    }, [me]);
    const live = useSyncExternalStore(
      core.subscribeSlots,
      () => core.isLeader(me),
      () => false,
    );
    return live ? createElement(Live) : null;
  }
  Slot.displayName = `FeedSlot(${name})`;

  const use = (): T => useSyncExternalStore(core.subscribe, core.read, core.read);

  return { use, Slot, peek: core.stats, core };
}
