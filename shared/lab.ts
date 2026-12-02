/**
 * Faro 1.13 P, the proof lab: what the daemon decides about a check run in throwaway copies of the
 * repo. Plain data and pure functions shared by the daemon and the client; nothing here runs git
 * or a shell (server/lab.ts does), and nothing calls a model.
 *
 * Three tools use it. "Prove the tests" runs the check with only the new tests applied (it should
 * fail) and with the whole change (it should pass). "Which turn broke it" searches the agent's
 * turns for the first one after which the check fails. "Flaky here" remembers every check run and
 * notices when the same files both passed and failed.
 */
import { failureExcerpt } from "./clean";
import { isTestFile } from "./hardchecks";
import { redactSecrets } from "./redact";

export const PROOF_META = "faro.lab.proof";
export const BISECT_META = "faro.lab.bisect";
/** Timeline cards in the agent's chat. */
export const PROOF_KIND = "faro-proof";
export const BISECT_KIND = "faro-bisect";

// ── What changed, split into tests and the rest ───────────────────────────────────────────────

export type Change = { status: "A" | "M" | "D"; path: string };

/** `git diff --name-status -z --no-renames`: "M\0path\0A\0path\0". A rename is a delete and an add. */
export function parseNameStatus(raw: string): Change[] {
  const fields = raw.split("\0");
  const out: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const code = fields[i]?.trim();
    const path = fields[i + 1];
    if (!code || !path) continue;
    out.push({ status: code[0] === "A" ? "A" : code[0] === "D" ? "D" : "M", path: path.replace(/\\/g, "/") });
  }
  return out;
}

/** The tracked changes plus the files git doesn't track yet, which count as added. One entry per path. */
export function mergeChanges(tracked: readonly Change[], untracked: readonly string[]): Change[] {
  const seen = new Set<string>();
  const out: Change[] = [];
  for (const c of tracked) {
    if (seen.has(c.path)) continue;
    seen.add(c.path);
    out.push(c);
  }
  for (const raw of untracked) {
    const path = raw.replace(/\\/g, "/");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({ status: "A", path });
  }
  return out;
}

/** Tests (by Faro's own idea of a test file) and everything else. */
export function splitChanges(changes: readonly Change[]): { tests: Change[]; rest: Change[] } {
  const tests: Change[] = [];
  const rest: Change[] = [];
  for (const c of changes) (isTestFile(c.path) ? tests : rest).push(c);
  return { tests, rest };
}

/** What to write into a copy and what to delete from it, for a set of changes. */
export function overlayOf(changes: readonly Change[]): { write: string[]; remove: string[] } {
  return { write: changes.filter((c) => c.status !== "D").map((c) => c.path), remove: changes.filter((c) => c.status === "D").map((c) => c.path) };
}

/** A path from git that is safe to join under a folder: relative, no "..", nothing inside .git. */
export function safeRel(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.includes("\0")) return false;
  const parts = p.split("/");
  return !parts.includes("..") && parts[0]!.toLowerCase() !== ".git";
}

// ── One run, and asking again ──────────────────────────────────────────────────────────────────

/** One run of the check: how it ended, how long, what it printed. `code` is the exit code when there was one. */
export type Probe = { ok: boolean; timedOut: boolean; ms: number; output: string; code?: number | null };

/**
 * A run that failed because the check itself couldn't start: a script that isn't there, a tool that
 * isn't installed, a make target the old code never had. Said by the exit code of a shell that can't
 * find the command, or by the words the usual tools print. Narrow on purpose: a failing test that
 * says "not found" in its own message is a real failure.
 */
const NO_CHECK =
  /Missing script|No rule to make target|command not found|is not recognized as an internal or external command|Command "[^"]+" not found|does not contain recipe|Could not read package.json|could not find [`']?Cargo.toml|cannot find main module|Task '[^']+' not found/i;
export function checkMissing(p: Pick<Probe, "output" | "code">): boolean {
  return p.code === 127 || p.code === 9009 || NO_CHECK.test(p.output);
}

/** A side of the comparison, or a state in the search, after the flake gate. */
export type Gated = { first: Probe; again: Probe | null; flaky: boolean; timedOut: boolean; ok: boolean };

/**
 * Runs once. When the answer isn't the expected one (`suspect`), runs once more: two runs that
 * disagree mean the check itself flips, and nothing it says about this change can be trusted.
 */
