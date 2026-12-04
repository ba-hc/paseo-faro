import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { useT } from "../i18n";
import { EASE_FLUID, R, SANS, agentBucket, isLight, neutral, type Colors, type Hover } from "../tokens";
import { IconButton, backdrop, edge, useReducedMotion } from "../ui";
import type { MissionActions } from "./helpers";

const WEB = Platform.OS === "web";
type CardAction = "critic" | "archive";

/** The actions an agent offers on the board and in the list, by its state. */
export function ActionButtons({ c, agent, actions, onBusy }: { c: Colors; agent: PluginAgentSnapshot; actions: MissionActions; onBusy?: (busy: boolean) => void }) {
  const t = useT();
  const [busy, setBusy] = useState<Partial<Record<CardAction, boolean>>>({});
  const busyRef = useRef<Partial<Record<CardAction, boolean>>>({});
  const any = Object.values(busy).some(Boolean);
  useEffect(() => onBusy?.(any), [any, onBusy]);
  const run = (key: CardAction, fn: () => void | Promise<void>) => {
    if (busyRef.current[key]) return;
    busyRef.current[key] = true;
    setBusy((b) => ({ ...b, [key]: true }));
    void Promise.resolve()
      .then(fn)
      .finally(() => {
        busyRef.current[key] = false;
        setBusy((b) => ({ ...b, [key]: false }));
      });
  };
  const bucket = agentBucket(agent);
  return (
    <>
      {actions.workspace ? <IconButton c={c} icon="FolderOpen" label={t("Open workspace")} size={26} onPress={() => actions.workspace?.(agent)} /> : null}
      {bucket !== "needs" ? (
        <IconButton c={c} icon="ShieldCheck" label={t("Critic")} size={26} busy={busy.critic} disabled={busy.critic} onPress={() => run("critic", () => actions.critic(agent))} />
      ) : null}
      {bucket === "running" && actions.link ? <IconButton c={c} icon="Link" label={t("Then…")} tip={t("Start another task when this one finishes")} size={26} onPress={() => actions.link?.(agent)} /> : null}
      <IconButton c={c} icon="AtSign" label={t("Mention to captain")} size={26} onPress={() => actions.mention(agent)} />
      {bucket === "rest" ? (
        <IconButton c={c} icon="Archive" label={t("Archive")} size={26} busy={busy.archive} disabled={busy.archive} onPress={() => run("archive", () => actions.archive(agent))} />
      ) : null}
    </>
  );
}

/** The actions over a card's corner while the pointer or focus is on it: a small glass capsule. */
export function ActionCapsule({ c, show, children, style }: { c: Colors; show: boolean; children: ReactNode; style: ViewStyle }) {
  const k = neutral(isLight(c.surface0));
  const reduce = useReducedMotion();
  const motion =
    WEB && !reduce
      ? ({ transitionProperty: "opacity, transform, visibility", transitionDuration: "180ms, 300ms, 180ms", transitionTimingFunction: `ease, ${EASE_FLUID}, linear` } as unknown as ViewStyle)
      : null;
  return (
    <View
      pointerEvents={show ? "auto" : "none"}
      accessibilityElementsHidden={!show}
      importantForAccessibility={show ? "auto" : "no-hide-descendants"}
      style={[
        {
          position: "absolute",
          zIndex: 2,
          flexDirection: "row",
          gap: 1,
          padding: 2,
          borderRadius: R.chip,
          backgroundColor: k.pop,
          ...edge(k.shadowPop),
          ...backdrop(c, 24),
          opacity: show ? 1 : 0,
          transform: [{ translateY: show ? 0 : -3 }, { scale: show ? 1 : 0.96 }],
          transformOrigin: "100% 0",
          ...(WEB ? { visibility: show ? "visible" : "hidden" } : null),
        } as ViewStyle,
        motion,
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** "Past 60 %": a fresh agent that reads a progress file thinks clearer than one this full. */
export function RestartHint({ c, agent, actions }: { c: Colors; agent: PluginAgentSnapshot; actions: MissionActions }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 7 }}>
      <Icon name="RefreshCw" size={12} color={c.foregroundMuted} />
      <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
        {t("Past 60%. A fresh agent would think clearer.")}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("Restart fresh")}
        disabled={busy}
        hitSlop={10}
        onPress={() => {
          setBusy(true);
          void actions.restart(agent).finally(() => setBusy(false));
        }}
        style={(s) => ({ opacity: busy ? 0.5 : (s as Hover).hovered ? 0.7 : 1 })}
      >
        <Text style={{ color: c.foreground, fontSize: 11.5, fontWeight: "600", fontFamily: SANS }}>{t("Restart fresh")}</Text>
      </Pressable>
    </View>
  );
}
