import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { RoutePickOut } from "../../shared/contracts";
import { COUNCIL_PACKS, COUNCIL_PACK_KEYS, type CouncilPack } from "../../shared/council";
import { ModelTile } from "../picker";
import { SANS, alpha, type Colors, type Hover } from "../tokens";
import { Chip, LinkButton, Loading } from "../ui";

/**
 * The council's setup under Home's composer: one row per seat (tap for another model), the lens
 * pack, and the round options. `seats` are the picks as the daemon will run them (seatsFor).
 */
export function CouncilSetup({
  c,
  narrow,
  seats: seatPicks,
  size: councilSize,
  overridden,
  seatsChanged,
  councilPack,
  quickCouncil,
  forceDebate,
  route,
  loading,
  onCycleSeat,
  onPack,
  onToggleQuick,
  onToggleDebate,
  onResetSeats,
}: {
  c: Colors;
  narrow: boolean;
  seats: readonly RoutePickOut[];
  size: number;
  /** Whether the user picked seat `i`'s model by hand. */
  overridden: (i: number) => boolean;
  seatsChanged: boolean;
  councilPack: CouncilPack;
  quickCouncil: boolean;
  forceDebate: boolean;
  route: { picks: readonly RoutePickOut[]; blocked: readonly string[] } | undefined;
  loading: boolean;
  onCycleSeat: (i: number) => void;
  onPack: (k: CouncilPack) => void;
  onToggleQuick: () => void;
  onToggleDebate: () => void;
  onResetSeats: () => void;
}) {
  return (
    <View style={{ gap: 4 }}>
      {seatPicks.map((p, i) => (
        <Pressable
          key={`${p.key}-${i}`}
          accessibilityRole="button"
          accessibilityLabel={`Seat ${i + 1}: ${p.modelLabel ?? p.label}. Tap for another model`}
          onPress={() => onCycleSeat(i)}
          style={(st) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 4,
            minHeight: 30,
            borderRadius: 8,
            backgroundColor: (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
          })}
        >
          <ModelTile c={c} vendor={p.vendor} size={22} />
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "500", minWidth: narrow ? 0 : 140, fontFamily: SANS }}>
            {`Seat ${i + 1}`}
          </Text>
          <Text numberOfLines={1} style={{ color: overridden(i) ? c.foreground : c.foregroundMuted, fontSize: 12.5, flex: 1, fontFamily: SANS }}>
            {p.modelLabel ?? p.label}
          </Text>
          <Icon name="RefreshCw" size={11} color={c.foregroundMuted} />
        </Pressable>
      ))}
      {seatPicks.length >= 2 ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingHorizontal: 4, fontFamily: SANS }}>
          {`Lenses: ${COUNCIL_PACKS[councilPack].lenses
            .slice(0, councilSize)
            .map((l) => l.split(":")[0])
            .join(" · ")}, rotated across seats.`}
        </Text>
      ) : null}
      {seatPicks.length >= 2 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingTop: 2 }}>
          {COUNCIL_PACK_KEYS.map((k) => (
            <Chip
              key={k}
              c={c}
              flat
              label={COUNCIL_PACKS[k].label}
              active={councilPack === k}
              onPress={() => onPack(k)}
              accessibilityLabel={`${COUNCIL_PACKS[k].label} lenses`}
            />
          ))}
          <Chip
            c={c}
            flat
            icon="FastForward"
            label="Quick (1 round)"
            active={quickCouncil}
            onPress={onToggleQuick}
            accessibilityLabel="One round only: no rebuttals"
          />
          {!quickCouncil ? (
            <Chip
              c={c}
              flat
              icon="Swords"
              label="Always rebut"
              active={forceDebate}
              onPress={onToggleDebate}
              accessibilityLabel="Hold the rebuttal round even when everyone agrees"
            />
          ) : null}
          {seatsChanged ? <LinkButton c={c} label="Reset seats" onPress={onResetSeats} /> : null}
        </View>
      ) : null}
      {loading ? <Loading c={c} /> : null}
      {route && route.picks.length < 2 ? (
        <Text style={{ color: c.statusWarning, fontSize: 11.5, paddingHorizontal: 4 }}>
          {`Needs two models. ${route.blocked.slice(0, 2).join(" · ")}`}
        </Text>
      ) : route && route.picks.length < councilSize ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingHorizontal: 4 }}>
          {`${route.picks.length} providers free. Some models repeat.`}
        </Text>
      ) : null}
    </View>
  );
}
