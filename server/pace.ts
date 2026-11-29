import { windowPace, type QuotaInfo } from "../shared/router";

/** A window that will empty before it resets, as one push. */
export type PaceAlert = { key: string; title: string; body: string; resetMs: number };

function until(iso: string, now: number): string {
  const ms = Math.max(0, Date.parse(iso) - now);
  const h = ms / 3600_000;
  return h < 1 ? `${Math.max(1, Math.round(ms / 60_000))}m` : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`;
}

/**
 * Windows on course to run dry before their reset, with under half left (earlier, a fast start is
 * just noise). Each window alerts once per reset: the key carries the reset time.
 */
export function paceAlerts(quotas: readonly QuotaInfo[], now = Date.now()): PaceAlert[] {
  const out: PaceAlert[] = [];
  for (const q of quotas) {
    if (q.status !== "available") continue;
    for (const w of q.windows) {
      const pace = windowPace(w, now);
      if (!pace?.runsOutAt || (w.remainingPct ?? 100) > 50 || !w.resetsAt) continue;
      const resetMs = Date.parse(w.resetsAt);
      if (!Number.isFinite(resetMs)) continue;
      out.push({
        // The reset rounded to the hour: sources that report "resets in N s" shift by seconds on
        // every read, and the exact string would make each tick look like a new window.
        key: `pace:${q.sourceId}:${w.id}:${Math.round(resetMs / 3600_000)}`,
        resetMs,
        title: `${q.label} runs out early`,
        body: `${w.label}: ${Math.round(w.remainingPct ?? 0)}% left, empty in ${until(pace.runsOutAt, now)} at this pace; it resets in ${until(w.resetsAt, now)}. Auto routing leans on other models meanwhile.`,
      });
    }
  }
  return out;
}

/** Remembers which alerts went out, so a ten-minute tick never repeats one. */
export class PaceWatch {
  /** Key → when it can be forgotten: an hour after its window resets (weekly windows included). */
  private sent = new Map<string, number>();

  pending(quotas: readonly QuotaInfo[], now = Date.now()): PaceAlert[] {
    for (const [k, until] of this.sent) if (now > until) this.sent.delete(k);
    const fresh = paceAlerts(quotas, now).filter((a) => !this.sent.has(a.key));
    for (const a of fresh) this.sent.set(a.key, a.resetMs + 3600_000);
    return fresh;
  }
}
