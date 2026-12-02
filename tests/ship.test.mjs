import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const S = await load("/shared/ship.ts");
const SC = await load("/shared/ship-contracts.ts");
const SV = await load("/server/ship.ts");
const LAB = await load("/server/lab.ts");
const HC = await load("/shared/hardchecks.ts");
const SH = await load("/server/hardchecks.ts");
const CT = await load("/server/context-tool.ts");
const CS = await load("/shared/cochange.ts");
const CL = await load("/client/ship.ts");

// The fake credential is assembled at run time, so this file carries no line a secret scanner would stop on.
const GH = ["ghp_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");

const NOW = Date.parse("2026-12-01T12:00:00Z");
const minAgo = (m) => new Date(NOW - m * 60_000).toISOString();
const run = (tree, ok, m, extra = {}) => ({ tree, command: "npm test", ok, at: minAgo(m), ms: 1000, ...extra });

// ── Small words ──
{
  assert.equal(S.agoWords(NOW - 20_000, NOW), "just now");
  assert.equal(S.agoWords(NOW - 2 * 60_000, NOW), "2 min ago");
  assert.equal(S.agoWords(NOW - 3 * 3600_000, NOW), "3 h ago");
  assert.equal(S.agoWords(NOW - 2 * 86_400_000, NOW), "2 d ago");
  assert.equal(S.modelWords("claude", "claude-opus-4-7"), "Claude Opus 4.7");
  assert.equal(S.modelWords("claude", "claude-sonnet-5-5[1m]"), "Claude Sonnet 5.5");
  assert.equal(S.modelWords("codex", "gpt-5.1-codex"), "GPT-5.1 Codex");
  assert.equal(S.modelWords("opencode", "opencode-go/deepseek-v4-flash"), "DeepSeek V4 Flash", "the gateway prefix is dropped");
  assert.equal(S.modelWords("codex", null), "Codex", "no model: the provider");
  assert.equal(S.modelWords("", null), "");
  // Text in the block is one line with nothing that is a tag.
  assert.equal(S.plain("a\nb\u202ec <b>&</b>"), "a b c &lt;b&gt;&amp;&lt;/b&gt;");
  assert.equal(S.code("x`y <z>"), "`x'y ?z?`");
}

// ── Check: only "on these exact files" when the run is of these exact files ──
{
  const line = (o) => S.checkLine({ runs: [], tree: "T1", evidence: null, now: NOW, ...o });
  // Fresh: a run recorded against the tree of the files now.
  assert.deepEqual(line({ runs: [run("T1", true, 2)] }), { known: true, text: "Check: `npm test` passed on these exact files (2 min ago)" });
  assert.equal(line({ runs: [run("T1", false, 7)] }).text, "Check: `npm test` failed on these exact files (7 min ago)");
  // Stale: the same run, but the files have changed since: it must not claim anything about these files.
  assert.equal(line({ runs: [run("T0", true, 2)] }).text, "Check: `npm test` passed on an earlier version of the files (2 min ago); it hasn't run on these");
  assert.equal(line({ runs: [run("T0", false, 90)] }).text, "Check: `npm test` failed on an earlier version of the files (1 h ago); it hasn't run on these");
  // Missing.
  assert.deepEqual(line({}), { known: false, text: "Check: not run" });
  // The newest run on these files decides, whatever came before it.
  assert.match(line({ runs: [run("T0", false, 30), run("T1", true, 2), run("T0", true, 1)] }).text, /passed on these exact files \(2 min ago\)$/);
  // The tree of the files now couldn't be read: no claim about them either way.
  assert.equal(line({ tree: null, runs: [run("T1", true, 5)] }).text, "Check: `npm test` last passed 5 min ago; Faro couldn't tell whether the files changed since");
  // A run in your folder counts before one in a clean copy; a copy alone says so.
  assert.match(line({ runs: [run("T1", true, 9, { lab: true }), run("T1", false, 3)] }).text, /failed on these exact files \(3 min ago\)$/);
  assert.equal(line({ runs: [run("T1", true, 4, { lab: true })] }).text, "Check: `npm test` passed on these exact files, in a clean copy (4 min ago)");
  // A run in a copy of another tree (a search through old turns) says nothing about the branch.
  assert.equal(line({ runs: [run("T0", true, 4, { lab: true })] }).text, "Check: not run");
  // Passing and failing on the same files: flaky, said so.
  assert.equal(line({ runs: [run("T1", true, 8), run("T1", false, 6), run("T1", true, 2)] }).text, "Check: `npm test` gave different answers on these exact files (it passed and failed): treat it as flaky");
  // A different command on the same files is its own check, not a flake.
  assert.match(line({ runs: [run("T1", true, 8, { command: "npm run lint" }), run("T1", true, 2)] }).text, /passed on these exact files/);
  // Junk in the log is ignored.
  assert.equal(line({ runs: [{ tree: "T1", command: "", ok: true, at: minAgo(1), ms: 1 }, { tree: "T1", command: "x", ok: true, at: "not a date", ms: 1 }] }).text, "Check: not run");

  // The agent's own check in its last turn, when Faro has no run of its own: said as the agent's, never as Faro's.
  const evidence = (verdict, m = 3) => ({ v: 1, at: minAgo(m), edited: 2, ran: 1, proofs: [{ kind: "check", label: "npm test", ok: verdict !== "failed", exit: 0, result: "12 passed" }], verdict, notCovered: null });
  assert.equal(line({ evidence: evidence("verified") }).text, "Check: the agent ran `npm test` in its last turn and it passed after its last edit (3 min ago); Faro didn't run it on these files");
  assert.match(line({ evidence: evidence("stale") }).text, /it passed, but files changed after it ran/);
  assert.match(line({ evidence: evidence("failed") }).text, /it failed \(3 min ago\)/);
  assert.equal(line({ evidence: { ...evidence("verified"), verdict: "commands", proofs: [] } }).text, "Check: not run");
  // A newer agent turn beats an older run of Faro's on other files; an older one doesn't.
  assert.match(line({ runs: [run("T0", true, 20)], evidence: evidence("verified", 3) }).text, /^Check: the agent ran/);
  assert.match(line({ runs: [run("T0", true, 2)], evidence: evidence("verified", 30) }).text, /on an earlier version of the files/);
  // A run on these exact files beats the agent's word.
  assert.match(line({ runs: [run("T1", true, 50)], evidence: evidence("verified", 1) }).text, /on these exact files/);
}

