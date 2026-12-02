/**
 * Faro 1.14 D, "Checked by Faro": the block at the end of a pull request's description that says
 * what Faro itself knows about the branch, so a reviewer doesn't have to take the agent's word for
 * it. Pure: facts in, markdown out. The daemon gathers the facts (server/ship.ts).
 *
 * Every line appears only when Faro actually knows it, and none claims more than it saw. A check
 * "passed on these exact files" only when a run of it is recorded against the same tree id as the
 * files now (see `treeOf` in server/lab.ts); a run on other files says "an earlier version", and a
 * check that never ran says "not run". Nothing here calls a model or leaves the machine.
 */
import { ago } from "./cochange";
import type { Evidence } from "./evidence";
import type { HardChecks } from "./hardchecks";
import { flakes, type MutateRecord, type ProofRecord, type RunRecord } from "./lab";
import type { CoverageResult } from "./coverage-contracts";
import { bootSummary, type BootSummaryInput } from "./boot";
import { problemsSummaryText, type ProblemsVerdict } from "./problems";
import { sizeSummary, type SizeSummaryInput } from "./size";
import { benchSummary, type BenchSummaryInput } from "./bench";
import { dataLine } from "./data";
import { redactSecrets } from "./redact";

// ── Words that are safe inside the block ───────────────────────────────────────────────────────

/** Line breaks, control and bidirectional characters out: a PR description is read by people and by other tools. */
const NOISE = /[\u0000-\u001f\u007f\u0085\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u2028\u2029]+/g;

const oneLine = (text: string, max: number): string => {
  const flat = text.replace(NOISE, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** Plain text for the block: one line, and nothing that is a tag, so it can't close the <details> early. */
export const plain = (text: string, max = 200): string => oneLine(text, max).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A command, path or branch as a code span. Backticks and angle brackets can't be inside one safely. */
export const code = (text: string, max = 90): string => `\`${oneLine(text, max).replace(/`/g, "'").replace(/[<>]/g, "?")}\``;

/** A reason you typed, in quotes. */
const quoted = (text: string, max = 120): string => `"${plain(text, max).replace(/"/g, "'")}"`;

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "and 2 more" after the first few of a list. */
function listed(items: readonly string[], total = items.length, show = 3): string {
  const head = items.slice(0, show).join(", ");
  const more = total - Math.min(show, items.length);
  return more > 0 ? `${head} and ${more} more` : head;
}

const atOf = (iso: string): number => Date.parse(iso);

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function agoWords(thenMs: number, nowMs: number): string {
  const s = Math.max(0, (nowMs - thenMs) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

// ── A model's name ─────────────────────────────────────────────────────────────────────────────

const MODEL_WORD: Record<string, string> = { deepseek: "DeepSeek", glm: "GLM", minimax: "MiniMax", openai: "OpenAI", xai: "xAI", qwen: "Qwen", kimi: "Kimi" };

/**
 * A model as people write it: "claude-opus-4-5" is "Claude Opus 4.5", "gpt-5.1-codex" is "GPT-5.1 Codex".
 * Without a model it is the provider's name.
 */
export function modelWords(provider: string, model?: string | null): string {
  const raw = (model ?? "").trim() || provider.trim();
  if (!raw) return "";
  const bare = (raw.split("/").pop() ?? raw).replace(/\[[^\]]*\]$/, "").replace(/-\d{8}$/, "");
  const claude = /^claude-/i.test(bare);
  const words = bare
    .replace(/^claude-/i, "")
    .replace(/-(\d+)-(\d+)$/, " $1.$2")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => {
      const brand = MODEL_WORD[w.toLowerCase()];
      if (brand) return brand;
      if (/^gpt$/i.test(w)) return "GPT";
      if (/^v\d/i.test(w)) return w.toUpperCase();
      return /^[a-z]{2,}/.test(w) ? w[0]!.toUpperCase() + w.slice(1) : w;
    });
  if (words[0] === "GPT" && words[1] && /^\d/.test(words[1])) words.splice(0, 2, `GPT-${words[1]}`);
  if (claude) words.unshift("Claude");
  return plain(words.join(" "), 60);
}

