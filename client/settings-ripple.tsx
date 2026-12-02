/**
 * Settings → Agents & Alerts → Callers not updated (Faro 1.15 C): the switch that gives agents the
 * `faro_ripple` tool. The Changes tab's card reads the same list from git and doesn't depend on it.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function RippleSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Callers not updated")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Give agents faro_ripple")}
          hint={t("After a change that renames or removes a public function, or changes what it takes, an agent can ask faro_ripple which uses elsewhere in the project still have the old shape. Read from git by name on this computer; no model reads it and nothing is sent. The Changes tab shows the same list and doesn't depend on this. Off gives new agents no faro_ripple.")}
          value={values.rippleTool}
          onValueChange={(rippleTool) => patch({ rippleTool })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