// ── Tests proven ──
{
  const proof = (verdict, m = 10, extra = {}) => ({ at: minAgo(m), verdict, why: "Because.", command: "npm test", ...extra });
  const line = (p, o = {}) => S.proofLine({ proof: p, runs: [], tree: "T1", now: NOW, ...o });
  // The green run of the proof is in the log with the tree of the files now: fresh.
  const green = run("T1", true, 9, { lab: true });
  assert.equal(line(proof("proven"), { runs: [green] }).text, "Tests proven: they fail without the change and pass with it");
  // The files changed since: the same verdict, said as an earlier version's.
  assert.equal(line(proof("proven"), { runs: [run("T0", true, 9, { lab: true })] }).text, "Tests proven: they failed without the change and passed with it on an earlier version of the files (10 min ago)");
  // A proof of the last turn alone is that turn's, and says so; a branch proof says nothing extra.
  assert.equal(line(proof("proven", 10, { scope: "turn" }), { runs: [green] }).text, "Tests proven: they fail without the change and pass with it, for the agent's last turn only");
  assert.equal(line(proof("not-proven", 10, { scope: "turn" }), { runs: [run("T0", true, 9, { lab: true })] }).text, "Tests proven: not proven (the new tests pass without the change) on an earlier version of the files (10 min ago), for the agent's last turn only");
  assert.equal(line(proof("proven", 10, { scope: "branch" }), { runs: [green] }).text, "Tests proven: they fail without the change and pass with it");
  // No tree to compare: no claim about the files now.
  assert.equal(line(proof("proven"), { runs: [green], tree: null }).text, "Tests proven: they failed without the change and passed with it (10 min ago)");
  // A run on the same tree long after (a later search through turns) isn't the proof's run.
  assert.match(line(proof("proven"), { runs: [run("T1", true, -50, { lab: true })] }).text, /on an earlier version/);
  // A different command isn't either.
  assert.match(line(proof("proven"), { runs: [run("T1", true, 9, { lab: true, command: "npm run other" })] }).text, /on an earlier version/);
  // Not proven, flaky, broken, inconclusive, nothing to prove.
  assert.equal(line(proof("not-proven"), { runs: [green] }).text, "Tests proven: not proven (the new tests pass without the change)");
  assert.equal(line(proof("flaky"), { runs: [green] }).text, "Tests proven: flaky (the check gave different answers on the same files, so it proves nothing)");
  assert.match(line(proof("broken"), { runs: [run("T1", false, 9, { lab: true })] }).text, /^Tests proven: broken \(the new tests pass alone, but the check fails with the change\)$/);
  assert.equal(line(proof("inconclusive", 10, { why: "The check ran past its time limit in the copy, so it proves nothing." }), { runs: [green] }).text, "Tests proven: inconclusive (The check ran past its time limit in the copy, so it proves nothing)");
  assert.equal(line(proof("no-tests")).text, "Tests proven: nothing to prove (no test file changed)");
  assert.equal(line(proof("only-tests")).text, "Tests proven: nothing to prove (only tests changed)");
  assert.deepEqual(line(proof("no-check")), { known: false, text: "Tests proven: not run (there is no check to run here)" });
  // Never ran: "not run". No agent to read it from: no line at all.
  assert.deepEqual(line(null), { known: false, text: "Tests proven: not run" });
  assert.equal(S.proofLine({ proof: undefined, runs: [], tree: "T1", now: NOW }), null);
  assert.equal(S.proofFresh(proof("proven", 10, { at: "nope" }), [green], "T1"), false);
}