// ── What the daemon hands over ─────────────────────────────────────────────────────────────────

/** Another branch this one will conflict with, and in which files. */
export type ShipConflict = { other: string; files: string[]; total: number };
/** What the collision radar knew, and when it looked (epoch ms). */
export type ShipRadar = { at: number; hits: ShipConflict[] };
export type ShipWorker = { provider: string; model: string | null };
/** The thread you open the PR from, and the threads it delegated to. `turns` is what Faro kept for the lead; null when it kept none. */
export type ShipWho = { lead: (ShipWorker & { turns: number | null }) | null; threads: ShipWorker[] };

export type ShipHard = Pick<HardChecks, "files" | "skipped" | "tests" | "ci"> & Partial<Pick<HardChecks, "secrets" | "hidden" | "deps" | "agentFiles" | "data">>;

export type ShipFacts = {
  /** Epoch ms: "now" for every "ago". */
  now: number;
  /** The id of the files as they are now (`treeOf`), or null when it couldn't be read. */
  tree: string | null;
  /** The check runs Faro made or watched for this folder (`runsOf`), oldest first. */
  runs: readonly RunRecord[];
  /** What the agent's last turn did, read from the turn (`faro.evidence`). */
  evidence: Evidence | null;
  /** The lab's proof on the lead: null when it never ran, undefined when no agent was given to read it from. */
  proof?: (Pick<ProofRecord, "at" | "verdict" | "why" | "command"> & Partial<Pick<ProofRecord, "scope">>) | null;
  /** "Do the tests bite?" on the lead (1.15): absent when it never ran or no agent was given. */
  bite?: Pick<MutateRecord, "at" | "verdict" | "scope" | "caught" | "slipped" | "untried"> | null;
  /** "Lines no test ran" for the folder (1.15): its last result, with the id of the files it ran on. */
  /** "New problems" (1.16): the type checker and linters on the old code and on these files. */
  problems?: { at: string; verdict: ProblemsVerdict; freshTotal: number; fixedTotal: number; kept: number; scope: "turn" | "branch"; tree: string | null } | null;
  /** "Build size" (1.17): the folder's last comparison of the old build and this one. */
  size?: (SizeSummaryInput & { at: string; tree: string | null }) | null;
  /** "Faster or slower" (1.18): the folder's last benchmark comparison, with the id of the files it ran on. */
  bench?: (BenchSummaryInput & { at: string; tree: string | null }) | null;
  /** "Does it start?" (1.16): the folder's last start, with the id of the files it ran on. */
  boot?: (BootSummaryInput & { at: string; tree: string | null }) | null;
  /** "Breaking for clients" (1.17): the line for the API contracts the change touches, or null. */
  breaking?: string | null;
  /** "House checks" (1.17): the line for the repo's own rules found on the change, or null. */
  house?: string | null;
  /** "Written twice" (1.18): new code that repeats code already in the repo, or null. */
  twice?: string | null;
  /** "Settings the change needs" (1.18): the environment variables it starts or stops reading, by name only, or null. */
  envs?: string | null;
  /** "Handle with care" (1.16): the line naming the changed files this repo's history says break often, or null. */
  fragile?: string | null;
  cover?: Pick<CoverageResult, "at" | "verdict" | "scope" | "lines" | "ran" | "never" | "unmeasured" | "tree" | "failed"> | null;
  /** Null when git couldn't be read or nothing changed. */
  hard: ShipHard | null;
  /** Null when the radar is off or hasn't looked. */
  radar: ShipRadar | null;
  who: ShipWho | null;
};

// ── Check ──────────────────────────────────────────────────────────────────────────────────────

type Line = { text: string; known: boolean };

/** The newest of the runs, ties to the last in the list. */
const newest = (runs: readonly RunRecord[]): RunRecord | undefined => [...runs].sort((a, b) => atOf(a.at) - atOf(b.at)).at(-1);

