/** The two intervals: a digest tick every ten minutes and the minute's schedules, harvest and PR work. */

import { readFleet as loadFleet } from "../fleet";
import type { FaroContext } from "./context";
import { DIGEST_TICK_MS } from "./constants";
import type { FaroMaintenance } from "./maintenance";
import type { FaroServices } from "./services";
import type { Wires } from "./wires";

export function startTimers(ctx: FaroContext, services: FaroServices, maintenance: FaroMaintenance, wires: Wires): () => void {
  const digestTimer = setInterval(() => {
    const paseo = ctx.timerPaseo();
    if (!paseo) return;
    maintenance.reconcileWaits(paseo);
    // A council whose member died without ending its turn moves on instead of waiting forever.
    services.councils.watch(paseo);
    void ctx
      .valuesOrNull()
      .then((current) => services.digests.tick(paseo, current))
      .catch((error) => console.error("Faro: digest:", error));
    // Quota pace: one push per window that will run dry before its reset.
    void (async () => {
      const current = await ctx.valuesOrNull();
      if (current?.notifyPace === false || ctx.quietNow(current)) return;
      const fleet = await loadFleet(paseo);
      for (const alert of services.pace.pending(fleet.quotas)) await ctx.notify({ title: alert.title, body: alert.body, key: alert.key });
    })().catch((error) => console.error("Faro: pace:", error));
  }, DIGEST_TICK_MS);
  (digestTimer as { unref?: () => void }).unref?.();

  // Schedules every minute; the PR watch every other minute.
  let minute = 0;
  const minuteTimer = setInterval(() => {
    const paseo = ctx.timerPaseo();
    if (!paseo) return;
    minute++;
    void ctx
      .valuesOrNull()
      .then((current) => services.schedules.tick(paseo, current))
      .catch((error) => console.error("Faro: schedules:", error));
    // 1.13 H: with Use quota that would expire on, a plan about to reset with plenty left takes the oldest Someday task.
    void ctx
      .valuesOrNull()
      .then((current) => wires.harvest.tick(paseo, current))
      .catch((error) => console.error("Faro: harvest:", error));
    if (minute % 2 === 0) void services.prWatch.tick(paseo).catch((error) => console.error("Faro: PR watch:", error));
    // Snoozes "after the checks" and "when #N merges".
    void services.interrupts.tickPrs(paseo).catch((error) => console.error("Faro: snooze PR:", error));
  }, 60_000);
  (minuteTimer as { unref?: () => void }).unref?.();

  return () => {
    clearInterval(digestTimer);
    clearInterval(minuteTimer);
  };
}
