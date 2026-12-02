/**
 * Settings → Routing → Someday: whether Faro uses quota that would expire. Subscriptions reset on a
 * clock, so a window that resets in 40 minutes with 60 % left is quota you paid for and are about to
 * lose. With this on, Faro starts the oldest task of your Someday list in its own worktree on that
 * plan, unattended, when the plan's longer windows can spare it. It starts a model on its own, so it
 * is off by default; only models your plan includes are used, and nothing is pushed. A live line
 * shows what the quota says right now and what Faro would do about it.
 */
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";
import { sourceLine } from "./harvest-words";
import { useHarvestStatus } from "./someday";

type Patch = (next: Partial<FaroValues>) => void;

/** The choices, plus the current value when it isn't one of them (set in an import, say), so the row never shows nothing. */
function choices(current: number, steps: readonly number[]): number[] {
  return steps.includes(current) ? [...steps] : [...steps, current].sort((a, b) => a - b);
}

export function HarvestSettings({ values, patch, hostId }: { values: FaroValues; patch: Patch; hostId: string }) {
  const t = useT();
  const status = useHarvestStatus(hostId);
  const off = !values.harvest;
  const data = status.data;
  const lines = data ? data.sources.map((s) => sourceLine(t, s, !off)) : [];
  const counts = data ? t("{waiting} waiting in Someday · {used} of {daily} runs today", { waiting: data.waiting, used: data.startsToday, daily: data.daily }) : "";
  return (
    <SettingsSection title={t("Someday")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Use quota that would expire")}
          hint={t("When a plan's window (the 5-hour one, say) is about to reset with plenty left, and its longer windows can spare it, Faro starts the oldest task of your Someday list in its own worktree, unattended, on that plan. It starts a model on its own, so it is off by default. Only models your plan already includes, never per-use or extra credits, never a push. What it changes waits on its branch and shows in the morning digest.")}
          value={values.harvest}
          onValueChange={(harvest) => patch({ harvest })}
        />
        <SettingsSelect
          label={t("Least left in the window")}
          hint={t("A window is used only with at least this share left. The longer windows, the week for one, must also keep a margin after the run.")}
          value={String(values.harvestMinLeft)}
          options={choices(values.harvestMinLeft, [20, 30, 50]).map((n) => ({ label: `${n} %`, value: String(n) }))}
          onValueChange={(v) => patch({ harvestMinLeft: Number(v) })}
          disabled={off}
        />
        <SettingsSelect
          label={t("Minutes before it resets")}
          hint={t("A window is used only when it resets within this time.")}
          value={String(values.harvestMinutes)}
          options={choices(values.harvestMinutes, [30, 60, 90, 120]).map((n) => ({ label: t("{n} min", { n }), value: String(n) }))}
          onValueChange={(v) => patch({ harvestMinutes: Number(v) })}
          disabled={off}
        />
        <SettingsSelect
          label={t("Runs a day, at most")}
          hint={t("How many tasks Faro starts on its own in 24 hours, two at a time at most and one per plan. Run now isn't counted.")}
          value={String(values.harvestDaily)}
          options={choices(values.harvestDaily, [2, 4, 6, 10]).map((n) => ({ label: String(n), value: String(n) }))}
          onValueChange={(v) => patch({ harvestDaily: Number(v) })}
          disabled={off}
        />
        {data ? <SettingsRow label={t("Quota right now")} hint={[...(lines.length ? lines : [t("Nothing to harvest now")]), counts].join("\n")} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}