export async function gate(run: () => Promise<Probe>, suspect: (first: Probe) => boolean): Promise<Gated> {
  const first = await run();
  if (first.timedOut || !suspect(first)) return { first, again: null, flaky: false, timedOut: first.timedOut, ok: first.ok };
  const again = await run();
  return { first, again, flaky: !again.timedOut && again.ok !== first.ok, timedOut: again.timedOut, ok: first.ok };
}

// ── Prove the tests ────────────────────────────────────────────────────────────────────────────

export type Verdict = "proven" | "not-proven" | "broken" | "flaky" | "inconclusive" | "no-tests" | "only-tests" | "no-check";

/** What can be said before anything runs, or null when the check should run. */
export function planProof(changes: readonly Change[], hasCheck: boolean): { verdict: Verdict; why: string } | null {
  if (!hasCheck) return { verdict: "no-check", why: "There is no check to run here." };
  const { tests, rest } = splitChanges(changes);
  if (!changes.length) return { verdict: "no-tests", why: "Nothing changed since that point, so there are no tests to prove." };
  // A deleted test proves nothing; red still applies the deletion, so the old code is read without it.
  if (!tests.some((c) => c.status !== "D")) return { verdict: "no-tests", why: tests.length ? "Tests were only removed, so there is nothing to prove." : "No test file changed, so there is nothing to prove." };
  if (!rest.length) return { verdict: "only-tests", why: "Only tests changed: there is no change for them to prove." };
  return null;
}

/**
 * red: the new tests alone on the old code, where they should fail. green: the whole change, where
 * everything should pass. Timeouts and flakes come first, because neither says anything about the tests.
 */
export function proofVerdict(red: Gated, green: Gated): { verdict: Verdict; why: string } {
  if (red.timedOut || green.timedOut) return { verdict: "inconclusive", why: "The check ran past its time limit in the copy, so it proves nothing." };
  // A check that doesn't start says nothing about the tests: on the old code it can be the very script the change adds.
  if ((!red.ok && checkMissing(red.first)) || (!green.ok && checkMissing(green.first))) {
    return { verdict: "inconclusive", why: "The check doesn't start in the copy: a script or tool it needs isn't there (the change may be what adds it), so there is nothing to compare." };
  }
  if (red.flaky || green.flaky) return { verdict: "flaky", why: "The check gave different answers on two runs of the same files, so what it says about the change can't be trusted." };
  if (!red.ok && green.ok) return { verdict: "proven", why: "The tests fail on the old code and pass with the change." };
  if (red.ok && green.ok) return { verdict: "not-proven", why: "The tests pass without the change, so they don't show it works." };
  if (red.ok && !green.ok) return { verdict: "broken", why: "The tests pass on their own, but the check fails once the change is applied." };
  return { verdict: "inconclusive", why: "The check fails with the whole change too. Faro can't tell a bad test from a copy that lacks something your folder has (ignored files, secrets, services)." };
}

/** The last `n` non-empty lines, each capped, with secrets out. */
export function tailLines(output: string, n = 8, width = 200): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  return redactSecrets(lines.slice(-n).map((l) => (l.length > width ? `${l.slice(0, width - 1)}…` : l)).join("\n"));
}

/** The lines of a failed run that matter, for the agent and for the card. */
export function failureTail(output: string, max = 2000): string {
  return redactSecrets(failureExcerpt(output, max));
}

export type ProofTag = { ok: boolean; secs: number; flaky: boolean };

export type ProofRecord = {
  at: string;
  scope: "turn" | "branch";
  /** The turn Faro kept (its number), for "Last turn". */
  turn: number | null;
  /** The turn the proof was made after, so a newer turn leaves it stale. */
  turnId: string | null;
  /** The commit the old code is read from, shortened. */
  base: string;
  command: string;
  verdict: Verdict;
  why: string;
  /** Test files that changed, up to 12. */
  tests: string[];
  testsTotal: number;
  /** Files that changed besides tests. */
  changed: number;
  red: ProofTag | null;
  green: ProofTag | null;
  /** The last lines of the run on the old code. */
  redTail: string;
  /** What failed with the change applied; empty when it passed. */
  greenTail: string;
  /** This check has passed and failed on these same files before. */
  flakyBefore: boolean;
  /** Whether "Tell the agent" has something to say for this verdict. */
  canTell: boolean;
};

const list = (names: readonly string[], total: number): string => `${names.slice(0, 6).join(", ")}${total > Math.min(6, names.length) ? ` and ${total - Math.min(6, names.length)} more` : ""}`;

