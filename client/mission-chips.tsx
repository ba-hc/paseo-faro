/**
 * The small things Mission puts on a card or a row (1.12 C): the colour of its pull request, the
 * mark for files it shares with another thread, the line that says what it does right now, and the
 * one line under it that says what is off (drift), what it waits on, or what its checks showed.
 * Quiet by design: each is a few words on the card's own line, and anything that arrives later than
 * the card (a PR read from GitHub) sits inline, so no card changes height when it lands.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { DRIFT_LABEL } from "../shared/contract";
import type { Pair } from "./mission-data";
import type { CardPr } from "./mission-data";
import { liveLine, type StatusLine } from "./mission-state";
import { useTooltip } from "./motion";
import { useT, type Translate } from "./i18n";
import { usePulse } from "./pulse";
import { MONO, R, SANS, alpha, isLight, neutral, type Colors, type Hover, accentInk } from "./tokens";
import { Elapsed, dataAttr, ring, soft, useEase } from "./ui";

/** GitHub's merged purple, a step lighter on dark. */
export const mergedTone = (c: Colors): string => (isLight(c.surface0) ? "#8250DF" : "#A371F7");

/** The PR chip's colour: yellow while it waits, green when ready, purple once merged. */
export function prTone(c: Colors, tone: CardPr["tone"]): string {
  return tone === "ready" ? c.statusSuccess : tone === "merged" ? mergedTone(c) : c.statusWarning;
}

/** What the chip's tooltip and label say: "PR #15 · Waiting · 2 of 3 checks passed, 1 running · merges when green". */
export function prWords(chip: CardPr, t: Translate): string {
  const state = chip.tone === "ready" ? t("Ready to merge") : chip.tone === "merged" ? t("Merged") : t("Waiting");
  const why = chip.tone === "merged" ? "" : t(chip.why.text, chip.why.vars);
  return [`PR #${chip.n}`, state, why, chip.auto && chip.tone !== "merged" ? t("merges when green") : ""].filter(Boolean).join(" · ");
}

/** "#15" on its wash: the PR's colour tells its state; a clock instead of the icon says it merges itself when green. */
export function PrBadge({ c, chip }: { c: Colors; chip: CardPr }) {
  const t = useT();
  const tone = prTone(c, chip.tone);
  const words = prWords(chip, t);
  const tip = useTooltip(c, words);
  return (
    <Pressable {...tip} accessible accessibilityRole="text" accessibilityLabel={words} focusable={false} style={{ flexDirection: "row", alignItems: "center", gap: 3, height: 18, paddingHorizontal: 6, borderRadius: 6, backgroundColor: soft(c, tone) }}>
      <Icon name={chip.auto && chip.tone !== "merged" ? "Clock" : chip.tone === "merged" ? "GitMerge" : "GitPullRequest"} size={11} color={tone} />
      <Text style={{ color: tone, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{`#${chip.n}`}</Text>
    </Pressable>
  );
}

/** Files shared with another thread: a mark and how many, with the other's name and the files in its tooltip. */
export function OverlapBadge({ c, pair, other, onPress }: { c: Colors; pair: Pair; other: string; onPress?: () => void }) {
  const t = useT();
  const tone = c.statusWarning;
  const words = `${pair.co ? t("Coordinated with {name}", { name: other }) : t("Same files as {name}", { name: other })}: ${pair.files.join(" · ")}`;
  const tip = useTooltip(c, words);
  return (
    <Pressable {...tip} accessibilityRole="button" accessibilityLabel={words} onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 3, height: 18, paddingHorizontal: 6, borderRadius: 6, backgroundColor: pair.co ? alpha(c.foreground, 0.07) : soft(c, tone) }}>
      <Icon name={pair.co ? "CircleCheck" : "Files"} size={11} color={pair.co ? c.foregroundMuted : tone} />
      <Text style={{ color: pair.co ? c.foregroundMuted : tone, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{pair.files.length}</Text>
    </Pressable>
  );
}

function Code({ c, children }: { c: Colors; children: string }) {
  const k = neutral(isLight(c.surface0));
  return <Text style={{ fontFamily: MONO, fontSize: 11, color: c.foreground, backgroundColor: k.well, borderRadius: 4 }}>{` ${children} `}</Text>;
}

/**
 * What a working card says it is doing: "Thinking", "Compacting context", or the tool it runs with
 * a clock beside it. Read from the stream the daemon already watches (no model). When the stream
 * doesn't know the thread, `fallback` says what the last turn left ("Next: …" or "Working").
 */
export function LiveLineView({ c, agentId, fallback, size = 11.5, shimmer = false }: { c: Colors; agentId: string; fallback: string; size?: number; shimmer?: boolean }) {
  const t = useT();
  const pulse = usePulse(agentId);
  const line = liveLine(pulse, true, Date.now());
  const base = { color: c.foregroundMuted, fontSize: size, fontFamily: SANS } as const;
  if (line.kind === "tool") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={[base, { flexShrink: 1 }]}>
          <Code c={c}>{line.text ?? ""}</Code>
        </Text>
        <Elapsed since={pulse?.toolSince ?? pulse?.lastOutputAt} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: MONO, fontVariant: ["tabular-nums"] }} />
      </View>
    );
  }
  return (
    // The text shimmers on web (data-faro-shimmer, web.ts): alive without another spinner.
    <Text ref={shimmer ? dataAttr("data-faro-shimmer", "") : undefined} numberOfLines={1} style={[base, { flexShrink: 1 }]}>
      {line.kind === "think" ? t("Thinking") : line.kind === "compact" ? t("Compacting context") : fallback}
    </Text>
  );
}

