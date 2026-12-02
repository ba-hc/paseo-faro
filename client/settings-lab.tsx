/**
 * Settings for the proof lab (Faro 1.13): whether a turn that changed both tests and code is proven
 * in the background; and (1.14) how many small changes "Do the tests bite?" tries. "Prove the tests",
 * "Which turn broke it", "Do the tests bite?" and "Flaky here" themselves live on the Overview
 * panel's Checks tab and only run when you tap.
 */
import { SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

/** The choices, plus the current value when it isn't one of them (set in an import, say), so the row never shows nothing. */
function choices(current: number, steps: readonly number[]): number[] {
  return steps.includes(current) ? [...steps] : [...steps, current].sort((a, b) => a - b);
}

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
        <SettingsSelect
          label={t("Changes to try when probing the tests")}
          hint={t("How many lines of your change it breaks, one small change each, running the check in a throwaway copy after every one. More is slower: each run takes as long as your check does, and the whole probe stops after about 15 minutes. It runs only when you tap Probe; your files aren't touched and nothing is sent.")}
          value={String(values.labMutants)}
          options={choices(values.labMutants, [3, 4, 6, 9, 12]).map((n) => ({ label: String(n), value: String(n) }))}
          onValueChange={(v) => patch({ labMutants: Number(v) })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
