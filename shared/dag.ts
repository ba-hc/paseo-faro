/**
 * A plan's steps as a directed acyclic graph.
 *
 * `planBatches` cuts a plan into hard waves: every step of a wave waits for the slowest step of
 * the one before. This is the scheduler that replaces those barriers. It answers three questions
 * without touching a clock or a file: in what order may the steps run (`topoOrder`), how much work
 * is behind each one (`criticalWeights`), and what may start right now (`nextReady`).
 *
 * Pure: no Node builtins, no I/O, no timers.
 */
import { planPath } from "./plan";

/** What the graph needs from a step: the indexes it waits for. */
export type DagInput = { needs: readonly number[] };

/** A step as the scheduler sees it. */
export type DagStep = DagInput & {
  /** Files or folders the step writes. Two steps sharing one never run at once. */
  files?: readonly string[];
  /** The plan's estimate; `criticalWeights` uses it, and defaults to 1 minute. */
  minutes?: number | null;
};

export type DagNode = {
  /** The step's place in the array `buildDag` was given. */
  index: number;
  /** Indexes this step waits for: in range, deduplicated, never itself, sorted. */
  needs: number[];
  /** Indexes that wait for this step. */
  dependents: number[];
};

export type Dag = {
  nodes: DagNode[];
  /** `[dependency, dependent]` for every edge, in node order. */
  edges: Array<[number, number]>;
  /** Dependencies before dependents. A step in a cycle is left out. */
  order: number[];
  /** One concrete cycle in `needs` order, or null when the graph is acyclic. */
  cycle: number[] | null;
};

/** A cycle a scheduler may not pretend to order. Carries the indexes that wait on each other. */
export class DagCycleError extends Error {
  readonly cycle: number[];

  constructor(cycle: readonly number[]) {
    const trace = cycle.length ? [...cycle, cycle[0]!] : [...cycle];
    super(`Dependency cycle: ${trace.map((index) => index + 1).join(" → ")}.`);
    this.name = "DagCycleError";
    this.cycle = [...cycle];
  }
}

const usableNeeds = (steps: ReadonlyArray<DagInput>, index: number): number[] => {
  const n = steps.length;
  return [...new Set(steps[index]!.needs)]
    .filter((needed) => Number.isInteger(needed) && needed >= 0 && needed < n && needed !== index)
    .sort((a, b) => a - b);
};

/**
 * A dependency edge that points nowhere, points at itself, or repeats is ignored: a hand-written
 * plan should not hang the build over a typo. What is left is a graph plus, when it cannot be
 * ordered, one exact cycle.
 */
export function buildDag(steps: ReadonlyArray<DagInput>): Dag {
  const n = steps.length;
  const nodes: DagNode[] = Array.from({ length: n }, (_, index) => ({ index, needs: usableNeeds(steps, index), dependents: [] }));
  const edges: Array<[number, number]> = [];
  for (const node of nodes) {
    for (const needed of node.needs) {
      nodes[needed]!.dependents.push(node.index);
      edges.push([needed, node.index]);
    }
  }
  const waiting = nodes.map((node) => node.needs.length);
  const ready = nodes.filter((node) => waiting[node.index] === 0).map((node) => node.index).sort((a, b) => a - b);
  const order: number[] = [];
  while (ready.length) {
    const index = ready.shift()!;
    order.push(index);
    for (const dependent of nodes[index]!.dependents) {
      waiting[dependent]! -= 1;
      if (waiting[dependent] === 0) {
        ready.push(dependent);
        ready.sort((a, b) => a - b);
      }
    }
  }
  return { nodes, edges, order, cycle: order.length === n ? null : findCycle(nodes) };
}

/** One cycle, following `needs`; iterative so a very long plan cannot overflow the stack. */
function findCycle(nodes: ReadonlyArray<DagNode>): number[] {
  const state = new Array<0 | 1 | 2>(nodes.length).fill(0);
  const stack: number[] = [];
  const at = new Array<number>(nodes.length).fill(-1);
  for (let start = 0; start < nodes.length; start++) {
    if (state[start]) continue;
    const work: Array<{ node: number; next: number }> = [{ node: start, next: 0 }];
    state[start] = 1;
    at[start] = stack.length;
    stack.push(start);
    while (work.length) {
      const frame = work[work.length - 1]!;
      const needs = nodes[frame.node]!.needs;
      if (frame.next < needs.length) {
        const needed = needs[frame.next++]!;
        if (state[needed] === 1) return stack.slice(at[needed]!);
        if (state[needed] === 2) continue;
        state[needed] = 1;
        at[needed] = stack.length;
        stack.push(needed);
        work.push({ node: needed, next: 0 });
        continue;
      }
      work.pop();
      state[frame.node] = 2;
      at[frame.node] = -1;
      stack.pop();
    }
  }
  return [];
}

/** The steps to run, dependencies first. Throws `DagCycleError` instead of guessing. */
export function topoOrder(dag: Dag): number[];
export function topoOrder(steps: ReadonlyArray<DagInput>): number[];
export function topoOrder(input: Dag | ReadonlyArray<DagInput>): number[] {
  const dag = Array.isArray(input) ? buildDag(input as ReadonlyArray<DagInput>) : (input as Dag);
  if (dag.cycle?.length) throw new DagCycleError(dag.cycle);
  return [...dag.order];
}

