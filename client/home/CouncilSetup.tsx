import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import type { RoutePickOut } from "../../shared/contracts";
import { COUNCIL_PACKS, COUNCIL_PACK_KEYS, type CouncilPack } from "../../shared/council";
import { useT } from "../i18n";
import { Chevron, Fold } from "../motion";
import { ModelTile, Quota, Row, Search, effortLabel, matches, panelStyle, useHighlight } from "../picker";
import { R, SANS, alpha, isLight, type Colors, type Hover } from "../tokens";
import { Chip, LinkButton, Loading, useEase } from "../ui";

/** A compact pill in the council row: a seat, or the summary of the round options. */
function Pill({ c, open, onPress, label, children }: { c: Colors; open: boolean; onPress: () => void; label: string; children: ReactNode }) {
  const light = isLight(c.surface0);
  const ease = useEase("background-color, transform", 140);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }} aria-expanded={open}
      onPress={onPress}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 30,
        maxWidth: "100%",
        paddingLeft: 6,
        paddingRight: 9,
        borderRadius: R.chip,
        backgroundColor: alpha(c.foreground, open || (st as Hover).hovered ? (light ? 0.08 : 0.12) : light ? 0.045 : 0.07),
        transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
      } as ViewStyle, ease]}
    >
      {children}
      <Chevron open={open} color={c.foregroundMuted} size={12} />
    </Pressable>
  );
}

