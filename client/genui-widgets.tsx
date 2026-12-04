/**
 * Generative UI widgets (1.26): the six inline widgets an answer can carry (table, chart, KPI tiles,
 * steps, compare, callout), drawn with React Native primitives only. Web gets crisp inline SVG bars;
 * native falls back to plain Views. Numbers use tabular figures, every text ink is checked to WCAG AA
 * against the theme (`legible`), and the glass is quiet: a hairline rim, a faint specular top line.
 */
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle, type ViewStyle } from "react-native";
import { filterRows, nextSort, numberOf, sortRows, stepProgress, tableToCsv, type GenUiTone, type GenUiWidget, type SortDir, type StepStatus } from "../shared/genui";
import type { Translate } from "./i18n";
import { Chevron, Collapse } from "./motion";
import { MONO, R, SANS, T, alpha, isLight, legible, neutral, type Colors, type Hover } from "./tokens";
import { dataAttr } from "./ui/motion-store";

const WEB = Platform.OS === "web";
const NUM: TextStyle = { fontVariant: ["tabular-nums"] };
const webStyle = (s: Record<string, string | number>) => (WEB ? (s as unknown as ViewStyle) : null);

type Props<K extends GenUiWidget["kind"]> = { widget: Extract<GenUiWidget, { kind: K }>; c: Colors; t: Translate };

/** A tone as a fill colour on the theme. */
export function toneColor(c: Colors, tone: GenUiTone | "accent" | "info" | undefined): string {
  switch (tone) {
    case "good":
      return c.statusSuccess;
    case "warn":
      return c.statusWarning;
    case "danger":
      return c.statusDanger;
    case "accent":
    case "info":
      return c.accent;
    default:
      return c.foregroundMuted;
  }
}

/** Copy with a brief "Copied" acknowledgement; the timer is cleared if the widget goes. */
function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = useCallback((text: string) => {
    void copyText(text).then(
      () => {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1400);
      },
      () => undefined,
    );
  }, []);
  return [copied, copy];
}

