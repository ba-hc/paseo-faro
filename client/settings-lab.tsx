/**
 * Settings for the proof lab (Faro 1.13): whether a turn that changed both tests and code is proven
 * in the background. "Prove the tests", "Which turn broke it" and "Flaky here" themselves live on the
 * Overview panel's Checks tab and only run when you tap.
 */
import { SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function LabSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Proof lab")}>
      <SettingsCard>
        <SettingsSelect
          label={t("Prove the tests after a turn")}
          hint={t("After a turn that changed both tests and code, in a repo whose check Faro may run on its own, it runs that check twice in throwaway copies: with only the new tests (they should fail) and with the whole change. A new turn meanwhile drops the result. Nothing is pushed or sent, and your files aren't touched. Off by default: it uses your machine's time.")}
          value={values.labProve}
          options={[
            { label: t("Off"), value: "off" },
            { label: t("After turns that change tests and code"), value: "auto" },
          ]}
          onValueChange={(v) => patch({ labProve: v as FaroValues["labProve"] })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