/** What "Tell the agent" sends after a proof: a test that proves nothing, or a change that fails. */
export function proofTell(r: Pick<ProofRecord, "verdict" | "command" | "tests" | "testsTotal" | "greenTail" | "base">): string | null {
  if (r.verdict === "not-proven") {
    return [
      `The tests you added or changed (${list(r.tests, r.testsTotal)}) pass even without your change: Faro ran \`${r.command}\` on a clean copy of the files from before it, with only those tests applied, and it passed.`,
      "",
      "Write a test that fails before the change and passes after it. Run it against the old code first to see it fail, then with the change to see it pass, and quote both results. If this behaviour can't be tested that way, say why.",
    ].join("\n");
  }
  if (r.verdict === "broken") {
    return [
      `\`${r.command}\` fails with your changes, on a clean copy of the files from before them (${r.base}) with the changes applied and nothing else. Fix what your changes broke, run it again and quote the result.`,
      "",
      "```text",
      r.greenTail || "(no output)",
      "```",
    ].join("\n");
  }
  return null;
}

export const proofTitle: Readonly<Record<Verdict, string>> = {
  proven: "Proven",
  "not-proven": "Not proven",
  broken: "Broken",
  flaky: "Flaky",
  inconclusive: "Inconclusive",
  "no-tests": "No tests changed",
  "only-tests": "Only tests changed",
  "no-check": "No check to run",
};

/** Verdicts that come from runs, and so leave a card in the chat. */
export const ranVerdict = (v: Verdict): boolean => v === "proven" || v === "not-proven" || v === "broken" || v === "flaky" || v === "inconclusive";

// ── Which turn broke it ────────────────────────────────────────────────────────────────────────

/** State i is the tree before turn i (0-based, oldest first); state n is the tree now. */
export type StateProbe = (index: number) => Promise<Probe>;

export type BisectOutcome =
  | { kind: "passes-now" }
  | { kind: "already-failing" }
  /** `turn` is the index of the turn after which the check fails. */
  | { kind: "broke"; turn: number }
  | { kind: "flaky" }
  | { kind: "inconclusive"; why: string };

/**
 * Finds the first turn after which the check fails. Runs "now" first and stops when it passes; then
 * the oldest state, which must pass for there to be anything to find; then halves the range. The two
 * states that bound the answer are run once more with `fresh`, and a disagreement makes it "flaky".
 * `probes` counts every run, for the card and for tests.
 */
export async function bisectTurns(turns: number, probe: StateProbe, fresh: StateProbe = probe): Promise<{ outcome: BisectOutcome; probes: number }> {
  let probes = 0;
  const seen = new Map<number, Probe>();
  const run = async (i: number): Promise<Probe> => {
    const hit = seen.get(i);
    if (hit) return hit;
    probes++;
    const p = await probe(i);
    seen.set(i, p);
    return p;
  };
  const again = async (i: number): Promise<Probe> => {
    probes++;
    return fresh(i);
  };
  const timedOut = (): { outcome: BisectOutcome; probes: number } => ({ outcome: { kind: "inconclusive", why: "The check ran past its time limit in a copy." }, probes });
  if (turns < 1) return { outcome: { kind: "inconclusive", why: "There are no turns to look through." }, probes };

  const now = await run(turns);
  if (now.timedOut) return timedOut();
  if (now.ok) return { outcome: { kind: "passes-now" }, probes };

  const oldest = await run(0);
  if (oldest.timedOut) return timedOut();
  if (!oldest.ok && checkMissing(oldest)) return { outcome: { kind: "inconclusive", why: "The check doesn't start on the oldest state Faro kept: a script or tool it needs isn't there yet." }, probes };
  if (!oldest.ok) {
    // A check that fails before every turn is failing for a reason none of them added: but only if it fails twice.
    const second = await again(0);
    if (second.timedOut) return timedOut();
    return { outcome: second.ok ? { kind: "flaky" } : { kind: "already-failing" }, probes };
  }

  // The oldest state passes and now fails: halve until two neighbours differ.
  let lo = 0;
  let hi = turns;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const p = await run(mid);
    if (p.timedOut) return timedOut();
    if (p.ok) lo = mid;
    else hi = mid;
  }
  const [a, b] = [await again(lo), await again(hi)];
  if (a.timedOut || b.timedOut) return timedOut();
  if (!a.ok || b.ok) return { outcome: { kind: "flaky" }, probes };
  return { outcome: { kind: "broke", turn: lo }, probes };
}

export type BisectOutcomeKind = BisectOutcome["kind"];

