/**
 * Settings → Agents & Alerts → House checks (Faro 1.17 D): the one switch for your team's own pattern checks, the
 * line that tells agents about them, the rules Faro suggests from your review notes, and the notes it keeps for that.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function HouseSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("House checks")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Check the lines a branch adds against your team's rules")}
          hint={t("Patterns you list as checks in .faro/config.json (once you trust the file) are looked for in the lines a branch adds, with git on this computer, and shown in the Changes tab. Agents that open in a git project get one line naming them. When you leave the same review note several times, Faro offers to make it a rule; the notes you send are kept on this computer, with secrets masked, only to notice that. No model reads anything and nothing is sent. Off: no checks, no line for new agents, no suggestions, and no notes kept.")}
          value={values.houseChecks}
          onValueChange={(houseChecks) => patch({ houseChecks })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
