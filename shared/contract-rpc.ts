/**
 * Faro 1.12 D: the timeline cards and RPCs of the mission contract, the critic before Auto-Run,
 * parallel builds, split PRs and questions that don't block. The plan data itself is in
 * `shared/contract.ts`, `shared/plan.ts` and `shared/contract-ask.ts`.
 */
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// ── Timeline cards (small and fixed: the live state is read from the agent's metadata) ────────

/** The contract, collapsible, at the top of the lead's chat. Live: it reads `faro.contract` and `faro.mission`. */
export const CONTRACT_KIND = "faro-contract";
export const contractCard = z.object({ id: z.string() });

/** One small card each time a milestone is done, with the checker's verdict as it stands. */
export const MILESTONE_KIND = "faro-milestone";
export const milestoneCard = z.object({ index: z.number().int().min(0), at: z.string() });

/** "Stopped: it drifted from the plan". Folds once you chose. */
export const DRIFT_KIND = "faro-drift";
export const driftCard = z.object({ at: z.string() });

/** The evidence report of a finished mission. */
export const MISSION_EVIDENCE_KIND = "faro-mission-evidence";
export const missionEvidenceCard = z.object({ at: z.string() });

/** Questions that don't block, with their defaults. Live while it is the agent's current set. */
export const ASK_KIND = "faro-ask";
export const askCard = z.object({ at: z.string() });

/** The offer to split a built plan into pull requests. */
export const PRSPLIT_KIND = "faro-prsplit";
export const prSplitCard = z.object({ at: z.string(), cwd: z.string() });

// ── The contract ──────────────────────────────────────────────────────────────────────────────

const milestoneIn = z.object({
  text: z.string().min(1).max(300),
  owner: z.string().max(60).default(""),
  needs: z.array(z.number().int().min(0).max(11)).max(12).default([]),
  files: z.array(z.string().max(200)).max(12).default([]),
  minutes: z.number().int().min(1).max(600).nullable().default(null),
});
const doneWhenIn = z.object({ text: z.string().min(1).max(300), by: z.enum(["test", "checker", "log", "you"]), command: z.string().max(300).optional() });
const limitIn = z.object({
  kind: z.enum(["folders", "network", "merge", "messages", "env", "custom"]),
  text: z.string().min(1).max(200),
  on: z.boolean().default(true),
  paths: z.array(z.string().max(200)).max(30).optional(),
  except: z.array(z.string().max(200)).max(30).optional(),
  allow: z.array(z.string().max(60)).max(10).optional(),
});

/** What the sheet sends: the contract as you edited it. The daemon cleans it again and stamps `at`. */
export const contractInput = z.object({
  id: z.string().max(60).optional(),
  goal: z.string().min(1).max(300),
  lead: z.string().max(60).default(""),
  captain: z.boolean().default(false),
  checker: z.string().max(60).nullable().default(null),
  checkerLane: z.string().max(120).nullable().default(null),
  milestones: z.array(milestoneIn).min(1).max(12),
  doneWhen: z.array(doneWhenIn).max(12).default([]),
  limits: z.array(limitIn).max(12).default([]),
  budget: z.object({ kind: z.enum(["tokens", "usd"]), amount: z.number().positive().max(10_000) }).nullable().default(null),
  checkEach: z.boolean().default(true),
  stopOnDrift: z.boolean().default(true),
  commitEach: z.boolean().default(false),
});
export type ContractInput = z.input<typeof contractInput>;

/** A starting contract for a goal: a planner reads the project and drafts it, or a plain skeleton when none can. */
export const draftContract = defineRpc({
  name: "faro.contract.draft",
  input: z.object({ prompt: z.string().min(3).max(4000), cwd: z.string(), captain: z.boolean().optional(), lead: z.string().max(60).optional() }),
  output: z.object({ contract: contractInput, drafted: z.boolean(), message: z.string(), checkerOptions: z.array(z.object({ label: z.string(), lane: z.string(), vendor: z.string() })), enforced: z.boolean() }),
});

/** Writes `.faro/mission.md` and starts the lead with the contract. Nothing runs before this. */
export const startContract = defineRpc({
  name: "faro.contract.start",
  input: z.object({ contract: contractInput, cwd: z.string(), workspaceId: z.string(), prompt: z.string().max(8000).optional() }),
  output: z.object({ agentId: z.string(), message: z.string() }),
});

