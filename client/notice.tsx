/**
 * How a new item reaches you inside the app, by its level. Passive only shows up in the inbox.
 * Active and urgent tell you now, or at your next pause while you type or work through the inbox;
 * urgent also breaks through Quiet. Critical tells you now, always. Away from the window, the
 * phone and the chime speak; coming back, one line says what arrived meanwhile. Where the status
 * island is on screen (a workspace header is open and the setting isn't Off) these notices arrive
 * there, one at a time, instead of as toasts; a finish arrives there too, and only there. Renders
 * nothing; mount once per client.
 */
import { useAgents, useSettings } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { faroAttention } from "../shared/attention";
import { faroSettings } from "../shared/contracts";
import { deliver, levelFor, levelRank, type AlertType } from "../shared/interrupt";
import type { InboxItem } from "./attention";
import { getHere } from "./here";
import { useT } from "./i18n";
import { useInbox, useProjects } from "./inbox";
import { islandEvent, islandTakes } from "./island";
import { isCaptain, isListed, isUnread } from "./tokens";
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

/** A request that would complete the Rule of Two (it is held like a destructive one, but says why). */
export const LEAK_NOTICE = "{name} could leak data";

/** The store filling in after mount, absorbed silently. */
const SETTLE_MS = 2_500;
const keyOf = (i: InboxItem) => `${i.id}:${i.since}`;

export function AttentionWatcher(): null {
  const t = useT();
  const toast = useToast();
  const { open } = useInbox();
  const host = useSettings(faroSettings);
  const attention = useSettings(faroAttention);
  const values = host.status === "ready" ? host.values : null;
  const mode = attention.status === "ready" ? attention.values.island : "needed";
  const seen = useRef<Set<string> | null>(null);
  const settleUntil = useRef(Date.now() + SETTLE_MS);
  const focused = useRef(true);
  /** Held for your next pause (typing, or working through the inbox). */
  const held = useRef(new Set<string>());
  /** Arrived while no Faro window had you. */
  const missed = useRef(new Set<string>());
  /** Left the list a moment ago (answered or snoozed): back within a minute, it was an Undo. */
  const gone = useRef(new Map<string, number>());
  const latest = useRef({ open, values, t, toast, mode });
  latest.current = { open, values, t, toast, mode };

  const stillOpen = (keys: Set<string>) => {
    const now = new Set(latest.current.open.map(keyOf));
    return [...keys].filter((k) => now.has(k)).length;
  };

  /**
   * Says a line: in the island when it is on screen, else as a toast as it always was. `template` is
   * the English text and `vars` fills it; the island translates it when it draws.
   */
  const say = (id: string, template: string, vars: Record<string, string | number> | undefined, loud: boolean, agentId: string | null) => {
    const { mode: m, t: tr, toast: out } = latest.current;
    if (islandTakes(m)) {
      islandEvent({ id, kind: "ask", title: template, ...(vars ? { vars } : {}), agentId, ttl: loud ? 7_000 : 5_200 });
      return;
    }
    out.show(tr(template, vars), { variant: loud ? "warning" : "default", durationMs: loud ? 6_000 : 4_000 });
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
        if (n > 0) say(`away:${Date.now()}`, n === 1 ? "While you were away: 1 needs you" : "While you were away: {n} need you", n === 1 ? undefined : { n }, false, null);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // A pause after typing or reviewing: what was held comes through as one line.
  useEffect(
    () =>
      watchBusy((busy) => {
        if (busy || !held.current.size) return;
        const n = stillOpen(held.current);
        held.current.clear();
        if (n > 0 && focused.current) say(`busy:${Date.now()}`, n === 1 ? "While you were busy: 1 needs you" : "While you were busy: {n} need you", n === 1 ? undefined : { n }, false, null);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    if (now.length === 1) say(`ask:${keyOf(first)}`, first.leak ? LEAK_NOTICE : NOTICE[first.type], { name: first.title?.trim() || t("An agent") }, loud, first.id);
    else say(`ask:${now.map(keyOf).join("+")}`, "{n} need you", { n: now.length }, loud, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, values, t, toast]);

  // A thread finishing arrives in the island too (never as a toast: a finish isn't worth one). Only
  // at the levels you chose, never in Quiet, never for the thread you are in, never while away.
  const projects = useProjects();
  const finished = useAgents({
    where: (a) => isListed(a) && !isCaptain(a) && isUnread(a),
    groupBy: (a) => JSON.stringify([a.workspace.key, a.id, a.title ?? ""]),
  });
  const seenDone = useRef<Set<string> | null>(null);
  useEffect(() => {
    const list: Array<{ key: string; ws: string; id: string; name: string }> = [];
    for (const g of finished) {
      try {
        // The id alone: activity on a finished thread (our own marks, a recap) isn't a new finish.
        const [ws, id, name] = JSON.parse(String(g.key)) as [string, string, string];
        list.push({ key: id, ws, id, name });
      } catch {
        // A key this build didn't write.
      }
    }
    const before = seenDone.current;
    seenDone.current = new Set(list.map((x) => x.key));
    const { values: v, mode: m } = latest.current;
    if (!before || !v || Date.now() < settleUntil.current || !focused.current || !islandTakes(m)) return;
    const here = getHere();
    for (const f of list) {
      if (before.has(f.key) || here.workspaceKey === f.ws) continue;
      const project = projects.get(f.ws);
      const level = levelFor("finished", project?.id, v.levelRules, v.levelDefaults, project?.name).level;
      if (deliver(level, { quiet: v.quiet, busy: v.holdWhileBusy && isBusy(), away: false }, "never").ping !== "now") continue;
      islandEvent({ id: `done:${f.key}`, kind: "done", title: NOTICE.finished, vars: { name: f.name.trim() || t("An agent") }, body: f.name.trim() || null, agentId: f.id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  return null;
}