/**
 * The project check, in what Faro can vouch for. A run counts as "on these exact files" only when
 * its tree id is the tree id of the files now; a run in your folder counts before one in a clean
 * copy. Both a pass and a fail of the same command on the same files say the check is flaky.
 */
export function checkLine(i: Pick<ShipFacts, "runs" | "tree" | "evidence" | "now">): Line {
  const runs = i.runs.filter((r) => r.command && Number.isFinite(atOf(r.at)));
  const when = (iso: string) => agoWords(atOf(iso), i.now);
  if (i.tree) {
    const here = runs.filter((r) => r.tree === i.tree);
    const mine = here.filter((r) => !r.lab);
    const pool = mine.length ? mine : here;
    const last = newest(pool);
    if (last) {
      const same = pool.filter((r) => r.command === last.command);
      if (same.some((r) => r.ok) && same.some((r) => !r.ok)) {
        return { known: true, text: `Check: ${code(last.command)} gave different answers on these exact files (it passed and failed): treat it as flaky` };
      }
      return { known: true, text: `Check: ${code(last.command)} ${last.ok ? "passed" : "failed"} on these exact files${last.lab ? ", in a clean copy" : ""} (${when(last.at)})` };
    }
  }
  // Not on these files: the newest run in your folder, or the agent's own check from its last turn, whichever is newer.
  const earlier = newest(runs.filter((r) => !r.lab));
  const proof = i.evidence?.proofs.find((p) => p.kind === "check");
  const turn = i.evidence && proof && (i.evidence.verdict === "verified" || i.evidence.verdict === "stale" || i.evidence.verdict === "failed") ? { e: i.evidence, p: proof } : null;
  if (turn && (!earlier || atOf(turn.e.at) > atOf(earlier.at))) {
    const how = turn.e.verdict === "verified" ? "passed after its last edit" : turn.e.verdict === "stale" ? "passed, but files changed after it ran" : "failed";
    return { known: true, text: `Check: the agent ran ${code(turn.p.label)} in its last turn and it ${how} (${when(turn.e.at)}); Faro didn't run it on these files` };
  }
  if (earlier) {
    const word = earlier.ok ? "passed" : "failed";
    return i.tree
      ? { known: true, text: `Check: ${code(earlier.command)} ${word} on an earlier version of the files (${when(earlier.at)}); it hasn't run on these` }
      : { known: true, text: `Check: ${code(earlier.command)} last ${word} ${when(earlier.at)}; Faro couldn't tell whether the files changed since` };
  }
  return { known: false, text: "Check: not run" };
}

// ── Tests proven ───────────────────────────────────────────────────────────────────────────────

/** A proof's green run is recorded within this long of the proof's start (red and green, each run at most twice). */
const PROOF_WINDOW_MS = 30 * 60_000;

/**
 * Whether the proof was made on the files as they are now: its green run is in the run log with the
 * tree id of these files. True or false; null when the tree id of the files now couldn't be read.
 */
export function proofFresh(proof: Pick<ProofRecord, "at" | "verdict" | "command">, runs: readonly RunRecord[], tree: string | null): boolean | null {
  if (!tree) return null;
  const from = atOf(proof.at);
  if (!Number.isFinite(from)) return false;
  const green = (r: RunRecord) => (proof.verdict === "proven" || proof.verdict === "not-proven" ? r.ok : proof.verdict === "broken" ? !r.ok : true);
  return runs.some((r) => {
    const t = atOf(r.at);
    return r.lab === true && r.tree === tree && r.command.slice(0, 300) === proof.command.slice(0, 300) && t >= from - 1000 && t <= from + PROOF_WINDOW_MS && green(r);
  });
}

