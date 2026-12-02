/**
 * Interface language (Settings → Appearance → Language). Strings are keyed by their English text,
 * so a missing translation shows the English instead of a key. Agents' own text is never touched.
 * Each surface keeps its Spanish in `client/i18n/<area>.ts`; `{name}` placeholders are filled in.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { useCallback } from "react";
import { faroDevice } from "../shared/contracts";
import { ES_COMMON } from "./i18n/common";
import { ES_HOME } from "./i18n/home";
import { ES_INBOX } from "./i18n/inbox";
import { ES_MISSION } from "./i18n/mission";
import { ES_PANEL } from "./i18n/panel";
import { ES_SETTINGS } from "./i18n/settings";
import { ES_TIMELINE } from "./i18n/timeline";
import { ES_LAB } from "./i18n/lab";
import { ES_RADAR } from "./i18n/radar";
import { ES_SAFETY } from "./i18n/safety";
import { ES_MEMORY } from "./i18n/memory";
import { ES_TRACK } from "./i18n/track";
import { ES_HARVEST } from "./i18n/harvest";
import { ES_TAINT } from "./i18n/taint";
import { ES_WHY } from "./i18n/why";
import { ES_SHIP } from "./i18n/ship";
import { ES_COVERAGE } from "./i18n/coverage";
import { ES_PROFILE } from "./i18n/profile";
import { ES_RIPPLE } from "./i18n/ripple";
import { ES_PROBLEMS } from "./i18n/problems";
import { ES_AFFECTED } from "./i18n/affected";
import { ES_BOOT } from "./i18n/boot";
import { ES_FRAGILE } from "./i18n/fragile";
import { ES_SIZE } from "./i18n/size";
import { ES_DATA } from "./i18n/data";
import { ES_BREAKING } from "./i18n/breaking";
import { ES_HOUSE } from "./i18n/house";
import { ES_BENCH } from "./i18n/bench";
import { ES_TWICE } from "./i18n/twice";
import { ES_ENVS } from "./i18n/envs";
import { ES_STACK } from "./i18n/stack";

export type Lang = "en" | "es";
export type Vars = Readonly<Record<string, string | number>>;
export type Translate = (en: string, vars?: Vars) => string;

/** The Spanish table, put together the first time it is asked for: an English window never builds it. */
let es: Readonly<Record<string, string>> | null = null;
const ES = (): Readonly<Record<string, string>> => (es ??= { ...ES_COMMON, ...ES_HOME, ...ES_INBOX, ...ES_MISSION, ...ES_PANEL, ...ES_TIMELINE, ...ES_LAB, ...ES_RADAR, ...ES_SAFETY, ...ES_MEMORY, ...ES_TRACK, ...ES_HARVEST, ...ES_TAINT, ...ES_WHY, ...ES_SHIP, ...ES_COVERAGE, ...ES_PROFILE, ...ES_RIPPLE, ...ES_PROBLEMS, ...ES_AFFECTED, ...ES_BOOT, ...ES_FRAGILE, ...ES_SIZE, ...ES_DATA, ...ES_BREAKING, ...ES_HOUSE, ...ES_BENCH, ...ES_TWICE, ...ES_ENVS, ...ES_STACK, ...ES_SETTINGS });

export function translate(lang: Lang, en: string, vars?: Vars): string {
  const s = lang === "es" ? (ES()[en] ?? en) : en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

let lastLang: Lang = "en";

/** The language the last render read, for places that can't call hooks (error fallbacks). */
export const currentLang = (): Lang => lastLang;

export function useLang(): Lang {
  const device = useSettings(faroDevice);
  const lang = device.status === "ready" ? device.values.language : "en";
  lastLang = lang;
  return lang;
}

/** `const t = useT(); t("Needs you")`, `t("Resets in {time}", { time })`. */
export function useT(): Translate {
  const lang = useLang();
  return useCallback((en: string, vars?: Vars) => translate(lang, en, vars), [lang]);
}
