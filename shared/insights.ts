import type { InsightCounts } from "./contracts";

/** One line for Settings: "68% of delegations on workhorses · 14 checks without a model · …". */
export function insightLine(c: InsightCounts): string {
  const parts: string[] = [];
  if (c.delegations) parts.push(`${Math.round((c.workhorse / c.delegations) * 100)}% of ${c.delegations} delegations on workhorses`);
  if (c.localChecks) parts.push(`${c.localChecks} checks without a model (${c.localPasses} passed)`);
  if (c.verifySaved) parts.push(`${c.verifySaved} Verify turns saved`);
  if (c.handoffs) parts.push(`${c.handoffs} quota handoffs${c.autoHandoffs ? ` (${c.autoHandoffs} automatic)` : ""}`);
  if (c.councilSkips) parts.push(`${c.councilSkips} council rebuttals skipped`);
  if (c.fastCommits) parts.push(`${c.fastCommits} commits on a fast model`);
  if (c.fastDistills) parts.push(`${c.fastDistills} fresh restarts distilled cheaply`);
  return parts.join(" · ");
}
