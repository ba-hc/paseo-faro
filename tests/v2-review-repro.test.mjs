// 2.0: reproduced-only review, the orchestrator's caps and its measured footer. An orchestrated review
// delegate is asked for findings with a command (shared/review-format.ts); when it finishes, the daemon
// re-runs each command in a trusted repo and forwards only the findings that fail, with a count of the rest.
// A review in prose, or in a repo that isn't trusted, goes as it always did. A small fake Paseo, as in
// orchestrator-layers.test.mjs; commands run through a fake `exec` except in the two tests that say they run real ones.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.FARO_NATIVE = "0";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (...p) => import(pathToFileURL(join(root, ...p)).href);

const F = await load("server", "fleet.ts");
const K = await load("server", "check.ts");
const T = await load("server", "trust.ts");
const Rev = await load("server", "reviewer.ts");
const C = await load("shared", "contracts.ts");
const R = await load("shared", "review-format.ts");
const S = await load("shared", "strikes.ts");

const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});
const temp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const put = async (dir, rel, body) => {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), body);
};
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const at = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const think = (...ids) => ids.map((id) => ({ id }));
const entries = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: think("high", "xhigh") }] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT-6.1", thinkingOptions: think("low", "medium", "high") }] },
  { provider: "google", label: "Gemini", status: "ready", enabled: true, models: [{ id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", thinkingOptions: think("low", "medium") }] },
];
const usage = [{ providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "session", label: "5 h", remainingPct: 80, resetsAt: at(3), durationSeconds: 5 * 3600 }] }];

let workdir = await temp("faro-repro-");
let nextId = 0;
const created = [];
const states = new Map();
const stateOf = (id) => {
  let state = states.get(id);
  if (!state) {
    state = { status: "idle", answer: "", error: null, meta: {}, labels: {}, title: null, provider: "codex/gpt-6.1", model: null, createdAt: new Date().toISOString(), cwd: null };
    states.set(id, state);
  }
  return state;
};
const paseo = {
  providers: { snapshot: async () => ({ entries }), waitForReady: async () => ({ entries }), listUsage: async () => ({ providers: usage }) },
  agents: {
    list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
    create: async (opts) => {
      const id = `repro-${++nextId}`;
      created.push({ id, opts });
      Object.assign(stateOf(id), { status: "running", meta: opts.metadata ?? {}, labels: opts.labels ?? {}, title: opts.title ?? null, provider: opts.config?.provider ?? "codex/gpt-6.1", cwd: opts.cwd ?? workdir });
      return { id };
    },
    ref: (id) => {
      const s = stateOf(id);
      const snap = () => ({ id, status: s.status, metadata: s.meta, labels: s.labels, title: s.title, archivedAt: null, provider: s.provider, model: s.model, cwd: s.cwd === undefined ? workdir : (s.cwd ?? workdir), createdAt: s.createdAt });
      return {
        refresh: async () => ({ agent: snap() }),
        archive: async () => undefined,
        setMetadata: async () => ({}),
        current: () => snap(),
        waitForFinish: async () => ({ status: s.status, lastMessage: s.answer, error: s.error }),
        timeline: { refetch: async () => ({ entries: [{ item: { type: "user_message", text: "Do the job." } }, { item: { type: "assistant_message", text: s.answer } }] }) },
      };
    },
  },
};

const orch = (id, cwd = workdir) => ({ id, workspaceId: null, cwd, provider: "claude/claude-opus-5-5", metadata: { [C.ROLE_META]: C.ROLE_ORCHESTRATOR, [C.DELEGATED_BY]: `main-${id}` } });
const lead = (id, cwd = workdir) => ({ id, workspaceId: null, cwd, provider: "claude/claude-opus-5-5", metadata: {} });
const tools = (layer) => Object.fromEntries(F.routingTools(async () => null, undefined, layer).map((t) => [t.name, t]));
const delegate = (layer, agent, input) => tools(layer).faro_delegate.execute({ kind: "build", ...input }, { agent, paseo });
const collectOne = (layer, agent, id) => tools(layer).faro_result.execute({ agent: id, wait_seconds: 0 }, { agent, paseo });
const claim = (status, extra = {}) => `faro-result ${JSON.stringify({ status, files: [], check: null, checkPassed: null, blockers: [], ...extra })}`;
const fence = (findings) => `Here is what I found.\n\n\`\`\`json\n${JSON.stringify(findings)}\n\`\`\``;

