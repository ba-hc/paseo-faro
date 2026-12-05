/**
 * The model picker. It opens with whatever the fleet cache holds (memory, then disk) and refreshes in
 * the background; typing filters, arrows move, Enter picks, Escape closes. Auto is always first.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { DEFAULT_WORKHORSES, faroSettings } from "../shared/contracts";
import { VENDOR_LABEL, currentLanes, healthByProvider, subscriptionOf, usableLanes, type Lane, type OpencodeScope } from "../shared/router";
import type { SpendPolicy } from "../shared/prices";
import { AUTO, rememberLane, useFleet, usePrefs, type ModelChoice } from "./data";
import { t } from "./i18n";
import { FONT, Ico, MenuItem, Popover, T, alpha, canHover, isWeb, type C } from "./kit";

export type PickerLane = Lane & { pct: number | null; name: string };

/** A phone-sized layout, or a screen with no pointer that can hover (a tablet's browser, the native apps). */
const touchy = (compact: boolean): boolean => compact || !canHover;

/** iOS zooms the page into a text field under 16 px: on a compact or touch layout an input is at least that. */
export const inputSize = (compact: boolean, base: number): number => (touchy(compact) ? Math.max(16, base) : base);

/** Lanes the router may use on this host, with the quota left on each one's subscription. `ready`: the host's lanes are known. */
export function useLanes(hostId: string): { lanes: PickerLane[]; ready: boolean; refresh: (force?: boolean) => void } {
  const { fleet, refresh } = useFleet(hostId);
  const settings = useSettings(faroSettings);
  const values = settings.status === "ready" ? settings.values : null;
  const lanes = useMemo(() => {
    if (!fleet) return [];
    const usable = currentLanes(
      usableLanes(fleet.providers as never, {
        opencode: (values?.routeOpencode ?? "go") as OpencodeScope,
        blocked: values?.routeBlocked ?? [],
        spend: (values?.routeSpend ?? "cheap") as SpendPolicy,
      }),
      values?.routeWorkhorses ?? [...DEFAULT_WORKHORSES],
    );
    const health = healthByProvider(fleet.quotas as never, Date.now());
    return usable.map((lane) => {
      const h = health.get(subscriptionOf(lane.provider)) ?? health.get(lane.provider);
      return { ...lane, pct: h && !h.problem ? Math.round(h.remaining * 100) : null, name: lane.modelLabel ?? lane.providerLabel };
    });
  }, [fleet, values?.routeOpencode, values?.routeSpend, values?.routeBlocked, values?.routeWorkhorses]);
  return { lanes, ready: !!fleet, refresh };
}

/**
 * The remembered choice, if this host still offers it. A lane the host no longer lists (another machine, a model
 * since replaced or switched off, a spend rule that now hides it) falls back to Auto, and an effort the lane no
 * longer has to the lane's default. Until the host's lanes are known nothing can be checked, so the choice stays.
 */
export function usableChoice(choice: ModelChoice, lanes: ReadonlyArray<Pick<Lane, "key" | "thinkingOptions" | "defaultThinking">>, ready: boolean): ModelChoice {
  if (choice.kind === "auto" || !ready) return choice;
  const lane = lanes.find((l) => l.key === choice.key);
  if (!lane) return AUTO;
  if (choice.thinking && !lane.thinkingOptions.includes(choice.thinking)) return { ...choice, thinking: lane.defaultThinking ?? null };
  return choice;
}

export function choiceLabel(choice: ModelChoice, autoHint: string | null): string {
  if (choice.kind === "auto") return autoHint ? `${t("Auto")} · ${autoHint}` : t("Auto");
  return choice.thinking ? `${choice.label} · ${choice.thinking}` : choice.label;
}

type Item = { id: string; kind: "auto" } | { id: string; kind: "lane"; lane: PickerLane; group: string };

