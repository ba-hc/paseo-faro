/**
 * Your corrections, kept in Faro's host settings: a level for a kind of notice in a project, and
 * Always rules for commands. Writes read the latest values and retry once if another device saved
 * in between, so two quick corrections never drop one another.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { useCallback, useRef } from "react";
import { faroSettings, type FaroValues } from "../shared/contracts";
import { setLevelRule, type AlertType, type Level, type LevelRule } from "../shared/interrupt";

type Patch = (values: FaroValues) => Partial<FaroValues>;
const useHostSettings = () => useSettings(faroSettings);
type HostSettings = ReturnType<typeof useHostSettings>;

/**
 * The newest settings any mounted component has seen. A card hides the moment you answer it and
 * its write lands seconds later, so a write must not read the card's last render: the Inbox row
 * in the sidebar is always mounted and keeps this current, also after a reload.
 */
let newest: HostSettings | null = null;

export function useHostPatch(): (patch: Patch) => Promise<void> {
  const settings = useHostSettings();
  const own = useRef(settings);
  own.current = settings;
  if (settings.status === "ready") newest = settings;
  return useCallback(async (patch: Patch) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const s = newest?.status === "ready" ? newest : own.current;
      if (s.status !== "ready") throw new Error("Settings aren't loaded yet.");
      const ok = await s.save({ ...s.values, ...patch(s.values) }, s.revision);
      if (ok) return;
      // Saved elsewhere meanwhile: read the new revision and apply the change on top of it.
      await s.reload();
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error("Couldn't save the rule. Try again.");
  }, []);
}

export type LevelLevel = "passive" | "active" | "urgent";

/** Level rules and Always rules, read and written. */
export function useRules() {
  const settings = useSettings(faroSettings);
  const patch = useHostPatch();
  const values = settings.status === "ready" ? settings.values : null;
  const levelRules: readonly LevelRule[] = values?.levelRules ?? [];
  const levelDefaults = (values?.levelDefaults ?? {}) as Partial<Record<AlertType, Level>>;

  const setLevel = useCallback(
    (type: AlertType, project: string, name: string, level: Level) =>
      patch((v) => ({ levelRules: setLevelRule(v.levelRules, type, project, level, new Date().toISOString(), name) as FaroValues["levelRules"] })),
    [patch],
  );
  /** Puts back what was there before (a rule, or none). */
  const restoreLevel = useCallback(
    (type: AlertType, project: string, before: LevelRule | null) =>
      patch((v) => ({ levelRules: [...v.levelRules.filter((r) => !(r.type === type && r.project === project)), ...(before ? [before] : [])] as FaroValues["levelRules"] })),
    [patch],
  );
  const removeLevel = useCallback((type: AlertType, project: string) => patch((v) => ({ levelRules: v.levelRules.filter((r) => !(r.type === type && r.project === project)) })), [patch]);
  const setDefault = useCallback(
    (type: AlertType, level: LevelLevel | null) =>
      patch((v) => {
        const next = { ...v.levelDefaults };
        if (level) next[type] = level;
        else delete next[type];
        return { levelDefaults: next };
      }),
    [patch],
  );
  const addAllow = useCallback(
    (rule: { project: string; name: string; pattern: string }) =>
      patch((v) => ({
        allowRules: [...v.allowRules.filter((r) => !(r.project === rule.project && r.pattern === rule.pattern)), { ...rule, at: new Date().toISOString() }].slice(-100),
      })),
    [patch],
  );
  const removeAllow = useCallback((project: string, pattern: string) => patch((v) => ({ allowRules: v.allowRules.filter((r) => !(r.project === project && r.pattern === pattern)) })), [patch]);

  return { values, levelRules, levelDefaults, allowRules: values?.allowRules ?? [], setLevel, restoreLevel, removeLevel, setDefault, addAllow, removeAllow, patch };
}
