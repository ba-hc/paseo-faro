/**
 * The React side of a thread's lifecycle: the pressable row with its accessibility props, the thread a
 * row speaks for (derived, never stored), and Archive with an Undo. The rules themselves are in
 * lifecycle.ts so they can be tested without React.
 */
import { useAgent, useAgents, usePaseo, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, WorkspaceIndicator } from "@getpaseo/plugin";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { agentView } from "./data";
import { t } from "./i18n";
import { Btn, RADIUS, T, alpha, ring, type C } from "./kit";
import { activityOf, comparePhase, holdThenRun, seen, threadOf, type AgentFacts, type Thread } from "./lifecycle";

/** Counts and times stay the same width as they change. */
export const tnum: TextStyle = { fontVariant: ["tabular-nums"] };

/** Re-renders when anything is marked seen. */
export const useSeenVersion = (): number => useSyncExternalStore(seen.subscribe, seen.version, seen.version);

type PressState = { pressed: boolean; hovered?: boolean; focused?: boolean };

/**
 * kit's Row with what a screen reader needs: a role, the selected and expanded state, a label; and a
 * hover callback on the same element, so a row can reveal an action without a wrapper around it.
 */
export function PressRow({
  c,
  onPress,
  onHover,
  active,
  expanded,
  role = "button",
  label,
  style,
  children,
}: {
  c: C;
  onPress?: () => void;
  onHover?: (hovered: boolean) => void;
  /** The open row: drawn selected and announced as selected. */
  active?: boolean;
  /** A row that folds something: announced as expanded or collapsed. */
  expanded?: boolean;
  role?: "button" | "link" | "tab";
  label?: string;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      focusable={!!onPress}
      accessibilityState={{ ...(active !== undefined ? { selected: active } : {}), ...(expanded !== undefined ? { expanded } : {}) }}
      onPress={onPress}
      onHoverIn={onHover ? () => onHover(true) : undefined}
      onHoverOut={onHover ? () => onHover(false) : undefined}
      style={(state) => {
        const { pressed, hovered, focused } = state as PressState;
        return [
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            minHeight: 30,
            paddingHorizontal: 8,
            borderRadius: RADIUS - 2,
            backgroundColor: active ? alpha(c.foreground, 0.07) : pressed ? alpha(c.foreground, 0.08) : hovered && onPress ? alpha(c.foreground, 0.04) : "transparent",
          },
          ring(c, focused),
          style,
        ];
      }}
    >
      {children}
    </Pressable>
  );
}

// ── The thread a row speaks for ───────────────────────────────────────────────────────────────

const pickLead = (a: PluginAgentSnapshot) => ({
  key: a.ref.key,
  status: a.status,
  requiresAttention: a.requiresAttention,
  attentionReason: a.attentionReason,
  metadata: a.metadata,
  lastActivityAt: a.lastActivityAt,
  updatedAt: a.updatedAt,
  parentAgentId: a.parentAgentId,
});
type Lead = ReturnType<typeof pickLead>;
const sameLead = (x: Lead | null, y: Lead | null) =>
  x === y ||
  (!!x &&
    !!y &&
    x.key === y.key &&
    x.status === y.status &&
    x.requiresAttention === y.requiresAttention &&
    x.attentionReason === y.attentionReason &&
    x.metadata === y.metadata &&
    x.lastActivityAt === y.lastActivityAt &&
    x.updatedAt === y.updatedAt &&
    x.parentAgentId === y.parentAgentId);

/** How long a settled thread keeps its project in the sidebar's Projects list. */
export const FRESH_MS = 48 * 60 * 60_000;

/**
 * Whether a thread keeps its project in the sidebar's Projects list: anything not settled (it needs you,
 * works, failed or finished unread), or settled but asked something in the last 48 hours. Older settled
 * threads (yesterday's scheduled runs, last week's chats) leave the list; History and Search still have them.
 */
export const freshThread = (w: { indicator: WorkspaceIndicator; lastPromptAt: string | null; createdAt: string | null; statusEnteredAt: string | null }, now: number): boolean =>
  w.indicator !== "done" || (Date.parse(w.lastPromptAt ?? w.createdAt ?? w.statusEnteredAt ?? "") || 0) >= now - FRESH_MS;

const factsOf = (a: Lead): AgentFacts => ({ view: agentView(a), at: activityOf(a), seenAt: seen.get(a.key), topLevel: !a.parentAgentId });

/**
 * A workspace's phase from its agents (and Paseo's own indicator for it), plus the agent that decides it.
 * The agent shown is the most pressing one, so the order of a list never depends on the phase.
 */
export function useThread(wsRef: WorkspaceRef, indicator: WorkspaceIndicator): Thread & { lead: { key: string; at: number } | null } {
  useSeenVersion();
  const refs = useAgents({
    where: (a) => a.hostId === wsRef.hostId && a.workspaceId === wsRef.id && !a.background && a.status !== "closed",
    orderBy: (x, y) => comparePhase(factsOf(pickLead(x)), factsOf(pickLead(y))),
  });
  const lead = useAgent(refs[0] ?? "", pickLead, sameLead);
  const facts = lead ? factsOf(lead) : null;
  return { ...threadOf(indicator, facts ? [facts] : []), lead: lead && facts ? { key: lead.key, at: facts.at } : null };
}

// ── Archive with an Undo ──────────────────────────────────────────────────────────────────────

export type ArchiveState = "idle" | "undo" | "archiving";

/**
 * Archive that waits five seconds with an Undo before it calls Paseo. If the row goes away first (the
 * project folds, the list changes) the archive still happens at once: it was shown as done. The timer
 * never outlives the row.
 */
export function useUndoArchive(wsRef: WorkspaceRef | null): { state: ArchiveState; begin: () => void; undo: () => void } {
  const paseo = usePaseo();
  const toast = useToast();
  const [state, setState] = useState<ArchiveState>("idle");
  const alive = useRef(true);
  const latest = useRef({ wsRef, paseo, toast });
  latest.current = { wsRef, paseo, toast };
  const hold = useRef<ReturnType<typeof holdThenRun> | null>(null);
  hold.current ??= holdThenRun(() => {
    const { wsRef: ref, paseo: api, toast: toasts } = latest.current;
    if (!ref) {
      if (alive.current) setState("idle");
      return;
    }
    if (alive.current) setState("archiving");
    void api.workspaces
      .ref(ref)
      .archive()
      .catch((e: unknown) => {
        toasts.error(e instanceof Error ? e.message : String(e));
        if (alive.current) setState("idle");
      });
  });
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      hold.current?.flush();
    };
  }, []);
  return {
    state,
    begin: () => void (wsRef && hold.current?.start() && setState("undo")),
    undo: () => void (hold.current?.cancel() && setState("idle")),
  };
}

/** What a row shows while its archive waits: "Archived" and, until Paseo is called, Undo. */
export function ArchivedRow({ c, state, onUndo, inset = 12 }: { c: C; state: ArchiveState; onUndo: () => void; inset?: number }) {
  return (
    <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28, paddingLeft: inset, paddingRight: 8 }}>
      <T c={c} size="small" muted lines={1} style={{ flex: 1 }}>
        {t("Archived")}
      </T>
      {state === "undo" ? <Btn c={c} compact label={t("Undo")} onPress={onUndo} /> : null}
    </View>
  );
}
