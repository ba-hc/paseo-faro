/**
 * Settings → Agents & Alerts → Provenance (Faro 1.14): the switch that records which thread made each
 * commit, and the one that also writes a git note on it. The record is a file on this host
 * (`~/.paseo/faro-provenance.jsonl`); the note, when asked for, is local and Faro never pushes it.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function WhySettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Provenance")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Record which thread made each commit")}
          hint={t("When a turn ends, the commits it made are noted on this machine (~/.paseo/faro-provenance.jsonl, the newest 20,000): which thread and model, and what it was asked. Agents of the project can ask faro_why about a line, you can with /why, and the Overview's commits show their thread. Nothing in your repository changes and nothing is sent anywhere; no model reads it. Off records nothing more and gives new agents no faro_why; what is stored stays.")}
          value={values.provenance}
          onValueChange={(provenance) => patch({ provenance })}
        />
        <SettingsSwitch
          label={t("Write a git note on each commit")}
          hint={t("Adds a short note under refs/notes/faro on each commit a thread made, so git log --notes=faro shows it. This changes your repository (a new ref). The notes stay local: Faro never pushes them, and git doesn't either unless you push refs/notes/faro yourself.")}
          value={values.provenanceNotes}
          disabled={!values.provenance}
          onValueChange={(provenanceNotes) => patch({ provenanceNotes })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
