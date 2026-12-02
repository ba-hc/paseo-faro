/**
 * Settings → Agents & Alerts → Settings the change needs (Faro 1.18 C): the switch that lets Faro look in your own .env files for the
 * names a new setting has to be set by. The Changes tab's card reads the code and the repository's own declarations from git and
 * doesn't depend on it.
 *
 * `<EnvsSettings values={values} patch={patch} />` goes right after `<HouseSettings … />`.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function EnvsSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Settings the change needs")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Look in your local .env for the names")}
          hint={t("When a branch starts to read an environment variable that the code gives no default for, the Changes tab says whether your own .env, .env.local or .env.development(.local) sets it, so a missing one is caught before the app fails. Only the names are read, up to the =: a value is never kept, shown or sent. Everything else the card shows (what is new, and where this repository declares it) is read from git and doesn't depend on this. No model reads anything and nothing is sent. Off reads none of those files.")}
          value={values.envsLocalNames}
          onValueChange={(envsLocalNames) => patch({ envsLocalNames })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