/** The glass frame every widget sits in: a hairline rim, a specular top line, compact padding. */
export function Frame({ c, title, trailing, children, testID }: { c: Colors; title?: string; trailing?: ReactNode; children: ReactNode; testID?: string }) {
  const light = isLight(c.surface0);
  const k = neutral(light);
  return (
    <View
      testID={testID}
      ref={dataAttr("data-faro-genui-card", "") as never}
      style={[
        { borderRadius: R.card, backgroundColor: alpha(k.raised, light ? 0.78 : 0.62), borderWidth: 1, borderColor: k.line, overflow: "hidden" },
        webStyle({ boxShadow: `inset 0 1px 0 0 rgba(255, 255, 255, ${light ? 0.75 : 0.06})`, backdropFilter: "saturate(1.4) blur(14px)" }),
      ]}
    >
      {title || trailing ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingTop: 9, paddingBottom: 7 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS, letterSpacing: -0.1 }}>
            {title ?? ""}
          </Text>
          {trailing}
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** A small quiet button with an icon: Copy CSV, Copy command. */
export function MiniButton({ c, icon, label, onPress, active }: { c: Colors; icon: string; label: string; onPress: () => void; active?: boolean }) {
  const light = isLight(c.surface0);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      ref={(WEB ? dataAttr("data-faro-press", "") : undefined) as never}
      style={(st) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        height: 24,
        paddingHorizontal: 8,
        borderRadius: R.chip,
        backgroundColor: (st as Hover).pressed || (st as Hover).hovered ? alpha(c.foreground, light ? 0.07 : 0.1) : alpha(c.foreground, light ? 0.035 : 0.05),
      })}
    >
      <Icon name={active ? "Check" : icon} size={12} color={active ? legible(c.statusSuccess, c) : c.foregroundMuted} />
      <Text style={{ color: active ? legible(c.statusSuccess, c) : c.foregroundMuted, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
}

// ── Table ─────────────────────────────────────────────────────────────────────────────────────

const PAGE = 60;

/** A column's width from its longest cell, so every row lines up without a grid. */
function columnWidths(columns: readonly string[], rows: readonly (readonly string[])[]): number[] {
  return columns.map((col, k) => {
    let longest = col.length + 2;
    for (let i = 0; i < Math.min(rows.length, 200); i++) longest = Math.max(longest, (rows[i]![k] ?? "").length);
    return Math.max(72, Math.min(300, Math.round(longest * 7.2 + 24)));
  });
}

export function GenUiTable({ widget, c, t }: Props<"table">) {
  const light = isLight(c.surface0);
  const k = neutral(light);
  const [sort, setSort] = useState<{ col: number; dir: SortDir }>({ col: -1, dir: "none" });
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [copied, copy] = useCopy();
  const right = useMemo(() => new Set(widget.alignRight ?? []), [widget.alignRight]);
  const widths = useMemo(() => columnWidths(widget.columns, widget.rows), [widget.columns, widget.rows]);
  const shown = useMemo(() => sortRows(filterRows(widget.rows, query), sort.col, sort.dir), [widget.rows, query, sort]);
  const visible = all ? shown : shown.slice(0, PAGE);
  const searchable = widget.rows.length > 5;
  const cell = (k2: number): ViewStyle => ({ width: widths[k2], paddingHorizontal: 10, paddingVertical: 6, alignItems: right.has(k2) ? "flex-end" : "flex-start" });
  return (
    <Frame
      c={c}
      testID="faro-genui-table"
      title={widget.title ?? t("{n} rows", { n: String(widget.rows.length) })}
      trailing={<MiniButton c={c} icon="Copy" label={copied ? t("Copied") : t("Copy CSV")} active={copied} onPress={() => copy(tableToCsv(widget.columns, shown))} />}
    >
      {searchable ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginHorizontal: 10, marginBottom: 6, paddingHorizontal: 8, height: 28, borderRadius: R.control, backgroundColor: k.well, borderWidth: 1, borderColor: k.line2 }}>
          <Icon name="Search" size={12} color={c.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t("Filter rows")}
            placeholderTextColor={alpha(c.foregroundMuted, 0.8)}
            accessibilityLabel={t("Filter rows")}
            style={[{ flex: 1, color: c.foreground, fontSize: T.small, fontFamily: SANS, paddingVertical: 0 }, webStyle({ outlineStyle: "none" })]}
          />
          {query ? <Text style={[{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }, NUM]}>{`${shown.length}/${widget.rows.length}`}</Text> : null}
        </View>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View>
          <View style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: k.line }}>
            {widget.columns.map((col, i) => {
              const dir = sort.col === i ? sort.dir : "none";
              return (
                <Pressable
                  key={`h${i}`}
                  accessibilityRole="button"
                  accessibilityLabel={t("Sort by {name}", { name: col })}
                  onPress={() => setSort((s) => (s.col === i ? { col: i, dir: nextSort(s.dir) } : { col: i, dir: "asc" }))}
                  style={[cell(i), { flexDirection: right.has(i) ? "row-reverse" : "row", alignItems: "center", gap: 4 }]}
                >
                  <Text numberOfLines={1} style={{ color: dir === "none" ? c.foregroundMuted : c.foreground, fontSize: T.micro, fontWeight: "600", fontFamily: SANS, letterSpacing: 0.1 }}>
                    {col}
                  </Text>
                  <Icon name={dir === "asc" ? "ArrowUp" : dir === "desc" ? "ArrowDown" : "ChevronsUpDown"} size={11} color={dir === "none" ? alpha(c.foregroundMuted, 0.55) : legible(c.accent, c)} />
                </Pressable>
              );
            })}
          </View>
          {visible.map((row, r) => (
            <View key={`r${r}`} style={{ flexDirection: "row", backgroundColor: r % 2 ? alpha(c.foreground, light ? 0.022 : 0.03) : "transparent" }}>
              {widget.columns.map((_, i) => (
                <View key={`c${i}`} style={cell(i)}>
                  <Text selectable style={[{ color: c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS, textAlign: right.has(i) ? "right" : "left" }, right.has(i) ? NUM : null]}>
                    {row[i] ?? ""}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
      {shown.length === 0 ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS, padding: 12 }}>{t("No matching rows")}</Text> : null}
      {!all && shown.length > PAGE ? (
        <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
          <Text style={{ color: legible(c.accent, c), fontSize: T.micro, fontWeight: "600", fontFamily: SANS }}>{t("Show all {n} rows", { n: String(shown.length) })}</Text>
        </Pressable>
      ) : (
        <View style={{ height: 4 }} />
      )}
    </Frame>
  );
}

// ── Chart ─────────────────────────────────────────────────────────────────────────────────────

const fmt = (v: number, unit?: string) => `${Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 2 })}${unit ? (unit === "%" ? "%" : ` ${unit}`) : ""}`;

/** A bar: an inline SVG on web (crisp at any zoom), a View on native. */
function Bar({ pct, color, track }: { pct: number; color: string; track: string }) {
  const w = Math.max(0, Math.min(100, pct));
  if (WEB) {
    return createElement(
      "svg",
      { width: "100%", height: 8, "aria-hidden": true, style: { display: "block", overflow: "visible" } },
      createElement("rect", { x: 0, y: 0, width: "100%", height: 8, rx: 4, fill: track }),
      w > 0 ? createElement("rect", { x: 0, y: 0, width: `${w}%`, height: 8, rx: 4, fill: color }) : null,
    );
  }
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: track, overflow: "hidden" }}>
      <View style={{ width: `${w}%`, height: 8, borderRadius: 4, backgroundColor: color }} />
    </View>
  );
}

