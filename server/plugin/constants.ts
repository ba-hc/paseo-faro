/** Shared thresholds and fixed text for the plugin runtime. */

import { RESULT_BLOCK_HELP } from "../../shared/worker";

/** 1.21.1: how long after load Faro waits for a hook before opening its own connection for the timers. */
export const BOOT_DELAY_MS = 15_000;
export const BOOT_RETRY_MS = 60_000;
export const BOOT_TRIES = 5;
/** How long the boot connection stays open after the plugin's API arrives, for a timer run in flight. */
export const BOOT_GRACE_MS = 30_000;

export const SWEEP_THROTTLE_MS = 30 * 60 * 1000;
export const RECONCILE_THROTTLE_MS = 60 * 1000;
export const ANNOUNCE_THROTTLE_MS = 3 * 1000;

export const NEWLINE = String.fromCharCode(10);

export const DIGEST_TICK_MS = 10 * 60_000;

/** Agents faro_delegate started do the work themselves and report in a fixed shape. */
export const WORKER_NOTE = [
  "## Faro subagent",
  "The main agent delegated this to you. Do it yourself, without delegating or asking; if ambiguous, pick the sensible option and note it.",
  "Verify with real commands and quote the output; nothing irreversible, no push. Stop when the brief's check passes: no extra stress, mutant or coverage runs.",
  "Before editing, `faro_claim` your files; if another agent holds one, work around it or say so.",
  "For searches, answer in under 300 words with paths and line numbers, no code dumps.",
  "Say what you changed, the check you ran with its result, and risks.",
  RESULT_BLOCK_HELP,
].join(NEWLINE);