/** Lifts or restores one limit of a running mission. */
export const contractLimit = defineRpc({
  name: "faro.contract.limit",
  input: z.object({ agentId: z.string(), index: z.number().int().min(0).max(11), on: z.boolean() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** What you chose on a drift card. */
export const driftAction = defineRpc({
  name: "faro.contract.drift",
  input: z.object({ agentId: z.string(), action: z.enum(["back", "allow", "stop"]), at: z.string().max(40).optional() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const evidenceItem = z.object({ state: z.enum(["ok", "no", "you"]), by: z.enum(["test", "checker", "log", "you"]), detail: z.string(), askable: z.boolean() });
/**
 * The evidence report. `read`: build it now. `proof`: ask the agent to prove item `index`.
 * `confirm`: you confirm the ones that are yours (and any left, with `all`). `pr`: a draft PR, from your tap.
 */
export const missionEvidence = defineRpc({
  name: "faro.contract.evidence",
  input: z.object({ agentId: z.string(), action: z.enum(["read", "proof", "confirm", "pr"]), index: z.number().int().min(0).max(11).optional(), all: z.boolean().optional() }),
  output: z.object({ items: z.array(evidenceItem), message: z.string(), url: z.string().nullable() }),
});

// ── The plan: waves, the critic, a parallel build, split PRs ──────────────────────────────────

export const planStep = z.object({
  index: z.number(),
  text: z.string(),
  done: z.boolean(),
  needs: z.array(z.number()),
  files: z.array(z.string()),
  owner: z.string().nullable(),
  minutes: z.number().nullable(),
  wave: z.number(),
  /** Changed by the critic: it added or rewrote this step. */
  edited: z.enum(["add", "chg"]).nullable(),
});
export const criticNote = z.object({ k: z.enum(["risk", "gap", "ok"]), text: z.string(), fix: z.string().optional(), add: z.boolean().optional(), step: z.number().optional(), a: z.number().optional() });
export const criticState = z.object({
  state: z.enum(["none", "running", "done", "failed"]),
  who: z.string().nullable(),
  notes: z.array(criticNote),
  why: z.array(z.string()),
  /** Auto-Run was asked for and waits on an open risk. */
  gate: z.boolean(),
  message: z.string().nullable(),
});

export const readPlanView = defineRpc({
  name: "faro.contract.plan",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    steps: z.array(planStep),
    parallelCap: z.number(),
    summary: z.object({ waves: z.number(), widest: z.number(), serial: z.number().nullable(), parallel: z.number().nullable(), saved: z.number().nullable() }),
    /** Whether any step waits for another: without it there is nothing to run in parallel. */
    hasDeps: z.boolean(),
    critic: criticState,
    build: z.object({ state: z.enum(["none", "running", "done", "stopped", "failed"]), wave: z.number(), batch: z.number(), progress: z.array(z.number()), message: z.string() }),
  }),
});

/** The critic on a plan: start it, apply or ignore a note, or run Auto-Run past the gate. */
export const criticAction = defineRpc({
  name: "faro.contract.critic",
  input: z.object({
    cwd: z.string(),
    workspaceId: z.string().optional(),
    action: z.enum(["read", "run", "apply", "ignore", "gate-fix", "gate-as-is"]),
    index: z.number().int().min(0).max(9).optional(),
  }),
  output: criticState,
});

/** Builds the plan in waves, each step in its own worktree. Only from your tap, and only with the setting on. */
export const buildInParallel = defineRpc({
  name: "faro.contract.build",
  /** `agentId`: the chat that asked, where the split-into-PRs card goes when the build is done. */
  input: z.object({ cwd: z.string(), workspaceId: z.string(), agentId: z.string().optional(), action: z.enum(["start", "stop"]) }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const prPart = z.object({ number: z.number().nullable(), title: z.string(), branch: z.string(), base: z.string(), url: z.string().nullable(), added: z.number(), removed: z.number(), draft: z.boolean() });
/** Splits what was built into draft PRs, stacked, or one. Only from your tap. `preview` plans it without touching anything. */
export const splitPrs = defineRpc({
  name: "faro.contract.split",
  input: z.object({ cwd: z.string(), mode: z.enum(["stack", "one"]), preview: z.boolean().optional() }),
  output: z.object({ parts: z.array(prPart), message: z.string(), opened: z.boolean() }),
});

// ── Questions that don't block ────────────────────────────────────────────────────────────────

const softValue = z.union([z.number().int(), z.array(z.number().int()), z.string().max(600), z.null()]);

/**
 * Answers a set of questions (`answer`, with your values), keeps the defaults now (`defaults`),
 * reopens a closed set for a change (`reopen`), or sends the default of a lettered question (`keep`).
 */
export const askAction = defineRpc({
  name: "faro.ask.answer",
  input: z.object({
    agentId: z.string(),
    /** The `at` of the set or recap this answers: a card for an older question does nothing. */
    at: z.string().max(40),
    action: z.enum(["answer", "defaults", "reopen", "keep", "save"]),
    vals: z.array(softValue).max(5).optional(),
    /** `answer` on a taste call: whether you chose before seeing the agent's lean. */
    before: z.boolean().optional(),
  }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});
