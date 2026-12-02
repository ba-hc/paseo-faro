/**
 * Settings → Agents & Alerts → Written twice (Faro 1.18 B): the switch that gives agents the `faro_similar_code` tool.
 * The Changes tab's card reads the same index from git and doesn't depend on it.
 *
 * `<TwiceSettings values={values} patch={patch} />` goes right after `<HouseSettings … />`.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function TwiceSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Written twice")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Give agents faro_similar_code")}
          hint={t("Before writing a helper, an agent can give faro_similar_code some code, or a range of lines, and get up to five places in this repository with code like it: the same code, or the same shape with names or values changed. It compares with the code where the branch forked and with the branch's new code, read from git on this computer; no model reads it and nothing is sent. The Changes tab shows the repeats in the new code and doesn't depend on this. Off gives new agents no faro_similar_code.")}
          value={values.twiceTool}
          onValueChange={(twiceTool) => patch({ twiceTool })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
