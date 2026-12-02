/** Settings → Agents & Alerts → Collision radar: whether Faro looks for branches that will conflict, and whether it tells the agents. */
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function RadarSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Collision radar")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Watch for branches that will conflict")}
          hint={t("Compares the workspaces of one repository, and the default branch, with git on this computer: no model, no network, nothing in your files or index changes. Shows in Mission Control and in each workspace's Overview.")}
          value={values.radar}
          onValueChange={(radar) => patch({ radar })}
        />
        <SettingsSelect
          label={t("When two branches will conflict")}
          hint={t("Only show it leaves the Tell both button to you. Tell both agents sends each lead agent a note, once, when the conflict appears; a note wakes an agent, so it uses its model. Off by default.")}
          value={values.radarTell}
          options={[
            { label: t("Only show it"), value: "off" },
            { label: t("Tell both agents"), value: "tell" },
          ]}
          onValueChange={(v) => patch({ radarTell: v as FaroValues["radarTell"] })}
        />
        <SettingsSwitch
          label={t("Check clean merges together after turns")}
          hint={t("After a turn, builds the merge of two branches that git merges cleanly and runs the project's check on it in a throwaway copy, one pair at a time. Only in a repository whose check Faro may run by itself. It uses your computer, not a model. Off by default.")}
          value={values.radarTogether}
          disabled={!values.radar}
          onValueChange={(radarTogether) => patch({ radarTogether })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
