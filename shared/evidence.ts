/**
 * Evidence under a final answer, read from what the turn actually did and never from what the
 * answer says. The daemon turns the turn's shell commands into a short list of proofs (a check that
 * ran and passed, one that failed, screenshots, a helper's claim Faro checked) and a verdict:
 * "Verified" needs a check that passed after the last edit; anything else says what is missing.
 * No model is called. Pure, so the daemon, the cards and the tests share it.
 */

import type { Claim, PlanFollow, Sure } from "./proof";

export const EVIDENCE_KIND = "faro-evidence";
/** Written on the agent after each turn that changed files: `Evidence`, for Mission, the inbox and pushes. */
export const EVIDENCE_META = "faro.evidence";

export type ProofKind = "check" | "command" | "shots" | "helper";
export type Verdict = "verified" | "failed" | "stale" | "commands" | "none";

export type Proof = {
  kind: ProofKind;
  /** The command as it was run (a check is its normalised form), or a short phrase for shots and helpers. */
  label: string;
  ok: boolean;
  /** Null when the provider didn't report one. */
  exit: number | null;
  /** "212 passed", "clean", "3 errors": what the output said, when it said something. */
  result: string | null;
};

export type Evidence = {
  v: 1;
  /** When the daemon wrote it. */
  at: string;
  /** Files the turn edited. */
  edited: number;
  /** Shell commands the turn ran. */
  ran: number;
  /** Checks first, then the commands that weren't; at most `MAX_PROOFS`. */
  proofs: Proof[];
  verdict: Verdict;
  /** The "Not covered: …" line the answer ended with, if it had one. */
  notCovered: string | null;
  /** How sure the answer says it is, in words. */
  sure?: Sure | null;
  /** Claims worth a second look: counted ones the diff contradicts, and ones the answer tagged as guesses. */
  claims?: Claim[];
  /** How closely the turn followed its plan. */
  plan?: PlanFollow | null;
};

export const MAX_PROOFS = 6;

/** One shell command of a turn, in order, with where the last edit fell. */
export type Run = { command: string; ok: boolean; exit: number | null; output: string; afterEdit: boolean };

// ── Which commands are checks ──────────────────────────────────────────────────────────────────

/** Test, build, lint and type-check runners: the commands that can say "this works". Mirrors guard.ts. */
const CHECK_CMD =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|verify|lint|build|typecheck|ci)\b|\b(?:vitest|jest|mocha|pytest|tsc|eslint|biome|playwright|cypress|cargo\s+(?:test|check|build|clippy)|go\s+(?:test|vet|build)|mvn|gradlew?|dotnet\s+(?:test|build)|flutter\s+test|dart\s+test|deno\s+(?:test|check|lint)|composer\s+test|phpunit|rspec|make\s+(?:test|check))\b|\bnode\b[^|;&]*?\s--test\b/i;

/** "npm test -- --run  2>&1 | tail" → "npm test -- --run": the check part of a command line, piping and redirects removed. */
export function checkPart(command: string): string {
  return command
    .split(/\s*(?:\|\||&&|;|\|)\s*/)
    .map((part) => part.replace(/\s+\d?>\S*/g, "").replace(/\s+/g, " ").trim())
    .filter((part) => CHECK_CMD.test(part))
    .join(" && ");
}

export const isCheck = (command: string): boolean => checkPart(command) !== "";