export function GenUiChart({ widget, c, t }: Props<"chart">) {
  const light = isLight(c.surface0);
  const [active, setActive] = useState<number | null>(null);
  const top = Math.max(1e-9, ...widget.items.map((i) => Math.abs(i.max ?? i.value)));
  const pick = active !== null ? widget.items[active] : undefined;
  return (
    <Frame
      c={c}
      testID="faro-genui-chart"
      title={widget.title ?? t("Chart")}
      trailing={
        <Text numberOfLines={1} style={[{ color: pick ? c.foreground : c.foregroundMuted, fontSize: T.micro, fontFamily: SANS, maxWidth: 220 }, NUM]}>
          {pick ? `${pick.label}: ${fmt(pick.value, widget.unit)}` : (widget.subtitle ?? "")}
        </Text>
      }
    >
      <View style={{ paddingHorizontal: 12, paddingBottom: 10, gap: 7 }}>
        {widget.items.map((item, i) => {
          const tone = item.tone ? toneColor(c, item.tone) : item.value < 0 ? c.statusDanger : c.accent;
          const on = active === i;
          const pct = (Math.abs(item.value) / Math.max(1e-9, item.max ?? top)) * 100;
          return (
            <Pressable
              key={`b${i}`}
              accessibilityRole="button"
              accessibilityLabel={`${item.label}: ${fmt(item.value, widget.unit)}`}
              onPress={() => setActive((a) => (a === i ? null : i))}
              onHoverIn={() => setActive(i)}
              onHoverOut={() => setActive((a) => (a === i ? null : a))}
              style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
            >
              <Text numberOfLines={1} style={{ width: 112, color: on ? c.foreground : c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>
                {item.label}
              </Text>
              <View style={[{ flex: 1, opacity: active === null || on ? 1 : 0.55 }, webStyle({ transition: "opacity 140ms var(--faro-spring, ease)" })]}>
                <Bar pct={pct} color={tone} track={alpha(c.foreground, light ? 0.06 : 0.08)} />
              </View>
              <Text style={[{ width: 72, textAlign: "right", color: c.foreground, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }, NUM]}>{fmt(item.value, widget.unit)}</Text>
            </Pressable>
          );
        })}
      </View>
    </Frame>
  );
}

// ── KPI tiles ─────────────────────────────────────────────────────────────────────────────────

export function GenUiKpi({ widget, c }: Props<"kpi">) {
  const light = isLight(c.surface0);
  const k = neutral(light);
  return (
    <View testID="faro-genui-kpi" style={{ gap: 6 }}>
      {widget.title ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "600", fontFamily: SANS, letterSpacing: 0.2 }}>{widget.title}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {widget.items.map((item, i) => {
          const tone = toneColor(c, item.tone);
          const ink = item.tone && item.tone !== "neutral" ? legible(tone, c) : c.foregroundMuted;
          return (
            <View
              key={`k${i}`}
              ref={dataAttr("data-faro-genui-card", "") as never}
              style={[
                { flexGrow: 1, flexBasis: 140, minWidth: 128, paddingHorizontal: 12, paddingVertical: 10, borderRadius: R.card, backgroundColor: alpha(k.raised, light ? 0.78 : 0.62), borderWidth: 1, borderColor: k.line, gap: 3 },
                webStyle({ boxShadow: `inset 0 1px 0 0 rgba(255, 255, 255, ${light ? 0.75 : 0.06})` }),
              ]}
            >
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{item.label}</Text>
              <Text numberOfLines={1} style={[{ color: c.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600", fontFamily: SANS, letterSpacing: -0.4 }, NUM]}>
                {String(item.value)}
              </Text>
              {item.delta ? (
                <View style={{ alignSelf: "flex-start", paddingHorizontal: 6, height: 18, justifyContent: "center", borderRadius: 999, backgroundColor: alpha(tone, light ? 0.12 : 0.18) }}>
                  <Text style={[{ color: ink, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }, NUM]}>{item.delta}</Text>
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

// ── Steps ─────────────────────────────────────────────────────────────────────────────────────

const STEP_ICON: Record<StepStatus, string> = { done: "CircleCheck", running: "LoaderCircle", pending: "Circle", error: "CircleX" };

function stepTone(c: Colors, s: StepStatus): string {
  return s === "done" ? c.statusSuccess : s === "running" ? c.accent : s === "error" ? c.statusDanger : alpha(c.foregroundMuted, 0.7);
}

export function GenUiSteps({ widget, c, t }: Props<"steps">) {
  const [open, setOpen] = useState(true);
  const [peek, setPeek] = useState<number | null>(null);
  const { done, total } = stepProgress(widget.items);
  const light = isLight(c.surface0);
  return (
    <Frame
      c={c}
      testID="faro-genui-steps"
      title={widget.title ?? t("Steps")}
      trailing={
        <Pressable accessibilityRole="button" accessibilityLabel={open ? t("Hide steps") : t("Show steps")} onPress={() => setOpen((o) => !o)} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ paddingHorizontal: 7, height: 18, justifyContent: "center", borderRadius: 999, backgroundColor: alpha(done === total ? c.statusSuccess : c.foreground, light ? 0.1 : 0.14) }}>
            <Text style={[{ color: done === total ? legible(c.statusSuccess, c) : c.foreground, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }, NUM]}>{`${done}/${total}`}</Text>
          </View>
          <Chevron open={open} color={c.foregroundMuted} size={13} />
        </Pressable>
      }
    >
      <View style={{ height: 2, marginHorizontal: 12, marginBottom: open ? 4 : 10, borderRadius: 1, backgroundColor: alpha(c.foreground, 0.07), overflow: "hidden" }}>
        <View style={{ width: `${total ? (done / total) * 100 : 0}%`, height: 2, backgroundColor: c.statusSuccess }} />
      </View>
      <Collapse open={open}>
        <View style={{ paddingHorizontal: 6, paddingBottom: 6 }}>
          {widget.items.map((step, i) => {
            const tone = stepTone(c, step.status);
            const expandable = !!step.detail;
            return (
              <Pressable
                key={`s${i}`}
                disabled={!expandable}
                accessibilityRole={expandable ? "button" : undefined}
                onPress={() => setPeek((p) => (p === i ? null : i))}
                style={(st) => ({ flexDirection: "row", gap: 8, paddingHorizontal: 6, paddingVertical: 5, borderRadius: R.control, backgroundColor: (st as Hover).hovered && expandable ? alpha(c.foreground, 0.04) : "transparent" })}
              >
                <View style={{ paddingTop: 2 }} ref={(step.status === "running" && WEB ? dataAttr("data-faro-breathe", "") : undefined) as never}>
                  <Icon name={STEP_ICON[step.status]} size={14} color={tone} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ color: step.status === "pending" ? c.foregroundMuted : c.foreground, fontSize: T.small, lineHeight: 18, fontFamily: SANS }}>{step.title}</Text>
                  {step.detail && peek === i ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>{step.detail}</Text> : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      </Collapse>
    </Frame>
  );
}

// ── Compare ───────────────────────────────────────────────────────────────────────────────────

export function GenUiCompare({ widget, c, t }: Props<"compare">) {
  const light = isLight(c.surface0);
  const k = neutral(light);
  const accentInk = legible(c.accent, c);
  return (
    <View testID="faro-genui-compare" style={{ gap: 6 }}>
      {widget.title ? <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "600", fontFamily: SANS, letterSpacing: 0.2 }}>{widget.title}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {widget.columns.map((col, i) => (
          <View
            key={`v${i}`}
            ref={dataAttr("data-faro-genui-card", "") as never}
            style={[
              { flexGrow: 1, flexBasis: 200, minWidth: 180, borderRadius: R.card, padding: 12, gap: 8, backgroundColor: alpha(k.raised, light ? 0.8 : 0.64), borderWidth: 1, borderColor: col.recommended ? alpha(c.accent, 0.55) : k.line },
              webStyle({ boxShadow: col.recommended ? `inset 0 1px 0 0 rgba(255, 255, 255, ${light ? 0.75 : 0.06}), 0 0 0 3px ${alpha(c.accent, 0.12)}` : `inset 0 1px 0 0 rgba(255, 255, 255, ${light ? 0.75 : 0.06})` }),
            ]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{col.name}</Text>
              {col.badge ? (
                <View style={{ paddingHorizontal: 6, height: 18, justifyContent: "center", borderRadius: 999, backgroundColor: alpha(c.foreground, 0.07) }}>
                  <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "500", fontFamily: SANS }}>{col.badge}</Text>
                </View>
              ) : null}
              {col.recommended ? (
                <View style={{ paddingHorizontal: 7, height: 18, justifyContent: "center", borderRadius: 999, backgroundColor: alpha(c.accent, light ? 0.12 : 0.2) }}>
                  <Text style={{ color: accentInk, fontSize: 10.5, fontWeight: "600", fontFamily: SANS }}>{t("Recommended")}</Text>
                </View>
              ) : null}
            </View>
            {col.rows.map((row, r) => (
              <View key={`r${r}`} style={{ flexDirection: "row", justifyContent: "space-between", gap: 10, paddingTop: r ? 6 : 0, borderTopWidth: r ? 1 : 0, borderTopColor: k.line2 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{row.label}</Text>
                <Text style={[{ flexShrink: 1, textAlign: "right", color: c.foreground, fontSize: T.micro, fontWeight: "500", fontFamily: SANS }, numberOf(row.value) !== null ? NUM : null]}>{row.value}</Text>
              </View>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

// ── Callout ───────────────────────────────────────────────────────────────────────────────────

const CALLOUT_ICON = { accent: "Sparkles", info: "Info", warn: "TriangleAlert", good: "CircleCheck" } as const;

export function GenUiCallout({ widget, c, t }: Props<"callout">) {
  const light = isLight(c.surface0);
  const k = neutral(light);
  const tone = toneColor(c, widget.tone ?? "accent");
  const [copied, copy] = useCopy();
  return (
    <View
      testID="faro-genui-callout"
      ref={dataAttr("data-faro-genui-card", "") as never}
      style={{ flexDirection: "row", gap: 10, padding: 12, borderRadius: R.card, backgroundColor: alpha(tone, light ? 0.06 : 0.09), borderWidth: 1, borderColor: alpha(tone, light ? 0.22 : 0.28) }}
    >
      <View style={{ paddingTop: 1 }}>
        <Icon name={CALLOUT_ICON[widget.tone ?? "accent"]} size={15} color={legible(tone, c)} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
        {widget.title ? <Text style={{ color: c.foreground, fontSize: T.small, fontWeight: "600", fontFamily: SANS }}>{widget.title}</Text> : null}
        <Text selectable style={{ color: c.foreground, fontSize: T.small, lineHeight: 19, fontFamily: SANS }}>{widget.text}</Text>
        {widget.command ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 10, paddingRight: 4, paddingVertical: 4, borderRadius: R.control, backgroundColor: k.code, borderWidth: 1, borderColor: k.line2 }}>
            <Text selectable numberOfLines={3} style={{ flex: 1, color: c.foreground, fontSize: 12, lineHeight: 17, fontFamily: MONO }}>{widget.command}</Text>
            <MiniButton c={c} icon="Copy" label={copied ? t("Copied") : t("Copy")} active={copied} onPress={() => copy(widget.command ?? "")} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Any widget, by kind. */
export function GenUiWidgetView({ widget, c, t }: { widget: GenUiWidget; c: Colors; t: Translate }) {
  switch (widget.kind) {
    case "table":
      return <GenUiTable widget={widget} c={c} t={t} />;
    case "chart":
      return <GenUiChart widget={widget} c={c} t={t} />;
    case "kpi":
      return <GenUiKpi widget={widget} c={c} t={t} />;
    case "steps":
      return <GenUiSteps widget={widget} c={c} t={t} />;
    case "compare":
      return <GenUiCompare widget={widget} c={c} t={t} />;
    case "callout":
      return <GenUiCallout widget={widget} c={c} t={t} />;
    default:
      return null;
  }
}
