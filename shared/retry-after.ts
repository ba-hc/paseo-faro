/**
 * A provider's own "come back in N" from an error message. Its own module: the quota limit flow
 * (server/limits.ts) and the swarm's backoff (server/swarm/backoff.ts) both read it, and backoff
 * already imports limits.
 */

const RETRY_PHRASE =
  /(?:retry[- ]after|try again(?:\s+(?:in|after))?|retry(?:\s+(?:in|after))?|resets?(?:\s+(?:in|at))?|available(?:\s+(?:in|at))?)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?|secs?|m|minutes?|mins?|h|hours?)?/i;

/** `Retry-After: Wed, 21 Oct 2015 07:28:00 GMT` (an HTTP date rather than seconds). */
const RETRY_DATE = /retry[- ]after\s*[:=]\s*([A-Z][a-z]{2},[^\n]+)/i;

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

const unitOf = (unit: string | undefined): number => {
  if (!unit) return 1000;
  const key = unit.toLowerCase();
  if (key.startsWith("ms") || key.startsWith("milli")) return UNIT_MS.ms!;
  if (key.startsWith("h")) return UNIT_MS.h!;
  if (key.startsWith("m") && !key.startsWith("ms")) return UNIT_MS.m!;
  return UNIT_MS.s!;
};

/**
 * A provider's `retry-after`, in ms, from the usual wordings: `Retry-After: 120`, "try again in
 * 32s", "resets in 2m". Null when the text names no delay. A bare 429 with no delay is null, so
 * the exponential backoff decides.
 */
export function retryAfterMs(message: string | null | undefined, now = Date.now()): number | null {
  if (!message) return null;
  const dated = RETRY_DATE.exec(message);
  if (dated) {
    const at = Date.parse(dated[1]!);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const match = RETRY_PHRASE.exec(message);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.max(0, Math.round(value * unitOf(match[2])));
}
