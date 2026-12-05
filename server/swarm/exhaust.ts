/**
 * Small helpers shared by the swarm and the parallel build (1.24).
 */
import type { Pick } from "../../shared/router";
import { exhaustKeyFor, markExhausted } from "../fleet";
import { retryAfterMs } from "./backoff";
import type { StepLease } from "./leases";

/**
 * A lane ran out its rate-limit retries: mark its whole gateway, until the provider's retry-after
 * when the error names one (else the router's default window), so sibling steps that route next
 * pass it over at once instead of each burning their own retries on it. A soft mark: a bare 429 is
 * no proof the quota is gone, so a one-vendor swarm can still use the lane when nothing else is
 * open. Best effort.
 */
export function markLaneExhausted(pick: Pick, error: string | null, now = Date.now()): void {
  try {
    const wait = retryAfterMs(error, now);
    markExhausted(exhaustKeyFor(pick.lane.provider, pick.lane.model ?? null), wait !== null && wait > 0 ? now + wait : null, now, true);
  } catch {
    // Routing hints are best effort.
  }
}

/** A copy of the lease map one level deep: leases are flat records, so no JSON round-trip is needed. */
export function copyLeases(all: Readonly<Record<string, StepLease>>): Record<string, StepLease> {
  const out: Record<string, StepLease> = {};
  for (const [key, lease] of Object.entries(all)) out[key] = { ...lease };
  return out;
}
