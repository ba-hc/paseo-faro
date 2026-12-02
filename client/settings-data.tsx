/** Settings → Agents & Alerts → Data at risk (Faro 1.17): whether a migration or schema change that drops data holds the merge. */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function DataSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Data at risk")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Hold the merge on data at risk")}
          hint={t("A migration or schema change that drops a table or column, empties a table, deletes or updates every row, changes a type, or a command that resets a database in a CI or deploy file holds Merge when ready until you remove it or keep it with a reason. They are listed either way. Read from the diff, with no model.")}
          value={values.dataHolds}
          onValueChange={(dataHolds) => patch({ dataHolds })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
