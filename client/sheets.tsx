/**
 * The three small sheets an answer card opens: Snooze (a time or an event), the level of this
 * kind of notice (which becomes a rule), and "Always…" (a rule you can read, with no secrets).
 * Menus by their control on a desktop, sheets from the bottom on a phone.
 */
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  ALERT_TYPE_LABEL,
  LEVEL_HINT,
  LEVEL_LABEL,
  parseWake,
  snoozePresets,
  wakeLabel,
  type AlertType,
  type Label,
  type Level,
  type Wake,
} from "../shared/interrupt";
import { useT, type Translate } from "./i18n";
import { Popover } from "./popover";
import { MONO, R, SANS, T, alpha, hairline, type Colors, type Hover, accentInk } from "./tokens";
import { accentFill } from "./ui";

/** A label template, translated. */
export const say = (t: Translate, label: Label) => t(label.text, label.vars);

/** The icon each level wears on a card. */
export const LEVEL_ICON: Record<Level, string> = { passive: "BellOff", active: "Bell", urgent: "BellRing", critical: "OctagonAlert" };

export function levelTone(c: Colors, level: Level): string {
  return level === "critical" ? c.statusDanger : level === "urgent" ? c.statusWarning : level === "active" ? c.foreground : c.foregroundMuted;
}

function Head({ c, title, lede }: { c: Colors; title: string; lede?: string | null }) {
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: lede ? 6 : 8, gap: 3 }}>
      <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600", letterSpacing: -0.2, fontFamily: SANS }}>{title}</Text>
      {lede ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, fontFamily: SANS }}>{lede}</Text> : null}
    </View>
  );
}

function Section({ c, title }: { c: Colors; title: string }) {
  return (
    <Text style={{ color: c.foregroundMuted, fontSize: T.micro, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase", paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4, fontFamily: SANS }}>
      {title}
    </Text>
  );
}

function Row({
  c,
  label,
  icon,
  trailing,
  hint,
  checked,
  onPress,
  touch,
  mono,
}: {
  c: Colors;
  label: string;
  icon?: string;
  trailing?: string | null;
  hint?: string | null;
  checked?: boolean;
  onPress: () => void;
  touch: boolean;
  mono?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : "radio"}
      accessibilityState={checked === undefined ? undefined : { checked }} aria-checked={checked}
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      onPress={onPress}
      style={(s) => ({
        minHeight: touch ? 46 : 36,
        marginHorizontal: 6,
        paddingHorizontal: 10,
        paddingVertical: hint ? 7 : 0,
        borderRadius: R.control - 2,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        backgroundColor: (s as Hover).hovered || (s as Hover).pressed ? alpha(c.foreground, 0.07) : "transparent",
      })}
    >
      {icon ? <Icon name={icon} size={15} color={c.foregroundMuted} /> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={mono ? 3 : 1} style={{ color: c.foreground, fontSize: mono ? 12.5 : T.body, fontFamily: mono ? MONO : SANS }}>
          {label}
        </Text>
        {hint ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{hint}</Text> : null}
      </View>
      {trailing ? <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS, fontVariant: ["tabular-nums"] }}>{trailing}</Text> : null}
      {checked ? <Icon name="Check" size={15} color={c.accent} /> : null}
    </Pressable>
  );
}

function Note({ c, children }: { c: Colors; children: ReactNode }) {
  return (
    <Text style={{ color: c.foregroundMuted, fontSize: T.small, lineHeight: 17, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 14, fontFamily: SANS }}>{children}</Text>
  );
}

// ── Snooze ────────────────────────────────────────────────────────────────────────────────────

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export function SnoozeSheet({
  c,
  open,
  onClose,
  anchor,
  compact,
  pr,
  onPick,
}: {
  c: Colors;
  open: boolean;
  onClose: () => void;
  anchor: { current: unknown };
  compact: boolean;
  /** The branch's pull request, for "after the checks" and "when it merges". */
  pr: number | null;
  onPick: (wake: Wake, label: Label) => void;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (open) {
      setNow(new Date());
      setText("");
    }
  }, [open]);
  const presets = useMemo(() => snoozePresets(now, pr), [now, pr]);
  const parsed = text.trim() ? parseWake(text, new Date(), pr) : null;
  const pick = (wake: Wake) => {
    onPick(wake, wakeLabel(wake, new Date()));
    onClose();
  };
  const touch = compact;
  return (
    <Popover c={c} open={open} onClose={onClose} anchor={anchor} compact={compact} width={340} maxHeight={520} label={t("Snooze")} align="end">
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 4 }}>
        <Head c={c} title={t("Snooze until…")} />
        {presets
          .filter((p) => !p.event)
          .map((p) => (
            <Row key={p.text} c={c} touch={touch} icon="Clock" label={say(t, p)} trailing={p.wake.kind === "time" ? hhmm(p.wake.at) : null} onPress={() => pick(p.wake)} />
          ))}
        <Section c={c} title={t("When…")} />
        {presets
          .filter((p) => p.event)
          .map((p) => (
            <Row
              key={p.text}
              c={c}
              touch={touch}
              icon={p.wake.kind === "turn" ? "RefreshCw" : p.wake.kind === "back" ? "Monitor" : p.wake.kind === "merge" ? "GitMerge" : "CircleCheck"}
              label={say(t, p)}
              onPress={() => pick(p.wake)}
            />
          ))}
        <View style={{ paddingHorizontal: 12, paddingTop: 8, gap: 6 }}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={t("Try “after CI” or “in 45 min”")}
            placeholderTextColor={c.foregroundMuted}
            accessibilityLabel={t("When to bring it back")}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => parsed && pick(parsed)}
            style={{
              height: touch ? 44 : 34,
              paddingHorizontal: 12,
              borderRadius: R.control - 2,
              backgroundColor: alpha(c.foreground, 0.06),
              color: c.foreground,
              fontSize: touch ? 16 : T.body,
              fontFamily: SANS,
              outlineWidth: 0,
              borderWidth: 0,
            }}
          />
          {text.trim() ? (
            parsed ? (
              <Pressable accessibilityRole="button" onPress={() => pick(parsed)} style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: touch ? 36 : 24 }}>
                <Icon name="CornerDownLeft" size={13} color={c.accent} />
                <Text style={{ color: accentInk(c), fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{say(t, wakeLabel(parsed, new Date()))}</Text>
              </Pressable>
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: T.small, fontFamily: SANS }}>{t("Not sure when that is.")}</Text>
            )
          ) : null}
        </View>
        <Note c={c}>{t("It wakes early if it asks again, fails, or someone replies.")}</Note>
      </ScrollView>
    </Popover>
  );
}

