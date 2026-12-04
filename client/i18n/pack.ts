/**
 * The Spanish maps merged into one table, for the daemon's unbundled fallback and for the build
 * that turns them into the gzipped pack. The bundled daemon replaces this module with a small stub
 * (scripts/build.mjs), so no Spanish text is paid for twice.
 */
import { ES_AFFECTED } from "./affected";
import { ES_BENCH } from "./bench";
import { ES_BOOT } from "./boot";
import { ES_BREAKING } from "./breaking";
import { ES_COMMON } from "./common";
import { ES_COVERAGE } from "./coverage";
import { ES_DATA } from "./data";
import { ES_ENVS } from "./envs";
import { ES_FRAGILE } from "./fragile";
import { ES_HARVEST } from "./harvest";
import { ES_HOME } from "./home";
import { ES_HOUSE } from "./house";
import { ES_INBOX } from "./inbox";
import { ES_LAB } from "./lab";
import { ES_MEMORY } from "./memory";
import { ES_MISSION } from "./mission";
import { ES_PANEL } from "./panel";
import { ES_PROBLEMS } from "./problems";
import { ES_PROFILE } from "./profile";
import { ES_RADAR } from "./radar";
import { ES_RIPPLE } from "./ripple";
import { ES_SAFETY } from "./safety";
import { ES_SETTINGS } from "./settings";
import { ES_SHIP } from "./ship";
import { ES_SIZE } from "./size";
import { ES_STACK } from "./stack";
import { ES_TAINT } from "./taint";
import { ES_TIMELINE } from "./timeline";
import { ES_TRACK } from "./track";
import { ES_TWICE } from "./twice";
import { ES_WHY } from "./why";

/** Every Spanish entry, in the order the client used to merge it. */
export function sourceStrings(): Record<string, string> {
  return {
    ...ES_COMMON,
    ...ES_HOME,
    ...ES_INBOX,
    ...ES_MISSION,
    ...ES_PANEL,
    ...ES_TIMELINE,
    ...ES_LAB,
    ...ES_RADAR,
    ...ES_SAFETY,
    ...ES_MEMORY,
    ...ES_TRACK,
    ...ES_HARVEST,
    ...ES_TAINT,
    ...ES_WHY,
    ...ES_SHIP,
    ...ES_COVERAGE,
    ...ES_PROFILE,
    ...ES_RIPPLE,
    ...ES_PROBLEMS,
    ...ES_AFFECTED,
    ...ES_BOOT,
    ...ES_FRAGILE,
    ...ES_SIZE,
    ...ES_DATA,
    ...ES_BREAKING,
    ...ES_HOUSE,
    ...ES_BENCH,
    ...ES_TWICE,
    ...ES_ENVS,
    ...ES_STACK,
    ...ES_SETTINGS,
  };
}
