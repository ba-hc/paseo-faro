import { useSettings } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, type ReactNode } from "react";
import { Text, View } from "react-native";
import { faroSettings } from "../../shared/contracts";
import { useT } from "../i18n";
import { SANS, type Colors } from "../tokens";
import { Segmented, Switch, useEase } from "../ui";
import { MenuHeader, MenuRule } from "./Chips";
import { DIM_STEPS, nearestDim } from "./fx";

type Values = { backdrop: "dots" | "painting" | "fields" | "plain"; dim: number; fineScreen: boolean; grain: boolean; glass: "high" | "medium" | "low" };

/**
 * Saves a few settings at a time against the latest revision. A save refused because the revision
 * moved on is retried on the next one, under anything newer, so quick taps never undo each other.
 */
function usePatch(onError: (message: string) => void): (next: Partial<Values>) => void {
  const settings = useSettings(faroSettings);
  const latest = useRef<{ values: object; revision: string } | null>(null);
  if (settings.status === "ready") latest.current = { values: settings.values, revision: settings.revision };
  const queued = useRef<Partial<Values>>({});
  const inflight = useRef(false);
  const flush = useRef<() => void>(() => undefined);
  flush.current = () => {
    const base = latest.current;
    if (inflight.current || !base || settings.status !== "ready" || !Object.keys(queued.current).length) return;
    const next = queued.current;
    queued.current = {};
    inflight.current = true;
    settings
      .save({ ...(base.values as typeof settings.values), ...next }, base.revision)
      .then((ok) => {
        if (!ok) queued.current = { ...next, ...queued.current };
      })
      .catch((e: unknown) => onError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        inflight.current = false;
        if (latest.current && latest.current.revision !== base.revision) flush.current();
      });
  };
  const revision = settings.status === "ready" ? settings.revision : null;
  useEffect(() => flush.current(), [revision]);
  return (next) => {
    queued.current = { ...queued.current, ...next };
    flush.current();
  };
}

function Line({ c, icon, label, children, disabled }: { c: Colors; icon: string; label: string; children?: ReactNode; disabled?: boolean }) {
  const fade = useEase("opacity", 220);
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 9, minHeight: 36, paddingHorizontal: 8, opacity: disabled ? 0.55 : 1 }, fade]}>
      <Icon name={icon} size={14} color={c.foregroundMuted} />
      <Text style={{ flex: 1, color: c.foreground, fontSize: 13, fontFamily: SANS }}>{label}</Text>
      {children ?? null}
    </View>
  );
}

/**
 * The backdrop, from the theme bar: what is painted behind the glass (dots, the painting, colour
 * fields, nothing), how dim it is, the fine screen and the grain, and how clear the glass is. Each
 * change saves at once and the window follows it; Settings shows the same values.
 */
export function BackdropPanel({ c, themeName }: { c: Colors; themeName: string | null }) {
  const t = useT();
  const toast = useToast();
  const settings = useSettings(faroSettings);
  const patch = usePatch((m) => toast.error(m));
  const fadeEase = useEase("opacity", 220);
  if (settings.status !== "ready") return <View style={{ height: 120 }} />;
  const v = settings.values;
  const plain = v.backdrop === "plain";
  // 1.25: rows dim and return on the glass spring as the backdrop changes, never with a jump.
  const fade = { opacity: plain ? 0.55 : 1, ...fadeEase };
  return (
    <View style={{ padding: 6, gap: 2 }}>
      <MenuHeader c={c} title={t("Backdrop")} note={themeName} />
      <View style={{ paddingHorizontal: 4, paddingBottom: 4 }}>
        <Segmented
          c={c}
          label={t("Backdrop")}
          options={[
            { key: "dots", label: t("Dots") },
            { key: "painting", label: t("Painting") },
            { key: "fields", label: t("Fields") },
            { key: "plain", label: t("Plain") },
          ]}
          value={v.backdrop}
          onChange={(backdrop) => patch({ backdrop })}
        />
      </View>
      <Line c={c} icon="Moon" label={t("Dim")} disabled={plain} />
      <View style={{ paddingHorizontal: 4, paddingBottom: 4, ...fade }} pointerEvents={plain ? "none" : "auto"}>
        <Segmented
          c={c}
          label={t("Dim")}
          options={DIM_STEPS.map((d) => ({ key: String(d), label: `${Math.round(d * 100)}%` }))}
          value={String(nearestDim(v.dim))}
          onChange={(d) => patch({ dim: Number(d) })}
        />
      </View>
      <Line c={c} icon="Grip" label={t("Fine screen")} disabled={plain || v.backdrop === "dots"}>
        <Switch c={c} label={t("Fine screen")} value={v.fineScreen} disabled={plain || v.backdrop === "dots"} onChange={(fineScreen) => patch({ fineScreen })} />
      </Line>
      <Line c={c} icon="Film" label={t("Film grain")} disabled={plain}>
        <Switch c={c} label={t("Film grain")} value={v.grain} disabled={plain} onChange={(grain) => patch({ grain })} />
      </Line>
      <MenuRule c={c} />
      <Line c={c} icon="PanelLeft" label={t("Glass")} disabled={plain} />
      <View style={{ paddingHorizontal: 4, paddingBottom: 2, ...fade }} pointerEvents={plain ? "none" : "auto"}>
        <Segmented
          c={c}
          label={t("Glass")}
          options={[
            { key: "high", label: t("Sheer") },
            { key: "medium", label: t("Frosted") },
            { key: "low", label: t("Solid") },
          ]}
          value={v.glass}
          onChange={(glass) => patch({ glass })}
        />
      </View>
    </View>
  );
}
