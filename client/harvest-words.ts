/**
 * Someday's sentences, built from the daemon's figures so they read in your language: how long until
 * a window resets, one line about a plan ("Claude: the 5-hour window resets in 40 min with 62 % left;
 * the week would keep 71 % — would harvest") and what a finished run came to. Pure, so they are tested
 * with the real Spanish dictionary.
 */
import type { Assessment, Verdict } from "../shared/harvest";
import type { Translate } from "./i18n";

/** "40 min", "1 h 20 min", "2 h". */
export function spanText(t: Translate, minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return t("{n} min", { n: m });
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? t("{h} h {m} min", { h, m: rest }) : t("{n} h", { n: h });
}

/** "5-hour window" and the like, in your language; a length Faro has no word for ("3-hour window") keeps its number. */
export function windowText(t: Translate, name: string): string {
  const hours = /^(\d+)-hour window$/.exec(name);
  return hours ? t("{n}-hour window", { n: Number(hours[1]) }) : t(name);
}

/** "the week", "the 5-hour window": how a window reads inside a sentence. */
export function shortText(t: Translate, short: string): string {
  const hours = /^the (\d+)-hour window$/.exec(short);
  return hours ? t("the {n}-hour window", { n: Number(hours[1]) }) : t(short);
}

/**
 * One line about a plan: "Claude: the 5-hour window resets in 40 min with 62 % left; the week would
 * keep 71 %", then what Faro does about it. Built here from the daemon's figures so it reads in your language.
 */
export function sourceLine(t: Translate, s: Assessment, on: boolean): string {
  const head = t("{plan}: the {name} resets in {time} with {left} % left", { plan: s.plan, name: windowText(t, s.reset.name), time: spanText(t, s.reset.minutes), left: s.reset.left });
  if (s.ok) {
    const keeps = s.others.filter((o) => !o.earlier && o.keeps !== null).map((o) => t("{short} would keep {n} %", { short: shortText(t, o.short), n: Math.round(o.keeps ?? 0) }));
    const line = keeps.length ? t("{head}; {keeps}", { head, keeps: keeps.join(", ") }) : head;
    return on ? t("{line} — would harvest", { line }) : t("{line} — could harvest once it is on", { line });
  }
  const bad = s.others.find((o) => !o.ok);
  if (!bad) return head;
  const why =
    bad.keeps === null || bad.left === null
      ? t("how much is left of {short} isn't reported", { short: shortText(t, bad.short) })
      : bad.earlier
        ? t("{short} has only {n} % left to run in", { short: shortText(t, bad.short), n: Math.round(bad.left) })
        : t("{short} would drop to {n} %; Faro keeps at least {need} %", { short: shortText(t, bad.short), n: Math.round(bad.keeps), need: Math.round(bad.need) });
  return t("{head}, but {why}", { head, why });
}

/** What a finished run came to, in words. No verdict yet means it is still working. */
export function verdictWords(t: Translate, verdict: Verdict | undefined): string {
  switch (verdict) {
    case "no change":
      return t("Changed nothing");
    case "check passes":
      return t("Changed files, the check passes");
    case "check fails":
      return t("Changed files, the check fails");
    case "no check":
      return t("Changed files, no check ran");
    case "failed":
      return t("The run failed");
    case "stopped":
      return t("Stopped");
    default:
      return t("Working");
  }
}
