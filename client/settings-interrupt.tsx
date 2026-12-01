/**
 * Settings → Agents & Alerts → Interruptions: Quiet, holding notices while you type, the phone,
 * each type's level, and the rules your corrections made (each one removable).
 */
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Fragment } from "react";
import type { FaroValues } from "../shared/contracts";
import { ALERT_TYPE_LABEL, BASE_LEVEL, LEVEL_HINT, LEVEL_LABEL, type AlertType, type Level } from "../shared/interrupt";
import { useT } from "./i18n";

type Patch = (next: Partial<FaroValues>) => void;

/** The types you can set, in the order they're listed. Destructive commands stay critical. */
const SETTABLE: readonly AlertType[] = ["permission", "plan", "question", "failure", "limit", "finished"];
const CHOICES: readonly Level[] = ["passive", "active", "urgent"];

export function InterruptSettings({ values, patch }: { values: FaroValues; patch: Patch }) {
  const t = useT();
  const defaults = values.levelDefaults as Partial<Record<AlertType, Level>>;
  const levelRules = values.levelRules;
  const allowRules = values.allowRules;

  const setDefault = (type: AlertType, level: Level) => {
    const next = { ...values.levelDefaults };
    if (level === BASE_LEVEL[type].level) delete next[type];
    else next[type] = level as "passive" | "active" | "urgent";
    patch({ levelDefaults: next });
  };

  return (
    <>
      <SettingsSection title={t("Interruptions")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("Quiet")}
            hint={t("Only urgent and critical break through. The rest waits in the inbox.")}
            value={values.quiet}
            onValueChange={(quiet) => patch({ quiet })}
          />
          <SettingsSwitch
            label={t("Hold while I type or review")}
            hint={t("Active notices wait for a pause of a few seconds. Urgent and critical don't wait.")}
            value={values.holdWhileBusy}
            onValueChange={(holdWhileBusy) => patch({ holdWhileBusy })}
          />
          <SettingsSelect
            label={t("Send to phone")}
            hint={t("A push from this host. Passive items never send one.")}
            value={values.phoneMode}
            options={[
              { label: t("When I'm away"), value: "away" },
              { label: t("Always"), value: "always" },
              { label: t("Never"), value: "never" },
            ]}
            onValueChange={(v) => patch({ phoneMode: v as FaroValues["phoneMode"] })}
          />
          <SettingsSwitch
            label={t("Pretend I'm away")}
            hint={t("Sends to the phone even while a Faro window has you. Handy to test, or when you step out with it open.")}
            value={values.pretendAway}
            onValueChange={(pretendAway) => patch({ pretendAway })}
          />
          <SettingsSwitch
            label={t("Don't ask about files a thread created")}
            hint={t("Edits and deletes of files the same thread made, inside its project, are allowed for you. Shown on its card.")}
            value={values.allowOwnFiles}
            onValueChange={(allowOwnFiles) => patch({ allowOwnFiles })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Levels")}>
        <SettingsCard>
          {SETTABLE.map((type) => {
            const current = (defaults[type] ?? BASE_LEVEL[type].level) as Level;
            return (
              <SettingsSelect
                key={type}
                label={t(ALERT_TYPE_LABEL[type])}
                hint={t(LEVEL_HINT[current])}
                value={current}
                options={CHOICES.map((l) => ({ label: l === BASE_LEVEL[type].level ? t("{level} (default)", { level: t(LEVEL_LABEL[l]) }) : t(LEVEL_LABEL[l]), value: l }))}
                onValueChange={(v) => setDefault(type, v as Level)}
              />
            );
          })}
          <SettingsRow label={t(ALERT_TYPE_LABEL.destructive)} hint={t("Always critical: a command that can't be undone always asks, and you hold to confirm.")} />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("Rules from your corrections")}>
        <SettingsCard>
          {levelRules.length === 0 && allowRules.length === 0 ? (
            <SettingsRow label={t("No rules yet")} hint={t("Change a card's level, or pick Always… on a permission, and the rule shows here.")} />
          ) : null}
          {levelRules.map((r) => (
            <Fragment key={`level:${r.type}:${r.project}`}>
              <SettingsAction
                label={t("{type} in {project}: {level}", { type: t(ALERT_TYPE_LABEL[r.type as AlertType] ?? r.type), project: r.name || r.project, level: t(LEVEL_LABEL[r.level as Level] ?? r.level) })}
                hint={t("Set {when}", { when: new Date(r.at).toLocaleDateString() })}
                actionLabel={t("Remove")}
                onPress={() => patch({ levelRules: levelRules.filter((x) => !(x.type === r.type && x.project === r.project)) })}
              />
            </Fragment>
          ))}
          {allowRules.map((r) => (
            <Fragment key={`allow:${r.project}:${r.pattern}`}>
              <SettingsAction
                label={t("Always allow {pattern}", { pattern: r.pattern })}
                hint={t("In {project}", { project: r.name || r.project })}
                actionLabel={t("Remove")}
                onPress={() => patch({ allowRules: allowRules.filter((x) => !(x.project === r.project && x.pattern === r.pattern)) })}
              />
            </Fragment>
          ))}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
