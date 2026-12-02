/**
 * Settings → Agents & Alerts → Composer: how long a steer waits before it goes, whether an answer's
 * shell commands get a Run card, and whether answering opens the next agent that waits on you.
 */
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

const HOLDS: readonly number[] = [0, 2, 3, 5, 10];

export function ComposerSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Composer")}>
      <SettingsCard>
        <SettingsSelect
          label={t("Seconds a steer waits before it is sent")}
          hint={t("Time to cancel or edit a steer sent from Faro's composer. 0 sends it at once.")}
          value={String(values.steerHold)}
          options={HOLDS.map((s) => ({ label: s === 0 ? t("Send at once") : t("{n} s", { n: s }), value: String(s) }))}
          onValueChange={(v) => patch({ steerHold: Number(v) })}
        />
        <SettingsSwitch
          label={t("Offer an answer's commands")}
          hint={t("A card under an answer lists its shell commands with a Run button. Nothing runs until you press it.")}
          value={values.runBlocks}
          onValueChange={(runBlocks) => patch({ runBlocks })}
        />
        <SettingsSwitch
          label={t("After you answer, open the next one")}
          hint={t("Opens the next agent that waits on you, with a few seconds to stay where you are.")}
          value={values.openNext}
          onValueChange={(openNext) => patch({ openNext })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
