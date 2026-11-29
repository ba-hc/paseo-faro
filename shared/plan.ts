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
