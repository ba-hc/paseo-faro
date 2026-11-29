import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { z } from "zod";
import { CHECKPOINT_META, GUARD_DONE_META, guardAction, readGuardDone, type guardCard } from "../shared/contracts";
import { useT } from "./i18n";
import { openAgent } from "./nav";
import { MONO, R, SANS, alpha, type Colors, type Hover } from "./tokens";
import { IconButton, PixelLoader, Sheen, edge, glass, haloGlass, listGlass, useArm } from "./ui";

/** A dismissed card sits in the same list as acted-on ones, marked apart so it reads "dismissed". */
const dismissMark = (at: string) => `x:${at}`;

const COLUMN = { width: "100%" as const, maxWidth: 760, alignSelf: "center" as const, paddingHorizontal: 8 };

type Action = "premise" | "rethink" | "escalate" | "coordinate" | "rewind";

const LOOK = {
  thrash: { icon: "RefreshCcw", actions: [["premise", "Attack the premise", true], ["rethink", "Stop and rethink", false], ["rewind", "Rewind last turn", false]] },
  escalate: { icon: "CircleArrowUp", actions: [["escalate", "Escalate with current diff", true]] },
  overlap: { icon: "GitMerge", actions: [["coordinate", "Coordinate", true]] },
} as const satisfies Record<string, { icon: string; actions: ReadonlyArray<readonly [Action, string, boolean]> }>;

/**
 * A quiet card when an agent loops, a thread is stuck, or two agents edit the same files. It folds
 * once used or once the agent runs again, so it never nags.
 */
export function GuardCard({ item, theme, agentId, host }: PluginTimelineItemProps<z.output<typeof guardCard>>) {
  const c: Colors = theme.colors;
  const d = item.data;
  const t = useT();
  const act = useRpc(guardAction);
  const toast = useToast();
  const [busy, setBusy] = useState<Action | null>(null);
  /** This client acted; the daemon's mark on the agent says the same to every other view. */
  const [usedHere, setUsedHere] = useState(false);
  /** A false alarm waved off here; the mark on the agent keeps it folded after a reload. */
  const [dismissedHere, setDismissedHere] = useState(false);
  /** Rewind resets tracked files, so it asks for a second tap, and disarms itself after 5 s. */
  const { armed: arming, arm, disarm } = useArm();
  // Folded once acted on (here or anywhere), or once a later turn moved past the card: it is
  // running, or took a checkpoint after the card was added. (lastActivityAt can't tell: Faro's
  // own metadata writes move it too.)
  const state = useAgent(
    agentId,
    (a) => {
      const meta = a.metadata as Record<string, unknown> | null | undefined;
      const cp = meta?.[CHECKPOINT_META] as { at?: unknown } | null | undefined;
      const marks = readGuardDone(meta?.[GUARD_DONE_META]);
      return {
        stale: a.status === "running" || (typeof cp?.at === "string" && cp.at > d.at),
        done: marks.includes(d.at),
        dismissed: marks.includes(dismissMark(d.at)),
      };
    },
    (x, y) => x === y || (!!x && !!y && x.stale === y.stale && x.done === y.done && x.dismissed === y.dismissed),
  );
  const used = usedHere || !!state?.done;
  const dismissed = !used && (dismissedHere || !!state?.dismissed);
  const stale = !!state?.stale;
  const look = LOOK[d.variant];
  /** The daemon writes the mark, in line with the marks its buttons write, so neither drops the other. */
  const dismiss = async () => {
    setDismissedHere(true);
    try {
      const r = await act({ agentId, action: "dismiss", at: d.at });
      if (!r.ok) throw new Error(r.message);
    } catch (e) {
      setDismissedHere(false);
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  const run = async (action: Action) => {
    if (action === "rewind" && !arming) {
      arm();
      return;
    }
    disarm();
    setBusy(action);
    try {
      const result = await act({ agentId, action, otherId: d.otherId, at: d.at });
      if (result.ok) {
        toast.show(result.message);
        setUsedHere(true);
        if (result.agentId) openAgent(result.agentId, host.id);
      } else toast.error(result.message);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const g = glass(c);
  if (used || dismissed || stale) {
    return (
      <View style={[COLUMN, { paddingVertical: 2 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 4, opacity: 0.7 }}>
          <Icon name={look.icon} size={12} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {used ? t("{title} · handled", { title: d.title }) : dismissed ? t("{title} · dismissed", { title: d.title }) : d.title}
          </Text>
        </View>
      </View>
    );
  }
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <View style={[haloGlass(c, c.statusWarning), { borderRadius: R.card, padding: 12, gap: 8, overflow: "hidden" }]}>
        <Sheen c={c} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {/* The amber lives in the badge and a faint halo: the card is glass like its neighbours, so it stays quiet. */}
          <View style={{ width: 22, height: 22, borderRadius: R.badge, backgroundColor: alpha(c.statusWarning, 0.16), alignItems: "center", justifyContent: "center" }}>
            <Icon name={look.icon} size={13} color={c.statusWarning} />
          </View>
          <Text style={{ flex: 1, color: c.foreground, fontSize: 12.5, fontWeight: "600", fontFamily: SANS }}>{d.title}</Text>
          {d.otherId && d.variant === "overlap" ? (
            <Pressable accessibilityRole="link" accessibilityLabel={t("Open the other agent")} onPress={() => openAgent(d.otherId!, host.id)}>
              <Text style={{ color: c.accent, fontSize: 11.5, fontFamily: SANS }}>{t("Open other")}</Text>
            </Pressable>
          ) : null}
          <IconButton c={c} icon="X" size={24} label={t("Dismiss")} tip={t("Dismiss: a false alarm")} disabled={!!busy} onPress={() => void dismiss()} />
        </View>
        <Text style={{ color: c.foregroundMuted, fontSize: 12.5, lineHeight: 17, fontFamily: SANS }}>{d.body}</Text>
        {d.files.length ? (
          <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: MONO }}>
            {d.files.join("  ·  ")}
          </Text>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {look.actions.map(([key, label, primary]) => {
            const text = key === "rewind" && arming ? t("Tap again to rewind") : t(label);
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityLabel={text}
                disabled={!!busy}
                onPress={() => void run(key)}
                style={(s) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  height: 28,
                  paddingHorizontal: 11,
                  borderRadius: R.chip,
                  backgroundColor: primary ? c.accent : (s as Hover).hovered ? g.fill : "transparent",
                  ...edge(primary ? null : key === "rewind" && arming ? c.statusDanger : g.edge),
                  opacity: busy && busy !== key ? 0.5 : 1,
                })}
              >
                {busy === key ? <PixelLoader color={primary ? c.accentForeground : c.foregroundMuted} size={2} /> : null}
                <Text style={{ color: primary ? c.accentForeground : key === "rewind" && arming ? c.statusDanger : c.foreground, fontSize: 12, fontWeight: "500", fontFamily: SANS }}>{text}</Text>
              </Pressable>
            );
          })}
          {arming ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Cancel rewind")}
              onPress={disarm}
              style={{ height: 28, paddingHorizontal: 11, borderRadius: R.chip, justifyContent: "center" }}
            >
              <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Cancel")}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}
