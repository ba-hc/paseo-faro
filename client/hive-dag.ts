import type { HiveStep } from "../shared/hive";

export const DAG_PILL_W = 148;
export const DAG_PILL_H = 44;
export const DAG_COL_GAP = 36;
export const DAG_ROW_GAP = 12;
export const DAG_BREAKPOINT = 480;

export type RateWait = {
  attempt: number;
  maxAttempts?: number;
  until: string;
  lastError?: string | null;
};

export type DagStep = HiveStep & {
  rate?: RateWait | null;
};

export type DagNode = {
  index: number;
  level: number;
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
  critical: boolean;
  step: DagStep;
};

export type DagEdge = {
  from: number;
  to: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  critical: boolean;
};

export type DagRailItem = {
  index: number;
  level: number;
  indentPx: number;
  critical: boolean;
  step: DagStep;
};

export type DagLayout = {
  nodes: DagNode[];
  edges: DagEdge[];
  rail: DagRailItem[];
  width: number;
  height: number;
  criticalIndices: ReadonlySet<number>;
  waitingRateCount: number;
};

export function computeHiveDag(steps: readonly DagStep[]): DagLayout {
  const n = steps.length;
  if (n === 0) {
    return { nodes: [], edges: [], rail: [], width: 0, height: 0, criticalIndices: new Set(), waitingRateCount: 0 };
  }

  const validDeps = steps.map((s, i) => [...new Set(s.needs.filter((d) => Number.isInteger(d) && d >= 0 && d < n && d !== i))]);
  const level = new Array<number>(n).fill(0);
  const indeg = validDeps.map((d) => d.length);
  const children: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) for (const d of validDeps[i]!) children[d]!.push(i);

  const q: number[] = [];
  for (let i = 0; i < n; i++) if (indeg[i] === 0) q.push(i);
  const topo: number[] = [];
  for (let head = 0; head < q.length; head++) {
    const u = q[head]!;
    topo.push(u);
    for (const v of children[u]!) {
      level[v] = Math.max(level[v]!, level[u]! + 1);
      indeg[v]!--;
      if (indeg[v] === 0) q.push(v);
    }
  }
  if (topo.length < n) {
    // Fallback if a malformed plan contains a cycle: append remaining in plan order.
    const seen = new Set(topo);
    for (let i = 0; i < n; i++) {
      if (!seen.has(i)) {
        level[i] = Math.max(0, steps[i]!.wave || 0);
        topo.push(i);
      }
    }
  }

  // Critical path weights (longest time/count path to sink).
  const weightOf = (s: DagStep) => (typeof s.secs === "number" && Number.isFinite(s.secs) && s.secs > 0 ? s.secs : 30);
  const dist = new Array<number>(n).fill(0);
  const nextCrit = new Array<number>(n).fill(-1);
  for (let k = topo.length - 1; k >= 0; k--) {
    const u = topo[k]!;
    const selfW = weightOf(steps[u]!);
    let bestChild = -1;
    let bestSub = 0;
    for (const v of children[u]!) {
      if (dist[v]! > bestSub) {
        bestSub = dist[v]!;
        bestChild = v;
      }
    }
    dist[u] = selfW + bestSub;
    nextCrit[u] = bestChild;
  }

  let critStart = 0;
  for (let i = 1; i < n; i++) if (dist[i]! > dist[critStart]!) critStart = i;
  const criticalIndices = new Set<number>();
  const critEdges = new Set<string>();
  for (let cur = critStart, guard = 0; cur >= 0 && guard <= n; cur = nextCrit[cur]!, guard++) {
    criticalIndices.add(cur);
    if (nextCrit[cur]! >= 0) critEdges.add(`${cur}->${nextCrit[cur]!}`);
  }

  const columns = new Map<number, number[]>();
  let maxLevel = 0;
  for (const idx of topo) {
    const lv = level[idx]!;
    if (lv > maxLevel) maxLevel = lv;
    const list = columns.get(lv) ?? [];
    list.push(idx);
    columns.set(lv, list);
  }

  const nodeByIdx = new Map<number, DagNode>();
  let maxRows = 0;
  for (const [lv, ids] of columns) {
    if (ids.length > maxRows) maxRows = ids.length;
    ids.forEach((index, row) => {
      nodeByIdx.set(index, {
        index,
        level: lv,
        row,
        x: lv * (DAG_PILL_W + DAG_COL_GAP),
        y: row * (DAG_PILL_H + DAG_ROW_GAP),
        w: DAG_PILL_W,
        h: DAG_PILL_H,
        critical: criticalIndices.has(index),
        step: steps[index]!,
      });
    });
  }

  const nodes = topo.map((i) => nodeByIdx.get(i)!);
  const edges: DagEdge[] = [];
  for (let to = 0; to < n; to++) {
    const toNode = nodeByIdx.get(to)!;
    for (const from of validDeps[to]!) {
      const fromNode = nodeByIdx.get(from)!;
      edges.push({
        from,
        to,
        x1: fromNode.x + fromNode.w,
        y1: fromNode.y + fromNode.h / 2,
        x2: toNode.x,
        y2: toNode.y + toNode.h / 2,
        critical: critEdges.has(`${from}->${to}`),
      });
    }
  }

  const rail: DagRailItem[] = topo.map((index) => ({
    index,
    level: level[index]!,
    indentPx: Math.min(level[index]! * 12, 48),
    critical: criticalIndices.has(index),
    step: steps[index]!,
  }));

  const waitingRateCount = steps.filter((s) => !!s.rate && Number.isFinite(Date.parse(s.rate.until))).length;
  return {
    nodes,
    edges,
    rail,
    width: (maxLevel + 1) * DAG_PILL_W + maxLevel * DAG_COL_GAP,
    height: Math.max(1, maxRows) * DAG_PILL_H + Math.max(0, maxRows - 1) * DAG_ROW_GAP,
    criticalIndices,
    waitingRateCount,
  };
}
