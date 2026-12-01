/**
 * How a new item reaches you inside the app, by its level. Passive only shows up in the inbox.
 * Active and urgent tell you now, or at your next pause while you type or work through the inbox;
 * urgent also breaks through Quiet. Critical tells you now, always. Away from the window, the
 * phone and the chime speak; coming back, one line says what arrived meanwhile. Renders nothing;
 * mount once per client.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { faroSettings } from "../shared/contracts";
import { deliver, levelRank, type AlertType } from "../shared/interrupt";
import type { InboxItem } from "./attention";
import { useT } from "./i18n";
import { useInbox } from "./inbox";
import { isBusy, watchBusy, watchPresence } from "./web";

/** One line per kind of item; `{name}` is the thread. */
export const NOTICE: Record<AlertType, string> = {
  destructive: "{name} wants to run something that can't be undone",
  permission: "{name} needs permission",
  plan: "{name} wants plan approval",
  question: "{name} has a question",
  failure: "{name} stopped with an error",
  limit: "{name} hit a usage limit",
  finished: "{name} finished",
};

/** The store filling in after mount, absorbed silently. */
const SETTLE_MS = 2_500;
const keyOf = (i: InboxItem) => `${i.id}:${i.since}`;

export function AttentionWatcher(): null {
  const t = useT();
  const toast = useToast();
  const { open } = useInbox();
  const host = useSettings(faroSettings);
  const values = host.status === "ready" ? host.values : null;
  const seen = useRef<Set<string> | null>(null);
  const settleUntil = useRef(Date.now() + SETTLE_MS);
  const focused = useRef(true);
  /** Held for your next pause (typing, or working through the inbox). */
  const held = useRef(new Set<string>());
  /** Arrived while no Faro window had you. */
  const missed = useRef(new Set<string>());
  /** Left the list a moment ago (answered or snoozed): back within a minute, it was an Undo. */
  const gone = useRef(new Map<string, number>());
  const latest = useRef({ open, values, t, toast });
  latest.current = { open, values, t, toast };

  const stillOpen = (keys: Set<string>) => {
    const now = new Set(latest.current.open.map(keyOf));
    return [...keys].filter((k) => now.has(k)).length;
  };

  // Coming back to the window: one line for what arrived meanwhile, if it still waits.
  useEffect(
    () =>
      watchPresence((f) => {
        const was = focused.current;
        focused.current = f;
        if (!f || was) return;
        const n = stillOpen(missed.current);
        missed.current.clear();
        held.current.clear();
        const { t: tr, toast: say } = latest.current;
        if (n > 0) say.show(n === 1 ? tr("While you were away: 1 needs you") : tr("While you were away: {n} need you", { n }));
      }),
    [],
  );

  // A pause after typing or reviewing: what was held comes through as one line.
  useEffect(
    () =>
      watchBusy((busy) => {
        if (busy || !held.current.size) return;
        const n = stillOpen(held.current);
        held.current.clear();
        const { t: tr, toast: say } = latest.current;
        if (n > 0 && focused.current) say.show(n === 1 ? tr("While you were busy: 1 needs you") : tr("While you were busy: {n} need you", { n }));
      }),
    [],
  );

  useEffect(() => {
    const keys = new Set(open.map(keyOf));
    const before = seen.current;
    seen.current = keys;
    const at = Date.now();
    if (before) for (const k of before) if (!keys.has(k)) gone.current.set(k, at);
    for (const [k, left] of gone.current) if (at - left > 60_000) gone.current.delete(k);
    if (!before || !values || at < settleUntil.current) return;
    // An item taken back by Undo returns with the same key; it isn't news.
    const fresh = open.filter((i) => !before.has(keyOf(i)) && !gone.current.has(keyOf(i)));
    for (const i of open) gone.current.delete(keyOf(i));
    if (!fresh.length) return;
    const now: InboxItem[] = [];
    for (const item of fresh) {
      const d = deliver(item.level, { quiet: values.quiet, busy: values.holdWhileBusy && isBusy(), away: !focused.current }, "never");
      if (d.ping === "inbox") continue;
      if (!focused.current) missed.current.add(keyOf(item));
      else if (d.ping === "pause") held.current.add(keyOf(item));
      else now.push(item);
    }
    if (!now.length) return;
    const loud = now.some((i) => levelRank(i.level) >= 2);
    const first = now[0]!;
    const text = now.length === 1 ? t(NOTICE[first.type], { name: first.title?.trim() || t("An agent") }) : t("{n} need you", { n: now.length });
    toast.show(text, { variant: loud ? "warning" : "default", durationMs: loud ? 6_000 : 4_000 });
  }, [open, values, t, toast]);

  return null;
}