const ownMinutes = (step: { minutes?: number | null }): number => {
  const minutes = step.minutes;
  return typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 ? minutes : 1;
};

/**
 * The longest remaining weighted path from each step to a sink: its own minutes plus the largest
 * of its dependents' weights. This is the critical path used to start the work that unlocks the
 * most downstream time first. Steps with no estimate count as one minute.
 */
export function criticalWeights(steps: ReadonlyArray<DagStep>): number[] {
  const dag = buildDag(steps);
  const weight = steps.map(ownMinutes);
  for (let k = dag.order.length - 1; k >= 0; k--) {
    const index = dag.order[k]!;
    let rest = 0;
    for (const dependent of dag.nodes[index]!.dependents) rest = Math.max(rest, weight[dependent]!);
    weight[index] = ownMinutes(steps[index]!) + rest;
  }
  // A cycle is an error for a build; still return finite weights so a caller can report it.
  const cycle = new Set(dag.cycle ?? []);
  for (const index of cycle) {
    let rest = 0;
    for (const dependent of dag.nodes[index]!.dependents) if (!cycle.has(dependent)) rest = Math.max(rest, weight[dependent]!);
    weight[index] = ownMinutes(steps[index]!) + rest;
  }
  return weight;
}

/**
 * A path as a lock key. `planPath` already folds case on Windows; folding everywhere makes the
 * scheduler safe for a plan written on Windows and run on a case-sensitive disk too. The cost is
 * only that `Foo.ts` and `foo.ts` never run side by side, which is the safe way to be wrong.
 */
const lockKey = (path: string): string => {
  const clean = planPath(path);
  return clean ? clean.toLowerCase() : "";
};

const filesOf = (step: DagStep | undefined): string[] => (step?.files ?? []).map(lockKey).filter(Boolean);

const overlaps = (a: string, b: string): boolean => !!a && !!b && (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`));

/** Extra paths that are locked for reasons outside `state.running`: a set, a map, or a record. */
export type DagLocks = string | Iterable<string> | ReadonlyMap<string, unknown> | Readonly<Record<string, unknown>>;

function lockList(locks: DagLocks | undefined): string[] {
  if (!locks) return [];
  if (typeof locks === "string") return [lockKey(locks)].filter(Boolean);
  if (locks instanceof Map) return [...locks.keys()].map(lockKey).filter(Boolean);
  if (typeof (locks as Iterable<string>)[Symbol.iterator] === "function") return [...(locks as Iterable<string>)].map(lockKey).filter(Boolean);
  return Object.keys(locks).map(lockKey).filter(Boolean);
}

/** The files held by the steps at work now. */
export function runningLocks(steps: ReadonlyArray<DagStep>, running: Iterable<number>): string[] {
  const out: string[] = [];
  for (const index of running) {
    const step = steps[index];
    if (step) out.push(...filesOf(step));
  }
  return [...new Set(out)];
}

/** Where a run stands: what is merged, what has an agent at work, and what is already dead. */
export type DagState = {
  steps: ReadonlyArray<DagStep>;
  /** Indexes whose work is merged: their dependents may start. */
  done: ReadonlySet<number>;
  /** Indexes with an agent at work now. */
  running?: ReadonlySet<number>;
  /** Indexes that failed or were skipped: they never start, and neither do their dependents. */
  failed?: ReadonlySet<number>;
  /** Optional `criticalWeights(steps)`, so a scheduler can avoid recomputing it every tick. */
  weights?: readonly number[];
};

/**
 * The steps that may start now, most critical first and then in plan order. A step needs every
 * dependency merged, a free slot under `cap`, and no file of its own locked by a step at work (or
 * by `locks`, which carries a lock from outside the plan). Picks in this same call also exclude
 * each other's files, so one tick can never put two agents on one file.
 */
export function nextReady(state: DagState, cap: number, locks: DagLocks = []): number[] {
  const steps = state.steps;
  const n = steps.length;
  const width = Number.isFinite(cap) ? Math.max(1, Math.floor(cap)) : 1;
  const running = state.running ?? new Set<number>();
  const room = Math.max(0, width - running.size);
  if (!room) return [];
  const dag = buildDag(steps);
  const weights = state.weights && state.weights.length === n ? state.weights : criticalWeights(steps);
  const failed = state.failed ?? new Set<number>();
  const candidates: number[] = [];
  for (let index = 0; index < n; index++) {
    if (state.done.has(index) || running.has(index) || failed.has(index)) continue;
    if (!dag.nodes[index]!.needs.every((needed) => state.done.has(needed))) continue;
    candidates.push(index);
  }
  candidates.sort((a, b) => (weights[b] ?? 0) - (weights[a] ?? 0) || a - b);
  const taken = [...lockList(locks), ...runningLocks(steps, running)];
  const picks: number[] = [];
  for (const index of candidates) {
    if (picks.length >= room) break;
    const files = filesOf(steps[index]);
    if (files.some((file) => taken.some((lock) => overlaps(file, lock)))) continue;
    picks.push(index);
    taken.push(...files);
  }
  return picks;
}