// ── Level ─────────────────────────────────────────────────────────────────────────────────────

export function LevelSheet({
  c,
  open,
  onClose,
  anchor,
  compact,
  type,
  level,
  project,
  onPick,
}: {
  c: Colors;
  open: boolean;
  onClose: () => void;
  anchor: { current: unknown };
  compact: boolean;
  type: AlertType;
  level: Level;
  project: string | null;
  onPick: (level: Level) => void;
}) {
  const t = useT();
  const title = project ? t("{type} in {project}", { type: t(ALERT_TYPE_LABEL[type]), project }) : t(ALERT_TYPE_LABEL[type]);
  return (
    <Popover c={c} open={open} onClose={onClose} anchor={anchor} compact={compact} width={340} maxHeight={420} label={t("How loud this is")}>
      <Head c={c} title={title} />
      {(["passive", "active", "urgent"] as const).map((l) => (
        <Row
          key={l}
          c={c}
          touch={compact}
          icon={LEVEL_ICON[l]}
          label={t(LEVEL_LABEL[l])}
          hint={t(LEVEL_HINT[l])}
          checked={l === level}
          onPress={() => {
            onClose();
            if (l !== level) onPick(l);
          }}
        />
      ))}
      <Note c={c}>{t("Your choice becomes a rule. You can remove it in Settings.")}</Note>
    </Popover>
  );
}

// ── Always ────────────────────────────────────────────────────────────────────────────────────

export function AlwaysSheet({
  c,
  open,
  onClose,
  anchor,
  compact,
  project,
  exact,
  exactN,
  broad,
  broadN,
  onConfirm,
}: {
  c: Colors;
  open: boolean;
  onClose: () => void;
  anchor: { current: unknown };
  compact: boolean;
  project: string;
  exact: string;
  exactN: number;
  broad: string | null;
  broadN: number;
  onConfirm: (pattern: string) => void;
}) {
  const t = useT();
  const [pick, setPick] = useState<"exact" | "broad">("exact");
  useEffect(() => {
    if (open) setPick("exact");
  }, [open]);
  const matches = (n: number) => (n === 1 ? t("Matches 1 request from the last week") : t("Matches {n} requests from the last week", { n }));
  const touch = compact;
  return (
    <Popover c={c} open={open} onClose={onClose} anchor={anchor} compact={compact} width={400} maxHeight={520} label={t("Always allow")}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <Head c={c} title={t("Always allow in {project}", { project })} lede={t("Faro runs it without asking, in this project only. Destructive commands still ask.")} />
        <Section c={c} title={t("Exactly this command")} />
        <Row c={c} touch={touch} mono label={exact} hint={matches(exactN)} checked={pick === "exact"} onPress={() => setPick("exact")} />
        {broad ? (
          <>
            <Section c={c} title={t("Anything that starts the same")} />
            <Row c={c} touch={touch} mono label={broad} hint={matches(broadN)} checked={pick === "broad"} onPress={() => setPick("broad")} />
          </>
        ) : null}
        <Note c={c}>{t("No secrets go into the rule: tokens and passwords are masked. A chain of commands never matches a broad rule.")}</Note>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingHorizontal: 12, paddingBottom: 12, borderTopWidth: 1, borderTopColor: hairline(c), paddingTop: 10 }}>
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={(s) => ({ height: touch ? 44 : 34, paddingHorizontal: 14, borderRadius: R.control, justifyContent: "center", backgroundColor: (s as Hover).hovered ? alpha(c.foreground, 0.07) : "transparent" })}
          >
            <Text style={{ color: c.foreground, fontSize: T.body, fontFamily: SANS }}>{t("Cancel")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              onClose();
              onConfirm(pick === "broad" && broad ? broad : exact);
            }}
            style={{ height: touch ? 44 : 34, paddingHorizontal: 14, borderRadius: R.control, justifyContent: "center", ...accentFill(c) }}
          >
            <Text style={{ color: c.accentForeground, fontSize: T.body, fontWeight: "600", fontFamily: SANS }}>{t("Add rule and allow")}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </Popover>
  );
}

