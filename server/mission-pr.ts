/**
 * The colour of a card's pull request (4.1): yellow while it waits, green when nothing is left to
 * wait for, purple once merged. One light `gh pr view` per folder, never for main, a couple at a
 * time, and a folder is read again only after a minute or two (longer when it has no PR or is
 * merged). What isn't known yet is answered as missing, and the read finishes in the background:
 * Mission asks again in a few seconds. Reads only; no model, nothing is written to GitHub.
 */
import { git } from "./git";
import { gh } from "./shell";
import { summarizeChecks } from "./pr";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import { hasOwnBranch, prChip, type PrChip } from "../shared/mission";

type Reader = (cwd: string, args: string[]) => Promise<{ ok: boolean; stdout: string; stderr: string; missing: boolean }>;

export type PrView = { number: number; state: string; isDraft: boolean; mergeable: string; reviewDecision: string | null; statusCheckRollup: unknown[] | null };

const OPEN_TTL_MS = 90_000;
const NONE_TTL_MS = 5 * 60_000;
const MERGED_TTL_MS = 10 * 60_000;
/** After gh is missing or signed out, don't try again for this long. */
const DOWN_MS = 10 * 60_000;
const PARALLEL = 2;
const CACHE_MAX = 200;

/** Whether "Merge when ready" is on for this folder's PR (F's PR care keeps it in Faro's state). */
export function careMerges(cwd: string): boolean {
  const all = faroState.get("prCare") as unknown as Record<string, { settings?: { autoMerge?: boolean }; merged?: boolean }> | undefined;
  const care = all?.[normPath(cwd)];
  return !!care?.settings?.autoMerge && !care.merged;
}

/** The chip for one `gh pr view` answer; null when it has no PR to show. Pure, exported for tests. */
export function chipFromView(view: PrView, auto: boolean): PrChip | null {
  const sum = summarizeChecks(view.statusCheckRollup as never);
  return prChip({ number: view.number, state: view.state, draft: !!view.isDraft, mergeable: view.mergeable ?? "", review: view.reviewDecision || null, checks: { passing: sum.passing, failing: sum.failing, pending: sum.pending } }, auto);
}

type Entry = { at: number; chip: PrChip | null };

export class CardPrs {
  private cache = new Map<string, Entry>();
  private inflight = new Set<string>();
  private waiting: string[] = [];
  private running = 0;
  private downUntil = 0;
  private readonly read: Reader;
  private readonly branchOf: (cwd: string) => Promise<string | null>;
  private readonly auto: (cwd: string) => boolean;
  private readonly now: () => number;

  constructor(opts: { read?: Reader; branchOf?: (cwd: string) => Promise<string | null>; auto?: (cwd: string) => boolean; now?: () => number } = {}) {
    this.read = opts.read ?? ((cwd, args) => gh(cwd, args));
    this.branchOf = opts.branchOf ?? ((cwd) => git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).then((out) => out.trim() || null).catch(() => null));
    this.auto = opts.auto ?? careMerges;
    this.now = opts.now ?? Date.now;
  }

  private ttl(e: Entry): number {
    return !e.chip ? NONE_TTL_MS : e.chip.tone === "merged" ? MERGED_TTL_MS : OPEN_TTL_MS;
  }

  /**
   * What is known now for each folder, and how many are still being read. A folder on main has no
   * PR of its own and answers null at once. A stale answer is served while the new one is fetched.
   */
  lookup(items: ReadonlyArray<{ cwd: string; /** Undefined: not known here, so the daemon asks git. */ branch?: string | null }>): { prs: Record<string, PrChip | null>; pending: number } {
    const prs: Record<string, PrChip | null> = {};
    let pending = 0;
    const now = this.now();
    for (const { cwd, branch } of items) {
      // A branch the screen already knows (main, detached) has no PR of its own. Without one the folder is asked.
      if (!cwd || (branch !== undefined && !hasOwnBranch(branch))) {
        if (cwd) prs[cwd] = null;
        continue;
      }
      const key = normPath(cwd);
      const hit = this.cache.get(key);
      if (hit) prs[cwd] = hit.chip && hit.chip.tone !== "merged" ? { ...hit.chip, auto: this.auto(cwd) } : hit.chip;
      if (hit && now - hit.at < this.ttl(hit)) continue;
      // With gh missing or signed out nothing will arrive: say "none" instead of making Mission wait for it.
      if (!hit && now < this.downUntil) {
        prs[cwd] = null;
        continue;
      }
      if (!hit) pending++;
      this.queue(cwd, key);
    }
    return { prs, pending };
  }

  private queue(cwd: string, key: string): void {
    if (this.now() < this.downUntil || this.inflight.has(key)) return;
    this.inflight.add(key);
    this.waiting.push(cwd);
    this.pump();
  }

  private pump(): void {
    while (this.running < PARALLEL && this.waiting.length) {
      const cwd = this.waiting.shift()!;
      this.running++;
      void this.fetch(cwd).finally(() => {
        this.running--;
        this.inflight.delete(normPath(cwd));
        this.pump();
      });
    }
  }

  private async fetch(cwd: string): Promise<void> {
    const key = normPath(cwd);
    // A git read that fails (a lock, an index being rewritten) says nothing about whether the
    // branch has a PR: leave the folder uncached so the next look asks again.
    let branch: string | null;
    try {
      branch = await this.branchOf(cwd);
    } catch {
      return;
    }
    try {
      // main has no PR of its own: one cheap git call spares gh.
      if (!hasOwnBranch(branch)) {
        this.cache.set(key, { at: this.now(), chip: null });
        return;
      }
      const res = await this.read(cwd, ["pr", "view", "--json", "number,state,isDraft,mergeable,reviewDecision,statusCheckRollup"]);
      if (!res.ok) {
        // gh missing or signed out: stop asking for a while. No PR for the branch is a plain answer.
        if (res.missing || /auth|login/i.test(res.stderr)) this.downUntil = this.now() + DOWN_MS;
        this.cache.set(key, { at: this.now(), chip: null });
      } else {
        const view = JSON.parse(res.stdout) as PrView;
        this.cache.set(key, { at: this.now(), chip: typeof view.number === "number" ? chipFromView(view, this.auto(cwd)) : null });
      }
    } catch {
      this.cache.set(key, { at: this.now(), chip: null });
    }
    if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
  }
}
