/**
 * What the transcript shows: Everything (Paseo's own), Hide passing steps (a step shows only if it
 * failed or is still running), or Zen (also no thinking: your message, the answer, and failures).
 *
 * Paseo draws the transcript, but a plugin's timeline transformer may answer `{ items: [] }` for a
 * row and the row is dropped (checked in the app's own projection code). A transformer sees one row
 * at a time with no sibling and no agent, so there is no "N hidden" count here, and runs of calls
 * are not folded by Faro (Paseo's overview display already folds them). Approvals live outside the
 * transcript and always show; errors, failed commands and interrupted steps always stay.
 *
 * The transformers exist only while a density other than Everything is chosen, so the default
 * costs nothing. A change removes and adds them, which makes Paseo project the transcript again:
 * rows that were drawn go, or come back, at once.
 */
import { useSettings, type PluginClientContext, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import type { PluginButton, PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { Text, View } from "react-native";
import { faroSettings } from "../shared/contracts";
import { hidesStep, type Density } from "../shared/turns";
import { useT } from "./i18n";
import { PopDivider, PopHeader, PopRow } from "./popover";
import { createPillRegistry } from "./pillreg";
import { composerHost, useSelf, type Self } from "./self";
import { SANS, T, alpha } from "./tokens";

let mode: Density = "full";
let host: PluginClientContext | null = null;
let regs: Array<() => void> = [];

function unmount(): void {
  for (const remove of regs) remove();
  regs = [];
}

function mount(): void {
  unmount();
  if (!host || mode === "full") return;
  const client = host;
  try {
    regs = [
      client.addTimelineTransformer({
        id: "density-steps",
        query: { itemType: "tool_call" },
        transform: ({ item, phase }) => (hidesStep(mode, item, phase) ? { items: [] } : undefined),
      }),
      client.addTimelineTransformer({
        id: "density-thoughts",
        query: { itemType: "reasoning" },
        transform: ({ item, phase }) => (hidesStep(mode, item, phase) ? { items: [] } : undefined),
      }),
    ];
  } catch (error) {
    // An older Paseo that refuses the id or the empty answer: the transcript stays as it was.
    console.error("Faro: transcript density:", error);
    unmount();
  }
}

/** Switches the transcript. A change to or from Everything adds or removes the transformers. */
export function setDensityMode(next: Density): void {
  if (next === mode) return;
  mode = next;
  mount();
}

export const densityMode = (): Density => mode;

/** Registered with the plugin: the transformers, while a density is on, and their clean-up. */
export function addDensity(client: PluginClientContext): Array<() => void> {
  host = client;
  mount();
  return [
    () => {
      unmount();
      host = null;
      mode = "full";
    },
  ];
}

/** Keeps the transcript in step with the setting. Always-mounted surfaces call it; a composer item does. */
export function useDensityFeed(): Density {
  const settings = useSettings(faroSettings);
  const density = settings.status === "ready" ? settings.values.density : null;
  useEffect(() => {
    if (density) setDensityMode(density);
  }, [density]);
  return density ?? mode;
}

/** The setting, and a way to change it from the pill and the slash command. */
export function useDensitySave(): (next: Density) => void {
  const settings = useSettings(faroSettings);
  return (next) => {
    if (settings.status !== "ready" || settings.values.density === next) return;
    void settings.save({ ...settings.values, density: next }, settings.revision).then((ok) => {
      if (!ok) void settings.reload();
    });
  };
}

const OPTIONS: ReadonlyArray<{ key: Density; icon: string; title: string; note: string }> = [
  { key: "full", icon: "Rows3", title: "Everything", note: "Every step, as it happened" },
  { key: "quiet", icon: "EyeOff", title: "Hide passing steps", note: "A step shows only if it failed" },
  { key: "zen", icon: "Flower2", title: "Zen", note: "Your message and the answer" },
];

/** The popover behind the pill: three choices and what always shows. */
export function DensityContent({ theme, close }: PluginButtonContentProps) {
  const c = theme.colors;
  const t = useT();
  const current = useDensityFeed();
  const save = useDensitySave();
  return (
    <View style={{ width: 300, padding: 6 }}>
      <PopHeader c={c} title={t("Transcript")} />
      {OPTIONS.map((o) => (
        <PopRow
          key={o.key}
          c={c}
          label={t(o.title)}
          selected={current === o.key}
          height={46}
          onPress={() => {
            save(o.key);
            close();
          }}
        >
          <Icon name={o.icon} size={15} color={current === o.key ? c.accent : c.foregroundMuted} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: T.small, fontWeight: "500", fontFamily: SANS }}>{t(o.title)}</Text>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: T.micro, fontFamily: SANS }}>{t(o.note)}</Text>
          </View>
        </PopRow>
      ))}
      <PopDivider c={c} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 6 }}>
        <Icon name="ShieldCheck" size={13} color={alpha(c.foregroundMuted, 0.9)} />
        <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: T.micro, lineHeight: 16, fontFamily: SANS }}>{t("Approvals and errors always show.")}</Text>
      </View>
    </View>
  );
}

type Button = PluginButton<string>;
const HEADER_NAMES_DENSITY = true;
const pills = createPillRegistry<Button>();

/**
 * A composer item: it keeps the transcript in step with the setting, and while a density other
 * than Everything is on, adds a pill above the composer that names it and opens the choices.
 */
export function TurnsDock(_props: PluginComposerItemProps) {
  const density = useDensityFeed();
  const self = useSelf();
  const t = useT();
  const title = density === "zen" ? t("Zen") : t("Passing steps hidden");
  const key = `${density}|${title}`;
  const agentId = self?.agentId ?? "";
  const workspaceId = self?.workspaceId ?? "";
  useEffect(() => {
    const client = composerHost();
    // The thread header's Transcript button names the density now; the pill above the composer stays away.
    if (!client || !agentId || density === "full" || HEADER_NAMES_DENSITY) return;
    const target: Self = { agentId, workspaceId };
    const spec = { id: "faro-density", key, button: { title: t("Transcript"), label: title, icon: density === "zen" ? "Flower2" : "EyeOff", behavior: { kind: "popover" as const, Content: DensityContent } } };
    if (!pills.acquire(client as never, target, spec)) return;
    return () => pills.release(agentId, "faro-density");
    // The pill is a function of what `key` names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, workspaceId, key, density === "full"]);
  return null;
}
