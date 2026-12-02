/**
 * Settings → Agents & Alerts → Tests for this change (Faro 1.16 B): the switch that gives agents the
 * `faro_affected` tool. The Checks tab's card reads the same imports and doesn't depend on it.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function AffectedSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Tests for this change")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Give agents faro_affected")}
          hint={t("An agent in a git project can ask faro_affected which test files import the code it changed, with the command that runs just those, so it runs those while it works and the project check once at the end. Read from the repository's imports on this computer; no model reads it and nothing is sent. The Checks tab shows the same list and doesn't depend on this. Off gives new agents no faro_affected.")}
          value={values.affectedTool}
          onValueChange={(affectedTool) => patch({ affectedTool })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
