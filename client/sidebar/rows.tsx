import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useAgent, usePaseo, useWorkspace, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { DRIFT_LABEL, readDrift } from "../../shared/contract";
import { openCount, readSet } from "../../shared/contract-ask";
import { readRecap, waitsOnAnswer } from "../../shared/recap";
import { readOutage } from "../../shared/turns";
import { readFailed, readSnooze, readWaiting } from "../../shared/waiting";
import { VendorMark } from "../art";
import { SoftBadge } from "../contract-ask";
import { splitByRanges, type Range } from "../fuzzy";
import type { MotionLook } from "../glyph-state";
import { StateGlyph, glyphFor } from "../glyphs";
import { useT, type Translate } from "../i18n";
import { quickStart } from "../launch";
import { diffPill } from "../ui/depth";
import { rowBucket, rowGlyph, rowLines, rowMeta, rowPreview, rowSince, rowTitle, shortAge, type Age, type RowGlyph, type RowMeta } from "../logic";
import { Collapse } from "../motion";
import { outageText } from "../outage";
import { useNudge, type PeekTarget } from "../peek";
import { peekKind } from "../peek-state";
import { usePulse } from "../pulse";
import { mmss, stallOf } from "../stall";
import { MONO, SANS, alpha, isLight, workspaceUnread, type Colors, type Hover } from "../tokens";
import { morphMark, useArm, useEase, useNow } from "../ui";
import { BootIn, RowButton } from "./boot";
import { NO_LEAD, RosterContext, corner, errText, faint, outer, sameLead, useStop, type Fills, type Lead } from "./roster";

/**
 * The 14px lead mark: one glyph per state on one clock (thinking, running, waiting, compacting,
 * to review, snoozed, failed), each starting at its own phase; a thread that has said nothing for
 * a minute shows an amber hourglass; a resting thread shows its maker's mark.
 */
function LeadMark({
  glyph,
  lead,
  c,
  look,
  phase,
  stuck,
  fresh,
  seed,
}: {
  glyph: RowGlyph;
  lead: Lead;
  c: Colors;
  look: MotionLook;
  phase: "think" | "run" | "compact" | "idle" | null;
  stuck: boolean;
  fresh: boolean;
  seed: string;
}) {
  if (glyph === "mark") return lead.provider ? <VendorMark vendor={lead.provider} model={lead.model} size={14} color={c.foreground} /> : null;
  if (glyph === "working" && stuck) return <Icon name="Hourglass" size={12} color={c.statusWarning} />;
  const kind = glyphFor(glyph, phase);
  return kind ? <StateGlyph kind={kind} c={c} seed={seed} look={look} fresh={fresh} /> : null;
}

const ageText = (t: Translate, age: Age): string => (age.unit === "now" ? t("now") : age.unit === "w" ? t("{n}w", { n: age.n }) : `${age.n}${age.unit}`);