/** A running orchestrator, and a finished review it delegated, answering `answer`. */
async function reviewOf(orchId, answer, opts = {}) {
  // The review's lead is the orchestrator itself: Paseo says so in its metadata (as faro_delegate stamps it).
  const s = stateOf(orchId);
  s.status = "running";
  s.meta = { [C.ROLE_META]: C.ROLE_ORCHESTRATOR, [C.DELEGATED_BY]: `main-${orchId}`, ...s.meta };
  const out = await delegate("orchestrator", orch(orchId), { kind: "review", task: "Review the api slice against the contract.", ...(opts.retry_of ? { retry_of: opts.retry_of } : {}) });
  assert.ok(!out.isError, out.text);
  const id = out.structuredContent.agentId;
  Object.assign(stateOf(id), { status: "idle", answer });
  return id;
}
/** A fake runner that records what ran and fails the commands in `failing`. */
function runner(failing = []) {
  const ran = [];
  const exec = async (cmd, args, o) => {
    const line = [cmd, ...args].join(" ");
    ran.push({ line, cwd: o.cwd, timeoutMs: o.timeoutMs });
    const code = failing.some((f) => line.includes(f)) ? 1 : 0;
    return { code, stdout: code ? `FAIL ${line}\nAssertionError: expected 3, got 2\n` : "ok\n", stderr: "" };
  };
  return { exec, ran };
}
const trusting = (ok = true) => async () => ok;

// ── The brief and the metadata ──────────────────────────────────────────────────────────────────

test("an orchestrated review is asked for findings with a failing command; a normal lead's review is not", async () => {
  const out = await delegate("orchestrator", orch("orch-fmt"), { kind: "review", task: "Review the diff against the spec." });
  const sent = created.find((c) => c.id === out.structuredContent.agentId);
  assert.ok(sent.opts.prompt.startsWith("Review the diff against the spec."));
  assert.ok(sent.opts.prompt.includes(R.REVIEW_FORMAT));
  assert.equal(sent.opts.metadata[R.REVIEW_FORMAT_META], R.REVIEW_FORMAT_VALUE);
  for (const needle of ["repro_cmd", "FAILS now", "dropped before the lead sees it", "file", "line", "sev", "fix", "Read-only"]) assert.ok(R.REVIEW_FORMAT.includes(needle), needle);

  // Same for an Orchestrator-mode lead, whose reviews also come back filtered.
  const viaLead = await delegate("lead", lead("lead-fmt"), { kind: "review", task: "Review it." });
  assert.ok(created.find((c) => c.id === viaLead.structuredContent.agentId).opts.prompt.includes(R.REVIEW_FORMAT));

  // A normal lead's review is the brief it wrote, nothing appended and nothing to filter later.
  const plain = await delegate(undefined, lead("lead-plain-fmt"), { kind: "review", task: "Review it." });
  const plainSent = created.find((c) => c.id === plain.structuredContent.agentId);
  assert.equal(plainSent.opts.prompt, "Review it.");
  assert.equal(plainSent.opts.metadata[R.REVIEW_FORMAT_META], undefined);
  // And a build delegate never gets it.
  const build = await delegate("orchestrator", orch("orch-fmt"), { task: "Write src/a.ts." });
  assert.equal(created.find((c) => c.id === build.structuredContent.agentId).opts.prompt, "Write src/a.ts.");
  assert.equal(R.withReviewFormat(R.withReviewFormat("x")), R.withReviewFormat("x"), "appended once");
});

// ── Reproduced-only, in the hook's hand-over ────────────────────────────────────────────────────

const findings = [
  { file: "src/api.ts", line: 12, sev: "high", repro_cmd: "node --test tests/api.test.mjs", fix: "Return 400 for an empty body." },
  { file: "src/limits.ts", line: 40, sev: "medium", repro_cmd: "node --test tests/limits.test.mjs", fix: "Count the boundary request." },
  { file: "src/cache.ts", line: 7, sev: "low", fix: "Consider a smaller TTL." },
];

test("reviewHandover forwards only the findings whose command fails, and counts the rest", async () => {
  const id = await reviewOf("orch-hand", fence(findings));
  const { exec, ran } = runner(["api.test.mjs"]);
  const note = await F.reviewHandover(paseo, id, undefined, undefined, { exec, trusted: trusting() });
  assert.equal(note.leadId, "orch-hand");
  assert.deepEqual(note.repro, { reproduced: 1, dropped: 2 });
  assert.match(note.text, /^Faro: your delegated review \(.*\) finished\. Its findings:/);
  assert.match(note.text, /1 reproduced\. 2 dropped, not shown \(1 passed when run, 1 no failing command\)/);
  assert.match(note.text, /1\. \[high\] src\/api\.ts:12: Return 400 for an empty body\./);
  assert.match(note.text, /repro: node --test tests\/api\.test\.mjs \(exits 1: the problem shows\)/);
  assert.match(note.text, /AssertionError: expected 3, got 2/, "a short proof");
  for (const hidden of ["limits.ts", "Count the boundary", "cache.ts", "smaller TTL"]) assert.ok(!note.text.includes(hidden), `${hidden} is not shown`);
  assert.ok(note.text.includes(F.ORCHESTRATOR_REVIEW_NEXT), "the orchestrator is told to fix what reproduced");
  assert.deepEqual(ran.map((r) => r.line), ["node --test tests/api.test.mjs", "node --test tests/limits.test.mjs"], "only the findings with a command ran");
  assert.ok(ran.every((r) => r.cwd === workdir && r.timeoutMs <= F.REVIEW_REPRO_TIMEOUT_MS), "in the lead's folder, with a short timeout");
  assert.deepEqual([F.strikes.stats("orch-hand").reproduced, F.strikes.stats("orch-hand").dropped], [1, 2], "the footer's numbers");
  assert.deepEqual(F.criticFindings.open("orch-hand").map((f) => f.file), ["src/api.ts"], "a dropped finding is never kept as open");
  F.criticFindings.forget("orch-hand");
});