export type BisectRecord = {
  at: string;
  command: string;
  outcome: BisectOutcomeKind;
  why: string;
  /** How many turns the search covered. */
  turns: number;
  /** The turn that broke it. */
  turn: { n: number; id: string; prompt: string; at: string; before: string; after: string } | null;
  /** What failed, from the first failing state. */
  tail: string;
  /** `git diff --stat` between the passing and the failing state. */
  stat: string;
  probes: number;
  /** Files git doesn't track yet: they are in no copy but the one for "now". */
  untracked: number;
};

/** What "Tell the agent" sends after a search: which turn, what it was asked, what it changed, what fails. */
export function bisectTell(r: Pick<BisectRecord, "outcome" | "command" | "turn" | "stat" | "tail">): string | null {
  if (r.outcome !== "broke" || !r.turn) return null;
  return [
    `Turn ${r.turn.n} broke \`${r.command}\`: it passes in a clean copy of the files from just before that turn and fails right after it.`,
    r.turn.prompt ? `What you were asked in that turn: «${r.turn.prompt}»` : "",
    r.stat ? ["Files between the two states (git diff --stat):", "```text", r.stat, "```"].join("\n") : "",
    ["The failure:", "```text", r.tail || "(no output)", "```"].join("\n"),
    "Find what that turn changed that the check doesn't accept, fix it with the smallest change, run the check again and quote the result.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// ── Flaky here ─────────────────────────────────────────────────────────────────────────────────

/**
 * A check run Faro made. `tree` names the files it ran on (untracked ones included), so two runs
 * with the same tree and command ran on the same thing. `lab` marks a run in a throwaway copy,
 * which can differ from your folder for reasons of its own, so the two kinds are never compared.
 */
export type RunRecord = { tree: string; command: string; ok: boolean; at: string; ms: number; lab?: boolean };
export type RunStore = Record<string, RunRecord[]>;

export const RUNS_PER_FOLDER = 60;
export const RUN_FOLDERS = 40;

/** Adds a run to a folder's list. The folder used last goes last; the folders used longest ago fall off. */
export function addRun(store: RunStore, folder: string, run: RunRecord): RunStore {
  const next: RunStore = {};
  for (const [k, v] of Object.entries(store)) if (k !== folder) next[k] = v;
  next[folder] = [...(store[folder] ?? []), run].slice(-RUNS_PER_FOLDER);
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - RUN_FOLDERS))) delete next[k];
  return next;
}

/** The stored runs, tolerating anything (an older Faro wrote none). */
export function readRuns(value: unknown): RunStore {
  const out: RunStore = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [folder, list] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const runs: RunRecord[] = [];
    for (const r of list) {
      if (!r || typeof r !== "object") continue;
      const v = r as Record<string, unknown>;
      if (typeof v.tree !== "string" || typeof v.command !== "string" || typeof v.ok !== "boolean" || typeof v.at !== "string") continue;
      runs.push({ tree: v.tree.slice(0, 64), command: v.command.slice(0, 300), ok: v.ok, at: v.at.slice(0, 40), ms: typeof v.ms === "number" && v.ms >= 0 ? v.ms : 0, ...(v.lab === true ? { lab: true } : {}) });
    }
    if (runs.length) out[folder] = runs.slice(-RUNS_PER_FOLDER);
  }
  return out;
}

export type Flake = { tree: string; command: string; lab: boolean; pass: string; fail: string };

/** Files and command that both passed and failed, newest first, with when each last happened. */
export function flakes(runs: readonly RunRecord[]): Flake[] {
  const groups = new Map<string, Flake & { seenPass: boolean; seenFail: boolean }>();
  for (const r of runs) {
    const key = `${r.tree}\u0000${r.command}\u0000${r.lab ? 1 : 0}`;
    const g = groups.get(key) ?? { tree: r.tree, command: r.command, lab: !!r.lab, pass: "", fail: "", seenPass: false, seenFail: false };
    if (r.ok) {
      g.seenPass = true;
      if (r.at > g.pass) g.pass = r.at;
    } else {
      g.seenFail = true;
      if (r.at > g.fail) g.fail = r.at;
    }
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.seenPass && g.seenFail)
    .map(({ tree, command, lab, pass, fail }) => ({ tree, command, lab, pass, fail }))
    .sort((a, b) => (a.pass > a.fail ? a.pass : a.fail) < (b.pass > b.fail ? b.pass : b.fail) ? 1 : -1);
}

// ── Do the tests bite? ─────────────────────────────────────────────────────────────────────────

