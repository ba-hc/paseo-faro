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
  const quickHint = haikuOk && workhorses.some((w) => /claude|sonnet|haiku|opus/i.test(w)) ? `, \`model: "haiku"\` so it's quick and cheap` : "";
  const delegateChecks = `start one \`faro_delegate\` (\`kind: build\`${quickHint}, no wait) to write the checks from the spec alone: black-box tests or a check script for every stated rule, edge case and limit, with a brute-force oracle when one fits. Ask for one compact, table-driven file. Your code may not exist yet: the checks must load and fail only where behaviour is missing.`;
  // 1.23: with autoChecks Faro starts that track itself when the lead's first build turn begins.
  const tracks = autoChecks
    ? `- Work in two tracks. When your first build turn begins, Faro starts the checks track for you: another model writes the checks from the spec while you plan and build, then Faro hands them to you here. That model is writing in the test folder now: don't create or edit test files until its checks reach you. When the task asks for tests, that file is them; extend it afterwards where the spec needs more. Build the code yourself; if it's ready first, wait with \`faro_result\` (\`agent: "checks"\`). If that says none was started and the job is more than a few lines, ${delegateChecks}`
    : `- Work in two tracks unless the job is a few lines. Before planning deeply, ${delegateChecks} Then build the rest yourself.`;
  return [
    "## Faro delegation",
    "You are the main agent: you lead, other models execute.",
    `- Workhorses: ${horses}. Faro sends them build, explore and quick work, spread by load and quota.`,
    tracks,
    "- Its checks are the test suite. Don't write test files, stress runs or brute-force comparisons: a few quick runs while you build are enough; if its checks are late, wait with `faro_result`.",
    "- When its checks and your code disagree, decide from the spec which one is wrong and fix that. Done is your code passing them and the project check.",
    "- As soon as your code passes its checks, before docs or polish, start one `faro_delegate` (`kind: review`, no wait) on your diff against the spec: structure and naming, edge cases, the written deliverable, needless complexity and test gaps (caches, cleanup, concurrency, error messages), and for interfaces layout, states, dark theme and phone width. Ask for at most ten findings, most important first, no edits. While it runs, finish the deliverable; then fix the findings that are right. Give it three minutes after your work is done; finish without it if it's late.",
    "- Delegate searches, mechanical edits, written deliverables (`FIXES.md`, `REFACTOR.md`, `DESIGN.md`, READMEs) and bounded non-core modules or UI polish to the workhorses with `faro_delegate` (`kind: build` or `kind: quick`, no wait), in parallel with the `kind: review` delegate or your own building. Collect each with `faro_result`; reserve yourself for understanding, architecture, core code, hard bugs, integration and final verification.",
    `- Launch independent tasks together and collect each with \`faro_result\` (it waits up to ${TOOL_WAIT_MAX_S} s per call; do other work between calls).`,
    "- Subagents can't see this chat: every brief needs goal, files to write and not to touch, limits, check and reply format. You own what comes back: read the diff, run the check.",
    "- Stuck after two tries, or want an audit: a read-only `faro_delegate` (`kind: plan`, `debug` or `review`) investigates and reports back, keeping your context clean.",
    ...(inspect ? ["- Read the repo through `faro_inspect`: start with `capsule`, and batch independent reads in one call, `{ ops: [...] }` (up to 6)."] : []),
    "- When the problem has a known standard algorithm, use it instead of designing your own.",
    "- Stop once those checks and the project check pass and the review is handled; no coverage hunting. Delete placeholder tests the starter left and notes saying failures are expected.",
    "- For interface work, load a design skill first if your skills include one.",
    "- Reviews: `kind: review` goes to another vendor. Set `model` only with a reason.",
    "- For a hard decision with defensible options, `faro_council` has several vendors debate it. It's costly.",
    "- Other agents may share this folder: `faro_claim` the files you will edit first, and check `faro_board` when unsure.",
  ].join(NEWLINE);
}

/**
 * Orchestrator mode (1.23), after the crew diagram: free models for ideas and a second read, cheap
 * workers, a build-and-test gate that heals, a review from another lab, two strikes before a
 * worker is escalated, and lessons kept as rules. Added after `mainNote`, which it sharpens.
 */
export const ORCHESTRATOR_NOTE = [
  "## Faro orchestrator",
  "You run a crew. Workers are free or cheap models; your own tokens are the dear ones, so spend them on the plan, the integration and the final check.",
  "- Ideas: for a task with open design choices, start one `faro_delegate` (`kind: explore`, no wait) asking a free model for two or three approaches and the risks of each. It costs nothing; read it before you commit to a plan.",
  "- Gate (loop 1): a worker's change is done only when the checks and the project check pass. When they fail, send the failing output and the same file list back in a new `faro_delegate` with `attempt: 2`. Fix it yourself only when it is a line or two.",
  "- Strikes (loop 2): a worker that fails the gate or the review twice is not tried a third time on the same model: re-delegate with `attempt: 3` (Faro escalates one tier, to another vendor) or take that part yourself.",
  "- Cross-lab review: for a change over about 150 lines or one that touches a public interface, start two `kind: review` delegates at once after the gate, the second with `avoid` naming the first one's vendor. Fix the findings both agree on first.",
  "- Rules (loop 3): when a review finding or a gate failure shows a mistake that could happen again in this repo, save it with `faro_note` as one short rule. Faro also learns from which models' work you kept or undid and routes the next task with it.",
  "- Ship a verified diff: gate green, review handled, nothing left to the next person.",
].join(NEWLINE);

/** Single-agent mode (1.23): one agent, no crew. */
export const SOLO_NOTE = "## Faro: single agent\nYou work alone on this task: no subagents, no delegation. Build it, run the project check, read your own diff against the request once, and stop.";