/** What the proof lab found, with the same care about which files it was about. */
export function proofLine(i: Pick<ShipFacts, "proof" | "runs" | "tree" | "now">): Line | null {
  if (i.proof === undefined) return null;
  const p = i.proof;
  if (!p) return { known: false, text: "Tests proven: not run" };
  const w = agoWords(atOf(p.at), i.now);
  const fresh = proofFresh(p, i.runs, i.tree);
  // A proof of the agent's last turn is about that turn's tests, not the whole branch: the line says so.
  const later = (fresh === false ? ` on an earlier version of the files (${w})` : fresh === null ? ` (${w})` : "") + (p.scope === "turn" ? ", for the agent's last turn only" : "");
  switch (p.verdict) {
    case "proven":
      return { known: true, text: fresh === true ? `Tests proven: they fail without the change and pass with it${later}` : `Tests proven: they failed without the change and passed with it${later}` };
    case "not-proven":
      return { known: true, text: `Tests proven: not proven (the new tests pass without the change)${later}` };
    case "broken":
      return { known: true, text: `Tests proven: broken (the new tests pass alone, but the check fails with the change)${later}` };
    case "flaky":
      return { known: true, text: `Tests proven: flaky (the check gave different answers on the same files, so it proves nothing)${later}` };
    case "inconclusive":
      return { known: true, text: `Tests proven: inconclusive (${plain(p.why, 140).replace(/\.$/, "")})${later}` };
    case "no-tests":
      return { known: true, text: "Tests proven: nothing to prove (no test file changed)" };
    case "only-tests":
      return { known: true, text: "Tests proven: nothing to prove (only tests changed)" };
    default:
      return { known: false, text: "Tests proven: not run (there is no check to run here)" };
  }
}

// ── Hard checks and safety ─────────────────────────────────────────────────────────────────────

/** What would hold or worry a reviewer: skipped tests (with why they stayed), weakened tests and CI checks. */
export function hardLine(h: ShipHard | null): Line | null {
  if (!h || h.files === 0) return null;
  const parts: string[] = [];
  const kept = h.skipped.filter((s) => s.kept);
  const open = h.skipped.filter((s) => !s.kept);
  if (kept.length) parts.push(`${count(kept.length, "skipped test", "skipped tests")} kept: ${kept.slice(0, 2).map((s) => quoted(s.kept!.reason)).join("; ")}${kept.length > 2 ? ` and ${kept.length - 2} more` : ""}`);
  if (open.length) parts.push(`${count(open.length, "skipped test", "skipped tests")} nobody decided about (${listed(open.map((s) => code(`${s.path}:${s.line}`)), open.length, 2)})`);
  const w = h.tests;
  if (w.deletedFiles.length) parts.push(`${count(w.deletedFiles.length, "test file", "test files")} deleted`);
  if (w.removedTests) parts.push(`${count(w.removedTests, "test", "tests")} removed`);
  if (w.removedAssertions) parts.push(`${count(w.removedAssertions, "assertion", "assertions")} removed from tests`);
  if (w.loosened.length) parts.push(`${count(w.loosened.length, "assertion", "assertions")} loosened`);
  if (h.ci.weakened.length) parts.push(`${count(h.ci.weakened.length, "CI check", "CI checks")} weakened`);
  return { known: true, text: `Hard checks: ${parts.length ? parts.join("; ") : "none held"}` };
}

const kept = (k: { reason: string } | null): string => (k ? ` (kept: ${quoted(k.reason)})` : "");