export const MUTATE_META = "faro.lab.mutate";
/** The timeline card in the agent's chat. */
export const MUTATE_KIND = "faro-mutate";

export type MutateVerdict = "bites" | "some" | "none" | "fails-first" | "no-mutants" | "flaky" | "inconclusive" | "no-check";

/** A change the check didn't notice: the line, as it is and as it was broken. */
export type MutateSlip = { path: string; line: number; before: string; after: string; op: string };

export type MutateRecord = {
  at: string;
  scope: "turn" | "branch";
  turn: number | null;
  turnId: string | null;
  base: string;
  command: string;
  verdict: MutateVerdict;
  why: string;
  /** How many changes Faro planned, and how each ended. A change that stopped the code compiling (`broke`) isn't counted for or against the tests. */
  planned: number;
  caught: number;
  slipped: number;
  broke: number;
  untried: number;
  /** How long the check took on the files as they are, in seconds. */
  secs: number;
  /** The changes that slipped through, up to 12. */
  slips: MutateSlip[];
  /** Whether "Tell the agent" has something to say. */
  canTell: boolean;
};

export const mutateTitle: Readonly<Record<MutateVerdict, string>> = {
  bites: "The tests bite",
  some: "Some slipped through",
  none: "The tests don't bite",
  "fails-first": "Nothing to probe",
  "no-mutants": "Nothing to break",
  flaky: "Flaky",
  inconclusive: "Inconclusive",
  "no-check": "No check to run",
};

/** Every sentence the probe says about why, so a translation can be checked against them. */
export const mutateWhy = {
  bites: "Every change Faro made broke the check.",
  some: "The check still passed with some of the changes: no test notices them.",
  none: "The check still passed with every change, so these tests wouldn't notice the code going wrong.",
  failsFirst: "The check fails before any change, so there's nothing to probe.",
  noChanges: "Nothing changed since that point, so there is nothing to break.",
  noMutants: "Nothing in what changed is a line Faro can break safely. It only breaks code that was added, never tests, comments or strings.",
  flaky: "The check passed on the files as they are, then failed on those same files, so what it caught can't be trusted.",
  baselineSlow: "The check ran past its time limit on the files as they are, so it can't be probed.",
  allBroke: "Every change Faro tried stopped the code compiling, so none of them tested the tests.",
  noTime: "Faro ran out of time before it could try any change.",
  noCheck: "There is no check to run here.",
} as const;

/** The verdict for the counts, once the unchanged check passed and every planned change was tried or left. */
export function mutateOutcome(c: { caught: number; slipped: number; broke: number }): { verdict: "bites" | "some" | "none" | "inconclusive"; why: string } {
  if (!c.caught && !c.slipped) return { verdict: "inconclusive", why: c.broke ? mutateWhy.allBroke : mutateWhy.noTime };
  if (!c.slipped) return { verdict: "bites", why: mutateWhy.bites };
  if (!c.caught) return { verdict: "none", why: mutateWhy.none };
  return { verdict: "some", why: mutateWhy.some };
}

/** Verdicts that come from runs, and so leave a card in the chat. */
export const ranMutate = (v: MutateVerdict, planned: number): boolean => v === "bites" || v === "some" || v === "none" || v === "flaky" || v === "fails-first" || (v === "inconclusive" && planned > 0);

/** What "Tell the agent" sends after a probe: the changes no test noticed, and what to do about them. */
export function mutateTell(r: Pick<MutateRecord, "verdict" | "command" | "slips" | "slipped" | "caught">): string | null {
  if ((r.verdict !== "some" && r.verdict !== "none") || !r.slips.length) return null;
  const total = r.caught + r.slipped;
  const more = r.slipped - r.slips.length;
  return [
    `Faro broke your change in ${total} small way${total === 1 ? "" : "s"} and ran \`${r.command}\` after each one, in a clean copy. ${r.slipped === 1 ? "This one passed" : `These ${r.slipped} passed`} anyway, so no test would notice if the code went wrong that way:`,
    "",
    "```text",
    ...r.slips.flatMap((s) => [`${s.path}:${s.line}`, `  - ${s.before}`, `  + ${s.after}`]),
    "```",
    more > 0 ? `${more} more not listed.` : "",
    "",
    "Add tests that would fail on exactly these changes: each should pass on the real line and fail on the changed one. Don't change the code under test. If one of them wouldn't change what the code does, say so instead of adding a test. Run the check again and quote the result.",
  ]
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n");
}
