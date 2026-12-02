/**
 * "Usually about 6 min" under a working card (Faro 1.14 D). A card that says "Working" says nothing
 * about whether this turn is normal; the daemon knows how long turns like it took (the same project,
 * kind of work and model) and writes it on the agent as `faro.eta`. This line says it in a calm
 * voice: "Usually about 6 min" while the turn is within what turns like it took, "Taking longer
 * than usual" once it is past that, and nothing when the daemon has too few turns to go on, the
 * turn isn't working, or the usual is under half a minute.
 *
 * `<EtaLine c={c} metadata={agent.metadata} working={running} />`. Where the card already has a word for
 * "working" (Home's rows), pass it as `fallback`: it shows until there is something better to say. It reads the `eta` setting itself,
 * ticks at most every 15 seconds on the shared clock, and moves nothing: no animation, so reduced
 * motion has nothing to still. The time a turn spent waiting for your permission answer is already
 * taken off by the daemon.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { Text, type TextStyle } from "react-native";
import { ETA_SHOW_MIN_MS, etaPhase, readEta, usualParts } from "../shared/eta";
import { faroSettings } from "../shared/contracts";
import { useLang, useT } from "./i18n";
import { SANS, T, type Colors } from "./tokens";
import { useNow } from "./ui";

export function EtaLine({
  c,
  metadata,
  working,
  size = T.micro,
  color,
  fallback,
}: {
  c: Colors;
  metadata: Readonly<Record<string, unknown>> | null | undefined;
  working: boolean;
  size?: number;
  /** The small-print colour of the surface this sits on; the theme's muted foreground when omitted. */
  color?: string;
  /** What to say while there is no usual time to give (too few turns on record, the setting off): nothing when omitted. */
  fallback?: string;
}) {
  const t = useT();
  const lang = useLang();
  const settings = useSettings(faroSettings);
  const eta = readEta(metadata);
  const on = !(settings.status === "ready" && settings.values.eta === false);
  // The clock runs only while there is a line that could change.
  const now = useNow(15_000, on && !!eta && working && eta.usualMs >= ETA_SHOW_MIN_MS);
  const phase = on ? etaPhase(eta, working, now) : null;
  // Muted, the colour of the card's other small print: nothing here is an alarm.
  const style: TextStyle = { color: color ?? c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"], fontFamily: SANS };
  if (!eta || !phase) {
    return working && fallback ? (
      <Text numberOfLines={1} style={style}>
        {fallback}
      </Text>
    ) : null;
  }
  const { n, unit } = usualParts(eta.usualMs);
  // "1.5 h" is "1,5 h" in Spanish.
  const num = lang === "es" ? String(n).replace(".", ",") : String(n);
  const text =
    phase === "long" ? t("Taking longer than usual") : unit === "s" ? t("Usually about {n} s", { n: num }) : unit === "min" ? t("Usually about {n} min", { n: num }) : t("Usually about {n} h", { n: num });
  return (
    <Text numberOfLines={1} style={style}>
      {text}
    </Text>
  );
}