/** Secrets, hidden characters, new dependencies and agent instruction files, the findings and what was kept and why. Never a secret's value. */
export function safetyLine(h: ShipHard | null): Line | null {
  if (!h || h.files === 0) return null;
  // An older daemon's read has none of the safety checks: nothing to say, not "all clear".
  if (h.secrets === undefined && h.hidden === undefined && h.deps === undefined) return null;
  const found: string[] = [];
  const clean: string[] = [];
  // "secret in", never "secret:": the redaction that runs over the block reads a name, a colon and a value as a credential.
  const secrets = h.secrets ?? [];
  if (secrets.length) found.push(`${count(secrets.length, "possible secret", "possible secrets")} in ${listed(secrets.map((s) => `${code(`${s.path}:${s.line}`)}${kept(s.kept)}`), secrets.length, 3)}`);
  else clean.push("secrets");
  const hidden = h.hidden ?? [];
  if (hidden.length) found.push(`${count(hidden.length, "line with hidden characters", "lines with hidden characters")} in ${listed(hidden.map((s) => `${code(`${s.path}:${s.line}`)}${kept(s.kept)}`), hidden.length, 3)}`);
  else clean.push("hidden characters");
  const deps = h.deps ?? [];
  if (deps.length) {
    const one = (d: NonNullable<ShipHard["deps"]>[number]): string => {
      const flags = [d.eco, d.lookalike ? `looks like ${code(d.lookalike, 40)}` : "", d.installScript ? "runs an install script" : "", d.notInLock ? "not in the lockfile" : "", d.unpinned ? `from a ${d.unpinned}` : ""].filter(Boolean);
      return `${code(d.name, 60)} (${flags.join(", ")})${kept(d.kept)}`;
    };
    found.push(`${count(deps.length, "new dependency", "new dependencies")}: ${listed(deps.map(one), deps.length, 3)}`);
  } else clean.push("new dependencies");
  const agentFiles = h.agentFiles ?? [];
  if (agentFiles.length) {
    const named = agentFiles.map((f) => `${code(f.path)}${f.notes.length || f.hidden ? ` (${count(f.notes.length + f.hidden, "note", "notes")})` : ""}`);
    found.push(`${count(agentFiles.length, "agent instruction file", "agent instruction files")} changed: ${listed(named, agentFiles.length, 3)}`);
  }
  const none = clean.length ? `no ${clean.length > 1 ? `${clean.slice(0, -1).join(", ")} or ${clean.at(-1)}` : clean[0]}` : "";
  return { known: true, text: `Safety: ${[...found, none].filter(Boolean).join("; ")}` };
}

// ── Conflicts ──────────────────────────────────────────────────────────────────────────────────

/** A look older than this says when it was, instead of passing for current. */
const RADAR_FRESH_MS = 10 * 60_000;

export function conflictLine(r: ShipRadar | null, now: number): Line | null {
  if (!r) return null;
  const old = now - r.at > RADAR_FRESH_MS ? ` (looked ${agoWords(r.at, now)})` : "";
  if (!r.hits.length) return { known: true, text: `Conflicts: none with the other open branches${old}` };
  const names = r.hits.slice(0, 3).map((h) => `${code(h.other, 60)} in ${listed(h.files.map((f) => code(f)), h.total, 3)}`);
  return { known: true, text: `Conflicts: will conflict with ${names.join("; ")}${r.hits.length > 3 ? ` and ${r.hits.length - 3} more ${r.hits.length - 3 === 1 ? "branch" : "branches"}` : ""}${old}` };
}

// ── Who worked on it ───────────────────────────────────────────────────────────────────────────

export function workedLine(w: ShipWho | null): Line | null {
  if (!w) return null;
  type Group = { lead: boolean; turns: number | null; threads: number };
  const groups = new Map<string, Group>();
  const group = (label: string): Group => {
    const g = groups.get(label) ?? { lead: false, turns: null, threads: 0 };
    groups.set(label, g);
    return g;
  };
  if (w.lead) {
    const label = modelWords(w.lead.provider, w.lead.model);
    if (label) Object.assign(group(label), { lead: true, turns: w.lead.turns });
  }
  for (const t of w.threads) {
    const label = modelWords(t.provider, t.model);
    if (label) group(label).threads++;
  }
  if (!groups.size) return null;
  // The lead first, then the models that did the most threads.
  const ordered = [...groups].sort(([, a], [, b]) => Number(b.lead) - Number(a.lead) || b.threads - a.threads);
  const text = ordered
    .map(([label, g]) => {
      const parts = [g.lead ? "lead" : "", g.lead && g.turns ? count(g.turns, "turn", "turns") : "", g.threads ? count(g.threads, "thread", "threads") : ""].filter(Boolean);
      return parts.length ? `${label} (${parts.join(", ")})` : label;
    })
    .join(", ");
  return { known: true, text: `Worked on by: ${text}` };
}

// ── Do the tests bite? ─────────────────────────────────────────────────────────────────────────

/**
 * What the probe found, when it ran. A probe keeps no fingerprint of the files it broke, so the line
 * says when it ran and for what, and a reviewer judges whether the branch moved on since.
 */
