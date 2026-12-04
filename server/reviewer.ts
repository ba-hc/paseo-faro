/**
 * The guided review: when you press Start, a reviewer from another vendor reads the branch's diff
 * and answers with stops to walk through, findings and the order to read the files in. It is a
 * background helper, read-only, started only by you, and archived once it has answered. The
 * review is kept per folder with each finding's state (To address, Fixing, Fixed in <sha>, Not
 * valid); a finding you call not valid is remembered for this folder and kept out of the next review.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { faroState } from "./state";
import { normPath } from "../shared/path";
import {
  fingerprint,
  parseReview,
  readStates,
  reviewPromptText,
  settleFixing,
  OPEN,
  type Finding,
  type FindingState,
  type ReviewDoc,
} from "../shared/reviewdoc";

export type ReviewRecord = {
  /** The branch head the review was made at: a review of an older head says so. */
  head: string;
  at: string;
  by: string;
  vendor: string;
  status: "running" | "ready" | "failed";
  agentId: string | null;
  error: string | null;
  doc: ReviewDoc | null;
  states: Record<string, FindingState>;
  /** The reviewer's plain answer, when its block was unusable: shown instead of nothing. */
  plain: string | null;
};

export type ReviewMaterial = { branch: string | null; head: string; files: Array<{ status: string; path: string }>; diff: string; cut: boolean };

export type ReviewDeps = {
  /** A reviewer away from the lead's vendor, or null when no model has quota. */
  route: (avoidVendors: string[]) => Promise<{ config: Record<string, unknown>; label: string; vendor: string } | null>;
  material: (cwd: string) => Promise<ReviewMaterial>;
  /** Starts the background reviewer and returns its id. */
  spawn: (input: { prompt: string; config: Record<string, unknown>; title: string; metadata: Record<string, string> }) => Promise<string>;
  /** Waits for it and returns its last message (or why it failed). */
  finish: (agentId: string) => Promise<{ text: string | null; error: string | null }>;
  archive: (agentId: string) => Promise<void>;
  now: () => number;
};

const STORE = "reviews";
const DISMISSED = "reviewDismissed";
const DISMISSED_MAX = 60;
/** A review still "running" this long after it started is stuck: a new one may start. */
const STUCK_MS = 15 * 60_000;

const reviews = (): Record<string, ReviewRecord> => ({ ...((faroState.get(STORE) as unknown as Record<string, ReviewRecord> | undefined) ?? {}) });
const saveReviews = (all: Record<string, ReviewRecord>) => faroState.set(STORE, JSON.parse(JSON.stringify(all)));
const dismissedAll = (): Record<string, string[]> => ({ ...((faroState.get(DISMISSED) as unknown as Record<string, string[]> | undefined) ?? {}) });

export const dismissedFor = (cwd: string): string[] => dismissedAll()[normPath(cwd)] ?? [];

/** Three lines of the file around `line`, each as "<number>\t<text>", for the stop card. Nothing when the file isn't readable. */
export async function excerptOf(cwd: string, file: string, line: number, radius = 2): Promise<string[]> {
  try {
    // The reviewer's answer is model output: a `../` or a symlink must not read a file outside
    // the project and show it in a card. Resolve both sides and keep the real path under cwd.
    const root = await realpath(cwd);
    const real = await realpath(join(cwd, file));
    const rootKey = normPath(root);
    const realKey = normPath(real);
    if (realKey !== rootKey && !realKey.startsWith(`${rootKey}/`)) return [];
    const info = await stat(real);
    if (!info.isFile() || info.size > 512 * 1024) return [];
    const lines = (await readFile(real, "utf8")).split(/\r?\n/);
    const from = Math.max(1, line - radius);
    const to = Math.min(lines.length, line + radius);
    const out: string[] = [];
    for (let n = from; n <= to; n++) out.push(`${n}\t${(lines[n - 1] ?? "").slice(0, 200)}`);
    return out;
  } catch {
    return [];
  }
}

export class Reviewer {
  private readonly deps: ReviewDeps;
  /** Reviews being waited on, so a second Start while one runs is refused. */
  private readonly active = new Set<string>();

  constructor(deps: ReviewDeps) {
    this.deps = deps;
  }

  get(cwd: string): ReviewRecord | null {
    return reviews()[normPath(cwd)] ?? null;
  }

  private put(cwd: string, record: ReviewRecord): void {
    const all = reviews();
    all[normPath(cwd)] = record;
    saveReviews(all);
  }

