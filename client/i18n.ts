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

export type Lang = "en" | "es";
export type Vars = Readonly<Record<string, string | number>>;
export type Translate = (en: string, vars?: Vars) => string;

const ES: Readonly<Record<string, string>> = { ...ES_COMMON, ...ES_HOME, ...ES_INBOX, ...ES_MISSION, ...ES_PANEL, ...ES_TIMELINE, ...ES_SETTINGS };

export function translate(lang: Lang, en: string, vars?: Vars): string {
  const s = lang === "es" ? (ES[en] ?? en) : en;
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