export function biteLine(i: Pick<ShipFacts, "bite" | "now">): Line | null {
  const b = i.bite;
  if (!b) return null;
  const counted = b.caught + b.slipped;
  const when = ` (${agoWords(atOf(b.at), i.now)}${b.scope === "turn" ? ", for the agent's last turn only" : ""})`;
  const notTried = b.untried ? `, ${b.untried} not tried` : "";
  switch (b.verdict) {
    case "bites":
    case "some":
    case "none":
      return { known: true, text: `Tests bite: they caught ${b.caught} of ${counted} small breaks Faro made in the new code${notTried}${when}` };
    case "flaky":
      return { known: true, text: `Tests bite: flaky (the check gave different answers on the same files)${when}` };
    default:
      return null;
  }
}

/**
 * "Lines no test ran", only when it was measured on the files as they are now: a coverage number on
 * other files says nothing about these, so it is left out rather than shown as old news.
 */
export function coverLine(i: Pick<ShipFacts, "cover" | "tree" | "now">): Line | null {
  const v = i.cover;
  if (!v || !i.tree || v.tree !== i.tree || v.lines <= 0) return null;
  if (v.verdict !== "covered" && v.verdict !== "gaps") return null;
  const when = ` (${agoWords(atOf(v.at), i.now)}${v.scope === "turn" ? ", for the agent's last turn only" : ""}${v.failed ? ", the tests failed" : ""})`;
  const unmeasured = v.unmeasured ? `, ${v.unmeasured} not measured` : "";
  return v.never
    ? { known: true, text: `New lines run by a test: ${v.ran} of ${v.lines}, ${v.never} never ran${unmeasured}, on these exact files${when}` }
    : { known: true, text: `New lines run by a test: all ${v.ran}${unmeasured}, on these exact files${when}` };
}

/** "New problems", only when compared on the files as they are now and every tool could be compared. */
export function problemsLine(i: Pick<ShipFacts, "problems" | "tree" | "now">): Line | null {
  const p = i.problems;
  if (!p || !i.tree || p.tree !== i.tree || p.verdict === "unknown") return null;
  const when = ` (${agoWords(atOf(p.at), i.now)}${p.scope === "turn" ? ", for the agent's last turn only" : ""})`;
  return { known: true, text: `Type checker and linters: ${problemsSummaryText(p)}, on these exact files${when}` };
}

/** "Data at risk" (1.17): destructive migrations and resets, held, kept with a reason, or to look at. */
export function dataRiskLine(h: ShipHard | null): Line | null {
  if (!h || h.files === 0) return null;
  const text = dataLine(h.data);
  return text ? { known: true, text } : null;
}

/** "Build size", only when built from the files as they are now; a comparison that failed says nothing. */
export function sizeLine(i: Pick<ShipFacts, "size" | "tree" | "now">): Line | null {
  const z = i.size;
  if (!z || !i.tree || z.tree !== i.tree || z.verdict === "unknown") return null;
  return { known: true, text: `${sizeSummary(z).replace(/\.$/, "")} (${agoWords(atOf(z.at), i.now)}, on these exact files)` };
}

/** "Faster or slower", only when it ran on the files as they are now; noisy, failed or stopped says nothing. */
export function benchLine(i: Pick<ShipFacts, "bench" | "tree" | "now">): Line | null {
  const b = i.bench;
  if (!b || !i.tree || b.tree !== i.tree) return null;
  const text = benchSummary(b);
  return text ? { known: true, text: `${text} (${agoWords(atOf(b.at), i.now)}, on these exact files)` } : null;
}

/** "Does it start?", only when it ran on the files as they are now; "couldn't tell" says nothing. */
export function bootLine(i: Pick<ShipFacts, "boot" | "tree" | "now">): Line | null {
  const b = i.boot;
  if (!b || !i.tree || b.tree !== i.tree || b.verdict === "inconclusive") return null;
  return { known: true, text: `${bootSummary(b).replace(/\.$/, "")} (${agoWords(atOf(b.at), i.now)}, on these exact files)` };
}

