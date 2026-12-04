/**
 * Helper agents that read and answer, and the critic that reads a plan before Auto-Run.
 *
 * A helper is read-only (it starts in the provider's ask mode, never full access), cheap by
 * default (the router picks for the kind of job and the vendor it should differ from), hidden
 * from the lists, and archived as soon as it has answered or run out of time. Nothing else here
 * starts an agent: the critic runs only when you ask for it, or when Auto-Run starts with the
 * setting "Critic before Auto-Run" on.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PaseoApi } from "./paseo";
import type { FaroValues } from "../shared/contracts";
import { applyFix, criticPrompt, openRisks, parseCritic, planTasks, type CriticNote } from "../shared/plan";
import { normPath } from "../shared/path";
import { laneLabel, pickConfig, type TaskKind, type Tier } from "../shared/router";
import { routeMeta, routeNow } from "./fleet";
import { faroState } from "./state";
import { latestExchange } from "./timeline";

// ── Helpers ───────────────────────────────────────────────────────────────────────────────────

export type HelperRun = {
  cwd: string;
  workspaceId?: string | null;
  prompt: string;
  title: string;
  kind: TaskKind;
  /** The vendors the helper should not be (the author's, so the review is a second pair of eyes). */
  avoidVendors?: string[];
  /** Pin a lane, when the contract named its checker. */
  prefer?: string | null;
  /** The highest tier it may use (1.20): reading a plan is a mid-tier job, not a max-tier one. */
  ceiling?: Tier;
  timeoutMs?: number;
};
export type HelperResult = { text: string | null; label: string | null; error: string | null };

export const HELPER_TIMEOUT_MS = 4 * 60_000;