function matches(lane: PickerLane, words: string[]): boolean {
  if (!words.length) return true;
  const hay = `${lane.name} ${lane.providerLabel} ${lane.key} ${VENDOR_LABEL[lane.vendor] ?? lane.vendor}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

export function ModelPicker({
  c,
  hostId,
  open,
  onClose,
  value,
  onChange,
  autoHint,
  side = "top",
  compact = false,
}: {
  c: C;
  hostId: string;
  open: boolean;
  onClose: () => void;
  value: ModelChoice;
  onChange: (next: ModelChoice) => void;
  autoHint: string | null;
  side?: "top" | "bottom";
  /** The screen's `layout.compact`: a bottom sheet instead of the anchored popover, 16 px search text, no autofocus. */
  compact?: boolean;
}) {
  return (
    <Popover c={c} open={open} onClose={onClose} side={side} width={360} sheet={compact}>
      {open ? <PickerBody c={c} hostId={hostId} onClose={onClose} value={value} onChange={onChange} autoHint={autoHint} compact={compact} /> : null}
    </Popover>
  );
}

function PickerBody({ c, hostId, onClose, value, onChange, autoHint, compact }: { c: C; hostId: string; onClose: () => void; value: ModelChoice; onChange: (next: ModelChoice) => void; autoHint: string | null; compact: boolean }) {
  const { lanes, refresh } = useLanes(hostId);
  const recent = usePrefs().recent;
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [effortFor, setEffortFor] = useState<string | null>(value.kind === "lane" ? value.key : null);
  const inputRef = useRef<{ focus(): void } | null>(null);
  // The row under the arrow cursor, kept in view as the keys move it down or up a list that scrolls.
  const cursorRow = useRef<unknown>(null);

  useEffect(() => {
    refresh(false);
    // On a touch screen the keyboard would cover the list the moment it opens: tap the field to type.
    if (touchy(compact)) return;
    const id = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(id);
  }, []);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const items = useMemo(() => {
    const out: Item[] = [];
    if (!words.length || t("Auto").toLowerCase().includes(words[0]!)) out.push({ id: "auto", kind: "auto" });
    const seen = new Set<string>();
    if (!words.length) {
      for (const key of recent) {
        const lane = lanes.find((l) => l.key === key);
        if (lane) {
          out.push({ id: `r:${key}`, kind: "lane", lane, group: t("Recent") });
          seen.add(key);
        }
      }
    }
    for (const lane of lanes) {
      if (seen.has(lane.key) || !matches(lane, words)) continue;
      out.push({ id: lane.key, kind: "lane", lane, group: lane.providerLabel });
    }
    return out;
  }, [lanes, recent, query]);

  useEffect(() => setCursor(0), [query]);

  useEffect(() => {
    if (!isWeb) return;
    (cursorRow.current as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: "nearest" });
  }, [cursor, items]);

  const pick = (item: Item | undefined, thinking?: string | null) => {
    if (!item) return;
    if (item.kind === "auto") onChange({ kind: "auto" });
    else {
      rememberLane(item.lane.key);
      onChange({ kind: "lane", key: item.lane.key, label: item.lane.name, thinking: thinking !== undefined ? thinking : (item.lane.defaultThinking ?? null) });
    }
    onClose();
  };

  const onKey = (e: { nativeEvent: { key: string; isComposing?: boolean }; preventDefault?: () => void }) => {
    const k = e.nativeEvent.key;
    // Keys that steer an input method's candidates are not ours.
    if (e.nativeEvent.isComposing) return;
    if (k === "ArrowDown") {
      e.preventDefault?.();
      setCursor((i) => Math.min(items.length - 1, i + 1));
    } else if (k === "ArrowUp") {
      e.preventDefault?.();
      setCursor((i) => Math.max(0, i - 1));
    } else if (k === "Enter") {
      e.preventDefault?.();
      pick(items[cursor]);
    }
  };

  const focusedLane = (() => {
    const it = items[cursor];
    if (it?.kind === "lane") return it.lane;
    return effortFor ? (lanes.find((l) => l.key === effortFor) ?? null) : null;
  })();

  let lastGroup = "";
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, height: 34, borderBottomWidth: 1, borderBottomColor: c.border, marginBottom: 4 }}>
        <Ico name="Search" size={14} color={c.foregroundMuted} />
        <TextInput
          ref={inputRef as never}
          value={query}
          onChangeText={setQuery}
          onKeyPress={onKey as never}
          placeholder={t("Search models")}
          placeholderTextColor={c.foregroundMuted}
          style={{ flex: 1, color: c.foreground, fontSize: inputSize(compact, FONT.base), outlineStyle: "none", paddingVertical: 6 } as never}
        />
      </View>
      <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled">
        {items.map((item, i) => {
          if (item.kind === "auto") {
            return (
              <View key="auto" ref={(i === cursor ? cursorRow : undefined) as never}>
                <MenuItem
                  c={c}
                  icon="Sparkles"
                  label={autoHint ? `${t("Auto")} · ${autoHint}` : t("Auto")}
                  hint={t("Picks the model per task from your quota")}
                  selected={value.kind === "auto"}
                  active={i === cursor}
                  onPress={() => pick(item)}
                />
              </View>
            );
          }
          const header = item.group !== lastGroup ? item.group : null;
          lastGroup = item.group;
          const lane = item.lane;
          const selected = value.kind === "lane" && value.key === lane.key && !item.id.startsWith("r:");
          return (
            <View key={item.id}>
              {header ? (
                <T c={c} size="tiny" weight="600" muted style={{ paddingHorizontal: 8, paddingTop: 8, paddingBottom: 2, textTransform: "uppercase", letterSpacing: 0.6 }}>
                  {header}
                </T>
              ) : null}
              <View ref={(i === cursor ? cursorRow : undefined) as never}>
                <MenuItem
                  c={c}
                  label={lane.name}
                  selected={selected}
                  active={i === cursor}
                  onPress={() => pick(item)}
                  trailing={<Quota c={c} pct={lane.pct} />}
                />
              </View>
            </View>
          );
        })}
        {!items.length ? (
          <T c={c} muted style={{ padding: 10 }}>
            {t("No match")}
          </T>
        ) : null}
      </ScrollView>
      {focusedLane && focusedLane.thinkingOptions.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 6, marginTop: 4, paddingHorizontal: 4 }}>
          {focusedLane.thinkingOptions.map((opt) => {
            const on = value.kind === "lane" && value.key === focusedLane.key ? value.thinking === opt : focusedLane.defaultThinking === opt;
            return (
              <Effort
                key={opt}
                c={c}
                label={opt}
                on={on}
                onPress={() => {
                  setEffortFor(focusedLane.key);
                  pick({ id: focusedLane.key, kind: "lane", lane: focusedLane, group: "" }, opt);
                }}
              />
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function Quota({ c, pct }: { c: C; pct: number | null }) {
  if (pct == null) return null;
  const color = pct > 40 ? c.foregroundMuted : pct > 15 ? c.statusWarning : c.statusDanger;
  return (
    <T c={c} size="tiny" color={color}>
      {t("{pct}% left", { pct })}
    </T>
  );
}

function Effort({ c, label, on, onPress }: { c: C; label: string; on: boolean; onPress: () => void }) {
  return (
    <View style={{ borderRadius: 6, overflow: "hidden" }}>
      <MenuItem c={c} label={label} onPress={onPress} active={on} lead={<View style={{ width: 0 }} />} trailing={on ? <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: alpha(c.accent, 1) }} /> : undefined} />
    </View>
  );
}
