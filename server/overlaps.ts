/**
 * Which threads edited the same files in the same folder in the last half hour (4.12), for
 * Mission's "Same files". It reads what `server/guard.ts` already works out for the guard's overlap
 * card (the files a turn edited, and who else touched them), and keeps the pairs a little while so
 * the board can show them. Per daemon run, in memory: after a restart the pairs come back as the
 * threads work again. Worktrees have their own folder, so they never pair.
 */
import { overlaps, turnFacts, type Touch } from "./guard";
import { DELEGATED_BY } from "../shared/contracts";
import { livePairs, notePair, pairKey, type Pair } from "../shared/mission";

type HookAgent = { id: string; title: string | null; cwd: string; background: boolean; parentAgentId: string | null; metadata?: Readonly<Record<string, unknown>> | null };

const WINDOW_MS = 30 * 60_000;

export class Overlaps {
  private touches = new Map<string, Touch>();
  private pairs: Pair[] = [];
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** After a completed turn, with the entries the hook read: the pairs this turn's edits made. */
  afterTurn(agent: HookAgent, entries: readonly unknown[] | null): Pair[] {
    // Threads a captain delegated work to report to their parent; only the threads you work with pair up.
    if (agent.background || agent.parentAgentId || typeof agent.metadata?.[DELEGATED_BY] === "string" || !agent.cwd || !entries) return [];
    const edited = turnFacts(entries as never, agent.cwd).edited;
    if (!edited.length) return [];
    const now = this.now();
    // A turn that never comes back (or an agent archived without a hook) would otherwise keep its
    // files for the life of the daemon. Nothing older than the window can pair again.
    for (const [id, touch] of this.touches) if (now - touch.at > WINDOW_MS) this.touches.delete(id);
    this.pairs = livePairs(this.pairs, () => true, now, WINDOW_MS);
    const mine: Touch = { agentId: agent.id, title: agent.title ?? agent.id.slice(0, 8), cwd: agent.cwd, files: edited, at: now };
    const hits = overlaps(mine, this.touches.values(), WINDOW_MS);
    this.touches.set(agent.id, mine);
    const at = new Date(now).toISOString();
    for (const h of hits) this.pairs = notePair(this.pairs, { a: agent.id, b: h.agentId, files: h.files }, at);
    return this.pairs.filter((p) => hits.some((h) => pairKey(p.a, p.b) === pairKey(agent.id, h.agentId)));
  }

  /** The pairs worth showing now. */
  view(): Pair[] {
    const now = this.now();
    for (const [id, touch] of this.touches) if (now - touch.at > WINDOW_MS) this.touches.delete(id);
    this.pairs = livePairs(this.pairs, () => true, now, WINDOW_MS);
    return this.pairs.map((p) => ({ ...p, files: [...p.files] }));
  }

  /** You asked the two to coordinate. */
  coordinated(a: string, b: string): void {
    const key = pairKey(a, b);
    this.pairs = this.pairs.map((p) => (pairKey(p.a, p.b) === key ? { ...p, co: true } : p));
  }

  /** A thread was archived: its pairs and its touch go. */
  forget(id: string): void {
    this.touches.delete(id);
    this.pairs = this.pairs.filter((p) => p.a !== id && p.b !== id);
  }
}
