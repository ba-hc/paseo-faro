import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { CHECKPOINT_META, GUARD_DONE_META, guardAction, readGuardDone, type guardCard } from "../shared/contracts";
import { useT } from "./i18n";
import { openAgent } from "./nav";
import { MONO, SANS, T, isLight, neutral, type Colors } from "./tokens";
import { Button, Card, IconButton, Resolved, ring, useArm } from "./ui";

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
  if (used || dismissed || stale) {
    // Handled here or elsewhere: the green row says so. Waved off or moved past: one quiet line.
    if (used) {
      return (
        <View style={[COLUMN, { paddingVertical: 4 }]}>
          <Resolved c={c} icon={look.icon} label={t("{title} · handled", { title: d.title })} />
        </View>
      );
    }
    return (
      <View style={[COLUMN, { paddingVertical: 2 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 4, opacity: 0.7 }}>
          <Icon name={look.icon} size={12} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {dismissed ? t("{title} · dismissed", { title: d.title }) : d.title}
          </Text>
        </View>
      </View>
    );
  }
  // Two agents on the same files is news, not trouble: a neutral well. A loop or a stuck thread is amber.
  const same = d.variant === "overlap";
  const k = neutral(isLight(c.surface0));
  return (
    <View style={[COLUMN, { paddingVertical: 6 }]}>
      <Card
        c={c}
        tone={same ? undefined : c.statusWarning}
        padded={false}
        style={{ flexDirection: "row", gap: 12, paddingVertical: 12, paddingLeft: 14, paddingRight: 36, ...(same ? { backgroundColor: k.well, ...ring(k.line2) } : null) }}
      >
        <View style={{ paddingTop: 1 }}>
          <Icon name={look.icon} size={18} color={same ? c.foregroundMuted : c.statusWarning} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: c.foreground, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{d.title}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 19, fontFamily: SANS, marginTop: 2 }}>{d.body}</Text>
          {d.files.length ? (
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 11.5, lineHeight: 16, fontFamily: MONO, marginTop: 4 }}>
              {d.files.join("  ·  ")}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
            {look.actions.map(([key, label, primary]) => {
              const rewinding = key === "rewind" && arming;
              return (
                <Button
                  key={key}
                  c={c}
                  size="sm"
                  variant={primary ? "primary" : "secondary"}
                  armed={rewinding}
                  label={rewinding ? t("Tap again to rewind") : t(label)}
                  busy={busy === key}
                  disabled={!!busy && busy !== key}
                  onPress={() => void run(key)}
                />
              );
            })}
            {d.otherId && same ? <Button c={c} size="sm" variant="secondary" label={t("Open other")} accessibilityLabel={t("Open the other agent")} onPress={() => openAgent(d.otherId!, host.id)} /> : null}
            {arming ? <Button c={c} size="sm" variant="ghost" label={t("Cancel")} accessibilityLabel={t("Cancel rewind")} onPress={disarm} /> : null}
          </View>
        </View>
        <View style={{ position: "absolute", top: 8, right: 8 }}>
          <IconButton c={c} icon="X" size={24} label={t("Dismiss")} tip={t("Dismiss: a false alarm")} disabled={!!busy} onPress={() => void dismiss()} />
        </View>
      </Card>
    </View>
  );
}
