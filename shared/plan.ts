/**
 * `.faro/plan.md` as a checklist. Auto-Run reads its `- [ ]` lines in order; a line marked
 * `[HUMAN]` (or "HUMAN:") is a checkpoint where it stops and asks you.
 */

export type PlanTask = { line: number; text: string; done: boolean; human: boolean };

const TASK = /^(\s*)[-*]\s+\[( |x|X)\]\s+(.+?)\s*$/;

/** Every checklist line, in order. */
export function planTasks(plan: string): PlanTask[] {
  const out: PlanTask[] = [];
  const lines = plan.split(/\r?\n/);
  for (const [i, raw] of lines.entries()) {
    const m = TASK.exec(raw);
    if (!m) continue;
    const text = m[3]!;
    out.push({ line: i, text: text.replace(/^\[HUMAN\]\s*|^HUMAN:\s*/i, "").trim() || text, done: m[2] !== " ", human: /^\[HUMAN\]|^HUMAN:/i.test(text) });
  }
  return out;
}

/** The first open task, or null when the plan is done. */
export function nextTask(plan: string): PlanTask | null {
  return planTasks(plan).find((t) => !t.done) ?? null;
}

/** The plan with that line ticked. Leaves the rest byte for byte (line endings included). */
export function tickTask(plan: string, line: number): string {
  const eol = plan.includes("\r\n") ? "\r\n" : "\n";
  const lines = plan.split(/\r?\n/);
  const raw = lines[line];
  if (raw === undefined || !TASK.test(raw)) return plan;
  lines[line] = raw.replace(/\[ \]/, "[x]");
  return lines.join(eol);
}

/** Done / total, for the panel. */
export function planProgress(plan: string): { done: number; total: number } {
  const tasks = planTasks(plan);
  return { done: tasks.filter((t) => t.done).length, total: tasks.length };
}

// ── Steps with dependencies, and the waves they make (1.12) ──────────────────────────────────

/**
 * A plan line can say what it waits for and where it works, in one trailing group:
 * `- [ ] Add Back and Next (needs: 1, 3; files: src/Progress.tsx; owner: Sonnet 5.5; min: 4)`.
 * Numbers count the checklist lines from 1. Provider todo lists carry none of this, so only plans
 * written from a contract or by a Captain have a parallel view.
 */
export type PlanStep = PlanTask & {
  index: number;
  /** Steps (0-based, in checklist order) this one waits for. */
  needs: number[];
  files: string[];
  owner: string | null;
  minutes: number | null;
};

const ANNOTATION = /\s*[(\[]\s*((?:needs|necesita|files|archivos|owner|responsable|min)\s*[:：][^)\]]*)[)\]]\s*$/i;

/** The checklist as steps: annotations read and taken out of the text. */
export function planSteps(plan: string): PlanStep[] {
  const tasks = planTasks(plan);
  return tasks.map((task, index) => {
    let text = task.text;
    let needs: number[] = [];
    let files: string[] = [];
    let owner: string | null = null;
    let minutes: number | null = null;
    const m = ANNOTATION.exec(text);
    if (m) {
      text = text.slice(0, m.index).trim() || text;
      for (const part of m[1]!.split(";")) {
        const [rawKey, ...rest] = part.split(/[:：]/);
        const key = rawKey!.trim().toLowerCase();
        const value = rest.join(":").trim();
        if (key === "needs" || key === "necesita") needs = value.split(/[,\s]+/).map((n) => Number(n) - 1).filter((n) => Number.isInteger(n) && n >= 0 && n < tasks.length && n !== index);
        else if (key === "files" || key === "archivos") files = value.split(",").map((f) => f.trim()).filter(Boolean);
        else if (key === "owner" || key === "responsable") owner = value || null;
        else if (key === "min") minutes = Number(value) > 0 ? Math.round(Number(value)) : null;
      }
    }
    return { ...task, text, index, needs: [...new Set(needs)].sort((a, b) => a - b), files, owner, minutes };
  });
}

/** True when at least one step waits for another: only then is there anything to run in parallel. */
export const hasDependencies = (steps: ReadonlyArray<{ needs: readonly number[] }>): boolean => steps.some((s) => s.needs.length > 0);

/**
 * The wave of each step, from 1: a step with no dependencies is in wave 1, any other one is one
 * wave after the latest of the steps it needs. A dependency that points nowhere, or round in a
 * circle, is ignored rather than trusted.
 */
