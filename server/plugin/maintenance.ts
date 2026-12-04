/** Throttled housekeeping that runs from hook and RPC contexts. */

import type { PaseoApi } from "../paseo";
import * as faro from "../faro";
import { sweepThreads } from "../turns";
import { SWEEP_THROTTLE_MS, RECONCILE_THROTTLE_MS, ANNOUNCE_THROTTLE_MS } from "./constants";
import type { FaroContext } from "./context";
import type { FaroServices } from "./services";

export type FaroMaintenance = ReturnType<typeof createMaintenance>;

export function createMaintenance(ctx: FaroContext, services: FaroServices) {
  // ── Auto-archive, throttled, run from hook and RPC contexts ──
  let lastSweep = 0;
  let sweeping = false;
  async function maybeSweep(paseo: PaseoApi): Promise<boolean> {
    ctx.remember({ paseo });
    if (sweeping || Date.now() - lastSweep < SWEEP_THROTTLE_MS) return false;
    sweeping = true;
    try {
      const current = await ctx.values();
      if (!current.autoArchive && current.archiveThreadsAfterHours <= 0) return false;
      lastSweep = Date.now();
      if (current.autoArchive) {
        const { archived } = await faro.sweep(paseo, current, false);
        if (archived.length > 0) console.log(`Faro: archived ${archived.length} idle workspaces.`);
      }
      const threads = await sweepThreads(paseo, current.archiveThreadsAfterHours);
      if (threads.length > 0) console.log(`Faro: archived ${threads.length} finished threads.`);
      return true;
    } catch (error) {
      console.error("Faro: auto-archive:", error);
      return false;
    } finally {
      sweeping = false;
    }
  }

  let lastReconcile = 0;
  let lastAnnounce = 0;
  /** `announce` when a client just loaded: it can't see marks set before it connected. */
  function reconcileWaits(paseo: PaseoApi, announce = false): void {
    const now = Date.now();
    if (announce ? now - lastAnnounce < ANNOUNCE_THROTTLE_MS : now - lastReconcile < RECONCILE_THROTTLE_MS) return;
    lastReconcile = now;
    if (announce) lastAnnounce = now;
    void services.waits.reconcile(paseo, announce).catch((error) => console.error("Faro: waiting marks:", error));
    // Snoozes live in timers too; they come back from agent metadata once after a restart.
    void services.interrupts.recover(paseo).catch((error) => console.error("Faro: snoozes:", error));
    // Auto-resumes live in timers; after a daemon restart re-arm them from agent metadata (once).
    void services.limits.recover(paseo).catch((error) => console.error("Faro: auto-resume recover:", error));
  }

  return { maybeSweep, reconcileWaits };
}
