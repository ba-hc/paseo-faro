/**
 * The always-on pieces of the attention surfaces, mounted together (1.12 B) from the chime's watcher,
 * which Home's header item already carries: the Motion setting copied where the app's reduced-motion
 * store reads it, the pulse feed behind the sidebar's glyphs, the status island, the "Since you
 * looked" watch, and the one gentle offer once you've caught up on review. None draws anything.
 */
import { useAgent, useSettings, useSubscription, useWorkspace } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { Fragment, createElement, useEffect, useRef, type ReactElement } from "react";
import { faroAttention, watchPulse } from "../shared/attention";
import { readRecap, waitsOnAnswer } from "../shared/recap";
import { readFailed, readWaiting } from "../shared/waiting";
import { translate, useLang, useT } from "./i18n";
import { useHere } from "./here";
import { IslandHost, islandEvent, islandTakes, setSince } from "./island";
import { ThreadBarHost } from "./threadbar";
import { sinceCue, type DiffStat } from "./load-state";
import { useCaughtUpNotice } from "./load";
import { lookedAt, markLooked } from "./look";
import { setMotionSetting } from "./motion-mode";
import { clearPulse, setPulse } from "./pulse";
import { watchPresence } from "./web";

/** Copies the Motion setting where the reduced-motion store reads it. */
function MotionSync(): null {
  const settings = useSettings(faroAttention);
  const motion = settings.status === "ready" ? settings.values.motion : "full";
  useEffect(() => {
    setMotionSetting(motion);
  }, [motion]);
  return null;
}

/** Feeds what every working thread is doing into the store the rows read. */
function PulseWatcher(): null {
  const state = useSubscription(watchPulse, {}, (event) => setPulse(event.agents));
  useEffect(() => {
    if (state.status === "closed" || state.status === "error") clearPulse();
  }, [state.status]);
  useEffect(() => clearPulse, []);
  return null;
}

type Sel = { stat: DiffStat | null };
const sameStat = (a: Sel | null, b: Sel | null) => a === b || (!!a && !!b && a.stat?.additions === b.stat?.additions && a.stat?.deletions === b.stat?.deletions);

/**
 * Notes when you leave a thread and what its diff was, and when you come back after five minutes or
 * more to one that moved: "Since you looked" lands in the island's panel (and its label), or as a
 * toast where there is no island on screen. Looking counts while the window has focus.
 */
function LookWatcher(): null {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const here = useHere();
  const settings = useSettings(faroAttention);
  const mode = settings.status === "ready" ? settings.values.island : "needed";
  const agent = useAgent(here.agentId ?? "");
  const stat: DiffStat | null =
    useWorkspace(agent?.workspace ?? "", (ws): Sel => ({ stat: ws.diffStat ? { additions: ws.diffStat.additions, deletions: ws.diffStat.deletions } : null }), sameStat)?.stat ?? null;
  const focused = useRef(true);
  const latest = useRef({ agent, stat, mode, t, lang, toast });
  latest.current = { agent, stat, mode, t, lang, toast };
  /** The diff each open thread had the last time it was drawn, for stamping it as you leave. */
  const lastStat = useRef(new Map<string, DiffStat | null>());
  if (agent) lastStat.current.set(agent.id, stat);
  /** The thread last evaluated and stamped, so a re-render doesn't count as coming back. */
  const stamped = useRef<string | null>(null);

  const evaluate = () => {
    const { agent: a, stat: s, mode: m, lang: l, toast: say } = latest.current;
    if (!a) return;
    const recap = readRecap(a.metadata);
    const waiting = readWaiting(a.metadata);
    const asks = waiting?.title ?? (waitsOnAnswer(a as never) ? (recap?.question ?? null) : null);
    const cue = sinceCue({
      looked: lookedAt(a.id),
      now: Date.now(),
      activityAt: a.lastActivityAt,
      stat: s,
      waits: asks,
      failed: readFailed(a.metadata)?.message ?? null,
      next: recap?.next ?? null,
      working: a.status === "running" || a.status === "initializing",
    });
    markLooked(a.id, s);
    stamped.current = a.id;
    if (!cue) return;
    const title = a.title?.trim() || translate(l, "Untitled");
    setSince({ agentRef: a.ref, workspaceId: a.workspaceId, title, cue });
    const line = cue.changed ? translate(l, "{plus} lines added, {minus} removed", { plus: cue.changed.add, minus: cue.changed.del }) : cue.waits ? cue.waits : translate(l, "Something changed");
    if (islandTakes(m)) islandEvent({ id: `since:${a.id}:${Date.now()}`, kind: "since", title: "Since you looked", body: line, agentId: a.id, ttl: 6_500 });
    else say.show(`${translate(l, "Since you looked")}: ${line}`, { durationMs: 5_000 });
  };

  // A different thread opens: the one you left is stamped as you saw it; the new one is read against its stamp.
  const agentId = agent?.id ?? null;
  useEffect(() => {
    if (!agentId) {
      setSince(null);
      return;
    }
    if (stamped.current !== agentId) {
      setSince(null);
      evaluate();
    }
    return () => {
      // By now `latest` already holds the thread being opened; the one being left is `agentId`.
      markLooked(agentId, lastStat.current.get(agentId) ?? null);
      lastStat.current.delete(agentId);
      stamped.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  // While you have the window, the thread stays looked at; leaving it stamps the time, coming back reads it.
  useEffect(
    () =>
      watchPresence((f) => {
        focused.current = f;
        const a = latest.current.agent;
        if (!a) return;
        if (f) evaluate();
        else markLooked(a.id, latest.current.stat);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    if (!agentId) return;
    const id = setInterval(() => {
      const a = latest.current.agent;
      if (focused.current && a) markLooked(a.id, latest.current.stat);
    }, 30_000);
    return () => clearInterval(id);
  }, [agentId]);
  return null;
}

/** The one gentle offer once you've caught up on review and tasks wait for it. */
function CaughtUp(): null {
  useCaughtUpNotice();
  return null;
}

/** Everything that stays mounted for the attention surfaces. */
export function AttentionHost(): ReactElement {
  return createElement(Fragment, null, createElement(MotionSync), createElement(PulseWatcher), createElement(IslandHost), createElement(ThreadBarHost), createElement(LookWatcher), createElement(CaughtUp));
}
