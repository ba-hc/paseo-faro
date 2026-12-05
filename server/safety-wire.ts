/**
 * The safety checks' one piece of daemon wiring: the merge paths read the safetyHolds setting
 * through `setSafetySettings`, with no settings in hand. The findings themselves ride along in
 * the hard checks the PR panel reads; nothing here starts a model.
 */
import type { FaroValues } from "../shared/contracts";
import { setSafetySettings } from "./hardchecks";

export type SafetyDeps = {
  /** Faro's settings, or null when they can't be read. */
  values: () => Promise<FaroValues | null>;
};

export function registerSafety(deps: SafetyDeps): { dispose(): void } {
  setSafetySettings(deps.values);
  return {
    dispose() {
      setSafetySettings(null);
    },
  };
}
