/**
 * Settings → Agents & Alerts → Split into a stack (Faro 1.18 D): the switch for the Changes tab's card that proposes a stack of
 * small branches for a big one. Nothing else depends on it: checking the pieces and making the branches only happen on your tap.
 *
 * `<StackSettings values={values} patch={patch} />` goes right after `<HouseSettings … />`.
 */
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { FaroValues } from "../shared/contracts";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

export function StackSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  return (
    <SettingsSection title={t("Split into a stack")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Suggest a stack for big branches")}
          hint={t("On a big branch (over 600 changed lines or over 20 files) the Changes tab suggests a stack of small branches: each one reviewable alone, each one building on the one before, and none using code that only arrives in a later one. The plan is read from your commits with git on this computer; no model reads it and nothing is sent. Checking each piece runs the project's check in a throwaway copy, and making the branches creates local ones, each only when you tap. Faro never pushes, never changes your files, your index or HEAD, and never overwrites a branch. Off hides the card.")}
          value={values.stackCard}
          onValueChange={(stackCard) => patch({ stackCard })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
