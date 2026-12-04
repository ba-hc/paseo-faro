import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { MONO, R, SANS, T, alpha, isLight, neutral, type Colors } from "../tokens";
import { edge, ring } from "./glass";
import { soft } from "./looks";
import { diffPill } from "./depth";

/** Section label in sentence case, plus an optional mark before it, a count and a trailing slot. */
export function Label({ c, children, count, lead, trailing, small }: { c: Colors; children: string; count?: number; lead?: ReactNode; trailing?: ReactNode; small?: boolean }) {
  const size = small ? T.micro : 13;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: small ? 28 : 24, paddingHorizontal: 2 }}>
      {lead}
      <Text style={{ color: c.foregroundMuted, fontSize: size, fontWeight: small ? "500" : "600", letterSpacing: small ? 0 : -0.1, fontFamily: SANS }}>{children}</Text>
      {count !== undefined ? (
        <Text style={{ color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"], opacity: 0.6 }}>{count}</Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

/** A badge next to a name: 18 px, outlined only, quiet ink. */
export function Badge({ c, label, paid, tone, icon }: { c: Colors; label: string; paid?: boolean; tone?: string; icon?: string }) {
  const k = neutral(isLight(c.surface0));
  const ink = tone ?? (paid ? c.foreground : c.foregroundMuted);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3, height: 18, paddingHorizontal: 6, borderRadius: R.badge, ...ring(tone ? alpha(tone, 0.35) : k.line) }}>
      {icon ? <Icon name={icon} size={10} color={ink} /> : null}
      <Text numberOfLines={1} style={{ color: ink, fontSize: 10.5, fontWeight: paid ? "600" : "500", fontFamily: SANS }}>
        {label}
      </Text>
    </View>
  );
}

/** A 20 px tag: a status colour on its soft wash, or a quiet neutral one with a hairline. */
export function Tag({ c, label, tone, icon }: { c: Colors; label: string; tone?: string; icon?: string }) {
  const k = neutral(isLight(c.surface0));
  const ink = tone ?? c.foregroundMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, height: 20, paddingHorizontal: 7, borderRadius: R.badge, backgroundColor: tone ? soft(c, tone) : k.well, ...(tone ? null : ring(k.line2)) }}>
      {icon ? <Icon name={icon} size={11} color={ink} /> : null}
      <Text numberOfLines={1} style={{ color: ink, fontSize: 11, fontWeight: "500", fontFamily: SANS }}>
        {label}
      </Text>
    </View>
  );
}

/** How much of the 24 px bar a change fills. */
export function diffShare(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.min(1, Math.max(0.12, Math.log10(total + 1) / 3));
}

/** One crisp +n / −n count pill: an opaque tint and ink that reads at AA on it (ui/depth.ts diffPill). */
function DiffTonePill({ c, tone, text, size }: { c: Colors; tone: string; text: string; size: number }) {
  const look = diffPill(tone, c.surface1 ?? c.surface0, c.foreground);
  return (
    <View style={{ paddingHorizontal: 5, minHeight: Math.round(size * 1.5), borderRadius: 5, justifyContent: "center", backgroundColor: look.fill }}>
      <Text style={{ color: look.ink, fontSize: size, fontWeight: "600", fontFamily: MONO, fontVariant: ["tabular-nums"] }}>{text}</Text>
    </View>
  );
}

/** +additions −deletions in mono (as pills with `pills`), with an optional 24 × 4 bar after them. */
export function DiffStat({ c, add, del, size = 12, bar, pills }: { c: Colors; add: number; del: number; size?: number; bar?: boolean; pills?: boolean }) {
  if (!add && !del) return null;
  const showBar = bar ?? (!pills && size >= 11.5);
  const filled = Math.round(24 * diffShare(add + del));
  const green = Math.round((filled * add) / (add + del));
  if (pills) {
    return (
      <View accessibilityLabel={`+${add} −${del}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <DiffTonePill c={c} tone={c.statusSuccess} text={`+${add}`} size={size} />
        <DiffTonePill c={c} tone={c.statusDanger} text={`−${del}`} size={size} />
      </View>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Text style={{ color: c.statusSuccess, fontSize: size, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>+{add}</Text>
      <Text style={{ color: c.statusDanger, fontSize: size, fontFamily: MONO, fontVariant: ["tabular-nums"] }}>−{del}</Text>
      {showBar ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row", width: 24, height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: alpha(c.foreground, 0.1) }}>
          <View style={{ width: green, backgroundColor: c.statusSuccess }} />
          <View style={{ width: filled - green, backgroundColor: c.statusDanger }} />
        </View>
      ) : null}
    </View>
  );
}

/** A keyboard hint like ⏎ or ⌘K. */
export function Kbd({ c, children }: { c: Colors; children: string }) {
  const light = isLight(c.surface0);
  return (
    <View
      style={{
        paddingHorizontal: 5,
        height: 18,
        minWidth: 18,
        borderRadius: R.badge,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: light ? "rgba(255, 255, 255, 0.7)" : "rgba(255, 255, 255, 0.08)",
        ...edge(light ? "inset 0 -1px 0 rgba(20, 24, 36, 0.08), 0 0 0 0.5px rgba(20, 24, 36, 0.12)" : "inset 0 -1px 0 rgba(0, 0, 0, 0.3), 0 0 0 0.5px rgba(255, 255, 255, 0.1)"),
      }}
    >
      <Text style={{ color: c.foregroundMuted, fontSize: 10.5, fontWeight: "500", fontFamily: SANS }}>{children}</Text>
    </View>
  );
}
