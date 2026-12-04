/**
 * A swarm's ceiling (1.23): tokens and, when the models report a price, dollars. The runner feeds it
 * the totals Hives already keeps after every step. Once a ceiling is reached it stops starting new
 * steps; the ones already at work finish, so their worktrees and merges are not thrown away.
 *
 * Per hive: make one `SwarmBudget` for one swarm. No ceiling (both limits null) never blocks, which
 * is how an unconfigured swarm behaved before this module existed.
 */
export type SwarmCost = { tokens: number; usd: number | null };

export type SwarmBudgetLimits = {
  /** Tokens the whole swarm may spend. null/undefined: no token ceiling. */
  maxTokens?: number | null;
  /** Dollars the whole swarm may spend. null/undefined: no cost ceiling. */
  maxUsd?: number | null;
};

export type SwarmBudgetSnapshot = {
  tokens: number;
  usd: number | null;
  maxTokens: number | null;
  maxUsd: number | null;
  remainingTokens: number | null;
  remainingUsd: number | null;
  stopped: boolean;
  reason: string | null;
};

const limit = (value: number | null | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const count = (value: number): string => Math.max(0, Math.round(value)).toLocaleString("en-US");

const money = (value: number): string => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export class SwarmBudget {
  private readonly maxTokens: number | null;
  private readonly maxUsd: number | null;
  private tokens = 0;
  private usd: number | null = null;
  private stopped = false;
  private why: string | null = null;

  constructor(limits: SwarmBudgetLimits | number = {}) {
    const spec = typeof limits === "number" ? { maxTokens: limits } : limits;
    this.maxTokens = limit(spec.maxTokens);
    this.maxUsd = limit(spec.maxUsd);
    this.evaluate();
  }

  /**
   * Feeds a total read from the swarm's models. Totals only grow (a missed read never lowers what
   * was already spent), matching `laterSpend` in shared/hive.ts.
   */
  observe(spend: SwarmCost | null | undefined): void {
    if (!spend) return;
    if (Number.isFinite(spend.tokens) && spend.tokens > this.tokens) this.tokens = spend.tokens;
    if (spend.usd !== null && Number.isFinite(spend.usd)) this.usd = Math.max(this.usd ?? 0, spend.usd);
    this.evaluate();
  }

  /** Alias for `observe`, for a caller that reads "record this spend". */
  record(spend: SwarmCost | null | undefined): void {
    this.observe(spend);
  }

  /** Stops new launches for a reason the runner found (a provider outage, a user's choice). */
  stop(reason = "the swarm's budget was reached"): void {
    if (!this.stopped) this.why = reason;
    this.stopped = true;
  }

  private evaluate(): void {
    if (this.stopped) return;
    if (this.maxTokens !== null && this.tokens >= this.maxTokens) {
      this.stopped = true;
      this.why = `the token budget was reached (${count(this.tokens)} of ${count(this.maxTokens)} tokens)`;
      return;
    }
    if (this.maxUsd !== null && this.usd !== null && this.usd >= this.maxUsd) {
      this.stopped = true;
      this.why = `the cost ceiling was reached (${money(this.usd)} of ${money(this.maxUsd)})`;
    }
  }

  /** May a new step start? Running steps are never interrupted by this. */
  canStart(): boolean {
    return !this.stopped;
  }

  get blocked(): boolean {
    return this.stopped;
  }

  /** Alias for the reason string, for a card that asks for `reason`. */
  get reason(): string | null {
    return this.why;
  }

  /** Alias for `blocked`. */
  get exceeded(): boolean {
    return this.stopped;
  }

  /** The sentence to surface on the swarm's card once a ceiling is hit, or null. */
  stopReason(): string | null {
    return this.why;
  }

  snapshot(): SwarmBudgetSnapshot {
    return {
      tokens: this.tokens,
      usd: this.usd,
      maxTokens: this.maxTokens,
      maxUsd: this.maxUsd,
      remainingTokens: this.maxTokens === null ? null : Math.max(0, this.maxTokens - this.tokens),
      remainingUsd: this.maxUsd === null || this.usd === null ? null : Math.max(0, this.maxUsd - this.usd),
      stopped: this.stopped,
      reason: this.why,
    };
  }
}