/** The models a seat can take, with their quota; "Follow the router" drops the hand pick. */
function SeatPanel({
  c,
  seat,
  current,
  overridden,
  pool,
  onPick,
}: {
  c: Colors;
  seat: number;
  current: string | undefined;
  overridden: boolean;
  pool: readonly RoutePickOut[];
  onPick: (key: string | null) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = pool.filter((p) => matches(q, p.modelLabel, p.label, p.providerLabel, p.key));
  const showAuto = matches(q, "auto", "router", t("Follow the router"));
  const nav = [...(showAuto ? ["auto"] : []), ...shown.map((p) => p.key)];
  const { hi, move } = useHighlight(nav.length, q, showAuto && nav.length > 1 ? 1 : 0);
  const lit = hi === null ? null : (nav[hi] ?? null);
  return (
    <View style={panelStyle(c)}>
      {pool.length > 7 ? (
        <Search
          c={c}
          value={query}
          onChange={setQuery}
          onMove={move}
          onSubmit={() => {
            const key = hi === null ? null : nav[hi];
            if (key) onPick(key === "auto" ? null : key);
          }}
        />
      ) : null}
      {/* A long model list scrolls in place, so Send stays on screen (like the model panel). */}
      <ScrollView style={{ maxHeight: 320 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
      {showAuto ? (
        <Row
          c={c}
          tile={<ModelTile c={c} auto />}
          title={t("Follow the router")}
          detail={t("Faro fills the seat by quota and vendor mix")}
          selected={!overridden}
          highlighted={lit === "auto"}
          label={t("Seat {n}: let Faro pick", { n: seat + 1 })}
          onPress={() => onPick(null)}
        />
      ) : null}
      {shown.map((p) => {
        const name = p.modelLabel ?? p.label;
        return (
          <Row
            key={p.key}
            c={c}
            tile={<ModelTile c={c} vendor={p.vendor} model={p.model} />}
            title={name}
            detail={[p.providerLabel, p.thinking ? t(effortLabel(p.thinking)) : null, p.tier === "ultra" ? t("Extra credits") : null].filter(Boolean).join(" · ")}
            trailing={<Quota c={c} left={p.quota?.remaining ?? null} />}
            selected={overridden && current === p.key}
            highlighted={lit === p.key}
            label={t("Seat {n}: use {model}", { n: seat + 1, model: name })}
            onPress={() => onPick(p.key)}
          />
        );
      })}
      {nav.length === 0 ? <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 8, fontFamily: SANS }}>{t("No match.")}</Text> : null}
      </ScrollView>
    </View>
  );
}

/**
 * The council's setup under Home's composer, in one row: a pill per seat (tap to pick its model
 * from a list) and one pill that sums up the lens pack and rounds and opens them. `seats` are the
 * picks as the daemon will run them (seatsFor); `pool` is what a seat can take.
 */
export function CouncilSetup({
  c,
  open,
  onOpen,
  seats: seatPicks,
  size: councilSize,
  overridden,
  seatsChanged,
  councilPack,
  quickCouncil,
  forceDebate,
  route,
  pool,
  loading,
  onPickSeat,
  onPack,
  onToggleQuick,
  onToggleDebate,
  onResetSeats,
}: {
  c: Colors;
  /** What is open under the row: a seat's list, the round options, or nothing. Home owns it, so one panel opens at a time and Escape closes it. */
  open: number | "options" | null;
  onOpen: (what: number | "options" | null) => void;
  seats: readonly RoutePickOut[];
  size: number;
  /** Whether the user picked seat `i`'s model by hand. */
  overridden: (i: number) => boolean;
  seatsChanged: boolean;
  councilPack: CouncilPack;
  quickCouncil: boolean;
  forceDebate: boolean;
  route: { picks: readonly RoutePickOut[]; blocked: readonly string[] } | undefined;
  /** The models a seat can take (the router's live ranking). */
  pool: readonly RoutePickOut[];
  loading: boolean;
  /** `null` gives the seat back to the router. */
  onPickSeat: (i: number, key: string | null) => void;
  onPack: (k: CouncilPack) => void;
  onToggleQuick: () => void;
  onToggleDebate: () => void;
  onResetSeats: () => void;
}) {
  const t = useT();
  const toggle = (what: number | "options") => onOpen(open === what ? null : what);
  const pack = COUNCIL_PACKS[councilPack];
  const rounds = quickCouncil ? t("1 round") : forceDebate ? t("2 rounds, always rebut") : t("2 rounds");
  const summary = [t(pack.label), rounds, seatsChanged ? t("seats picked") : null].filter(Boolean).join(" · ");
  const seatOpen = typeof open === "number" && open < seatPicks.length ? open : null;
  // The seat whose list shows, kept while the list folds away after a pick.
  const lastSeat = useRef(0);
  if (seatOpen !== null) lastSeat.current = seatOpen;
  const seat = lastSeat.current;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {seatPicks.map((p, i) => {
          const name = p.modelLabel ?? p.label;
          return (
            <Pill key={`${p.key}-${i}`} c={c} open={seatOpen === i} onPress={() => toggle(i)} label={t("Seat {n}: {model}. Choose a model", { n: i + 1, model: name })}>
              <ModelTile c={c} vendor={p.vendor} model={p.model} size={18} />
              <Text numberOfLines={1} style={{ color: overridden(i) ? c.foreground : c.foregroundMuted, fontSize: 12.5, fontWeight: overridden(i) ? "600" : "500", fontFamily: SANS, flexShrink: 1 }}>
                {name}
              </Text>
            </Pill>
          );
        })}
        {seatPicks.length >= 2 ? (
          <Pill c={c} open={open === "options"} onPress={() => toggle("options")} label={t("Council options: {summary}", { summary })}>
            <Icon name="SlidersHorizontal" size={12} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS, flexShrink: 1 }}>
              {summary}
            </Text>
          </Pill>
        ) : null}
        {loading ? <Loading c={c} /> : null}
      </View>

      <Fold open={seatOpen !== null} gap={6}>
        <SeatPanel
          c={c}
          seat={seat}
          current={seatPicks[seat]?.key}
          overridden={overridden(seat)}
          pool={pool}
          onPick={(key) => {
            onPickSeat(seat, key);
            onOpen(null);
          }}
        />
      </Fold>

      <Fold open={open === "options" && seatPicks.length >= 2} gap={6}>
        <View style={{ ...panelStyle(c), gap: 8, paddingHorizontal: 10 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 11.5, fontFamily: SANS }}>
            {t("Lenses: {lenses}, rotated across seats.", {
              lenses: pack.lenses
                .slice(0, councilSize)
                .map((l) => t(l.split(":")[0]!))
                .join(" · "),
            })}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {COUNCIL_PACK_KEYS.map((k) => (
              <Chip
                key={k}
                c={c}
                flat
                label={t(COUNCIL_PACKS[k].label)}
                active={councilPack === k}
                onPress={() => onPack(k)}
                accessibilityLabel={t("{pack} lenses", { pack: t(COUNCIL_PACKS[k].label) })}
              />
            ))}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Chip c={c} flat icon="FastForward" label={t("Quick (1 round)")} active={quickCouncil} onPress={onToggleQuick} accessibilityLabel={t("One round only: no rebuttals")} />
            {!quickCouncil ? (
              <Chip
                c={c}
                flat
                icon="Swords"
                label={t("Always rebut")}
                active={forceDebate}
                onPress={onToggleDebate}
                accessibilityLabel={t("Hold the rebuttal round even when everyone agrees")}
              />
            ) : null}
            {seatsChanged ? <LinkButton c={c} label={t("Reset seats")} onPress={onResetSeats} /> : null}
          </View>
        </View>
      </Fold>

      {route && route.picks.length < 2 ? (
        <Text style={{ color: c.statusWarning, fontSize: 11.5, paddingHorizontal: 4, fontFamily: SANS }}>
          {`${t("Needs two models.")} ${route.blocked.slice(0, 2).join(" · ")}`.trim()}
        </Text>
      ) : route && route.picks.length < councilSize ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 11.5, paddingHorizontal: 4, fontFamily: SANS }}>{t("{count} providers free. Some models repeat.", { count: route.picks.length })}</Text>
      ) : null}
    </View>
  );
}
