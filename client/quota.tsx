/**
 * The quota meter in every composer: one thin bar for what is left on the plan that pays for the
 * composer's provider and model, its words in the tooltip. From 80% used it turns the warning colour and says
 * what is left in figures beside it, since a phone has no tooltip to hover. Register it with
 * `client.addComposerItem({ id: "quota", Component: QuotaItem })`.
 *
 * It reads the fleet snapshot the picker and Home share (memory, then disk) and asks again no faster than
 * Home does: every minute, never while the page is hidden. Nothing renders while the quota is unknown.
 */
import { useComposer, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Component, memo, useCallback, useMemo, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { QuotaInfo } from "../shared/router";
import { useEvery, useFleet } from "./data";
import { alpha } from "./kit";
import { planQuota, quotaLabel } from "./quota-math";

const WIDTH = 22;
const HEIGHT = 4;

/** A composer item has no business showing an error in the user's composer: a failure draws nothing. */
class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error("[faro] quota meter", error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Props are plain strings, so a keystroke in the prompt (which re-renders the item through
 * useComposer) stops here: this re-renders only when the model, the host or the fleet changes.
 */
const Meter = memo(function QuotaMeter({ hostId, provider, model, ink, warning, track }: { hostId: string; provider: string | null; model: string | null; ink: string; warning: string; track: string }) {
  const { fleet, refresh } = useFleet(hostId);
  useEvery(() => refresh(false), 60_000, [hostId]);
  const shown = useMemo(() => {
    const now = Date.now();
    const quota = planQuota(fleet?.quotas as readonly QuotaInfo[] | undefined, provider, model, now);
    return quota ? { quota, label: quotaLabel(quota, now) } : null;
  }, [fleet, provider, model]);
  // The web's own tooltip: the DOM node takes a title; native refs have no setAttribute and skip it.
  const label = shown?.label ?? "";
  const tip = useCallback((node: unknown) => (node as { setAttribute?: (name: string, value: string) => void } | null)?.setAttribute?.("title", label), [label]);
  if (!shown) return null;
  const { quota } = shown;
  return (
    <View ref={tip as never} accessible accessibilityRole="image" accessibilityLabel={shown.label} style={{ height: 28, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: WIDTH, height: HEIGHT, borderRadius: HEIGHT / 2, backgroundColor: track, overflow: "hidden" }}>
        <View style={{ width: Math.max(1, Math.round((WIDTH * quota.leftPct) / 100)), height: HEIGHT, borderRadius: HEIGHT / 2, backgroundColor: quota.warn ? warning : ink }} />
      </View>
      {quota.warn ? (
        <Text style={{ fontSize: 11, fontWeight: "600", color: warning, fontVariant: ["tabular-nums"] }}>{Math.max(0, Math.round(quota.leftPct))}%</Text>
      ) : null}
    </View>
  );
});

export function QuotaItem({ theme, host }: PluginComposerItemProps) {
  const { agent } = useComposer();
  const c = theme.colors;
  return (
    <Quiet>
      <Meter hostId={host.id} provider={agent.provider} model={agent.model} ink={c.foregroundMuted} warning={c.statusWarning} track={alpha(c.foreground, 0.14)} />
    </Quiet>
  );
}
