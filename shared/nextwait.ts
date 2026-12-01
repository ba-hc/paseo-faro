/**
 * "After you answer, open the next one": which agent that is. The queue is what waits on you,
 * longest first (the order `/next` uses). The agent you just answered is still in it for a moment,
 * and so is anything else you answered in the last few seconds, so those are skipped.
 */
export function nextAfter<T extends { id: string }>(queue: readonly T[], answered: string, hidden: ReadonlySet<string>): T | null {
  return queue.find((a) => a.id !== answered && !hidden.has(a.id)) ?? null;
}