const TONE: Record<"ok" | "warn" | "bad" | "quiet", (c: Colors) => string> = {
  ok: (c) => c.statusSuccess,
  warn: (c) => c.statusWarning,
  bad: (c) => c.statusDanger,
  quiet: (c) => c.foregroundMuted,
};

/** What a status line looks like: its icon, its colour and its words. English keys; the caller's `t` translates. */
export function statusLook(c: Colors, line: StatusLine, t: Translate): { icon: string; tone: string; text: string } {
  if (line.kind === "drift") return { icon: "Compass", tone: c.statusWarning, text: line.did ? `${t(DRIFT_LABEL)}: ${line.did}` : t(DRIFT_LABEL) };
  if (line.kind === "wait") {
    const text = line.what === "checks" ? t("Waiting for checks on #{n}", { n: line.pr }) : line.what === "review" ? t("Waiting for a review on #{n}", { n: line.pr }) : line.what === "you" ? t("Waiting for you on #{n}", { n: line.pr }) : t("Ready to merge #{n}", { n: line.pr });
    return { icon: line.what === "you" ? "CircleAlert" : line.what === "ready" ? "CircleCheck" : "Hourglass", tone: line.what === "you" ? c.statusWarning : line.what === "ready" ? c.statusSuccess : c.foregroundMuted, text };
  }
  return { icon: line.tone === "ok" ? "ShieldCheck" : line.tone === "bad" ? "ShieldX" : line.tone === "warn" ? "ShieldAlert" : "Shield", tone: TONE[line.tone](c), text: t(line.title, { n: line.ran }) };
}

/** The one line under a card's text: an icon and a few words, in the colour of what it says. */
export function StatusLineView({ c, line, size = 11.5, marginTop = 6 }: { c: Colors; line: StatusLine; size?: number; marginTop?: number }) {
  const t = useT();
  const look = statusLook(c, line, t);
  return (
    <View accessibilityRole="text" accessibilityLabel={look.text} style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop, minWidth: 0 }}>
      <Icon name={look.icon} size={12} color={look.tone} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: look.tone, fontSize: size, fontWeight: line.kind === "verdict" && line.tone === "ok" ? "400" : "500", fontFamily: SANS }}>
        {look.text}
      </Text>
    </View>
  );
}

/** A small tag for a list row's verdict ("No checks ran"): the status line's words, as a pill. */
export function VerdictTag({ c, line }: { c: Colors; line: Extract<StatusLine, { kind: "verdict" }> }) {
  const t = useT();
  const look = statusLook(c, line, t);
  const k = neutral(isLight(c.surface0));
  const washed = line.tone === "warn" || line.tone === "bad" || line.tone === "ok";
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 20, paddingHorizontal: 7, borderRadius: R.badge, backgroundColor: washed ? soft(c, look.tone) : k.well, ...(washed ? null : ring(k.line2)) }}>
      <Icon name={look.icon} size={11} color={look.tone} />
      <Text numberOfLines={1} style={{ color: look.tone, fontSize: 11, fontWeight: "500", fontFamily: SANS }}>
        {look.text}
      </Text>
    </View>
  );
}

/** Pressable text that links onward, in the accent ("Show 3 more"). */
export function TextLink({ c, label, onPress }: { c: Colors; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={(s) => ({ alignSelf: "flex-start", paddingVertical: 4, opacity: (s as Hover).hovered ? 0.7 : 1 })}>
      <Text style={{ color: accentInk(c), fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>{label}</Text>
    </Pressable>
  );
}

/** A 24 px toggle for the lanes' header: an icon, a few words and an optional count; tinted when on. */
export function ToggleChip({ c, icon, label, count, on, onPress, accessibilityLabel }: { c: Colors; icon: string; label: string; count?: number; on: boolean; onPress: () => void; accessibilityLabel?: string }) {
  const k = neutral(isLight(c.surface0));
  const ease = useEase("background-color, color", 140);
  const ink = on ? c.accent : c.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: on }} aria-selected={on}
      onPress={onPress}
      style={(st) => [{ flexDirection: "row", alignItems: "center", gap: 5, height: 24, paddingHorizontal: 9, borderRadius: 12, backgroundColor: on ? alpha(c.accent, 0.14) : (st as Hover).hovered ? k.hover : alpha(c.foreground, 0.05) } as ViewStyle, ease]}
    >
      <Icon name={icon} size={12} color={ink} />
      <Text numberOfLines={1} style={{ color: on ? c.accent : c.foreground, fontSize: 11.5, fontWeight: "500", fontFamily: SANS }}>
        {label}
      </Text>
      {count !== undefined ? <Text style={{ color: ink, fontSize: 11.5, fontWeight: "600", fontVariant: ["tabular-nums"], fontFamily: SANS }}>{count}</Text> : null}
    </Pressable>
  );
}

/** A ring drawn over a card (it takes no room and no presses): the keyboard's card, or the one the brief points at. */
export function Ring({ c, on, soft: light = false, radius = 16 }: { c: Colors; on: boolean; soft?: boolean; radius?: number }) {
  const ease = useEase("opacity", 140);
  return (
    <View
      pointerEvents="none"
      style={[{ position: "absolute", top: -1, left: -1, right: -1, bottom: -1, borderRadius: radius + 1, borderWidth: light ? 1.5 : 2, borderColor: light ? alpha(c.accent, 0.55) : c.accent, opacity: on ? 1 : 0 } as ViewStyle, ease]}
    />
  );
}