/** The API contracts the change touches (OpenAPI, GraphQL, protobuf), compared with the branch's base. */
export function breakingShipLine(i: Pick<ShipFacts, "breaking">): Line | null {
  const text = i.breaking?.trim();
  return text ? { known: true, text: text.slice(0, 400) } : null;
}

/** The repo's house checks on the change, read from the files as they are now. */
export function houseShipLine(i: Pick<ShipFacts, "house">): Line | null {
  const text = i.house?.trim();
  return text ? { known: true, text: text.slice(0, 400) } : null;
}

/** New code that repeats code already in the repo, or that the branch writes twice; tests repeating tests left out. */
export function twiceShipLine(i: Pick<ShipFacts, "twice">): Line | null {
  const text = i.twice?.trim();
  return text ? { known: true, text: text.slice(0, 400) } : null;
}

/** The environment variables the change starts or stops reading and where they are missing; names only, never a value. */
export function envsShipLine(i: Pick<ShipFacts, "envs">): Line | null {
  const text = i.envs?.trim();
  return text ? { known: true, text: text.slice(0, 400) } : null;
}

/** The fragile files the change touches, as the history read them; nothing when none is fragile. */
export function fragileLine(i: Pick<ShipFacts, "fragile">): Line | null {
  const text = i.fragile?.trim();
  return text ? { known: true, text: text.slice(0, 400) } : null;
}

// ── The block ──────────────────────────────────────────────────────────────────────────────────

export const SHIP_TITLE = "Checked by Faro";

/** The lines, in the order a reviewer reads them. Lines Faro can't speak to are not here. */
export function shipLines(f: ShipFacts): Line[] {
  return [checkLine(f), proofLine(f), biteLine(f), coverLine(f), problemsLine(f), bootLine(f), sizeLine(f), benchLine(f), hardLine(f.hard), safetyLine(f.hard), dataRiskLine(f.hard), breakingShipLine(f), houseShipLine(f), twiceShipLine(f), envsShipLine(f), fragileLine(f), conflictLine(f.radar, f.now), workedLine(f.who)].filter((l): l is Line => !!l);
}

/**
 * The block for the end of a pull request description, or "" when Faro knows nothing worth saying
 * (nothing ran, nothing changed): an "all not run" box would only look like a check.
 */
export function shipBlock(f: ShipFacts): string {
  const lines = shipLines(f);
  if (!lines.some((l) => l.known)) return "";
  const stamp = new Date(f.now).toISOString().slice(0, 16).replace("T", " ");
  return redactSecrets(
    [
      `<details><summary>${SHIP_TITLE}</summary>`,
      // GitHub renders a list inside <details> only after a blank line.
      "",
      ...lines.map((l) => `- ${l.text}`),
      "",
      `<sub>Read by Faro at ${stamp} UTC, from the files as they were then and the check runs it recorded.</sub>`,
      "</details>",
    ].join("\n"),
  );
}

/** What the lead puts before the block when it asks the agent to write the description. */
export const SHIP_LEAD = "End the PR description with this block, unchanged:";

// ── What `faro_context` tells an agent about the check ─────────────────────────────────────────

/** A flake older than this is history, not a reason to doubt today's failure. */
const FLAKY_FOR_MS = 30 * 86_400_000;

/**
 * "The project check is flaky here": the run log has the same command passing and failing on the
 * same files in the last 30 days, so a failure may not be the agent's own. Null when it doesn't.
 */
export function flakyLine(runs: readonly RunRecord[], nowMs: number): string | null {
  const last = (f: { pass: string; fail: string }) => Math.max(Date.parse(f.pass) || 0, Date.parse(f.fail) || 0);
  // `flakes` lists the newest first: the first recent one is the one to name.
  const hit = flakes(runs).find((f) => nowMs - last(f) <= FLAKY_FOR_MS);
  if (!hit) return null;
  return `The project check is flaky here: it passed and failed on the same files (${ago(last(hit) / 1000, nowMs / 1000)}). If it fails, run it once more before changing code for it.`;
}
