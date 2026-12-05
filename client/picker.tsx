/**
 * The model picker. It opens with whatever the fleet cache holds (memory, then disk) and refreshes in
 * the background; typing filters, arrows move, Enter picks, Escape closes. Auto is always first.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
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
    <Popover c={c} open={open} onClose={onClose} side={side} width={380} sheet={compact}>
      {open ? <PickerBody c={c} hostId={hostId} onClose={onClose} value={value} onChange={onChange} autoHint={autoHint} compact={compact} /> : null}
    </Popover>
  );
}

function PickerBody({ c, hostId, onClose, value, onChange, autoHint, compact }: { c: C; hostId: string; onClose: () => void; value: ModelChoice; onChange: (next: ModelChoice) => void; autoHint: string | null; compact: boolean }) {
  const { lanes, refresh } = useLanes(hostId);
  // Recent is read once per open: picking a model must not move rows under the pointer.
  const savedRecent = usePrefs().recent;
  const [recent] = useState(savedRecent);
  const [query, setQuery] = useState("");
  // Null until the pointer or the keys move it: then it sits on the current choice.
  const [cursorAt, setCursor] = useState<number | null>(null);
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
    // Recent only helps in a long list, and never while searching.
    if (!words.length && lanes.length > 6) {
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

  const selectedIndex = items.findIndex((it) => (value.kind === "auto" ? it.kind === "auto" : it.kind === "lane" && it.lane.key === value.key));
  const cursor = cursorAt ?? Math.max(0, selectedIndex);

  // A search puts the cursor on its first match; clearing it, back on the current choice.
  useEffect(() => {
    setCursor(words.length ? 0 : null);
  }, [query]);

  useEffect(() => {
    if (!isWeb) return;
    (cursorRow.current as { scrollIntoView?: (o: object) => void } | null)?.scrollIntoView?.({ block: "nearest" });
  }, [cursor, items]);

  const laneChoice = (lane: PickerLane, thinking?: string | null): ModelChoice => ({
    kind: "lane",
    key: lane.key,
    label: lane.name,
    thinking: thinking !== undefined ? thinking : value.kind === "lane" && value.key === lane.key ? value.thinking : (lane.defaultThinking ?? null),
  });

  /** Picks and closes: Enter, a model without levels, or a level. */
  const pick = (item: Item | undefined, thinking?: string | null) => {
    if (!item) return;
    if (item.kind === "auto") onChange({ kind: "auto" });
    else {
      rememberLane(item.lane.key);
      onChange(laneChoice(item.lane, thinking));
    }
    onClose();
  };

  // A model with levels stays open on click: its levels, below the list, are one more click.
  const choose = (item: Item, i: number) => {
    if (item.kind !== "lane" || item.lane.thinkingOptions.length <= 1) return pick(item);
    rememberLane(item.lane.key);
    onChange(laneChoice(item.lane));
    setCursor(i);
  };

  const cursorItem = items[cursor];
  const focusedLane: PickerLane | null =
    cursorItem?.kind === "lane" ? cursorItem.lane : value.kind === "lane" ? (lanes.find((l) => l.key === value.key) ?? null) : null;
  const levels = focusedLane?.thinkingOptions ?? [];
  const levelOf = (lane: PickerLane): string | null => (value.kind === "lane" && value.key === lane.key ? value.thinking : (lane.defaultThinking ?? null));

  const stepLevel = (dir: 1 | -1) => {
    if (!focusedLane || levels.length <= 1) return;
    const cur = levels.indexOf(levelOf(focusedLane) ?? "");
    const next = levels[Math.max(0, Math.min(levels.length - 1, (cur < 0 ? levels.length - 1 : cur) + dir))]!;
    rememberLane(focusedLane.key);
    onChange(laneChoice(focusedLane, next));
  };

  const onKey = (e: { nativeEvent: { key: string; isComposing?: boolean }; preventDefault?: () => void }) => {
    const k = e.nativeEvent.key;
    // Keys that steer an input method's candidates are not ours.
    if (e.nativeEvent.isComposing) return;
    if (k === "ArrowDown") {
      e.preventDefault?.();
      setCursor(Math.min(items.length - 1, cursor + 1));
    } else if (k === "ArrowUp") {
      e.preventDefault?.();
      setCursor(Math.max(0, cursor - 1));
    } else if ((k === "ArrowRight" || k === "ArrowLeft") && !query) {
      e.preventDefault?.();
      stepLevel(k === "ArrowRight" ? 1 : -1);
    } else if (k === "Enter") {
      e.preventDefault?.();
      const it = items[cursor];
      pick(it, it?.kind === "lane" ? levelOf(it.lane) : undefined);
    }
  };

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
      <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled">
        {items.map((item, i) => {
          // The pointer moves the cursor too, so Thinking below follows the row you point at.
          const hoverTo = canHover ? (on: boolean) => on && setCursor(i) : undefined;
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
                  onHover={hoverTo}
                />
              </View>
            );
          }
          const header = item.group !== lastGroup ? item.group : null;
          lastGroup = item.group;
          const lane = item.lane;
          const selected = i === selectedIndex;
          const level = selected && value.kind === "lane" ? value.thinking : null;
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
                  onPress={() => choose(item, i)}
                  onHover={hoverTo}
                  trailing={
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      {level ? <Level c={c} label={level} /> : lane.thinkingOptions.length > 1 ? <Ico name="Brain" size={12} color={c.foregroundMuted} /> : null}
                      <Quota c={c} pct={lane.pct} />
                    </View>
                  }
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
      {/* Thinking: always here, for the row under the cursor (else the current model), so it never jumps. */}
      {focusedLane ? (
        <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 8, marginTop: 4, paddingHorizontal: 8, gap: 6 }}>
          <T c={c} size="tiny" weight="600" muted lines={1} style={{ textTransform: "uppercase", letterSpacing: 0.6 }}>
            {`${t("Thinking")} · ${focusedLane.name}`}
          </T>
          {levels.length > 1 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, paddingBottom: 4 }}>
              {levels.map((opt) => (
                <Effort
                  key={opt}
                  c={c}
                  label={opt}
                  on={levelOf(focusedLane) === opt}
                  onPress={() => {
                    const i = items.findIndex((it) => it.kind === "lane" && it.lane.key === focusedLane.key);
                    pick(i >= 0 ? items[i] : { id: focusedLane.key, kind: "lane", lane: focusedLane, group: "" }, opt);
                  }}
                />
              ))}
            </View>
          ) : (
            <T c={c} size="small" muted style={{ paddingBottom: 6 }}>
              {t("This model has no thinking levels.")}
            </T>
          )}
        </View>
      ) : null}
    </View>
  );
}

function Level({ c, label }: { c: C; label: string }) {
  return (
    <View style={{ paddingHorizontal: 6, height: 18, borderRadius: 9, backgroundColor: alpha(c.accent, 0.12), justifyContent: "center" }}>
      <T c={c} size="tiny" weight="600" color={c.accent}>
        {label}
      </T>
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
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={label}
      onPress={onPress}
      style={(state) => {
        const { hovered, pressed } = state as { hovered?: boolean; pressed: boolean };
        return {
          height: 26,
          paddingHorizontal: 10,
          borderRadius: 13,
          justifyContent: "center",
          borderWidth: 1,
          borderColor: on ? c.accent : c.border,
          backgroundColor: on ? c.accent : pressed ? alpha(c.foreground, 0.1) : hovered ? alpha(c.foreground, 0.06) : "transparent",
        };
      }}
    >
      <T c={c} size="small" weight={on ? "600" : "500"} color={on ? c.accentForeground : c.foreground}>
        {label}
      </T>
    </Pressable>
  );
}