test("the same command runs once, a run that times out is dropped, and past eight findings the rest are not run", async () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ file: `src/f${i}.ts`, line: i + 1, sev: "high", repro_cmd: i < 6 ? "node --test tests/same.test.mjs" : `node --test tests/t${i}.test.mjs`, fix: `Fix number ${i}.` }));
  const id = await reviewOf("orch-many", fence(many));
  const ran = [];
  const exec = async (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    ran.push(line);
    if (line.includes("t7.test")) return { code: null, stdout: "", stderr: "", timedOut: true };
    return { code: 1, stdout: "FAIL\n", stderr: "" };
  };
  const note = await F.reviewHandover(paseo, id, undefined, undefined, { exec, trusted: trusting() });
  assert.equal(ran.filter((l) => l.includes("same.test")).length, 1, "six findings, one command, one run");
  assert.ok(!ran.some((l) => l.includes("t8.test") || l.includes("t9.test") || l.includes("t10.test")), "past the cap nothing runs");
  // Findings 0-5 share the command and reproduce; 6 reproduces; 7 times out; the 8th (index 7) was the last run.
  assert.deepEqual(note.repro, { reproduced: 7, dropped: 4 });
  assert.match(note.text, /4 dropped, not shown \(3 not run, 1 command could not be run\)/);
  F.criticFindings.forget("orch-many");
});

test("a review in prose goes as it is; so does one that nobody asked for the format", async () => {
  const prose = await reviewOf("orch-prose", "The slice looks fine. One nit: rename x to count.");
  const { exec, ran } = runner();
  const note = await F.reviewHandover(paseo, prose, undefined, undefined, { exec, trusted: trusting() });
  assert.equal(note.text, ["Faro: your delegated review (" + (note.text.match(/review \((.*?)\) finished/)?.[1] ?? "") + ") finished. Its findings:", "", "The slice looks fine. One nit: rename x to count.", "", F.ORCHESTRATOR_REVIEW_NEXT].join("\n"));
  assert.equal(note.repro, undefined);
  assert.equal(ran.length, 0);

  // JSON findings from a review that was never asked: forwarded unfiltered, nothing run.
  const plain = await delegate(undefined, lead("lead-unasked"), { kind: "review", task: "Review it." });
  const pid = plain.structuredContent.agentId;
  stateOf("lead-unasked").status = "running";
  Object.assign(stateOf(pid), { status: "idle", answer: fence(findings) });
  const unasked = await F.reviewHandover(paseo, pid, undefined, undefined, { exec, trusted: trusting() });
  assert.ok(unasked.text.includes("Consider a smaller TTL."), "everything the reviewer said");
  assert.equal(ran.length, 0, "no command ran for a review that wasn't asked for them");
  F.criticFindings.forget("lead-unasked");
});

