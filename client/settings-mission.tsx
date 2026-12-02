/**
 * Settings for Mission Control (4.19): the line on each working card, looking at a card without
 * opening it, and putting what is blocked first. All of it is per device. The line is read from the
 * stream the daemon already watches; no model reads your threads for it.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { faroMission, type MissionValues } from "../shared/mission";
import { useT } from "./i18n";

export function MissionSettings() {
  const t = useT();
  const settings = useSettings(faroMission);
  if (settings.status !== "ready") return null;
  const v = settings.values;
  const patch = (next: Partial<MissionValues>) => void settings.save({ ...v, ...next }, settings.revision).catch(() => undefined);
  return (
    <SettingsSection title={t("Mission Control")}>
      <SettingsCard>
        <SettingsSelect
          label={t("A line on each card")}
          hint={t("What a working thread is doing now, read from its own stream. No model reads your threads for it.")}
          value={v.line}
          options={[
            { label: t("Live"), value: "live" },
            { label: t("Off"), value: "off" },
          ]}
          onValueChange={(line) => patch({ line })}
        />
        <SettingsSwitch
          label={t("Look on hover")}
          hint={t("Rest on a card to read its live steps, its question or its summary without opening it. A long press does it on a phone.")}
          value={v.peek}
          onValueChange={(peek) => patch({ peek })}
        />
        <SettingsSwitch
          label={t("Blocked first")}
          hint={t("Failures, limits and stopped threads go to the top of the board.")}
          value={v.blockedFirst}
          onValueChange={(blockedFirst) => patch({ blockedFirst })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