/** The time at a row's right edge. One shared minute clock for every row. */
function RowClock({ since, c }: { since: string; c: Colors }) {
  const t = useT();
  const now = useNow(60_000);
  const age = shortAge(since, now);
  if (!age) return null;
  return <Text style={{ color: faint(c), fontSize: 11.5, lineHeight: 18, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{ageText(t, age)}</Text>;
}

/** A stuck row's right edge: how long it has been silent, ticking inside this leaf alone. */
function StuckClock({ secs, since, c }: { secs: number; since: string | null; c: Colors }) {
  const now = useNow(1_000, !!since);
  const at = since ? Date.parse(since) : NaN;
  const live = Number.isFinite(at) ? Math.max(secs, Math.floor((now - at) / 1000)) : secs;
  return <Text style={{ color: c.statusWarning, fontSize: 11.5, lineHeight: 18, fontWeight: "500", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{mmss(live)}</Text>;
}

/** A snoozed row's right edge: a moon, and when it wakes if it is a time ("16:00", "3/12"). */
function WakeTime({ at, c }: { at: string | null; c: Colors }) {
  const color = faint(c);
  const d = at ? new Date(at) : null;
  const ok = !!d && Number.isFinite(d.getTime());
  const today = ok && d!.toDateString() === new Date().toDateString();
  const when = !ok ? null : today ? `${d!.getHours()}:${String(d!.getMinutes()).padStart(2, "0")}` : `${d!.getDate()}/${d!.getMonth() + 1}`;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name="Moon" size={11} color={color} />
      {when ? <Text style={{ color, fontSize: 11.5, lineHeight: 18, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{when}</Text> : null}
    </View>
  );
}

/** Under the title: what it waits on (amber, red when failed), then its project. */
function MetaLine({ meta, gap, c, glide }: { meta: RowMeta; gap: number; c: Colors; glide: ViewStyle }) {
  const t = useT();
  const ink = faint(c);
  const loud = meta.tone === "wait" || meta.tone === "bad";
  const tone = meta.tone === "bad" ? c.statusDanger : meta.tone === "wait" ? c.statusWarning : ink;
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", height: 16, marginTop: gap, marginLeft: 23, overflow: "hidden" }, glide]}>
      {meta.label ? (
        <Text numberOfLines={1} style={{ flexShrink: 0, color: tone, fontSize: 11.5, lineHeight: 16, fontWeight: loud ? "500" : "400", fontFamily: SANS }}>
          {t(meta.label)}
        </Text>
      ) : null}
      {meta.label && meta.project ? <View style={{ width: 5 }} /> : null}
      {meta.project ? (
        <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, fontSize: 11.5, lineHeight: 16, fontFamily: SANS }}>
          {meta.project}
        </Text>
      ) : null}
      {meta.branch ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0, marginLeft: meta.label || meta.project ? 6 : 0 }}>
          <Icon name="GitBranch" size={10} color={ink} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: ink, fontSize: 11, lineHeight: 16, fontFamily: MONO }}>
            {meta.branch}
          </Text>
        </View>
      ) : null}
      {meta.diff ? (
        <View
          accessible
          accessibilityLabel={t("{add} lines added, {del} removed", { add: meta.diff.add, del: meta.diff.del })}
          style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0, marginLeft: 6 }}
        >
          {/* Crisp +add / −del pills: an opaque tint with ink that reads at AA on it (ui/depth.ts diffPill). */}
          {[
            { key: "add", text: `+${meta.diff.add}`, look: diffPill(c.statusSuccess, c.surface1 ?? c.surface0, c.foreground) },
            { key: "del", text: `−${meta.diff.del}`, look: diffPill(c.statusDanger, c.surface1 ?? c.surface0, c.foreground) },
          ].map((p) => (
            <View key={p.key} style={{ paddingHorizontal: 4, borderRadius: 4, backgroundColor: p.look.fill }}>
              <Text numberOfLines={1} style={{ color: p.look.ink, fontSize: 10.5, lineHeight: 15, fontWeight: "600", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>
                {p.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** On hover (or the selected row on touch): Nudge when it went quiet, pin, a new worktree off this checkout, archive (two taps). */
function RowActions({ ws, c, nudge }: { ws: PluginWorkspaceSnapshot; c: Colors; nudge?: () => void }) {
  const t = useT();
  const paseo = usePaseo();
  const toast = useToast();
  const { openWhenReady, route } = useContext(RosterContext);
  const arm = useArm(4_000);
  const [busy, setBusy] = useState<null | "pin" | "worktree" | "archive">(null);
  const run = (what: "pin" | "worktree" | "archive", job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(what);
    void job()
      .catch((e) => toast.error(errText(e)))
      .finally(() => setBusy(null));
  };
  const pinned = !!ws.pinnedAt;
  const ink = faint(c);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 0, marginVertical: -3, marginRight: -4 }}>
      {nudge ? <RowButton c={c} tone={c.statusWarning} icon="Hand" label={t("Nudge")} onPress={nudge} /> : null}
      <RowButton c={c} ink={ink} icon={pinned ? "PinOff" : "Pin"} label={pinned ? t("Unpin") : t("Pin")} busy={busy === "pin"} onPress={() => run("pin", () => paseo.workspaces.ref(ws.ref).setPinned(!pinned))} />
      {ws.projectKind === "git" ? (
        <RowButton
          c={c}
          ink={ink}
          icon="GitBranch"
          label={t("New worktree from here")}
          busy={busy === "worktree"}
          onPress={() =>
            run("worktree", async () => openWhenReady(await quickStart(paseo, route, { project: ws.project, projectId: ws.projectId, root: ws.directory, git: true }, "worktree", "")))
          }
        />
      ) : null}
      <RowButton
        c={c}
        ink={ink}
        icon="Archive"
        label={arm.armed ? t("Archive? Tap again") : t("Archive")}
        tone={arm.armed ? c.statusDanger : undefined}
        busy={busy === "archive"}
        onPress={() => {
          if (!arm.armed) return arm.arm();
          arm.disarm();
          run("archive", () => paseo.workspaces.ref(ws.ref).archive());
        }}
      />
    </View>
  );
}

export type RowProps = {
  reference: WorkspaceRef;
  c: Colors;
  fills: Fills;
  active: WorkspaceRef | null;
  open: (ref: WorkspaceRef) => void;
  depth?: number;
  /** In "Needs you" and "Snoozed": no worktrees under it and no hover actions; its clock stays. */
  inbox?: boolean;
  /** Inside its project's own group: the project goes without saying, and rows sit a step in. */
  inProject?: boolean;
};

/** A row reads the workspace's latest top-level agent for its title, mark, preview and what it waits on. */
export const WorkspaceRow = memo(function WorkspaceRow(props: RowProps) {
  const lead = useContext(RosterContext).leads.get(props.reference.key);
  // The slide wraps the lead switch, so a row whose agent arrives a beat later doesn't slide twice.
  return <BootIn id={props.depth ? null : props.reference.key}>{lead ? <LeadRow {...props} agent={lead} /> : <RowView {...props} lead={NO_LEAD} />}</BootIn>;
});

/** One subscription per row; it redraws only when one of these fields changes. */
function LeadRow({ agent, ...props }: RowProps & { agent: AgentRef }) {
  const t = useT();
  const lead =
    useAgent(
      agent,
      (a): Lead => {
        const recap = readRecap(a.metadata);
        const waiting = readWaiting(a.metadata);
        const wake = readSnooze(a.metadata)?.wake;
        // Off the plan: what it did instead, in place of the question it would have asked.
        const drift = readDrift(a.metadata);
        const off = drift && drift.state === "open" ? `${t(DRIFT_LABEL)}: ${drift.did}` : null;
        const asked = readSet(a.metadata);
        // A vendor down or overloaded: "Anthropic overloaded · try 3 of 6" in place of the preview.
        const outage = readOutage(a.metadata);
        return {
          id: a.id,
          title: a.title?.trim() || null,
          reason: a.status === "error" ? "error" : waiting?.kind ?? a.attentionReason ?? null,
          asks: waitsOnAnswer(a),
          provider: a.provider || null,
          model: a.model,
          preview: rowPreview({ failed: readFailed(a.metadata)?.message ?? (outage ? outageText(t, outage) : null), question: off ?? recap?.question, gist: recap?.gist, waiting: waiting?.title }),
          wakeAt: wake?.kind === "time" ? wake.at : null,
          bg: a.backgroundWork?.count ?? 0,
          lastAt: a.lastActivityAt,
          soft: openCount(a.metadata),
          softWaits: !!asked?.waits,
        };
      },
      sameLead,
    ) ?? NO_LEAD;
  return <RowView {...props} lead={lead} leadRef={agent} />;
}

/**
 * A thread: its mark, title and time on the first line; with previews on, two lines of what it
 * last said; then what it waits on and its project. Dense folds the preview away. Resting on one
 * that needs you, works or finished opens its peek; the list holds still while the pointer is on it.
 */
function RowView({ reference, c, fills, active, open, depth = 0, inbox = false, inProject = false, lead, leadRef = null }: RowProps & { lead: Lead; leadRef?: AgentRef | null }) {
  const t = useT();
  const ws = useWorkspace(reference);
  const roster = useContext(RosterContext);
  const stop = useStop(reference.key);
  const anchor = useRef<View>(null);
  // The row is one thing across a regrouping, so it glides to its new place (morph).
  const mark = useMemo(() => morphMark(`s-${reference.key}`), [reference.key]);
  const place = useCallback(
    (node: View | null) => {
      (anchor as { current: View | null }).current = node;
      mark(node);
    },
    [mark],
  );
  const pulse = usePulse(lead.id);
  const nudge = useNudge(leadRef);
  const children = roster.children.get(reference.key) ?? [];
  const ease = useEase("background-color", 140);
  // The meta line follows the preview as it folds, as the prototype's .45s collapse.
  const glide = useEase("margin-top", 450);
  const bucket = ws ? rowBucket(ws, lead.asks) : "rest";
  const working = bucket === "running";
  // Only a thread Faro watches, thinking or waiting with nothing running, can go quiet: wake RowView
  // once at the 60s stall threshold instead of re-rendering the entire row every second.
  const watched = working && !!pulse && !pulse.tool && lead.bg === 0;
  const [stallClockTick, setStallClockTick] = useState(() => Date.now());
  useEffect(() => {
    if (!roster.stallClock || !watched || !pulse?.lastOutputAt) return;
    const at = Date.parse(pulse.lastOutputAt);
    if (!Number.isFinite(at)) return;
    const waitMs = at + 60_000 - Date.now();
    if (waitMs <= 0) {
      setStallClockTick(Date.now());
      return;
    }
    const timer = setTimeout(() => setStallClockTick(Date.now()), waitMs);
    (timer as { unref?: () => void }).unref?.();
    return () => clearTimeout(timer);
  }, [roster.stallClock, watched, pulse?.lastOutputAt]);
  if (!ws) return null;
  // Top-level rows are filtered by the view. A child shows when it matches or its parent does, so
  // a matching worktree keeps its parent row (as context) without dragging in its siblings.
  if (roster.hits && depth > 0 && !roster.hits.has(reference.key) && !(ws.parentWorkspace && roster.hits.has(ws.parentWorkspace.key))) return null;
  // The same rule from the parent's side.
  const kids = roster.hits && !roster.hits.has(reference.key) ? children.filter((k) => roster.hits!.has(k.key)) : children;
  const selected = active?.key === reference.key;
  const title = rowTitle(ws, lead.title);
  const unread = workspaceUnread(ws);
  const failed = ws.indicator === "failed" || lead.reason === "error";
  const glyph = rowGlyph({ bucket, failed, unread, snoozed: roster.snoozed.has(reference.key) });
  const meta = rowMeta({ glyph, reason: lead.reason, asks: lead.asks, project: ws.projectDisplayName, inProject: inProject || depth > 0, branch: ws.kind === "worktree" ? ws.branch : null, diff: ws.diffStat });
  const lines = rowLines(roster.dense, lead.preview);
  const stall = !roster.stallClock ? null : stallOf({ working, known: !!pulse, lastOutputAt: pulse?.lastOutputAt ?? null, tool: pulse?.tool ?? null, toolSince: pulse?.toolSince ?? null, backgroundWork: lead.bg, now: Math.max(stallClockTick, Date.now()) });
  const stuck = stall?.kind === "stuck";
  const fresh = glyph === "unread" && !!lead.lastAt && Date.now() - Date.parse(lead.lastAt) < 3_000;
  const kind = peekKind({ glyph });
  const target: PeekTarget | null = kind && leadRef ? { key: reference.key, ref: leadRef, kind, anchor } : null;
  const state =
    glyph === "working"
      ? stuck
        ? t("no output for a minute")
        : t("working")
      : glyph === "failed"
        ? t("failed")
        : glyph === "needs"
          ? t("needs you")
          : glyph === "snoozed"
            ? t("snoozed")
            : unread
              ? t("unread")
              : t("idle");
  return (
    <View {...({ dataSet: { faroRow: reference.key } } as object)}>
      {/* The peek sits by this line alone, not by the worktrees under it. */}
      <View ref={place} collapsable={false}>
        <Pressable
          {...stop}
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${state}`}
          accessibilityState={{ selected }} aria-selected={selected}
          onPress={outer(() => {
            roster.hold.pressed();
            roster.peeks.close();
            open(reference);
          })}
          onHoverIn={() => {
            roster.hold.enter();
            roster.peeks.hoverRow(target, reference.key);
          }}
          onHoverOut={() => {
            roster.hold.leave();
            roster.peeks.leaveRow();
          }}
          style={(s) => [
            {
              paddingTop: 7,
              paddingBottom: 8,
              paddingLeft: (inProject ? 16 : 9) + depth * 14,
              paddingRight: 9,
              marginHorizontal: 8,
              borderRadius: corner(10),
              backgroundColor: selected ? fills.selected : (s as Hover).hovered ? fills.hover : "transparent",
            },
            ease,
          ]}
        >
          {(s) => {
            const hovered = !!(s as Hover).hovered;
            const actions = !inbox && (hovered || (roster.touch && selected));
            return (
              <>
                <View style={{ flexDirection: "row", alignItems: "center", height: 18, gap: 9 }}>
                  <View style={{ width: 14, height: 18, alignItems: "center", justifyContent: "center" }}>
                    <LeadMark glyph={glyph} lead={lead} c={c} look={roster.look} phase={pulse?.phase ?? null} stuck={stuck} fresh={fresh} seed={lead.id ?? reference.key} />
                  </View>
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      color: c.foreground,
                      fontSize: depth > 0 ? 12.5 : 13,
                      lineHeight: 18,
                      fontWeight: unread ? "600" : "500",
                      letterSpacing: -0.08,
                      fontFamily: SANS,
                    }}
                  >
                    <Marked text={title} ranges={roster.match?.ranges(title)} c={c} weight={unread ? "600" : "500"} />
                  </Text>
                  {actions ? (
                    <RowActions ws={ws} c={c} nudge={stuck ? nudge : undefined} />
                  ) : glyph === "snoozed" ? (
                    <WakeTime at={lead.wakeAt} c={c} />
                  ) : stall?.kind === "stuck" ? (
                    <StuckClock secs={stall.secs} since={pulse?.lastOutputAt ?? null} c={c} />
                  ) : (
                    <>
                      {lead.soft ? <SoftBadge c={c} n={lead.soft} waits={lead.softWaits} /> : null}
                      <RowClock since={rowSince(ws)} c={c} />
                    </>
                  )}
                  {/* A phone has no hover: the same peek opens from a button, present from the first frame. */}
                  {roster.touch && target ? <RowButton c={c} size={22} ink={faint(c)} icon="Eye" label={t("Peek")} onPress={() => roster.peeks.openFor(target)} /> : null}
                </View>
                {lead.preview ? (
                  <Collapse open={lines.preview} duration={450}>
                    <Text numberOfLines={2} style={{ marginTop: 2, marginLeft: 23, color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontFamily: SANS }}>
                      {lead.preview}
                    </Text>
                  </Collapse>
                ) : null}
                {meta ? <MetaLine meta={meta} gap={lines.metaGap} c={c} glide={glide} /> : null}
              </>
            );
          }}
        </Pressable>
      </View>
      {inbox ? null : kids.map((child) => <WorkspaceRow key={child.key} reference={child} c={c} fills={fills} active={active} open={open} depth={depth + 1} />)}
    </View>
  );
}

/**
 * A title with the letters the filter matched marked, as Linear and Raycast mark them, so a row
 * says why it is there. A nested Text names its font: on the web it would take the system's.
 */
function Marked({ text, ranges, c, weight }: { text: string; ranges: readonly Range[] | null | undefined; c: Colors; weight: "500" | "600" }) {
  if (!ranges?.length) return <>{text}</>;
  const mark = { fontFamily: SANS, fontWeight: weight, color: c.foreground, backgroundColor: alpha(c.accent, isLight(c.surface0) ? 0.2 : 0.32), borderRadius: 3 } as const;
  return (
    <>
      {splitByRanges(text, ranges).map((p, i) =>
        p.hit ? (
          <Text key={i} style={mark}>
            {p.text}
          </Text>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

/** "n older" under a long section, and "Show less" once it is open. */
export function MoreRow({ c, fills, label, onPress, inProject = false }: { c: Colors; fills: Fills; label: string; onPress: () => void; inProject?: boolean }) {
  const ease = useEase("background-color", 140);
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={6}
      onPress={onPress}
      style={(s) => [
        {
          height: 26,
          justifyContent: "center",
          marginHorizontal: 8,
          paddingLeft: (inProject ? 16 : 9) + 23,
          borderRadius: corner(7),
          backgroundColor: (s as Hover).hovered ? fills.hover : "transparent",
        },
        ease,
      ]}
    >
      {(s) => <Text style={{ color: (s as Hover).hovered ? c.foregroundMuted : faint(c), fontSize: 11.5, fontFamily: SANS }}>{label}</Text>}
    </Pressable>
  );
}
