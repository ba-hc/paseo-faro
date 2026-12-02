/**
 * Settings for Faro 1.14 D: whether Open PR asks the agent to end the description with what Faro
 * checked ("Checked by Faro"), and whether a working card says how long turns like it usually take.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function ShipSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Pull requests and timing")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Put what Faro checked in the pull request")}
          hint={t("When you open a pull request from the Overview, the agent is asked to end the description with a short block of what Faro itself knows: the check it ran on these exact files (or that it ran on an earlier version, or not at all), whether the new tests are proven, held and skipped tests, secrets and new dependencies, conflicts with other branches and which models worked on it. Faro only reads: it runs nothing for this and sends nothing. Off asks for the description as before.")}
          value={values.prEvidence}
          onValueChange={(prEvidence) => patch({ prEvidence })}
        />
        <SettingsSwitch
          label={t("Say how long a turn usually takes")}
          hint={t("A working card says \"Usually about 6 min\" once Faro has seen five or more turns like it (the same project, kind of work and model), and \"Taking longer than usual\" past the longest of them. Faro keeps the last 40 durations for each on this computer and never sends them anywhere. Time spent waiting for your answer isn't counted.")}
          value={values.eta}
          onValueChange={(eta) => patch({ eta })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
