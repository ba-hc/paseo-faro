/**
 * Settings → Agents & Alerts → Breaking for clients (Faro 1.17 C): the switch that gives agents the
 * `faro_contract_changes` tool. The Changes tab's card reads the same files from git and doesn't depend on it.
 *
 * `<BreakingSettings values={values} patch={patch} />` goes right after `<FragileSettings … />`.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function BreakingSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Breaking for clients")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Give agents faro_contract_changes")}
          hint={t("After a change to an OpenAPI or Swagger spec, a GraphQL schema or a .proto file, an agent can ask faro_contract_changes which changes break clients built for the old contract: an operation, type, field or rpc removed, a required parameter or field added, a type changed, an enum value removed. Each file is compared with its version where the branch forked, read from git on this computer; no model reads it and nothing is sent. The Changes tab shows the same list and doesn't depend on this. Off gives new agents no faro_contract_changes.")}
          value={values.breakingTool}
          onValueChange={(breakingTool) => patch({ breakingTool })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
