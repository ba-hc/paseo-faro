/** The main agent's delegation brief: Faro names the workhorses and how the work should be split. */

import { keyBlocked } from "../../shared/router";
import { TOOL_WAIT_MAX_S } from "../fleet";
import { NEWLINE } from "./constants";

/**
 * The main agent leads and delegates; Faro names the user's workhorses when it can. `inspect` says
 * whether the lead has `faro_inspect` (1.24), so the batching line is only there when the tool is.
 * The stop rule lives in DISCIPLINE (roles.ts); this note doesn't repeat it.
 */
export function mainNote(workhorses: string[], blocked: string[] = [], autoChecks = false, inspect = false): string {
  const horses = workhorses.length ? workhorses.join(" and ") : "the models Faro picks by task and quota";
  // The checks track must finish while the lead builds, and cheaply: Haiku when Claude is a workhorse.
  // In the 1.22 benchmark a max-effort gateway model took 18 minutes or never answered, and a Sonnet
  // checks writer was a third of a task's cost; Haiku is a twentieth of Sonnet's price per token.
  // 1.23: never when the user blocked Haiku, or the hint sends the lead to a lane Faro refuses.
  const haikuOk = !keyBlocked("claude/claude-haiku-5-5", blocked);
  const quickHint = haikuOk && workhorses.some((w) => /claude|sonnet|haiku|opus/i.test(w)) ? `, \`model: "haiku"\`` : "";
  const delegateChecks = `start one \`faro_delegate\` (\`kind: build\`${quickHint}, no wait) to write checks from the spec alone`;
  // 1.23: with autoChecks Faro starts that track itself when the lead's first build turn begins.
  const tracks = autoChecks
    ? `- Two tracks: when your first build turn begins, Faro starts the checks track for you; another model is writing them in the test folder: don't touch test files until they arrive (they are the task's tests; extend after). Code ready first? Wait with \`faro_result\` (\`agent: "checks"\`). If none was started and the job is more than a few lines, ${delegateChecks}.`
    : `- Two tracks unless the job is a few lines: before planning deeply, ${delegateChecks}: one compact, table-driven black-box file covering every rule, edge case and limit (brute-force oracle if one fits), failing only where behaviour is missing. Build the rest yourself.`;
  return [
    "## Faro delegation",
    "You lead; other models execute.",
    `- Workhorses for build, explore and quick work: ${horses}.`,
    tracks,
    "- Its checks are the suite: no tests or stress runs of your own; on disagreement the spec decides. Done: they and the project check pass.",
    "- Once green, before polish: one `faro_delegate` (`kind: review`, no wait; another vendor) on your diff vs the spec (edge cases, deliverable, complexity, test gaps, UI states), at most ten findings, no edits. Fix the right ones; give it ~3 min after you finish.",
    `- In parallel, delegate searches, mechanical edits, written deliverables and non-core modules (\`kind: build\` or \`quick\`, no wait); keep core code and integration. Launch independent tasks together; \`faro_result\` waits up to ${TOOL_WAIT_MAX_S} s per call.`,
    "- Briefs stand alone (subagents can't see this chat): goal, files to touch and not, limits, check, reply format. Read each diff.",
    "- Stuck after two tries, or want an audit: a read-only `faro_delegate` (`kind: plan`, `debug` or `review`).",
    ...(inspect ? ["- Read the repo with `faro_inspect`: `capsule` first; batch reads as `{ ops: [...] }` (up to 6)."] : []),
    "- Prefer standard algorithms. Stop when green and reviewed; delete starter placeholder tests and expected-failure notes.",
    "- UI work: load a design skill if you have one. Set `model` only with a reason. Hard decision: `faro_council` (costly).",
    "- Shared folder: `faro_claim` files before editing; `faro_board` shows holders.",
  ].join(NEWLINE);
}

/**
 * Orchestrator mode (1.23), after the crew diagram: free models for ideas and a second read, cheap
 * workers, a build-and-test gate that heals, a review from another lab, two strikes before a
 * worker is escalated, and lessons kept as rules. Added after `mainNote`, which it sharpens.
 */
export const ORCHESTRATOR_NOTE = [
  "## Faro orchestrator",
  "Your crew is free or cheap; spend yours on the plan, integration and final check.",
  "- Ideas: for open design choices, ask a free model (`kind: explore`, no wait) for two or three approaches.",
  "- Gate (loop 1): a worker's change is done only when the checks and project check pass. On failure, re-delegate with the failing output and `retry_of`; fix it yourself only if it's a line or two.",
  "- Strikes (loop 2): Faro counts them per task, keeps retries off the vendor that failed, escalates at two, refuses a fourth: then report to the user.",
  "- Cross-lab review: over ~150 lines or a public interface, start two `kind: review` delegates after the gate (`retry_of` the worker; the second with `avoid` naming the first's vendor). Only findings whose command fails reach you. Max 2 reviews, 2 fixes, 12 workers.",
  "- Rules (loop 3): save a mistake that could recur as one short `faro_note` rule.",
  "- Big subtask: `faro_delegate({ orchestrate: true })` (sub-orchestrator, one wake-up), then `faro_result({ agents })`.",
  "- Ship a verified diff.",
].join(NEWLINE);

/** Single-agent mode (1.23): one agent, no crew. */
export const SOLO_NOTE = "## Faro: single agent\nYou work alone on this task: no subagents, no delegation. Build it, run the project check, read your own diff against the request once, and stop.";
