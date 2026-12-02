/** Settings → Agents & Alerts → Rule of Two (Faro 1.13): guard against an agent that has all three ways of leaking a key. */
import { SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function TaintSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Rule of Two")}>
      <SettingsCard>
        <SettingsSelect
          label={t("Rule of Two")}
          hint={
            values.ruleOfTwo === "guard"
              ? t("An agent that read untrusted content, touched a secret and can send data out has all three ways to leak a key. Any two are fine. The request that would make three is never answered for you: it comes critical, and allowing it takes a hold.")
              : t("Off. Faro doesn't track what agents read or send, and answers requests as before.")
          }
          value={values.ruleOfTwo}
          options={[
            { label: t("Guard"), value: "guard" },
            { label: t("Off"), value: "off" },
          ]}
          onValueChange={(ruleOfTwo) => patch({ ruleOfTwo })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
