import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { AgentRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { clockOf, pairKey } from "../../shared/mission";
import { AnswerCard } from "../answer";
import { SectionLabel, StateDot } from "../graph";
import { useT } from "../i18n";
import type { Pair } from "../mission-data";
import { useFocusOf, useMission } from "../mission-peek";
import type { PeekTarget } from "../peek";
import { R, SANS, alpha, isLight, neutral, type Colors } from "../tokens";
import { Button, Enter, Kbd, liquid, useFlip } from "../ui";
import { CARD_R } from "./helpers";
import { Ring } from "../mission-chips";

export function Lane({ c, state, title, count, tools, below, wide, children }: { c: Colors; state: "work" | "done"; title: string; count: number; tools?: ReactNode; below?: ReactNode; wide: boolean; children: ReactNode }) {
  const k = neutral(isLight(c.surface0));
  const flip = useFlip();
  return (
    <View
      ref={flip}
      style={{
        flexGrow: wide ? 1 : 0,
        flexBasis: wide ? 0 : "auto",
        minWidth: 0,
        alignSelf: wide ? "flex-start" : "stretch",
        backgroundColor: k.well,
        borderRadius: CARD_R,
        padding: 6,
        gap: 6,
        minHeight: 120,
      }}
    >
      <View style={{ paddingLeft: 8, paddingRight: 2 }}>
        <SectionLabel c={c} height={32} lead={<StateDot c={c} state={state} />} label={title} count={count} trailing={tools} />
      </View>
      {below}
      {children}
    </View>
  );
}

export const NeedCell = memo(function NeedCell({ agentRef, c, cell, minWidth, delay, touch, compact, onOpen, first }: { agentRef: AgentRef; c: Colors; cell: number; minWidth: number; delay: number; touch: boolean; compact: boolean; onOpen: (agent: PluginAgentSnapshot) => void; first: boolean }) {
  const mission = useMission();
  const focusMark = useFocusOf(agentRef.id);
  const anchor = useRef<View | null>(null);
  const target = useMemo<PeekTarget>(() => ({ key: `grid:${agentRef.key}`, ref: agentRef, kind: "ask", anchor }), [agentRef.key]);
  const { register } = mission;
  useEffect(() => {
    register(agentRef.id, target);
    return () => register(agentRef.id, null);
  }, [register, agentRef.id, target]);
  return (
    <Enter delay={delay} style={cell ? { width: cell } : { flexGrow: 1, flexBasis: minWidth, minWidth: 0 }}>
      <View ref={anchor}>
        <AnswerCard agentRef={agentRef} c={c} touch={touch} compact={compact} onOpen={onOpen} keys={first && !touch} />
        <Ring c={c} on={focusMark === "kb"} radius={CARD_R} />
        <Ring c={c} on={focusMark === "hover"} soft radius={CARD_R} />
      </View>
    </Enter>
  );
});

export function PairsStrip({ c, pairs, nameOf, busy, onCoordinate }: { c: Colors; pairs: readonly Pair[]; nameOf: (id: string) => string; busy: string | null; onCoordinate: (pair: Pair) => void }) {
  const t = useT();
  const k = neutral(isLight(c.surface0));
  if (!pairs.length) return null;
  return (
    <View style={{ gap: 2, marginBottom: 14, padding: 6, borderRadius: CARD_R, backgroundColor: k.well }}>
      {pairs.map((p) => {
        const key = pairKey(p.a, p.b);
        return (
          <View key={key} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 36, paddingHorizontal: 8 }}>
            <Icon name="Files" size={14} color={p.co ? c.foregroundMuted : c.statusWarning} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: 12.5, fontFamily: SANS }}>
              <Text style={{ fontWeight: "600" }}>{nameOf(p.a)}</Text>
              {" ↔ "}
              <Text style={{ fontWeight: "600" }}>{nameOf(p.b)}</Text>
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, flexShrink: 1, minWidth: 0 }}>
              {p.files.slice(0, 3).map((f) => (
                <View key={f} style={{ paddingHorizontal: 6, height: 20, justifyContent: "center", borderRadius: 5, backgroundColor: alpha(c.foreground, 0.07) }}>
                  <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 11, fontFamily: "monospace" }}>
                    {f.split("/").pop()}
                  </Text>
                </View>
              ))}
              {p.files.length > 3 ? <Text style={{ color: c.foregroundMuted, fontSize: 11.5, alignSelf: "center", fontFamily: SANS }}>{`+${p.files.length - 3}`}</Text> : null}
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`${t("since")} ${clockOf(p.at)}`}</Text>
            <View style={{ flex: 1 }} />
            {p.co ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Icon name="CircleCheck" size={13} color={c.statusSuccess} />
                <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("Coordinated")}</Text>
              </View>
            ) : (
              <Button c={c} size="xs" variant="secondary" icon="ArrowLeftRight" label={t("Coordinate")} tip={t("Each one gets a note with the other's files.")} busy={busy === key} disabled={busy === key} onPress={() => onCoordinate(p)} />
            )}
          </View>
        );
      })}
    </View>
  );
}

export function KeyHint({ c, board, bottom }: { c: Colors; board: boolean; bottom: number }) {
  const t = useT();
  const Item = ({ keys, label }: { keys: string[]; label: string }) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {keys.map((x) => (
        <Kbd key={x} c={c}>
          {x}
        </Kbd>
      ))}
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{label}</Text>
    </View>
  );
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom, alignItems: "center", paddingHorizontal: 16 }}>
      <Enter>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[liquid(c, "fill", 24), { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "center", gap: 14, minHeight: 36, paddingHorizontal: 14, paddingVertical: 6, borderRadius: R.float }]}>
          <Item keys={["↑", "↓"]} label={t("move")} />
          {board ? <Item keys={["←", "→"]} label={t("lanes")} /> : null}
          <Item keys={["Space"]} label={t("look")} />
          <Item keys={["↵"]} label={t("open")} />
          <Item keys={["Esc"]} label={t("done")} />
        </View>
      </Enter>
    </View>
  );
}
