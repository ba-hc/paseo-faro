/** Settings → Agents & Alerts → Safety and context (Faro 1.13): what holds a merge, and the context tool agents get. */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function SafetySettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Safety and context")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Hold the merge on safety findings")}
          hint={t("A secret, hidden characters or a package that looks like a popular one hold Merge when ready until you keep them with a reason, like a skipped test. They are listed either way.")}
          value={values.safetyHolds}
          onValueChange={(safetyHolds) => patch({ safetyHolds })}
        />
        <SettingsSwitch
          label={t("Context tool for agents")}
          hint={t("Gives agents that work in a project faro_context: which files usually change with a file, which tests cover it and its recent history, read from git. No model, nothing sent.")}
          value={values.contextTool}
          onValueChange={(contextTool) => patch({ contextTool })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
