/**
 * Settings → Routing → What worked for you: the switch that lets Auto learn from your own turns,
 * and the scoreboard it learns from (model and kind of task, turns, verified, failed or undone, and
 * the nudge it earns). Read from the daemon's local file; nothing is sent anywhere.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { FaroValues } from "../shared/contracts";
import { KIND_LABEL, type TaskKind } from "../shared/router";
import { trackForget, trackTableRpc } from "../shared/track-contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

/** "claude/claude-sonnet-5-5" → "claude-sonnet-5-5"; an OpenCode lane keeps its route ("opencode-go/deepseek-v4.1-flash"). */
export function laneName(lane: string): string {
  const slash = lane.indexOf("/");
  return slash >= 0 && slash < lane.length - 1 ? lane.slice(slash + 1) : lane;
}

/** "+1.4" or "−0.8"; empty for no nudge. */
export function nudgeText(n: number): string {
  if (!n) return "";
  return `${n > 0 ? "+" : "−"}${Math.abs(n).toFixed(1)}`;
}

export function TrackSettings({ values, patch, hostId }: { values: FaroValues; patch: Patch; hostId: string }) {
  const t = useT();
  const read = useRpc(trackTableRpc);
  const forget = useRpc(trackForget);
  const [sure, setSure] = useState(false);
  const sureTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sureTimer.current) clearTimeout(sureTimer.current);
    },
    [],
  );
  const table = useQuery({ queryKey: ["faro-track", hostId], queryFn: () => read({}), staleTime: 30_000, refetchInterval: 120_000, retry: 0 });
  const rows = table.data?.rows ?? [];
  const shown = rows.slice(0, 12);
  return (
    <SettingsSection title={t("What worked for you")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Learn from outcomes")}
          hint={t("Auto moves a model up or down a little (two points at most) by how its turns went for you: a check that passed after the last edit, one that failed, a turn you restored or rejected. It needs six turns of a kind before it moves anything, and the picker says why.")}
          value={values.learnRouting}
          onValueChange={(learnRouting) => patch({ learnRouting })}
        />
        {shown.length === 0 ? (
          <SettingsRow label={t("No record yet")} hint={t("Each turn that changes files adds one: which model, what kind of task, and how it went. Kept on this host only.")} />
        ) : (
          shown.map((r) => (
            <SettingsRow
              key={`${r.lane}|${r.kind}`}
              label={`${laneName(r.lane)} · ${t(KIND_LABEL[r.kind as TaskKind] ?? r.kind)}`}
              hint={[
                t("{n} turns", { n: r.turns }),
                t("{n} verified", { n: r.good }),
                r.bad ? t("{n} failed or undone", { n: r.bad }) : null,
                r.nudge ? t("Auto {nudge}", { nudge: nudgeText(r.nudge) }) : t("no nudge yet"),
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          ))
        )}
        {rows.length > shown.length ? <SettingsRow label={t("{n} more", { n: rows.length - shown.length })} /> : null}
        {rows.length ? (
          <SettingsAction
            label={t("Forget the record")}
            hint={sure ? t("Tap again: every outcome goes and routing goes back to quota, kind and vendor alone.") : t("{n} outcomes on this host.", { n: table.data?.outcomes ?? 0 })}
            actionLabel={sure ? t("Forget all") : t("Forget")}
            onPress={() => {
              if (sureTimer.current) clearTimeout(sureTimer.current);
              sureTimer.current = null;
              if (!sure) {
                setSure(true);
                sureTimer.current = setTimeout(() => {
                  sureTimer.current = null;
                  setSure(false);
                }, 4000);
                return;
              }
              setSure(false);
              void forget({})
                .then(() => table.refetch())
                .catch(() => undefined);
            }}
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}
