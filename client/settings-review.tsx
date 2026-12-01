/** Settings → Agents & Alerts → Review and approvals: evidence under answers, and Approve for me. */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function ReviewSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Review and approvals")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Evidence under answers")}
          hint={t("After an answer that changed files, a card says what actually ran: the checks and their results, screenshots. Verified appears only for a check that passed after the last edit.")}
          value={values.evidenceCards}
          onValueChange={(evidenceCards) => patch({ evidenceCards })}
        />
        <SettingsSwitch
          label={t("Allow Approve for me")}
          hint={t("Lets you turn it on for a thread. A decision model answers its routine permission requests, blocks risky ones and asks you when unsure. It sends the command text, secrets masked, to that model (set in Routing), and pauses after three blocks in a row. Off by default.")}
          value={values.approveForMe}
          onValueChange={(approveForMe) => patch({ approveForMe })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