  /**
   * Starts a review. Returns once the reviewer has been started; the answer is read in the
   * background (`done` resolves when it has been stored, for tests). Refused while one runs.
   */
  async start(cwd: string, opts: { leadVendor: string | null; again?: boolean }): Promise<{ by: string; done: Promise<void> }> {
    const key = normPath(cwd);
    const now = this.deps.now();
    const running = this.get(cwd);
    if (this.active.has(key) || (running?.status === "running" && now - Date.parse(running.at) < STUCK_MS)) throw new Error("A review is already running here.");
    // Reserve before the first await: two taps must not both pass the check, read the diff and
    // start a reviewer each (the slower one would overwrite the record and leak its agent).
    this.active.add(key);
    let agentId: string | null = null;
    try {
      const material = await this.deps.material(cwd);
      if (!material.files.length) throw new Error("There are no changes to review.");
      const pick = await this.deps.route(opts.leadVendor ? [opts.leadVendor] : []);
      if (!pick) throw new Error("No reviewer from another vendor has quota right now.");
      const previous = this.get(cwd);
      const fixedTitles = opts.again && previous?.doc ? previous.doc.findings.filter((f) => previous.states[f.id]?.state === "fixed").map((f) => `${f.file}: ${f.title}`) : [];
      const prompt = reviewPromptText({ branch: material.branch, files: material.files, diff: material.diff, cut: material.cut, dismissed: dismissedFor(cwd), fixed: fixedTitles });
      agentId = await this.deps.spawn({ prompt, config: pick.config, title: `Review · ${pick.label}`.slice(0, 70), metadata: { "faro.review": "1" } });
      this.put(cwd, { head: material.head, at: new Date(now).toISOString(), by: pick.label, vendor: pick.vendor, status: "running", agentId, error: null, doc: opts.again ? (previous?.doc ?? null) : null, states: opts.again ? (previous?.states ?? {}) : {}, plain: null });
      const done = this.collect(cwd, agentId, material.head, pick, opts.again ? (previous ?? null) : null).finally(() => this.active.delete(key));
      return { by: pick.label, done };
    } catch (error) {
      this.active.delete(key);
      // A reviewer spawned before a later failure (the record write) must not be left running.
      if (agentId) await this.deps.archive(agentId).catch(() => undefined);
      throw error;
    }
  }

  private async collect(cwd: string, agentId: string, head: string, pick: { label: string; vendor: string }, previous: ReviewRecord | null): Promise<void> {
    const at = new Date(this.deps.now()).toISOString();
    let result: { text: string | null; error: string | null };
    try {
      result = await this.deps.finish(agentId);
    } catch (error) {
      result = { text: null, error: error instanceof Error ? error.message : String(error) };
    }
    try {
      const { doc, error } = parseReview(result.text);
      const base = { head, at, by: pick.label, vendor: pick.vendor, agentId: null as string | null };
      if (!doc) {
        this.put(cwd, { ...base, status: "failed", error: result.error ?? error, doc: previous?.doc ?? null, states: previous?.states ?? {}, plain: result.text ? result.text.slice(0, 3000) : null });
      } else {
        for (const stop of doc.stops) stop.excerpt = await excerptOf(cwd, stop.file, stop.line);
        // States carry over by finding id; what you called not valid before stays that way, without asking the reviewer twice.
        const dismissed = new Set(dismissedFor(cwd));
        const states: Record<string, FindingState> = {};
        for (const f of doc.findings) {
          const was = previous?.states[f.id];
          states[f.id] = dismissed.has(fingerprint(f)) ? { state: "invalid", sha: null, headAtFix: null, at } : was && was.state !== "fixing" ? was : OPEN;
        }
        this.put(cwd, { ...base, status: "ready", error: null, doc, states, plain: null });
      }
    } finally {
      // The reviewer is a hidden helper: archive it even if storing its answer failed.
      await this.deps.archive(agentId).catch(() => undefined);
    }
  }

  /** Marks findings fixing, not valid (remembered), or open again. */
  setFindings(cwd: string, ids: readonly string[], action: "fixing" | "invalid" | "open", head: string | null): Finding[] {
    const record = this.get(cwd);
    if (!record?.doc) throw new Error("There is no review for this folder.");
    const found = record.doc.findings.filter((f) => ids.includes(f.id));
    const at = new Date(this.deps.now()).toISOString();
    const dismissed = dismissedAll();
    const key = normPath(cwd);
    let list = dismissed[key] ?? [];
    for (const f of found) {
      if (action === "fixing") record.states[f.id] = { state: "fixing", sha: null, headAtFix: head, at };
      else if (action === "invalid") {
        record.states[f.id] = { state: "invalid", sha: null, headAtFix: null, at };
        if (!list.includes(fingerprint(f))) list = [...list, fingerprint(f)];
      } else {
        record.states[f.id] = { ...OPEN, at };
        list = list.filter((x) => x !== fingerprint(f));
      }
    }
    dismissed[key] = list.slice(-DISMISSED_MAX);
    faroState.set(DISMISSED, JSON.parse(JSON.stringify(dismissed)));
    this.put(cwd, record);
    return found;
  }

  /** A turn of the lead ended: findings asked to be fixed settle only on an edit of their file and a commit. */
  settle(cwd: string, turn: { edited: readonly string[]; head: string | null }): void {
    const record = this.get(cwd);
    if (!record?.doc || !Object.values(record.states).some((s) => s.state === "fixing")) return;
    const states = settleFixing(readStates(record.states), record.doc.findings, { ...turn, at: new Date(this.deps.now()).toISOString() });
    this.put(cwd, { ...record, states });
  }
}

/** Tests. */
export function resetReviews(): void {
  faroState.set(STORE, {});
  faroState.set(DISMISSED, {});
}
