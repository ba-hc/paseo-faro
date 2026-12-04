import type { AgentRef, PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { copyText } from "@getpaseo/plugin/client/ui";
import { useState, type RefObject } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { unblockText } from "../../shared/mission";
import { BriefSection, OrderLog, OrderSuggestions, type Orders } from "../brief";
import { StateDot } from "../graph";
import { useT } from "../i18n";
import { enterSends } from "../logic";
import { Chevron, useFlash } from "../motion";
import { SANS, isLight, neutral, type Colors } from "../tokens";
import { Button, Enter, IconButton, Kbd, edge, edgeFade, raised } from "../ui";
import { CaptainReply, CaptainTile } from "./captain-parts";
import { CARD_R, QUICK_ORDERS } from "./helpers";

const WEB = Platform.OS === "web";

export type CaptainCardProps = {
  c: Colors;
  compact: boolean;
  touch: boolean;
  captain: { id: string; hostId: string } | null;
  captainKeys: string;
  status: string;
  captainWorking: boolean;
  busy: boolean;
  draft: string;
  fresh: boolean;
  tasteKeys: string[];
  orders: Orders;
  briefOn: boolean;
  briefOpen: boolean;
  skip: ReadonlySet<string>;
  resolved: number;
  crewCount: number | null;
  inputRef: RefObject<{ focus(): void } | null>;
  crewRef: RefObject<View | null>;
  resolvedRef: RefObject<View | null>;
  navigation: PluginScreenProps["navigation"];
  onSetDraft: (s: string) => void;
  onFocusCaptain: () => void;
  onOpenContract: () => void;
  onToggleFresh: () => void;
  onSubmit: () => void;
  onToggleBrief: () => void;
  onHoverBrief: (id: string | null) => void;
  onOpenBriefCard: (ref: AgentRef, anchor: RefObject<unknown>) => void;
  onOpenResolved: () => void;
  onOpenCrew: (rule: string | null) => void;
};

export function CaptainCard(p: CaptainCardProps) {
  const { c, compact, touch, captain, captainKeys, status, captainWorking, busy, draft, fresh, tasteKeys, orders, briefOn, briefOpen, skip, resolved, crewCount } = p;
  const t = useT();
  const k = neutral(isLight(c.surface0));
  const [inputW, setInputW] = useState(0);

  const quickOrders = (
    <>
      {QUICK_ORDERS.map((o) => (
        <Button
          key={o.label}
          c={c}
          size="xs"
          variant="secondary"
          icon={o.icon}
          label={t(o.label)}
          onPress={() => {
            p.onSetDraft(o.label === "Unblock" ? unblockText(tasteKeys) : o.text);
            p.onFocusCaptain();
          }}
        />
      ))}
      <Button c={c} size="xs" variant="secondary" icon="Flag" label={t("Mission")} tip={t("Plan a long task with milestones, limits and a checker")} onPress={p.onOpenContract} />
    </>
  );

  return (
    <Enter key="captain" delay={40} style={{ marginBottom: 14, zIndex: 5 }}>
      <View style={[raised(c), { borderRadius: CARD_R }]}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12, paddingTop: 10, paddingBottom: 10, paddingLeft: 12, paddingRight: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minWidth: 0, flexShrink: 1 }}>
            <CaptainTile />
            <View style={{ gap: 1, minWidth: 0, flexShrink: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600", fontFamily: SANS }}>{t("Captain")}</Text>
                {touch ? null : <Kbd c={c}>{captainKeys}</Kbd>}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}>
                <StateDot c={c} state={captainWorking || busy ? "work" : "idle"} size={6} />
                <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>
                  {status}
                </Text>
              </View>
            </View>
          </View>
          {compact ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              ref={edgeFade()}
              style={{ flexBasis: "100%", flexGrow: 1, marginLeft: -12, marginRight: -10 }}
              contentContainerStyle={{ gap: 4, paddingLeft: 12, paddingRight: 10 }}
            >
              {quickOrders}
            </ScrollView>
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, marginLeft: 6 }}>{quickOrders}</View>
          )}
          <View onLayout={(e) => setInputW(e.nativeEvent.layout.width)} style={{ flexDirection: "row", alignItems: "center", gap: 6, flexGrow: 1, flexBasis: 220, minWidth: 0, position: "relative" }}>
            <View
              style={{
                flex: 1,
                minWidth: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                minHeight: 36,
                paddingLeft: 11,
                paddingRight: 4,
                borderRadius: 10,
                backgroundColor: k.well,
                ...edge(`inset 0 0 0 1px ${k.line2}`),
              }}
            >
              <Icon name="Sparkles" size={14} color={c.accent} />
              <TextInput
                ref={p.inputRef as never}
                value={draft}
                onChangeText={orders.onChange}
                onFocus={orders.onFocus}
                onBlur={orders.onBlur}
                multiline
                numberOfLines={1}
                placeholder={t("Tell the captain: “merge #15”, “wait till Monday”…")}
                placeholderTextColor={c.foregroundMuted}
                accessibilityLabel={t("Task for the captain")}
                accessibilityHint={orders.open ? t("Orders are suggested below. Arrow keys choose, Tab fills, Enter runs.") : undefined}
                style={{ flex: 1, minWidth: 0, minHeight: 30, maxHeight: 120, paddingVertical: 6, color: c.foreground, fontSize: 12.5, lineHeight: 18, fontFamily: SANS, outlineWidth: 0, borderWidth: 0 }}
                onKeyPress={(event) => {
                  const native = event.nativeEvent as { key: string; shiftKey?: boolean };
                  if (orders.onKey(native)) {
                    event.preventDefault?.();
                    return;
                  }
                  if (enterSends(native, Platform.OS)) {
                    event.preventDefault?.();
                    p.onSubmit();
                  }
                }}
              />
              {draft.trim() ? (
                <>
                  {captain ? <Button c={c} size="xs" variant={fresh ? "accent" : "ghost"} label={t("New")} accessibilityLabel={t("Start a new captain")} onPress={p.onToggleFresh} /> : null}
                  <IconButton c={c} icon="ArrowUp" busy={busy} label={t("Send to captain")} filled size={24} disabled={busy} onPress={p.onSubmit} />
                </>
              ) : touch ? null : (
                <Kbd c={c}>Enter</Kbd>
              )}
            </View>
            {captain ? <IconButton c={c} icon="ArrowUpRight" label={t("Open captain")} size={28} onPress={() => p.navigation?.openAgent({ agentId: captain.id, serverId: captain.hostId })} /> : null}
            <OrderSuggestions c={c} orders={orders} width={Math.max(300, Math.min(460, inputW))} />
          </View>
        </View>
        <OrderLog c={c} orders={orders} onAdd={(rule) => p.onOpenCrew(rule)} />
        {briefOn ? (
          <BriefSection
            c={c}
            compact={compact}
            open={briefOpen}
            onToggle={p.onToggleBrief}
            skip={skip}
            resolved={resolved}
            crew={crewCount}
            onHover={p.onHoverBrief}
            onOpenCard={p.onOpenBriefCard}
            onResolved={p.onOpenResolved}
            onCrew={() => p.onOpenCrew(null)}
            resolvedRef={p.resolvedRef}
            crewRef={p.crewRef}
          />
        ) : null}
        {captain ? <CaptainReply agentRef={captain as AgentRef} c={c} inset={compact ? 12 : 56} /> : null}
      </View>
    </Enter>
  );
}