/** Runs one helper to its answer and archives it. Never throws: a failure comes back as `error`. */
export async function runHelper(paseo: PaseoApi, values: FaroValues | null, run: HelperRun): Promise<HelperResult> {
  let id: string | null = null;
  try {
    const result = await routeNow(paseo, values, { kind: run.kind, avoidVendors: run.avoidVendors ?? [], ...(run.prefer ? { prefer: run.prefer } : {}), ...(run.ceiling ? { ceiling: run.ceiling } : {}) }, run.cwd);
    const pick = result.picks[0];
    if (!pick || pick.score <= -5) return { text: null, label: null, error: "No model has quota for a helper right now." };
    const options = {
      config: pickConfig(pick),
      prompt: run.prompt,
      title: run.title.slice(0, 70),
      // Hidden from the lists, the tabs and the notifications; still addressable here by id.
      background: true,
      // "faro.role" (not the label) is what makes the create hook start it read-only, without the Critic's own reply format.
      metadata: { ...routeMeta(pick, run.kind), "faro.role": "critic", "faro.helper": true },
    };
    const created = run.workspaceId ? await paseo.workspaces.ref(run.workspaceId).agents.create(options as never) : await paseo.agents.create({ ...options, cwd: run.cwd } as never);
    id = created.id;
    const handle = paseo.agents.ref(id);
    const done = await handle.waitForFinish(run.timeoutMs ?? HELPER_TIMEOUT_MS);
    if (done.status !== "idle") {
      const why = done.status === "permission" ? "it asked for a permission a helper can't get" : done.status === "timeout" ? "it took too long" : (done.error ?? done.status);
      return { text: null, label: laneLabel(pick), error: `The helper didn't answer: ${String(why).split("\n")[0]}` };
    }
    const text = done.lastMessage?.trim() || (await latestExchange(paseo, id)).answer;
    return { text: text ?? null, label: laneLabel(pick), error: text ? null : "The helper answered nothing." };
  } catch (error) {
    return { text: null, label: null, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (id) await paseo.agents.ref(id).archive().catch((error: unknown) => console.error("Faro: helper archive:", error));
  }
}

// ── The critic before Auto-Run ────────────────────────────────────────────────────────────────

type Stored = {
  at: string;
  hash: string;
  state: "running" | "done" | "failed";
  who: string | null;
  notes: CriticNote[];
  why: string[];
  /** Steps the critic added or rewrote, by step index, for the tag in the plan card. */
  edited: Record<string, "add" | "chg">;
  gate: boolean;
  message: string | null;
};

export type CriticView = {
  state: "none" | "running" | "done" | "failed";
  who: string | null;
  notes: CriticNote[];
  why: string[];
  gate: boolean;
  message: string | null;
};

const KEY = "critic";
const NONE: CriticView = { state: "none", who: null, notes: [], why: [], gate: false, message: null };

/** The plan's text as a short key, so notes about an old plan are never shown for a new one. */
export const planHash = (plan: string): string => createHash("sha1").update(plan.replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);

export type CriticDeps = {
  values: () => Promise<FaroValues | null>;
  /** Starts Auto-Run for the folder, skipping its critic. */
  startAutorun: (paseo: PaseoApi, cwd: string, workspaceId: string) => Promise<void>;
  helper?: typeof runHelper;
  /** Who wrote the plan: a critic should be another vendor. */
  vendorOf?: (paseo: PaseoApi, cwd: string) => Promise<string[]>;
};

export class Critics {
  private readonly deps: CriticDeps;
  private readonly running = new Set<string>();
  /** One resolve per folder at a time: two taps read the same plan and one would write over the other. */
  private readonly resolving = new Map<string, Promise<unknown>>();

  constructor(deps: CriticDeps) {
    this.deps = deps;
  }

  private all(): Record<string, Stored> {
    return { ...((faroState.get(KEY) as unknown as Record<string, Stored> | undefined) ?? {}) };
  }

  private put(cwd: string, next: Stored | null): void {
    const all = this.all();
    if (next) all[normPath(cwd)] = next;
    else delete all[normPath(cwd)];
    faroState.set(KEY, JSON.parse(JSON.stringify(all)));
  }

  /** The notes for the plan as it is now; none when the plan changed since. */
  async view(cwd: string): Promise<CriticView> {
    const stored = this.all()[normPath(cwd)];
    if (!stored) return NONE;
    const plan = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => null);
    if (stored.state === "running") return { ...NONE, state: "running", who: stored.who, message: stored.message };
    if (!plan || planHash(plan) !== stored.hash) return NONE;
    return { state: stored.state, who: stored.who, notes: stored.notes, why: stored.why, gate: stored.gate, message: stored.message };
  }

  /** Steps the critic added or rewrote, for the plan card's tags. */
  edited(cwd: string): Record<number, "add" | "chg"> {
    const stored = this.all()[normPath(cwd)];
    return stored ? Object.fromEntries(Object.entries(stored.edited).map(([k, v]) => [Number(k), v])) : {};
  }

  /** Reads the plan with a critic from another vendor. One at a time per folder. */
  async run(paseo: PaseoApi, cwd: string, workspaceId: string | null): Promise<CriticView> {
    const key = normPath(cwd);
    const plan = await readFile(join(cwd, ".faro", "plan.md"), "utf8").catch(() => null);
    if (!plan || !planTasks(plan).length) throw new Error("There is no plan to read: .faro/plan.md has no steps yet.");
    if (this.running.has(key)) return this.view(cwd);
    this.running.add(key);
    const started = new Date().toISOString();
    const previous = this.all()[key];
    this.put(cwd, { at: started, hash: planHash(plan), state: "running", who: null, notes: [], why: [], edited: previous?.hash === planHash(plan) ? previous.edited : {}, gate: false, message: "Reading the plan." });
    try {
      const avoid = this.deps.vendorOf ? await this.deps.vendorOf(paseo, cwd).catch(() => []) : [];
      const run = await (this.deps.helper ?? runHelper)(paseo, await this.deps.values(), {
        cwd,
        workspaceId,
        prompt: criticPrompt(plan),
        title: "Critic · reading the plan",
        kind: "review",
        // A plan is a few thousand tokens to read: a mid-tier model from another vendor reads it well.
        ceiling: "std",
        avoidVendors: avoid,
      });
      const parsed = run.text ? parseCritic(run.text, planTasks(plan).length) : null;
      if (!parsed) {
        this.put(cwd, { at: started, hash: planHash(plan), state: "failed", who: run.label, notes: [], why: [], edited: {}, gate: false, message: run.error ?? "The critic's answer couldn't be read." });
        return this.view(cwd);
      }
      this.put(cwd, { at: started, hash: planHash(plan), state: "done", who: run.label, notes: parsed.notes, why: parsed.why, edited: {}, gate: false, message: null });
      return this.view(cwd);
    } catch (error) {
      // The helper (or the settings read) failed after "running" was stored: without this the card
      // would say it is reading the plan forever.
      const why = error instanceof Error ? error.message : String(error);
      const line = why.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "The critic couldn't read the plan.";
      this.put(cwd, { at: started, hash: planHash(plan), state: "failed", who: null, notes: [], why: [], edited: {}, gate: false, message: line.slice(0, 300) });
      return this.view(cwd);
    } finally {
      this.running.delete(key);
    }
  }

  /** Applies note `index` to the plan, or marks it ignored. A note applied to a changed plan is refused. */
  async resolve(cwd: string, index: number, how: "apply" | "ignore"): Promise<CriticView> {
    const key = normPath(cwd);
    const previous = this.resolving.get(key) ?? Promise.resolve();
    const job = previous.then(
      () => this.resolveNow(cwd, index, how),
      () => this.resolveNow(cwd, index, how),
    );
    const tail = job.then(
      () => undefined,
      () => undefined,
    );
    this.resolving.set(key, tail);
    try {
      return await job;
    } finally {
      if (this.resolving.get(key) === tail) this.resolving.delete(key);
    }
  }

  private async resolveNow(cwd: string, index: number, how: "apply" | "ignore"): Promise<CriticView> {
    const key = normPath(cwd);
    const stored = this.all()[key];
    const note = stored?.notes[index];
    if (!stored || !note || note.a) return this.view(cwd);
    const file = join(cwd, ".faro", "plan.md");
    const plan = await readFile(file, "utf8");
    if (planHash(plan) !== stored.hash) throw new Error("The plan changed since the critic read it. Read it again.");
    const notes = stored.notes.map((n, i) => (i === index ? { ...n, a: (how === "apply" ? 1 : 2) as 1 | 2 } : n));
    let hash = stored.hash;
    const edited = { ...stored.edited };
    if (how === "apply" && note.fix) {
      const next = applyFix(plan, note);
      if (next.plan !== plan) {
        await writeFile(file, next.plan, "utf8");
        hash = planHash(next.plan);
        if (next.step !== null) edited[String(next.step)] = note.add || note.step === undefined ? "add" : "chg";
      }
    }
    const stillWaiting = stored.gate && notes.some((n) => n.k === "risk" && !n.a);
    this.put(cwd, { ...stored, notes, hash, edited, gate: stillWaiting });
    return this.view(cwd);
  }

  /**
   * Called by Auto-Run before its first step when the setting is on. Reads the plan, and holds
   * the run while a risk is open. A critic that couldn't run never blocks it: the run goes ahead.
   */
  async gate(paseo: PaseoApi, cwd: string, workspaceId: string | null): Promise<{ proceed: boolean; message: string | null }> {
    let view = await this.view(cwd);
    if (view.state !== "done") view = await this.run(paseo, cwd, workspaceId);
    if (view.state !== "done") return { proceed: true, message: view.message ? `The critic couldn't read the plan (${view.message}). Auto-Run goes ahead.` : null };
    const risks = openRisks(view.notes);
    if (!risks) return { proceed: true, message: null };
    const stored = this.all()[normPath(cwd)];
    if (stored) this.put(cwd, { ...stored, gate: true });
    return { proceed: false, message: `Auto-Run waits: ${risks} risk${risks === 1 ? " is" : "s are"} still open. Apply the fix or run as is.` };
  }

  /** "Apply and run" and "Run as is": the way out of the gate. Both start Auto-Run without asking the critic again. */
  async release(paseo: PaseoApi, cwd: string, workspaceId: string, fix: boolean): Promise<CriticView> {
    const stored = this.all()[normPath(cwd)];
    if (!stored) return this.view(cwd);
    if (fix) {
      for (const [i, n] of stored.notes.entries()) if (n.k === "risk" && !n.a && n.fix) await this.resolve(cwd, i, "apply");
    }
    const now = this.all()[normPath(cwd)];
    if (now) this.put(cwd, { ...now, gate: false });
    await this.deps.startAutorun(paseo, cwd, workspaceId);
    return this.view(cwd);
  }
}
