/**
 * Settings → Agents & Alerts → Long work and Questions: when to offer a mission contract, whether
 * a checker reads each milestone and a drift stops the work, the critic before Auto-Run, parallel
 * builds, and what an agent does while it asks (wait for you, or keep going with its default).
 * Every default keeps today's behaviour.
 */
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { afterMinutes } from "../shared/contract-ask";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

/** What a question never gets a default for, whatever you set. */
const ALWAYS_STOP = ["Push", "Merge", "Delete files", "Migrations", "Paid APIs"] as const;

export function ContractSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  const waits = values.askMode === "wait";
  return (
    <>
      <SettingsSection title={t("Long work")}>
        <SettingsCard>
          <SettingsSelect
            label={t("Mission contract")}
            hint={t("Approach, done when, budget and limits. You confirm before it starts.")}
            value={values.contractWhen}
            options={[
              { label: t("Over 30 min"), value: "long" },
              { label: t("Always"), value: "always" },
              { label: t("Never"), value: "never" },
            ]}
            onValueChange={(contractWhen) => patch({ contractWhen })}
          />
          <SettingsSwitch
            label={t("Check milestones with another vendor")}
            hint={t("A model from a different company reads each milestone against the contract.")}
            value={values.checkMilestones}
            onValueChange={(checkMilestones) => patch({ checkMilestones })}
          />
          <SettingsSwitch
            label={t("Stop when it drifts")}
            hint={t("Off the plan or past a limit, it pauses and asks.")}
            value={values.stopOnDrift}
            onValueChange={(stopOnDrift) => patch({ stopOnDrift })}
          />
          <SettingsSwitch
            label={t("Critic before Auto-Run")}
            hint={t("Another vendor reads the plan first. An open risk holds the run. It starts a helper agent, so it is off until you turn it on.")}
            value={values.criticBeforeAutorun}
            onValueChange={(criticBeforeAutorun) => patch({ criticBeforeAutorun })}
          />
          <SettingsSelect
            label={t("Build plans in parallel")}
            hint={t("Steps that don't depend on each other run at once, each in its own worktree. It starts only when you tap Build in parallel.")}
            value={String(values.parallelBuild)}
            options={[
              { label: t("Off"), value: "0" },
              { label: t("2 at once"), value: "2" },
              { label: t("3 at once"), value: "3" },
            ]}
            onValueChange={(v) => patch({ parallelBuild: Number(v) })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Questions")}>
        <SettingsCard>
          <SettingsSelect
            label={t("While it asks")}
            hint={t("Keep going with a default it tells you, or stop and wait.")}
            value={values.askMode}
            options={[
              { label: t("Wait for me"), value: "wait" },
              { label: t("Keep going"), value: "go" },
            ]}
            onValueChange={(askMode) => patch({ askMode })}
          />
          <SettingsSelect
            label={t("Use the default after")}
            hint={waits ? t("Only when it keeps going.") : t("The default stands after this long, unless you answered.")}
            value={String(afterMinutes(values.askDefaultAfter))}
            disabled={waits}
            options={[
              { label: t("2 min"), value: "2" },
              { label: t("5 min"), value: "5" },
              { label: t("Never"), value: "0" },
            ]}
            onValueChange={(v) => patch({ askDefaultAfter: Number(v) })}
          />
          <SettingsRow label={t("Always stop before")} hint={t("Even with a default, it waits for you here: {list}.", { list: ALWAYS_STOP.map((x) => t(x)).join(", ") })} />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