// ── Do the tests bite? (1.15) ──
{
  const at = new Date(NOW - 2 * 3_600_000).toISOString();
  const bite = (verdict, o = {}) => ({ at, verdict, scope: "branch", caught: 5, slipped: 1, untried: 0, ...o });
  const line = (b) => S.biteLine({ bite: b, now: NOW });
  assert.equal(line(undefined), null, "never ran: no line");
  assert.equal(line(null), null);
  const some = line(bite("some"));
  assert.equal(some.known, true);
  assert.match(some.text, /^Tests bite: they caught 5 of 6 small breaks Faro made in the new code \(/);
  assert.match(line(bite("bites", { caught: 6, slipped: 0, untried: 2, scope: "turn" })).text, /caught 6 of 6 .*, 2 not tried \(.*for the agent's last turn only\)$/);
  assert.match(line(bite("flaky")).text, /^Tests bite: flaky/);
  // Nothing to probe, no check, inconclusive: no line rather than a line that looks like a check.
  for (const v of ["fails-first", "no-mutants", "inconclusive", "no-check"]) assert.equal(line(bite(v)), null, v);
}

// ── Lines no test ran (1.15) ──
{
  const at = new Date(NOW - 3_600_000).toISOString();
  const cover = (o = {}) => ({ at, verdict: "gaps", scope: "branch", lines: 40, ran: 31, never: 9, unmeasured: 0, tree: "T1", failed: false, ...o });
  const line = (c, tree = "T1") => S.coverLine({ cover: c, tree, now: NOW });
  assert.equal(line(undefined), null);
  assert.equal(line(null), null);
  assert.match(line(cover()).text, /^New lines run by a test: 31 of 40, 9 never ran, on these exact files \(/);
  assert.equal(line(cover(), "T2"), null, "measured on other files: says nothing about these");
  assert.equal(line(cover(), null), null, "the files now unknown: no line");
  assert.match(line(cover({ verdict: "covered", ran: 12, never: 0, lines: 14, unmeasured: 2, scope: "turn", failed: true })).text, /^New lines run by a test: all 12, 2 not measured, on these exact files \(.*last turn only, the tests failed\)$/);
  for (const v of ["not-measured", "no-lines", "no-command", "inconclusive"]) assert.equal(line(cover({ verdict: v })), null, v);
  const block = S.shipBlock({ now: NOW, tree: "T1", runs: [], evidence: null, cover: cover(), hard: null, radar: null, who: null });
  assert.match(block, /New lines run by a test: 31 of 40/);
}

const baseHardLite = () => ({ files: 2, skipped: [], tests: { deletedFiles: [], removedAssertions: 0, removedTests: 0, loosened: [] }, ci: { touched: [], weakened: [] } });
// ── Does it start? and Handle with care (1.16) ──
{
  const at = new Date(NOW - 600_000).toISOString();
  const boot = (o = {}) => ({ at, verdict: "starts", command: "pnpm dev", why: "", vars: {}, secs: 4, pages: [{ path: "/", status: 200, ms: 40, error: null }], base: null, tree: "T1", ...o });
  const line = (b, tree = "T1") => S.bootLine({ boot: b, tree, now: NOW });
  assert.equal(line(null), null);
  assert.match(line(boot()).text, /^Starts: `pnpm dev` came up in 4 s.*\(.*on these exact files\)$/);
  assert.equal(line(boot(), "T2"), null, "started other files: says nothing about these");
  assert.equal(line(boot({ verdict: "inconclusive", why: "No command." })), null);
  assert.ok(line(boot({ verdict: "no-start", why: "It stopped before it was ready.", pages: [] })).text.length > 0);
  const problems = (o = {}) => ({ at, verdict: "new", freshTotal: 3, fixedTotal: 2, kept: 41, scope: "branch", tree: "T1", ...o });
  const pl = (p, tree = "T1") => S.problemsLine({ problems: p, tree, now: NOW });
  assert.equal(pl(null), null);
  assert.match(pl(problems()).text, /^Type checker and linters: 3 new problems · 2 fixed · 41 already there, on these exact files \(/);
  assert.match(pl(problems({ verdict: "clean", freshTotal: 0, fixedTotal: 0, kept: 5, scope: "turn" })).text, /No new problems · 5 already there, on these exact files \(.*last turn only\)$/);
  assert.equal(pl(problems(), "T2"), null);
  assert.equal(pl(problems({ verdict: "unknown" })), null, "a tool that couldn't be compared vouches for nothing");
  const size = (o = {}) => ({ at, verdict: "bigger", why: "", old: { gzip: 1_000_000 }, now: { gzip: 1_042_000 }, changes: [], tree: "T1", ...o });
  const sl = (z, tree = "T1") => S.sizeLine({ size: z, tree, now: NOW });
  assert.equal(sl(null), null);
  assert.match(sl(size()).text, /^Build size: .*\+42 KB.*on these exact files\)$/);
  assert.equal(sl(size(), "T2"), null);
  assert.equal(sl(size({ verdict: "unknown", why: "the old build failed" })), null);
  assert.equal(S.dataRiskLine(null), null);
  assert.equal(S.dataRiskLine({ ...baseHardLite(), files: 0 }), null);
  assert.equal(S.dataRiskLine({ ...baseHardLite(), data: [] }).text, "Data at risk: none");
  assert.equal(S.dataRiskLine(baseHardLite()), null, "an older daemon says nothing about data");
  assert.equal(S.fragileLine({ fragile: null }), null);
  assert.equal(S.houseShipLine({ house: null }), null);
  assert.equal(S.breakingShipLine({ breaking: "" }), null);
  assert.match(S.breakingShipLine({ breaking: "API contract: 2 breaking changes (GET /users/{id} removed; User.email removed)" }).text, /^API contract: 2 breaking/);
  assert.equal(S.houseShipLine({ house: "House checks: 2 found (No console.log in src: 2)" }).text, "House checks: 2 found (No console.log in src: 2)");
  assert.equal(S.fragileLine({ fragile: "  " }), null);
  assert.equal(S.fragileLine({ fragile: "Touches 1 fragile file: src/auth.ts (fixed 9 times this year)" }).text, "Touches 1 fragile file: src/auth.ts (fixed 9 times this year)");
  // 1.18: benchmarks only on these exact files and only when they prove something; settings by name only.
  const bench = (o = {}) => ({ at, verdict: "slower", minChange: 5, counts: { slower: 1, faster: 0, same: 3, noisy: 0 }, benchmarks: [{ name: "parse", verdict: "slower", change: 0.18 }], tree: "T1", ...o });
  const bl = (b, tree = "T1") => S.benchLine({ bench: b, tree, now: NOW });
  assert.equal(bl(null), null);
  assert.match(bl(bench()).text, /^Benchmarks: 1 slower \(parse .*18.*\), 3 the same \(.*on these exact files\)$/);
  assert.equal(bl(bench(), "T2"), null, "other files: says nothing");
  assert.equal(bl(bench({ verdict: "noisy", counts: { slower: 0, faster: 0, same: 0, noisy: 4 } })), null, "too noisy proves nothing");
  assert.equal(S.twiceShipLine({ twice: null }), null);
  assert.match(S.twiceShipLine({ twice: "New code repeating code already in the repo: 1 block (src/a.ts:10-31 like src/util/date.ts:4-25)" }).text, /^New code repeating code already in the repo: 1 block/);
  assert.equal(S.envsShipLine({ envs: null }), null);
  assert.equal(S.envsShipLine({ envs: "New settings: STRIPE_KEY (not in .env.example)" }).text, "New settings: STRIPE_KEY (not in .env.example)");
}

// ── Hard checks ──
const baseHard = () => ({
  files: 3,
  skipped: [],
  tests: { deletedFiles: [], removedAssertions: 0, removedTests: 0, loosened: [] },
  ci: { touched: [], weakened: [] },
  secrets: [],
  hidden: [],
  deps: [],
  agentFiles: [],
});
{
  assert.equal(S.hardLine(null), null);
  assert.equal(S.hardLine({ ...baseHard(), files: 0 }), null, "nothing changed, or git couldn't be read: nothing to say");
  assert.equal(S.hardLine(baseHard()).text, "Hard checks: none held");
  const skip = (kept) => ({ path: "tests/a.test.ts", line: 4, text: "it.skip('x')", kind: "skip", kept });
  assert.equal(S.hardLine({ ...baseHard(), skipped: [skip({ reason: "waits on the API fix", at: minAgo(1) })] }).text, 'Hard checks: 1 skipped test kept: "waits on the API fix"');
  assert.equal(S.hardLine({ ...baseHard(), skipped: [skip(null)] }).text, "Hard checks: 1 skipped test nobody decided about (`tests/a.test.ts:4`)");
  assert.equal(
    S.hardLine({ ...baseHard(), skipped: [skip({ reason: 'a "quoted" <b>why</b>', at: "" })], tests: { deletedFiles: ["t/old.test.ts"], removedAssertions: 4, removedTests: 0, loosened: [{ path: "t/a", line: 1, text: "x" }] }, ci: { touched: [".github/ci.yml"], weakened: [{ path: ".github/ci.yml", line: 3, text: "x", why: "y" }] } }).text,
    "Hard checks: 1 skipped test kept: \"a 'quoted' &lt;b&gt;why&lt;/b&gt;\"; 1 test file deleted; 4 assertions removed from tests; 1 assertion loosened; 1 CI check weakened",
  );
}

// ── Safety ──
{
  assert.equal(S.safetyLine(null), null);
  assert.equal(S.safetyLine(baseHard()).text, "Safety: no secrets, hidden characters or new dependencies");
  // An older daemon's read has no safety fields: not "all clear".
  const { secrets, hidden, deps, agentFiles, ...old } = baseHard();
  assert.equal(S.safetyLine(old), null);
  const secret = (kept) => ({ path: "src/config.ts", line: 2, kind: "github", masked: "ghp_****", inTest: false, key: "k", kept });
  // The finding is named by where it is, never by what it says.
  assert.equal(S.safetyLine({ ...baseHard(), secrets: [secret(null)] }).text, "Safety: 1 possible secret in `src/config.ts:2`; no hidden characters or new dependencies");
  assert.equal(S.safetyLine({ ...baseHard(), secrets: [secret({ reason: "a test fixture", at: "" })] }).text, 'Safety: 1 possible secret in `src/config.ts:2` (kept: "a test fixture"); no hidden characters or new dependencies');
  const dep = { eco: "npm", name: "lodahs", spec: "^1", section: "dependencies", manifest: "package.json", how: "new", lookalike: "lodash", notInLock: true, installScript: true, unpinned: null, key: "d", kept: { reason: "it is a fork", at: "" } };
  assert.equal(
    S.safetyLine({ ...baseHard(), deps: [dep], hidden: [{ path: "a.md", line: 3, chars: ["U+202E"], kinds: ["bidi"], shown: "x", key: "h", kept: null }], agentFiles: [{ path: "AGENTS.md", status: "M", notes: [{ line: 1, kind: "override", text: "x" }], hidden: 0 }] }).text,
    'Safety: 1 line with hidden characters in `a.md:3`; 1 new dependency: `lodahs` (npm, looks like `lodash`, runs an install script, not in the lockfile) (kept: "it is a fork"); 1 agent instruction file changed: `AGENTS.md` (1 note); no secrets',
  );
}

// ── Conflicts and who worked on it ──
{
  assert.equal(S.conflictLine(null, NOW), null, "the radar hasn't looked: no line");
  assert.equal(S.conflictLine({ at: NOW - 60_000, hits: [] }, NOW).text, "Conflicts: none with the other open branches");
  assert.equal(S.conflictLine({ at: NOW - 3 * 3600_000, hits: [] }, NOW).text, "Conflicts: none with the other open branches (looked 3 h ago)");
  assert.equal(
    S.conflictLine({ at: NOW - 1000, hits: [{ other: "feature/login", files: ["src/auth.ts", "src/session.ts"], total: 2 }] }, NOW).text,
    "Conflicts: will conflict with `feature/login` in `src/auth.ts`, `src/session.ts`",
  );
  const many = S.conflictLine({ at: NOW, hits: Array.from({ length: 5 }, (_, i) => ({ other: `b${i}`, files: ["a.ts", "b.ts", "c.ts", "d.ts"], total: 9 })) }, NOW).text;
  assert.match(many, /^Conflicts: will conflict with `b0` in `a\.ts`, `b\.ts`, `c\.ts` and 6 more; `b1`/);
  assert.match(many, / and 2 more branches$/);

  assert.equal(S.workedLine(null), null);
  assert.equal(S.workedLine({ lead: null, threads: [] }), null);
  assert.equal(
    S.workedLine({ lead: { provider: "claude", model: "claude-opus-4-7", turns: 7 }, threads: [{ provider: "codex", model: "gpt-5" }, { provider: "claude", model: "claude-sonnet-5-5" }, { provider: "claude", model: "claude-sonnet-5-5" }] }).text,
    "Worked on by: Claude Opus 4.7 (lead, 7 turns), Claude Sonnet 5.5 (2 threads), GPT-5 (1 thread)",
  );
  assert.equal(S.workedLine({ lead: { provider: "claude", model: "claude-opus-4-7", turns: null }, threads: [{ provider: "claude", model: "claude-opus-4-7" }] }).text, "Worked on by: Claude Opus 4.7 (lead, 1 thread)");
  assert.equal(S.workedLine({ lead: { provider: "claude", model: "claude-opus-4-7", turns: 1 }, threads: [] }).text, "Worked on by: Claude Opus 4.7 (lead, 1 turn)");
}

// ── The block ──
{
  const facts = {
    now: NOW,
    tree: "T1",
    runs: [run("T1", true, 2), run("T1", true, 4, { lab: true })],
    evidence: null,
    proof: { at: minAgo(5), verdict: "proven", why: "x", command: "npm test" },
    hard: { ...baseHard(), skipped: [{ path: "tests/a.test.ts", line: 4, text: "it.skip('x')", kind: "skip", kept: { reason: "waits on the API fix", at: minAgo(1) } }] },
    radar: { at: NOW, hits: [] },
    who: { lead: { provider: "claude", model: "claude-opus-4-7", turns: 7 }, threads: [{ provider: "codex", model: "gpt-5" }] },
  };
  // The proof's green run: lab, on these files, just after the proof began.
  facts.runs.push(run("T1", true, 4.5, { lab: true }));
  assert.equal(
    S.shipBlock(facts),
    [
      "<details><summary>Checked by Faro</summary>",
      "",
      "- Check: `npm test` passed on these exact files (2 min ago)",
      "- Tests proven: they fail without the change and pass with it",
      '- Hard checks: 1 skipped test kept: "waits on the API fix"',
      "- Safety: no secrets, hidden characters or new dependencies",
      "- Conflicts: none with the other open branches",
      "- Worked on by: Claude Opus 4.7 (lead, 7 turns), GPT-5 (1 thread)",
      "",
      "<sub>Read by Faro at 2026-12-01 12:00 UTC, from the files as they were then and the check runs it recorded.</sub>",
      "</details>",
    ].join("\n"),
  );
  assert.equal(S.shipLines(facts).length, 6);
  // The files changed since the runs: every claim about the files now drops to "earlier version".
  const later = S.shipBlock({ ...facts, tree: "T2" });
  assert.match(later, /- Check: `npm test` passed on an earlier version of the files \(2 min ago\); it hasn't run on these/);
  assert.match(later, /- Tests proven: they failed without the change and passed with it on an earlier version of the files \(5 min ago\)/);
  assert.doesNotMatch(later, /exact files/);
  // Nothing known worth saying: no block, not a box of "not run".
  assert.equal(S.shipBlock({ now: NOW, tree: "T1", runs: [], evidence: null, proof: null, hard: null, radar: null, who: null }), "");
  assert.equal(S.shipBlock({ now: NOW, tree: null, runs: [], evidence: null, hard: null, radar: null, who: null }), "");
  // One thing known is enough: the rest say "not run", honestly.
  const some = S.shipBlock({ now: NOW, tree: "T1", runs: [], evidence: null, proof: null, hard: baseHard(), radar: null, who: null });
  assert.match(some, /- Check: not run\n- Tests proven: not run\n- Hard checks: none held\n- Safety: no secrets/);
  // A secret typed into a reason never reaches the description, and nothing a reason says can close the block.
  const leaky = S.shipBlock({ ...facts, hard: { ...baseHard(), skipped: [{ path: "t.test.ts", line: 1, text: "x", kind: "skip", kept: { reason: `token ${GH} </details> <script>`, at: "" } }] } });
  assert.ok(!leaky.includes(GH), "redacted");
  assert.equal(leaky.split("</details>").length, 2, "one closing tag, ours");
  assert.ok(!leaky.includes("<script>"));
  // Every line sits on one line.
  for (const l of leaky.split("\n")) assert.ok(l.length < 600);
}

// ── What faro_context says about a flaky check ──
{
  const flake = (m, extra = {}) => [run("T1", true, m, extra), run("T1", false, m - 1, extra)];
  const two = flake(2 * 24 * 60 + 10);
  assert.equal(S.flakyLine(two, NOW), "The project check is flaky here: it passed and failed on the same files (2 days ago). If it fails, run it once more before changing code for it.");
  assert.equal(S.flakyLine([run("T1", true, 5), run("T2", false, 4)], NOW), null, "different files are not a flake");
  assert.equal(S.flakyLine([run("T1", true, 5), run("T1", true, 4)], NOW), null);
  assert.equal(S.flakyLine([], NOW), null);
  assert.equal(S.flakyLine(flake(40 * 24 * 60), NOW), null, "a flake from last month is history");
  assert.match(S.flakyLine(flake(30, { lab: true }), NOW), /^The project check is flaky here: it passed and failed on the same files \(just now\)\./, "a flake seen in copies counts too");
  assert.equal(S.flakyLine([run("T1", true, 5, { lab: true }), run("T1", false, 4)], NOW), null, "a copy and your folder are never compared");

  // contextFor puts it first and keeps the whole text inside its limit; without a flake nothing changes.
  const plain = await mkdtemp(join(tmpdir(), "faro-ship-ctx-"));
  try {
    const without = await CT.contextFor(plain, ["a.ts"], undefined, NOW, []);
    assert.match(without, /^a\.ts\n  No history for this path/);
    const flaky = await CT.contextFor(plain, ["a.ts"], undefined, NOW, two);
    assert.match(flaky, /^The project check is flaky here: it passed and failed on the same files \(2 days ago\)\./);
    assert.ok(flaky.endsWith(without), "the flaky line is added in front, nothing else moves");
    const paths = Array.from({ length: 8 }, (_, i) => `src/${"long/".repeat(30)}file${i}.ts`);
    const big = await CT.contextFor(plain, paths, undefined, NOW, two);
    assert.ok(big.length <= CS.CONTEXT_MAX, `${big.length} characters`);
    assert.match(big, /^The project check is flaky here/);
    // From the run log Faro keeps (the default): runs recorded for this folder through the lab's own recorder.
    for (const r of flake(10)) LAB.recordRun(plain, { ...r, at: new Date(Date.now() - 600_000).toISOString() });
    assert.match(await CT.contextFor(plain, ["a.ts"]), /^The project check is flaky here: it passed and failed on the same files \(just now\)/);
  } finally {
    await rm(plain, { recursive: true, force: true });
  }
}

// ── The radar's last look, as lines ──
{
  const side = (o) => ({ key: "k", workspaceId: null, main: false, title: "t", branch: null, agentId: null, running: false, lines: 1, ...o });
  const state = (o = {}) => ({ at: NOW, needsGit: null, checked: 3, skipped: 0, collisions: [], ...o });
  const col = (a, b, paths) => ({ a, b, conflicts: paths.map((path) => ({ path, kind: "content" })) });
  assert.equal(SV.radarHitsOf(null, { workspaceId: "w1" }), null);
  assert.equal(SV.radarHitsOf(state(), { workspaceId: null }), null, "no workspace, no answer");
  assert.equal(SV.radarHitsOf(state({ needsGit: "old" }), { workspaceId: "w1" }), null);
  assert.deepEqual(SV.radarHitsOf(state(), { workspaceId: "w1" }), { at: NOW, hits: [] }, "compared, nothing collides");
  assert.equal(SV.radarHitsOf(state({ checked: 0 }), { workspaceId: "w1" }), null, "nothing compared is not a clean bill");
  assert.equal(SV.radarHitsOf(state({ skipped: 1 }), { workspaceId: "w1" }), null, "a workspace left out may be this one");
  const hits = SV.radarHitsOf(
    state({
      skipped: 1,
      collisions: [
        col(side({ workspaceId: "w1", branch: "mine" }), side({ workspaceId: "w2", branch: "feature/login" }), ["a.ts", "b.ts"]),
        col(side({ workspaceId: "w1", branch: "mine" }), side({ main: true, branch: "main" }), ["c.ts"]),
        col(side({ workspaceId: "w3" }), side({ workspaceId: "w4" }), ["d.ts"]),
      ],
    }),
    { workspaceId: "w1" },
  );
  assert.deepEqual(hits.hits, [{ other: "feature/login", files: ["a.ts", "b.ts"], total: 2 }, { other: "main", files: ["c.ts"], total: 1 }]);
}

// ── The gather, against a daemon that fails or says little ──
{
  const io = (o = {}) => ({ now: () => NOW, tree: async () => "T1", runs: () => [run("T1", true, 2)], hard: async () => baseHard(), agent: async () => null, threads: async () => [], radar: async () => null, ...o });
  const facts = await SV.gatherShip(io(), { cwd: "/x", agentId: null });
  assert.equal(facts.proof, undefined, "without an agent the proof is unknown");
  assert.equal(facts.who, null);
  // A read that fails leaves its line out and nothing else.
  const broken = await SV.gatherShip(io({ tree: async () => { throw new Error("no git"); }, hard: async () => { throw new Error("no git"); }, radar: async () => { throw new Error("x"); } }), { cwd: "/x" });
  assert.equal(broken.tree, null);
  assert.equal(broken.hard, null);
  assert.equal(broken.radar, null);
  const text = (await SV.shipFor(io({ tree: async () => { throw new Error("no git"); }, hard: async () => null }), { cwd: "/x" })).markdown;
  assert.match(text, /Check: `npm test` last passed 2 min ago; Faro couldn't tell/);
  assert.equal((await SV.shipFor(io({ runs: () => [], hard: async () => null }), { cwd: "/x" })).markdown, "");
  // An agent that can't be read leaves the proof unknown, not "not run".
  assert.equal((await SV.gatherShip(io({ agent: async () => null }), { cwd: "/x", agentId: "gone" })).proof, undefined);
  const agent = { provider: "claude", model: "claude-opus-4-7", workspaceId: "w1", metadata: {} };
  assert.equal((await SV.gatherShip(io({ agent: async () => agent }), { cwd: "/x", agentId: "a1" })).proof, null, "an agent that never proved anything: not run");
}

// ── A real repository: files, runs and findings ──
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
if (hasGit) {
  const dir = await mkdtemp(join(tmpdir(), "faro-ship-"));
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
  const put = async (path, text) => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  try {
    g("init", "-q", "-b", "main");
    await put("src/a.ts", "export const a = 1;\n");
    await put("tests/a.test.ts", "import test from 'node:test';\ntest('a', () => {});\n");
    g("add", "-A");
    g("commit", "-q", "-m", "Base");
    g("checkout", "-q", "-b", "feature");
    await put("src/a.ts", "export const a = 2;\n");
    await put("src/config.ts", `export const token = "${GH}";\n`);
    await put("tests/a.test.ts", "import test from 'node:test';\nit.skip('a', () => {});\n");
    SH.resetHardChecks();

    const lead = "lead-1";
    const metadata = {
      "faro.rewind": [{ id: "t7", n: 7, at: minAgo(30), p: "", head: "a".repeat(40), stash: null, branch: "feature", cwd: dir, files: 1 }],
    };
    const agents = {
      [lead]: { id: lead, provider: "claude", model: "claude-opus-4-7", workspaceId: "w1", metadata },
      kid1: { id: "kid1", provider: "codex", model: "gpt-5", metadata: { "faro.delegatedBy": lead } },
      kid2: { id: "kid2", provider: "claude", model: "claude-sonnet-5-5", background: true, metadata: { "faro.delegatedBy": lead } },
      other: { id: "other", provider: "claude", model: "claude-haiku-4-5", metadata: { "faro.delegatedBy": "someone else" } },
    };
    const paseo = {
      agents: {
        ref: (id) => ({ refresh: async () => (agents[id] ? { agent: agents[id] } : Promise.reject(new Error("gone"))) }),
        list: async () => ({ entries: Object.values(agents).map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
      },
    };
    const radarFor = async (who) => SV.radarHitsOf({ at: Date.now(), needsGit: null, checked: 2, skipped: 0, collisions: [] }, who);
    const io = SV.daemonIo(paseo, { radarFor });
    const ask = async () => (await SV.shipFor(io, { cwd: dir, agentId: lead })).markdown;

    // 1. The check never ran, nothing is proven: it says so, and names what git found. A secret is named by where it is.
    let md = await ask();
    assert.match(md, /^<details><summary>Checked by Faro<\/summary>\n\n- Check: not run\n- Tests proven: not run\n/);
    assert.match(md, /- Hard checks: 1 skipped test nobody decided about \(`tests\/a\.test\.ts:2`\)\n/);
    assert.match(md, /- Safety: 1 possible secret in `src\/config\.ts:1`; no hidden characters or new dependencies\n/);
    assert.ok(!md.includes(GH), "the secret itself is never in the block");
    assert.match(md, /- Conflicts: none with the other open branches\n/);
    assert.match(md, /- Worked on by: Claude Opus 4\.7 \(lead, 7 turns\), GPT-5 \(1 thread\)\n/, "a hidden helper and another thread's child are not counted");

    // 2. A check run on these exact files.
    const tree = await LAB.treeOf(dir);
    assert.match(tree, /^[0-9a-f]{40,64}$/);
    LAB.recordRun(dir, { tree, command: "npm test", ok: true, at: new Date(Date.now() - 120_000).toISOString(), ms: 900 });
    md = await ask();
    assert.match(md, /- Check: `npm test` passed on these exact files \(2 min ago\)\n/);

    // 3. The proof lab: its green run on these files is in the log, so the proof is of these files.
    const proofAt = new Date(Date.now() - 300_000).toISOString();
    agents[lead].metadata = {
      ...metadata,
      "faro.lab.proof": { at: proofAt, scope: "branch", turn: null, turnId: null, base: "abc1234", command: "npm test", verdict: "proven", why: "x", tests: ["tests/a.test.ts"], testsTotal: 1, changed: 1, red: { ok: false, secs: 1, flaky: false }, green: { ok: true, secs: 1, flaky: false }, redTail: "", greenTail: "", flakyBefore: false, canTell: false },
    };
    assert.match(await ask(), /- Tests proven: they failed without the change and passed with it on an earlier version of the files/, "no green run of that proof on these files yet");
    LAB.recordRun(dir, { tree, command: "npm test", ok: true, at: new Date(Date.now() - 290_000).toISOString(), ms: 900, lab: true });
    assert.match(await ask(), /- Tests proven: they fail without the change and pass with it\n/);

    // 4. A decision kept with a reason goes in, as written.
    const skipped = (await SH.readHardChecks(dir, { fresh: true })).skipped[0];
    SH.keepSkip(dir, HC.skipKey(skipped), "waits on the upstream fix");
    md = await ask();
    assert.match(md, /- Hard checks: 1 skipped test kept: "waits on the upstream fix"\n/);

    // 5. The files change: the same runs now say "an earlier version", and the proof drops with them.
    await put("src/a.ts", "export const a = 3;\n");
    md = await ask();
    assert.match(md, /- Check: `npm test` passed on an earlier version of the files \(\d min ago\); it hasn't run on these\n/);
    assert.match(md, /- Tests proven: they failed without the change and passed with it on an earlier version of the files/);
    assert.doesNotMatch(md, /exact files/);

    // 6. The registered call: the setting, the folder, and what it returns.
    const handlers = new Map();
    const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
    let setting = { prEvidence: true };
    const wire = SV.registerShip(server, { values: async () => setting, radarFor });
    const call = handlers.get("faro.ship.evidence");
    assert.equal(SC.shipEvidence.name, "faro.ship.evidence");
    const got = await call({ cwd: dir, agentId: lead }, { paseo });
    assert.equal(got.enabled, true);
    assert.ok(got.lines >= 5 && got.markdown.startsWith("<details>"));
    assert.ok(Date.parse(got.at) > 0);
    assert.ok(SC.shipEvidence.output.safeParse(got).success);
    assert.ok((await wire.block(paseo, dir, lead)).startsWith("<details><summary>Checked by Faro</summary>"));
    setting = { prEvidence: false };
    assert.deepEqual({ ...(await call({ cwd: dir, agentId: lead }, { paseo })), at: "" }, { enabled: false, markdown: "", lines: 0, at: "" });
    assert.equal(await wire.block(paseo, dir, lead), "");
    setting = { prEvidence: true };
    assert.equal((await call({ cwd: "relative/dir" }, { paseo })).markdown, "", "a folder that isn't absolute has nothing to read");
    const plain = await mkdtemp(join(tmpdir(), "faro-ship-plain-"));
    try {
      assert.equal((await call({ cwd: plain, agentId: null }, { paseo })).markdown, "", "a folder that isn't a repository: nothing known, no block");
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── The client helper: the prompt, plus the block; the prompt alone when there is nothing ──
{
  const prompt = "Push the branch and open a PR saying what changed, why, and how it was tested.";
  const block = "<details><summary>Checked by Faro</summary>\n\n- Check: not run\n</details>";
  assert.equal(await CL.withEvidence(async () => ({ markdown: block }), "/work/app", "a1", prompt), `${prompt}\n\n${S.SHIP_LEAD}\n\n${block}`);
  assert.equal(S.SHIP_LEAD, "End the PR description with this block, unchanged:");
  assert.equal(await CL.withEvidence(async () => ({ markdown: "" }), "/work/app", "a1", prompt), prompt, "setting off or nothing known");
  assert.equal(await CL.withEvidence(async () => { throw new Error("daemon down"); }, "/work/app", "a1", prompt), prompt, "a failure never blocks the PR");
  assert.equal(await CL.withEvidence(async () => ({ markdown: block }), null, "a1", prompt), prompt, "no folder, no ask");
  let asked;
  await CL.withEvidence(async (input) => ((asked = input), { markdown: "" }), "/work/app", undefined, prompt);
  assert.deepEqual(asked, { cwd: "/work/app", agentId: null });
  // A daemon that doesn't answer in time: the prompt goes without it.
  const started = Date.now();
  assert.equal(await CL.withEvidence(() => new Promise(() => undefined), "/work/app", "a1", prompt, 30), prompt);
  assert.ok(Date.now() - started < 2000);
}

console.log("ship: ok");
