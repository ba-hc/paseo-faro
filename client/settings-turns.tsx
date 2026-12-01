/**
 * Settings for what a turn costs and leaves behind: the transcript (Everything, Hide passing steps,
 * Zen), the cost under each answer, the next-prompt suggestion and the clock on a live step; and,
 * in Routing, what happens when a vendor is down and the log line on a model change.
 */
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function TranscriptSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Transcript and cost")}>
      <SettingsCard>
        <SettingsSelect
          label={t("Transcript")}
          hint={t("Everything, only the steps that failed, or Zen: your message and the answer. Approvals and errors always show.")}
          value={values.density}
          options={[
            { label: t("Everything"), value: "full" },
            { label: t("Hide passing steps"), value: "quiet" },
            { label: t("Zen"), value: "zen" },
          ]}
          onValueChange={(v) => patch({ density: v as FaroValues["density"] })}
        />
        <SettingsSelect
          label={t("Cost of each answer")}
          hint={t("Tokens, price and speed under each answer. The price is the provider's own figure, so some models show none.")}
          value={values.costShow}
          options={[
            { label: t("On hover"), value: "hover" },
            { label: t("Always"), value: "always" },
            { label: t("Never"), value: "never" },
          ]}
          onValueChange={(v) => patch({ costShow: v as FaroValues["costShow"] })}
        />
        <SettingsSwitch
          label={t("Suggest the next prompt")}
          hint={t("The agent's Next line waits above the composer; one tap puts it in the box.")}
          value={values.suggestNext}
          onValueChange={(suggestNext) => patch({ suggestNext })}
        />
        <SettingsSwitch
          label={t("A clock on the live step")}
          hint={t("Tells slow from stuck. A working thread with no output for a minute says so, with a Nudge.")}
          value={values.stallClock}
          onValueChange={(stallClock) => patch({ stallClock })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function OutageSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Outages and model changes")}>
      <SettingsCard>
        <SettingsSelect
          label={t("When a vendor is down")}
          hint={t("Off shows a card with the buttons and nothing runs on its own. Retry waits 10 s, 20 s, up to 6 tries, sending \"continue\" each time, then asks you. Hand off continues on another vendor at once.")}
          value={values.outage}
          options={[
            { label: t("Off"), value: "off" },
            { label: t("Retry, 6 tries"), value: "retry" },
            { label: t("Hand off at once"), value: "handoff" },
          ]}
          onValueChange={(v) => patch({ outage: v as FaroValues["outage"] })}
        />
        <SettingsSwitch
          label={t("Log model changes")}
          hint={t("A line in the chat when the model or account behind a thread changes: from, to, why, and what the new one reads again.")}
          value={values.logSwitches}
          onValueChange={(logSwitches) => patch({ logSwitches })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