/** A command short enough for a chip: its first step, without a leading `cd x &&`. */
export function shortCommand(command: string, max = 60): string {
  const steps = command
    .split(/\s*(?:&&|;)\s*/)
    .map((s) => s.replace(/\s+\d?>\S*/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const first = steps.find((s) => !/^cd\s/.test(s)) ?? steps[0] ?? command.trim();
  const noPipe = first.split(/\s*\|\s*/)[0] ?? first;
  return noPipe.length > max ? `${noPipe.slice(0, max - 1)}…` : noPipe;
}

// ── What a run's output said ───────────────────────────────────────────────────────────────────

const COUNT = /(\d[\d,]*)\s+(?:tests?\s+|specs?\s+)?(pass(?:ed|ing)?|fail(?:ed|ing|ures?)?)\b/gi;
const NODE_COUNT = /^\s*(?:ℹ\s+|#\s+)(pass|fail)\s+(\d+)\s*$/gim;

/**
 * A few words about the output: "212 passed", "3 failed · 209 passed", "clean", "3 errors", "built".
 * Null when it said nothing Faro recognises: then the chip shows the exit code alone.
 */
export function resultOf(output: string, ok: boolean): string | null {
  const text = output.replace(/\u001b\[[0-9;]*m/g, "");
  let passed = -1;
  let failed = -1;
  for (const m of text.matchAll(NODE_COUNT)) {
    const n = Number(m[2]);
    if (m[1]!.toLowerCase() === "pass") passed = n;
    else failed = n;
  }
  if (passed < 0 && failed < 0) {
    for (const m of text.matchAll(COUNT)) {
      const n = Number(m[1]!.replace(/,/g, ""));
      if (/^pass/i.test(m[2]!)) passed = n;
      else failed = n;
    }
  }
  if (passed >= 0 || failed >= 0) {
    if (failed > 0) return passed > 0 ? `${failed} failed · ${passed} passed` : `${failed} failed`;
    if (passed >= 0) return `${passed} passed`;
  }
  const found = /\bFound (\d+) errors?\b/i.exec(text);
  if (found) return `${found[1]} error${found[1] === "1" ? "" : "s"}`;
  const tsErrors = text.match(/\berror TS\d+/g)?.length ?? 0;
  if (tsErrors) return `${tsErrors} error${tsErrors === 1 ? "" : "s"}`;
  const lint = /✖\s+(\d+)\s+problems?\s+\((\d+)\s+errors?/i.exec(text);
  if (lint) return Number(lint[2]) > 0 ? `${lint[2]} error${lint[2] === "1" ? "" : "s"}` : `${lint[1]} warning${lint[1] === "1" ? "" : "s"}`;
  if (/\b(?:built in|compiled successfully|build succeeded|build complete)\b/i.test(text) && ok) return "built";
  if (ok && !text.replace(/\(no output\)/gi, "").trim()) return "clean";
  return null;
}

// ── From a turn's runs to proofs ───────────────────────────────────────────────────────────────

export type Extras = {
  /** The turn produced before/after screenshots. */
  shots?: boolean;
  /** Subagent results Faro checked this turn: what the helper claimed, and whether it held. */
  helpers?: ReadonlyArray<{ label: string; holds: boolean }>;
};

/**
 * The proofs of one turn. A check keeps only its last run (running `npm test` three times while
 * fixing it is one check, in the state it ended in); other commands keep their own order. A check
 * that passed before the last edit is `stale`: it says nothing about what the agent changed since.
 */
export function proofsOf(runs: readonly Run[], extras: Extras = {}): { proofs: Proof[]; verdict: (edited: number) => Verdict; ran: number } {
  const checks = new Map<string, Run>();
  const others: Run[] = [];
  for (const run of runs) {
    const key = checkPart(run.command);
    if (key) {
      checks.delete(key);
      checks.set(key, run);
    } else others.push(run);
  }
  const proofs: Proof[] = [];
  for (const [key, run] of checks) {
    proofs.push({ kind: "check", label: key.length > 80 ? `${key.slice(0, 79)}…` : key, ok: run.ok, exit: run.exit, result: resultOf(run.output, run.ok) });
  }
  if (extras.shots) proofs.push({ kind: "shots", label: "Screenshots", ok: true, exit: null, result: null });
  for (const h of extras.helpers ?? []) proofs.push({ kind: "helper", label: h.label.slice(0, 80), ok: h.holds, exit: null, result: h.holds ? "holds" : "doesn't hold" });
  for (const run of others) proofs.push({ kind: "command", label: shortCommand(run.command), ok: run.ok, exit: run.exit, result: resultOf(run.output, run.ok) });
  const fresh = (key: string) => checks.get(key)?.afterEdit ?? false;
  const verdict = (edited: number): Verdict => {
    const list = [...checks.entries()];
    if (list.some(([, run]) => !run.ok)) return "failed";
    const proof = (extras.shots ?? false) || (extras.helpers ?? []).some((h) => h.holds);
    if (list.length && list.every(([key]) => fresh(key))) return "verified";
    if (proof) return "verified";
    if (list.length) return "stale";
    if (runs.length) return "commands";
    return edited > 0 ? "none" : "commands";
  };
  return { proofs: proofs.slice(0, MAX_PROOFS), verdict, ran: runs.length };
}

/** The whole record for a turn, or null when the turn changed no files (a chat-only turn has nothing to prove). */
export function buildEvidence(input: { edited: number; runs: readonly Run[]; extras?: Extras; notCovered?: string | null; at?: string; sure?: Sure | null; claims?: Claim[]; plan?: PlanFollow | null }): Evidence | null {
  if (input.edited <= 0) return null;
  const { proofs, verdict, ran } = proofsOf(input.runs, input.extras);
  return {
    v: 1,
    at: input.at ?? new Date().toISOString(),
    edited: input.edited,
    ran,
    proofs,
    verdict: verdict(input.edited),
    notCovered: input.notCovered ?? null,
    ...(input.sure ? { sure: input.sure } : {}),
    ...(input.claims?.length ? { claims: input.claims } : {}),
    ...(input.plan ? { plan: input.plan } : {}),
  };
}

/** "Not covered: Safari 15, the mobile layout." at the end of an answer, in English or Spanish. */
export function notCoveredOf(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = /(?:^|[.!?]\s+)(?:[-*]\s+)?(?:\*\*|__)?(?:Not covered|No cubierto|Sin cubrir)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+?)\s*$/im.exec(text);
  const line = m?.[1]?.replace(/(?:\*\*|__)+$/, "").trim();
  return line ? (line.length > 240 ? `${line.slice(0, 239)}…` : line) : null;
}

/** Reads an evidence record back from agent metadata, tolerating older or foreign shapes. */
export function readEvidence(metadata: Readonly<Record<string, unknown>> | null | undefined): Evidence | null {
  const raw = metadata?.[EVIDENCE_META];
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Evidence>;
  if (typeof r.at !== "string" || !Array.isArray(r.proofs)) return null;
  const verdicts: Verdict[] = ["verified", "failed", "stale", "commands", "none"];
  const proofs = r.proofs
    .filter((p): p is Proof => !!p && typeof p === "object" && typeof (p as Proof).label === "string" && typeof (p as Proof).ok === "boolean")
    .slice(0, MAX_PROOFS)
    .map((p) => ({
      kind: (["check", "command", "shots", "helper"] as const).includes(p.kind) ? p.kind : "command",
      label: p.label.slice(0, 120),
      ok: p.ok,
      exit: typeof p.exit === "number" ? p.exit : null,
      result: typeof p.result === "string" ? p.result.slice(0, 80) : null,
    }));
  return {
    v: 1,
    at: r.at,
    edited: typeof r.edited === "number" ? r.edited : 0,
    ran: typeof r.ran === "number" ? r.ran : proofs.length,
    proofs,
    verdict: verdicts.includes(r.verdict as Verdict) ? (r.verdict as Verdict) : "none",
    notCovered: typeof r.notCovered === "string" ? r.notCovered : null,
    ...(r.sure && typeof r.sure === "object" && typeof (r.sure as Sure).text === "string" && ["sure", "unsure", "guess"].includes((r.sure as Sure).level) ? { sure: { level: (r.sure as Sure).level, text: (r.sure as Sure).text.slice(0, 220), need: typeof (r.sure as Sure).need === "string" ? (r.sure as Sure).need : null } } : {}),
    ...(Array.isArray(r.claims) ? { claims: r.claims.filter((c): c is Claim => !!c && typeof (c as Claim).text === "string" && typeof (c as Claim).ask === "string").slice(0, 3).map((c) => ({ text: c.text.slice(0, 200), why: typeof c.why === "string" ? c.why : null, bad: c.bad === true, ask: c.ask.slice(0, 300) })) } : {}),
    ...(r.plan && typeof r.plan === "object" && typeof (r.plan as PlanFollow).total === "number" ? { plan: { followed: Number((r.plan as PlanFollow).followed) || 0, total: (r.plan as PlanFollow).total, outside: Array.isArray((r.plan as PlanFollow).outside) ? (r.plan as PlanFollow).outside.filter((p): p is string => typeof p === "string").slice(0, 6) : [] } } : {}),
  };
}

/**
 * What "Verified" may be called anywhere in the app. Only a check that passed after the last edit
 * earns it; a failed check, a stale pass, commands that weren't checks and nothing at all each get
 * their own words. `title` is an English phrase the screen translates.
 */
export function verdictWords(e: Pick<Evidence, "verdict" | "ran">): { title: string; tone: "ok" | "warn" | "bad" | "quiet" } {
  switch (e.verdict) {
    case "verified":
      return { title: "Verified", tone: "ok" };
    case "failed":
      return { title: "A check failed", tone: "bad" };
    case "stale":
      return { title: "Changed after the check", tone: "warn" };
    case "commands":
      return { title: e.ran === 1 ? "1 command ran, none was a check" : "{n} commands ran, none was a check", tone: "warn" };
    default:
      return { title: "No checks ran", tone: "warn" };
  }
}

/** True when a screen that would say "Verified" or "checks passed" must say something else instead. */
export const notProven = (e: Pick<Evidence, "verdict"> | null | undefined): boolean => !!e && e.verdict !== "verified";

// ── The trust card: the daemon's own Verify run and the agent's turn, side by side ─────────────

/** What the Overview's trust card shows. `kind` picks the tone; `title` and the words under it come from here. */
export type TrustView = {
  kind: "ok" | "failed" | "stale" | "unproven" | "none";
  /** Where the proof comes from: a Verify run on the host, or what the agent ran in its turn. */
  source: "verify" | "turn" | null;
  /** The check's command, when one is named. */
  command: string | null;
  at: string | null;
  /** For `unproven`: which verdict, so the card can say "No checks ran" or "Changed after the check". */
  verdict: Verdict | null;
  ran: number;
  notCovered: string | null;
};

/** The first check in a record's proofs that matches `ok`: the command to name on the card. */
const checkNamed = (e: Evidence, ok: boolean): string | null => e.proofs.find((p) => p.kind === "check" && p.ok === ok)?.label ?? null;

/**
 * "Verified" only with evidence, and only the newest: a Verify run on the host (`daemon`: what
 * `trustState` made of it), or the checks the agent ran in its last turn (`evidence`). When a later
 * turn ended after the daemon's run, the run no longer speaks for the latest changes.
 */
export function trustView(daemon: { kind: "ok" | "stale" | "failed" | "none"; command: string | null; at: string | null }, evidence: Evidence | null): TrustView {
  const none: TrustView = { kind: "none", source: null, command: null, at: null, verdict: null, ran: 0, notCovered: evidence?.notCovered ?? null };
  const fromDaemon = (): TrustView => ({ kind: daemon.kind, source: "verify", command: daemon.command, at: daemon.at, verdict: null, ran: 0, notCovered: evidence?.notCovered ?? null });
  const later = !!evidence && (daemon.at === null || evidence.at > daemon.at);
  // The host's run is the newest word: it stands, whatever it said.
  if (!later && daemon.kind !== "none") return fromDaemon();
  if (!evidence) return none;
  const turn = (kind: TrustView["kind"], command: string | null): TrustView => ({ kind, source: "turn", command, at: evidence.at, verdict: evidence.verdict, ran: evidence.ran, notCovered: evidence.notCovered });
  if (evidence.verdict === "verified") return turn("ok", checkNamed(evidence, true));
  if (evidence.verdict === "failed") return turn("failed", checkNamed(evidence, false));
  return turn("unproven", null);
}