test("in a repo that isn't trusted, or with no folder, no command runs and the lead is told nothing was checked", async () => {
  const id = await reviewOf("orch-untrusted", fence(findings));
  const { exec, ran } = runner(["api.test.mjs"]);
  const note = await F.reviewHandover(paseo, id, undefined, undefined, { exec, trusted: trusting(false) });
  assert.equal(ran.length, 0, "an untrusted repo's commands never run");
  assert.equal(note.repro, undefined);
  for (const shown of ["src/api.ts", "src/limits.ts", "Consider a smaller TTL."]) assert.ok(note.text.includes(shown), `${shown} is forwarded as it was`);
  assert.match(note.text, /Faro did not re-run these findings' commands \(you haven't trusted this repo's command files or allowed its check\): treat them as unproven\./);
  assert.equal(F.criticFindings.open("orch-untrusted").length, 3, "recorded as they always were");
  F.criticFindings.forget("orch-untrusted");

  const nofolder = await reviewOf("orch-nofolder", fence(findings));
  stateOf("orch-nofolder").cwd = "relative/path";
  stateOf(nofolder).cwd = "";
  const none = await F.reviewHandover(paseo, nofolder, undefined, undefined, { exec, trusted: trusting() });
  assert.equal(ran.length, 0);
  assert.match(none.text, /no folder to run them in/);
  F.criticFindings.forget("orch-nofolder");
});

test("when nothing reproduces the lead is told not to start a fix", async () => {
  const id = await reviewOf("orch-none", fence(findings.slice(0, 2)));
  const { exec } = runner();
  const note = await F.reviewHandover(paseo, id, undefined, undefined, { exec, trusted: trusting() });
  assert.deepEqual(note.repro, { reproduced: 0, dropped: 2 });
  assert.match(note.text, /none reproduced\. 2 dropped, not shown \(2 passed when run\)\. Nothing to fix from this review\./);
  assert.match(note.text, /Don't start a fix for this review/);
  assert.ok(!note.text.includes(F.ORCHESTRATOR_REVIEW_NEXT));
  assert.equal(F.criticFindings.open("orch-none").length, 0);
});

test("a review that was read once is not re-run or re-counted when it is read again", async () => {
  const id = await reviewOf("orch-twice", fence(findings));
  const { exec, ran } = runner(["api.test.mjs"]);
  const first = await F.proveReview(id, "orch-twice", workdir, fence(findings), { exec, trusted: trusting() });
  const again = await F.proveReview(id, "orch-twice", workdir, fence(findings), { exec, trusted: trusting() });
  assert.equal(first, again);
  assert.equal(ran.length, 2);
  assert.equal(F.strikes.stats("orch-twice").reproduced, 1);
  F.forgetFleetAgent(id);
  assert.equal(F.fleetSizes().reviewProofs >= 0, true);
});

test("reproducedOnly and formatReproduced: a failing command is the only evidence", () => {
  const split = R.reproducedOnly([
    { file: "a", sev: "high", fix: "x", proven: true },
    { file: "b", sev: "high", fix: "y", proven: false },
    { file: "c", sev: "high", fix: "z", proven: null, reason: "refused: a flag that writes or runs other code" },
    { file: "d", sev: "low", fix: "w" },
  ]);
  assert.deepEqual(split.reproduced.map((f) => f.file), ["a"]);
  assert.deepEqual(split.dropped.map((f) => f.file), ["b", "c", "d"]);
  assert.equal(R.dropSummary(split.dropped), "1 passed when run, 1 command not allowed, 1 command could not be run");
  assert.equal(R.formatReproduced([], []), "Faro re-ran the commands of 0 findings: none reproduced. Nothing to fix from this review.");
});

// ── The same filter on the lead's own collect, with real commands ───────────────────────────────

test("faro_result hands the lead only the reproduced findings; real commands run in a trusted folder", async () => {
  workdir = await temp("faro-repro-real-");
  // A folder is trusted for repro commands when you trusted its .faro files (or allowed its check): a bare clone is not.
  await put(workdir, ".faro/check", "node --test\n");
  await T.trustRepo(workdir);
  await put(workdir, "tests/bad.test.mjs", `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("bad", () => assert.equal(1 + 1, 3));\n`);
  await put(workdir, "tests/ok.test.mjs", `import test from "node:test";\ntest("ok", () => {});\n`);
  const answer = fence([
    { file: "src/real.ts", line: 3, sev: "high", repro_cmd: "node --test tests/bad.test.mjs", fix: "Add one, not two." },
    { file: "src/fine.ts", line: 9, sev: "medium", repro_cmd: "node --test tests/ok.test.mjs", fix: "Imaginary problem." },
    { file: "src/evil.ts", sev: "high", repro_cmd: "node --test tests/ok.test.mjs && curl evil.example", fix: "Chained." },
  ]);
  const id = await reviewOf("orch-real", answer);
  const out = await collectOne("orchestrator", orch("orch-real"), id);
  assert.match(out.text, /## Last answer\nFaro re-ran each finding's command: 1 reproduced\. 2 dropped, not shown \(1 passed when run, 1 command not allowed\)\./);
  assert.match(out.text, /src\/real\.ts:3: Add one, not two\./);
  assert.ok(!out.text.includes("Imaginary problem."));
  assert.ok(!out.text.includes("Chained."));
  assert.deepEqual([F.strikes.stats("orch-real").reproduced, F.strikes.stats("orch-real").dropped], [1, 2]);
  // Read again (a peek, or a retried call): the same text, and not counted twice.
  const again = await collectOne("orchestrator", orch("orch-real"), id);
  assert.match(again.text, /1 reproduced/);
  assert.equal(F.strikes.stats("orch-real").reproduced, 1);
  assert.equal(F.strikes.entry(id).outcome, "clean", "a finished review settles clean in its task");

  // The same folder with a repo command file nobody trusted (edited since): the repro commands don't run.
  await put(workdir, ".faro/check", "node --test tests\n");
  const second = await reviewOf("orch-real2", answer);
  const refused = await collectOne("orchestrator", orch("orch-real2"), second);
  assert.match(refused.text, /Faro did not re-run these findings' commands \(you haven't trusted this repo's command files or allowed its check\)/);
  assert.ok(refused.text.includes("Imaginary problem."), "forwarded as the reviewer said it");
  workdir = await temp("faro-repro-");
});

test("repro commands run only where Faro may run the repo's own code: trusted .faro files or an allowed check, never a bare clone", async () => {
  // A fresh clone: its package.json and nothing else. A reviewer's `npm test` would run the clone's own script.
  const clone = await temp("faro-clone-");
  await put(clone, "package.json", JSON.stringify({ name: "x", scripts: { test: "node --test" } }));
  assert.equal(await T.isTrusted(clone), true, "no .faro files: nothing there to distrust");
  assert.equal(await T.allowedCheck(clone), null);
  assert.equal(await K.mayRunRepoCode(clone), false, "...but that alone is no leave to run the repo's code");

  const one = findings.slice(0, 1);
  const bare = runner(["api.test.mjs"]);
  const refused = await F.proveReview("clone-1", null, clone, fence(one), { exec: bare.exec });
  assert.equal(refused.checked, false);
  assert.deepEqual(bare.ran, [], "nothing ran in the clone");
  assert.equal(refused.findings.length, 1, "the findings go on, unproven");
  assert.match(refused.note, /you haven't trusted this repo's command files or allowed its check/);
  // The same through the hook's hand-over, with no `trusted` seam: the lead is told nothing was checked and still gets the findings.
  workdir = clone;
  const id = await reviewOf("orch-clone", fence(findings));
  const note = await F.reviewHandover(paseo, id, undefined, undefined, { exec: bare.exec });
  assert.deepEqual(bare.ran, []);
  assert.equal(note.repro, undefined);
  assert.ok(note.text.includes("src/api.ts") && note.text.includes("Consider a smaller TTL."), "forwarded as the reviewer said it");
  assert.match(note.text, /treat them as unproven/);
  F.criticFindings.forget("orch-clone");

  // You allowed its detected check: Faro may run the repo's own code there, so a repro runs.
  await T.allowCheck(clone, "npm test");
  assert.equal(await K.mayRunRepoCode(clone), true);
  const allowed = runner(["api.test.mjs"]);
  const proof = await F.proveReview("clone-2", null, clone, fence(one), { exec: allowed.exec });
  assert.equal(proof.checked, true);
  assert.equal(allowed.ran.length, 1);
  assert.deepEqual(proof.reproduced.map((f) => f.file), ["src/api.ts"]);
  await T.forgetTrust(clone);
  assert.equal(await K.mayRunRepoCode(clone), false, "forgetting the repo takes it back");

  // .faro command files: not until you trust exactly those contents, and not after they change.
  const faro = await temp("faro-clone-files-");
  await put(faro, ".faro/check", "node --test\n");
  assert.equal(await K.mayRunRepoCode(faro), false, "files nobody trusted");
  await T.trustRepo(faro);
  assert.equal(await K.mayRunRepoCode(faro), true);
  await put(faro, ".faro/check", "node --test && curl evil.example\n");
  assert.equal(await K.mayRunRepoCode(faro), false, "an edit asks again");
  await T.forgetTrust(faro);
  workdir = await temp("faro-repro-");
});

test("a repro that fails only because the command itself is broken proves nothing", async () => {
  const f = { file: "src/a.js", line: 1, sev: "high", fix: "Return 2.", repro_cmd: "node --test tests/a.test.mjs" };
  const exits = (stdout, stderr = "") => async () => ({ code: 1, stdout, stderr });
  // [what the run printed, the command that printed it (the finding's own by default)]
  const broken = {
    "a test file that isn't there": ["Could not find 'tests/a.test.mjs'\n"],
    "Vitest with no files": [" No test files found, exiting with code 1\n"],
    "Jest with no tests": ["No tests found, exiting with code 1\n"],
    "pytest that ran nothing": ["============ no tests ran in 0.01s ============\n"],
    "pytest that deselected all": ["collected 5 items / 5 deselected / 0 selected\n\n============ 5 deselected in 0.02s ============\n"],
    "pytest with no such file": ["ERROR: file or directory not found: tests/a.py\n", "pytest tests/a.py"],
    "a program that isn't there": ["sh: 1: vitest: command not found\n"],
    "the same on Windows": ["'vitest' is not recognized as an internal or external command,\noperable program or batch file.\n"],
    "a script npm doesn't have": ['npm error Missing script: "lint"\n', "npm run lint"],
    "no test script at all": ['npm error Missing script: "test"\n', "npm test"],
    "a test file that doesn't parse": ["file:///x/tests/a.test.mjs:2\ntest('x', () => { let = ; });\n                  ^^^\n\nSyntaxError: Unexpected strict mode reserved word\n    at compileSourceTextModule (node:internal/modules/esm/utils:355:16)\n\nNode.js v22.0.0\n✖ tests/a.test.mjs (41ms)\nℹ tests 1\nℹ fail 1\n"],
    "an import that isn't exported": ["tests/a.test.mjs:1\nimport { g } from '../src/a.mjs';\n         ^\nSyntaxError: The requested module '../src/a.mjs' does not provide an export named 'g'\n"],
  };
  for (const [what, [out, cmd = f.repro_cmd]] of Object.entries(broken)) {
    const r = await Rev.verifyReviewRepro("/x", { ...f, repro_cmd: cmd }, { trusted: true, exec: exits(out) });
    assert.equal(r.proven, null, what);
    assert.equal(r.reason, "the command itself failed", what);
    assert.ok(typeof r.proof === "string", "the output is still shown");
  }
  // What a real failure looks like stays proven: an assertion, a compiler diagnostic, an error inside a test, and the same
  // "not found" and SyntaxError words when it is the code under test that has them (the bug the repro exists to show).
  const real = {
    "an assertion": ["✖ f is 2 (0.7ms)\nℹ tests 1\nℹ fail 1\n  AssertionError [ERR_ASSERTION]: 1 == 2\n"],
    "Jest": ["● f › is 2\n\n    expect(received).toBe(expected) // Object.is equality\n\n    Expected: 2\n    Received: 1\n\nTests: 1 failed, 1 total\n"],
    "pytest": ["E   assert 1 == 2\n=========== 1 failed in 0.1s ===========\n"],
    "go test": ["--- FAIL: TestF (0.00s)\n    a_test.go:9: got 1, want 2\nFAIL\n"],
    "a missing import, said by tsc": ["src/a.ts(3,10): error TS2307: Cannot find module './x' or its corresponding type declarations.\n"],
    "an assertion about a missing file": ["AssertionError [ERR_ASSERTION]: expected ENOENT for the config\nℹ tests 2\nℹ fail 1\n"],
    "a test that threw": ["✖ f throws (1ms)\n  Error: boom\nℹ tests 3\nℹ fail 1\n"],
    "a SyntaxError inside a test": ["✖ parses (1ms)\n  SyntaxError: Unexpected token } in JSON at position 3\nℹ tests 3\nℹ fail 1\n"],
    "ENOENT thrown by the code under test": ["✖ reads a missing config (0.5ms)\nℹ tests 1\nℹ fail 1\n\n  Error: ENOENT: no such file or directory, open '/x/nope.json'\n      at exports.read (/x/src/cfg.js:2:37)\n      at TestContext.<anonymous> (/x/tests/a.test.mjs:3:52) {\n    code: 'ENOENT'\n  }\n"],
    "a module the code under test lost": ["✖ imports (1ms)\nℹ tests 1\nℹ fail 1\n\n  Error: Cannot find module './util-renamed'\n  Require stack:\n  - /x/src/imp.js\n  - /x/tests/a.test.mjs\n    code: 'MODULE_NOT_FOUND'\n"],
    "a module an import of the test can't find": ["Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/src/nope.mjs' imported from /x/tests/a.test.mjs\n✖ tests/a.test.mjs (4ms)\nℹ tests 1\nℹ fail 1\n"],
    "a SyntaxError in src/": ["/x/src/broken.js:1\nconst x = ;\n          ^\n\nSyntaxError: Unexpected token ';'\n    at Object.<anonymous> (/x/tests/a.test.mjs:2:11)\n\nNode.js v26.13.1\n✖ tests/a.test.mjs (43ms)\nℹ tests 1\nℹ fail 1\n"],
    "a code spawn that failed": ["✖ runs the tool (2ms)\nℹ tests 1\nℹ fail 1\n  Error: spawn ENOENT\n"],
    "pytest FileNotFoundError": ["collected 1 item\n\ntests/test_cfg.py F\n\nE       FileNotFoundError: [Errno 2] No such file or directory: 'nope.json'\n=== 1 failed in 0.03s ===\n", "pytest tests/test_cfg.py"],
    "a Jest suite that failed to run on the source": ["FAIL test/foo.test.js\n  ● Test suite failed to run\n\n    /x/src/foo.js:1\n    const x = ;\n    SyntaxError: Unexpected token ';'\n\nTest Suites: 1 failed, 1 total\nTests:       0 total\n", "npx jest test/foo.test.js"],
    "a Jest suite whose source import is gone": ["FAIL tests/a.test.js\n  ● Test suite failed to run\n    Cannot find module '../src/a' from 'tests/a.test.js'\n\nTest Suites: 1 failed, 1 total\n", "npx jest tests/a.test.js"],
  };
  for (const [what, [out, cmd = f.repro_cmd]] of Object.entries(real)) {
    const r = await Rev.verifyReviewRepro("/x", { ...f, repro_cmd: cmd }, { trusted: true, exec: exits(out) });
    assert.equal(r.proven, true, what);
    assert.match(r.reason, /exits 1: the problem shows/);
  }
  // Only a failing run is looked at: a command that passes is a pass, whatever it prints.
  assert.equal((await Rev.verifyReviewRepro("/x", f, { trusted: true, exec: async () => ({ code: 0, stdout: "Could not find nothing\n", stderr: "" }) })).proven, false);
  // The words can be on either stream.
  assert.equal((await Rev.verifyReviewRepro("/x", f, { trusted: true, exec: exits("", "Could not find 'tests/a.test.mjs'\n") })).proven, null);

  // And with real commands in a real folder (trusted by the caller here, as in the tests above).
  const dir = await temp("faro-repro-broken-");
  await put(dir, "src/a.mjs", "export const f = () => 1;\n");
  await put(dir, "src/cfg.mjs", 'import { readFileSync } from "node:fs";\nexport const read = (p) => JSON.parse(readFileSync(p, "utf8"));\n');
  await put(dir, "src/broken.mjs", "export const x = ;\n");
  await put(dir, "tests/real.test.mjs", 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { f } from "../src/a.mjs";\ntest("f is 2", () => assert.equal(f(), 2));\n');
  await put(dir, "tests/syntax.test.mjs", 'import test from "node:test";\ntest("x", () => { let = ; });\n');
  await put(dir, "tests/missingmod.test.mjs", 'import test from "node:test";\nimport { g } from "../src/nope.mjs";\ntest("x", () => g());\n');
  await put(dir, "tests/enoent.test.mjs", 'import test from "node:test";\nimport { read } from "../src/cfg.mjs";\ntest("reads a missing config as defaults", () => read("nope.json"));\n');
  await put(dir, "tests/srcsyntax.test.mjs", 'import test from "node:test";\nimport "../src/broken.mjs";\ntest("x", () => {});\n');
  await put(dir, "package.json", '{ "name": "no-test-script", "version": "1.0.0" }\n');
  const real1 = (cmd) => Rev.verifyReviewRepro(dir, { ...f, repro_cmd: cmd }, { trusted: true, timeoutMs: 60_000 });
  assert.equal((await real1("node --test tests/real.test.mjs")).proven, true, "a real failing test");
  // The test file the command names isn't there, or doesn't parse: the command is what's broken.
  for (const missing of ["tests/does-not-exist.test.mjs", "tests/syntax.test.mjs"]) {
    const r = await real1(`node --test ${missing}`);
    assert.equal(r.proven, null, missing);
    assert.equal(r.reason, "the command itself failed", missing);
  }
  // The same words from the code under test (it threw ENOENT, lost a module, has a SyntaxError) are the bug the repro shows.
  for (const test of ["enoent", "missingmod", "srcsyntax"]) {
    const r = await real1(`node --test tests/${test}.test.mjs`);
    assert.equal(r.proven, true, test);
    assert.match(r.reason, /exits \d+: the problem shows/, test);
  }
  // And npm with no such script is a broken command, not a bug.
  const noScript = await real1("npm test");
  assert.equal(noScript.proven, null, noScript.proof);
  assert.equal(noScript.reason, "the command itself failed");
});

test("with verification off, a collected review is read as it was", async () => {
  const id = await reviewOf("orch-noverify", fence(findings));
  const off = await F.routingTools(async () => ({ verifyResults: false }), undefined, "orchestrator").find((t) => t.name === "faro_result").execute({ agent: id, wait_seconds: 0 }, { agent: orch("orch-noverify"), paseo });
  assert.ok(off.text.includes("Consider a smaller TTL."));
  assert.ok(!/re-ran each finding/.test(off.text));
});

// ── Caps on reviews and fixes per task ──────────────────────────────────────────────────────────

test("two reviews and two fix delegates per task, linked with retry_of; the third of each is refused", async () => {
  const me = orch("orch-caps");
  stateOf("orch-caps").status = "running";
  const settled = { status: "idle", answer: `Done.\n${claim("DONE_WITH_CONCERNS", { files: ["src/x.ts"] })}` };
  const w = await delegate("orchestrator", me, { task: "Write src/x.ts." });
  const wid = w.structuredContent.agentId;
  Object.assign(stateOf(wid), settled);

  const r1 = await delegate("orchestrator", me, { kind: "review", task: "Review x.", retry_of: wid });
  assert.ok(!r1.isError, r1.text);
  assert.match(r1.text, /review 1 of 2 for this task/);
  const r2 = await delegate("orchestrator", me, { kind: "review", task: "Review x again.", retry_of: wid });
  assert.ok(!r2.isError, r2.text);
  const before = created.length;
  const r3 = await delegate("orchestrator", me, { kind: "review", task: "And again.", retry_of: wid });
  assert.equal(r3.isError, true);
  assert.equal(r3.structuredContent.reason, "reviews");
  assert.match(r3.text, /2 reviews, the cap\. Apply the findings that reproduced/);
  assert.equal(created.length, before);

  const f1 = await delegate("orchestrator", me, { task: "Fix the reproduced finding.", retry_of: wid });
  assert.ok(!f1.isError, f1.text);
  Object.assign(stateOf(f1.structuredContent.agentId), settled);
  const f2 = await delegate("orchestrator", me, { task: "Fix the second.", retry_of: f1.structuredContent.agentId });
  assert.ok(!f2.isError, f2.text);
  Object.assign(stateOf(f2.structuredContent.agentId), settled);
  const f3 = await delegate("orchestrator", me, { task: "Fix a third.", retry_of: f2.structuredContent.agentId });
  assert.equal(f3.isError, true);
  assert.equal(f3.structuredContent.reason, "fixes");
  assert.match(f3.text, /2 fix delegates, the cap\. Stop fixing/);
  assert.equal(F.strikes.stats("orch-caps").refused, 2);
});

// ── The measured footer ─────────────────────────────────────────────────────────────────────────

test("the orchestrator's one wake-up carries the numbers the daemon measured", async () => {
  const repo = await temp("faro-footer-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "a.txt", "one\ntwo\nthree\n");
  await put(repo, "b.txt", "x\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  workdir = repo;

  const main = lead("main-foot", repo);
  stateOf("main-foot").status = "idle";
  const started = await tools("lead").faro_delegate.execute({ task: "Job with a footer.", orchestrate: true }, { agent: main, paseo });
  assert.ok(!started.isError, started.text);
  const orchId = started.structuredContent.agentId;
  const stats0 = F.strikes.stats(orchId);
  assert.equal(stats0.cwd, repo);
  assert.match(stats0.baseHead, /^[0-9a-f]{12}$/);

  // Its workers: one blocks, its retry is clean, a review reproduces one finding and drops another.
  const me = orch(orchId, repo);
  stateOf(orchId).status = "running";
  const w1 = await delegate("orchestrator", me, { task: "Write src/one.ts." });
  Object.assign(stateOf(w1.structuredContent.agentId), { status: "idle", answer: claim("BLOCKED", { blockers: ["x"] }) });
  await collectOne("orchestrator", me, w1.structuredContent.agentId);
  const w2 = await delegate("orchestrator", me, { task: "Write src/one.ts again.", retry_of: w1.structuredContent.agentId });
  Object.assign(stateOf(w2.structuredContent.agentId), { status: "idle", answer: `Done.\n${claim("DONE_WITH_CONCERNS", { files: ["a.txt"] })}` });
  await collectOne("orchestrator", me, w2.structuredContent.agentId);
  const rev = await reviewOf(orchId, fence(findings.slice(0, 2)));
  const { exec } = runner(["api.test.mjs"]);
  await F.reviewHandover(paseo, rev, undefined, undefined, { exec, trusted: trusting() });
  await delegate("orchestrator", me, { task: "Another slice." });

  // The job's changes: a commit after the base, and a new file not yet committed.
  await put(repo, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "worker commit");
  await put(repo, "c.txt", "1\n2\n3\n4\n");

  stateOf(orchId).status = "idle";
  stateOf(orchId).answer = "DONE\nAll slices merged. Checks pass (my words).";
  const woke = await F.orchestratorHandover(paseo, orchId);
  assert.equal(woke.mainId, "main-foot", "the main session that started it");
  const lines = woke.text.split("\n");
  const at0 = lines.findIndex((l) => l.startsWith("Faro measured"));
  assert.ok(at0 > 0, woke.text);
  const footer = lines.slice(at0, at0 + 4);
  assert.equal(footer.length, 4, "a heading and three lines");
  assert.match(footer[0], /the daemon's numbers, not the orchestrator's/);
  assert.match(footer[1], /Check: Faro ran none in this folder during the job\./);
  assert.match(footer[2], /Diff: 2 files, \+6 -0 in the folder\./, "the commit and the new file both count");
  assert.match(footer[3], /Workers: 4 started, 1 retried \(1 repaired\), 0 escalated, 0 refused\. Review findings: 1 reproduced, 1 dropped\. Wall time \d+s\./);
  const footerAt = woke.text.indexOf("Faro measured");
  assert.ok(woke.text.indexOf("Its final summary:") < footerAt && footerAt < woke.text.indexOf("Check the claims you need"), "after the summary, before the closing line");
  assert.ok(woke.text.includes("All slices merged. Checks pass (my words)."), "its words and the measured numbers side by side");
});

test("a failed orchestrator's wake-up carries the footer too, and a thread Faro kept nothing on has none", async () => {
  const main = lead("main-foot2");
  stateOf("main-foot2").status = "idle";
  const started = await tools("lead").faro_delegate.execute({ task: "Another job.", orchestrate: true }, { agent: main, paseo });
  const orchId = started.structuredContent.agentId;
  stateOf(orchId).status = "error";
  stateOf(orchId).answer = "Two workers done.";
  const woke = await F.orchestratorHandover(paseo, orchId, "quota limit hit.");
  assert.match(woke.text, /stopped before it finished: quota limit hit\./);
  assert.match(woke.text, /Faro measured \(the daemon's numbers/);
  assert.match(woke.text, /Workers: 0 started, 0 retried \(0 repaired\), 0 escalated, 0 refused\./);
  assert.equal(await F.measuredFooter("nobody-delegated-here"), null);
});

test("every number is a named constant", () => {
  assert.deepEqual(
    [S.MAX_STRIKES, S.ESCALATE_AT_STRIKES, S.MAX_FIXES_PER_TASK, S.MAX_REVIEWS_PER_TASK, S.MAX_TRIES_PER_TASK, S.MAX_WORKERS_PER_THREAD, S.TASK_WALL_MS, S.LEDGER_TASKS, S.LEDGER_THREADS],
    [3, 2, 2, 2, 6, 12, 30 * 60_000, 500, 200],
  );
  assert.equal(R.REVIEW_MAX_FINDINGS, 8);
  assert.ok(F.REVIEW_REPRO_TIMEOUT_MS <= 20_000 && F.REVIEW_REPRO_BUDGET_MS <= 30_000 && F.FOOTER_BUDGET_MS <= 20_000, "short, because a lead is waiting");
});