export function wavesOf(steps: ReadonlyArray<{ needs: readonly number[] }>): number[] {
  const n = steps.length;
  const memo: number[] = Array.from({ length: n }, () => 0);
  const busy = new Set<number>();
  const visit = (i: number): number => {
    if (memo[i]) return memo[i]!;
    busy.add(i);
    let wave = 1;
    for (const d of steps[i]!.needs) {
      if (d < 0 || d >= n || d === i || busy.has(d)) continue;
      wave = Math.max(wave, visit(d) + 1);
    }
    busy.delete(i);
    memo[i] = wave;
    return wave;
  };
  for (let i = 0; i < n; i++) visit(i);
  return memo;
}

const overlapPaths = (a: readonly string[], b: readonly string[]): boolean =>
  a.some((x) => {
    const p = x.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    return b.some((y) => {
      const q = y.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
      return !!p && !!q && (p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`));
    });
  });

/**
 * The order agents run in: wave by wave, at most `cap` at once, and never two on the same file in
 * one batch (the second waits for the next batch). Each batch is a list of step indexes.
 */
export function planBatches(steps: ReadonlyArray<{ needs: readonly number[]; files: readonly string[] }>, cap: number): number[][] {
  const waves = wavesOf(steps);
  const top = Math.max(0, ...waves);
  const width = Math.max(1, Math.floor(cap));
  const out: number[][] = [];
  for (let w = 1; w <= top; w++) {
    let rest = waves.flatMap((x, i) => (x === w ? [i] : []));
    while (rest.length) {
      const batch: number[] = [];
      const left: number[] = [];
      for (const i of rest) {
        if (batch.length < width && !batch.some((j) => overlapPaths(steps[i]!.files, steps[j]!.files))) batch.push(i);
        else left.push(i);
      }
      out.push(batch);
      rest = left;
    }
  }
  return out;
}

export type WaveSummary = { waves: number; widest: number; serial: number | null; parallel: number | null; saved: number | null };

/** How wide the plan runs, and, when every step says how long it takes, minutes saved. */
export function waveSummary(steps: ReadonlyArray<{ needs: readonly number[]; files: readonly string[]; minutes: number | null }>, cap: number): WaveSummary {
  const batches = planBatches(steps, cap);
  const timed = steps.length > 0 && steps.every((s) => s.minutes !== null);
  const serial = timed ? steps.reduce((a, s) => a + (s.minutes ?? 0), 0) : null;
  const parallel = timed ? batches.reduce((a, b) => a + Math.max(0, ...b.map((i) => steps[i]!.minutes ?? 0)), 0) : null;
  return { waves: Math.max(0, ...wavesOf(steps)), widest: Math.max(0, ...batches.map((b) => b.length)), serial, parallel, saved: serial !== null && parallel !== null ? Math.max(0, serial - parallel) : null };
}

// ── The critic before Auto-Run (1.12) ────────────────────────────────────────────────────────

export type CriticKind = "risk" | "gap" | "ok";
/** `a`: 1 applied, 2 ignored. `add`: the fix is a new step; otherwise it rewrites step `step` (0-based). */
export type CriticNote = { k: CriticKind; text: string; fix?: string; add?: boolean; step?: number; a?: 0 | 1 | 2 };
export type CriticResult = { notes: CriticNote[]; why: string[] };

export const CRITIC_MAX_NOTES = 5;

/** What the critic is told. It reads the plan as a reviewer who didn't write it, and answers in JSON. */
export function criticPrompt(plan: string): string {
  const steps = planTasks(plan);
  return [
    "You are Faro's critic. A plan is about to run unattended: a fresh agent does each step, and the project check decides when it is done. Read it as a reviewer who didn't write it. You don't write code or change anything.",
    "",
    "## The plan",
    plan.length > 8000 ? `${plan.slice(0, 8000)}\n…` : plan,
    "",
    `The checklist has ${steps.length} step${steps.length === 1 ? "" : "s"}, numbered from 1 in order.`,
    "Look at the repository where a step names a file, and check what it claims.",
    "",
    "Answer with one JSON object and nothing else:",
    '{"notes":[{"k":"risk"|"gap"|"ok","text":"what you found","fix":"the step as it should read","add":true|false,"step":N}],"why":["one short paragraph on how you read it"]}',
    "risk: something that can do harm or lose data. gap: something missing, such as a test or an order problem. ok: one line saying the order or scope holds.",
    "fix is the replacement text of step N (1-based), or, with add:true, a new step to append. Leave fix out when there is nothing to change.",
    `At most ${CRITIC_MAX_NOTES} notes, most important first, with at least one ok if the plan holds anywhere. Plain words, no style nits.`,
  ].join("\n");
}

const CRITIC_KINDS = new Set<CriticKind>(["risk", "gap", "ok"]);
const clipText = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** The critic's notes from its answer: JSON when it gave JSON, else lines starting RISK:, GAP: or OK:. */
export function parseCritic(text: string | null | undefined, stepCount = Infinity): CriticResult | null {
  const body = (text ?? "").trim();
  if (!body) return null;
  const notes: CriticNote[] = [];
  let why: string[] = [];
  const json = /\{[\s\S]*\}/.exec(body);
  if (json) {
    try {
      const o = JSON.parse(json[0]) as { notes?: unknown; why?: unknown };
      if (Array.isArray(o.notes)) {
        for (const raw of o.notes) {
          const n = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          const k = typeof n.k === "string" ? (n.k.toLowerCase() as CriticKind) : "gap";
          const textOf = typeof n.text === "string" ? n.text.trim() : "";
          if (!CRITIC_KINDS.has(k) || !textOf) continue;
          const fix = typeof n.fix === "string" && n.fix.trim() && k !== "ok" ? clipText(n.fix.trim(), 300) : undefined;
          const add = n.add === true;
          const stepNo = typeof n.step === "number" && Number.isInteger(n.step) ? n.step - 1 : undefined;
          const step = stepNo !== undefined && stepNo >= 0 && stepNo < stepCount ? stepNo : undefined;
          // A rewrite needs a step to rewrite; without one, the fix is an addition.
          notes.push({ k, text: clipText(textOf, 300), ...(fix ? { fix, ...(add || step === undefined ? { add: true } : { step }) } : {}) });
        }
      }
      if (Array.isArray(o.why)) why = o.why.filter((w): w is string => typeof w === "string" && !!w.trim()).map((w) => clipText(w.trim(), 700)).slice(0, 4);
    } catch {
      // Not JSON after all: read it as lines.
    }
  }
  if (!notes.length) {
    for (const line of body.split(/\r?\n/)) {
      const m = /^\s*(?:[-*]\s+)?(?:\*\*)?(risk|gap|ok)(?:\*\*)?\s*[:：—-]\s*(.+?)\s*$/i.exec(line);
      if (m) notes.push({ k: m[1]!.toLowerCase() as CriticKind, text: clipText(m[2]!, 300) });
    }
    if (!notes.length) return null;
  }
  // Most important first, and never more than a person reads: risks, then gaps, then what holds.
  const rank: Record<CriticKind, number> = { risk: 0, gap: 1, ok: 2 };
  const sorted = notes.map((n, i) => ({ n, i })).sort((a, b) => rank[a.n.k] - rank[b.n.k] || a.i - b.i).map((x) => x.n);
  return { notes: sorted.slice(0, CRITIC_MAX_NOTES), why };
}

/** Notes still open: not applied, not ignored, and not a plain "ok". */
export const openNotes = (notes: readonly CriticNote[]): CriticNote[] => notes.filter((n) => n.k !== "ok" && !n.a);
export const openRisks = (notes: readonly CriticNote[]): number => notes.filter((n) => n.k === "risk" && !n.a).length;
export const openGaps = (notes: readonly CriticNote[]): number => notes.filter((n) => n.k === "gap" && !n.a).length;

/**
 * Applies a note's fix to the plan: a new step at the end of the checklist, or step N rewritten
 * (its annotation kept). Returns the plan unchanged when there is nothing to do.
 */
export function applyFix(plan: string, note: CriticNote): { plan: string; step: number | null } {
  if (!note.fix) return { plan, step: null };
  const eol = plan.includes("\r\n") ? "\r\n" : "\n";
  const lines = plan.split(/\r?\n/);
  const tasks = planTasks(plan);
  if (note.add || note.step === undefined || !tasks[note.step]) {
    const last = tasks.at(-1);
    const at = last ? last.line + 1 : lines.length;
    lines.splice(at, 0, `- [ ] ${note.fix}`);
    return { plan: lines.join(eol).replace(/(?:\r?\n)*$/, eol), step: tasks.length };
  }
  const task = tasks[note.step]!;
  const m = TASK.exec(lines[task.line]!)!;
  const tail = ANNOTATION.exec(m[3]!);
  const human = /^\[HUMAN\]\s*|^HUMAN:\s*/i.exec(m[3]!)?.[0] ?? "";
  lines[task.line] = `${m[1]}- [${m[2]}] ${human}${note.fix}${tail ? ` (${tail[1]})` : ""}`;
  return { plan: lines.join(eol), step: note.step };
}
