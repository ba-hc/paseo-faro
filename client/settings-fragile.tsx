/**
 * Settings → Agents & Alerts → Handle with care (Faro 1.16 D): the switch for the one note agents get about the files that
 * broke often. The Changes tab's card reads the same history and doesn't depend on it.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function FragileSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Handle with care")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Tell agents which files break often")}
          hint={t("An agent that opens in a git project gets one short note naming the files that broke most often after changes: fix commits, reverts and fixes within a week of a change, read from the repository's own history with git on this computer. No model reads it and nothing is sent. The Changes tab shows the same files and doesn't depend on this. Off adds no note for new agents.")}
          value={values.fragileNote}
          onValueChange={(fragileNote) => patch({ fragileNote })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
