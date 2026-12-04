import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { FASTLANE_KINDS, FASTLANE_NOTE, LITE_KINDS } = await load("/server/roles.ts");
const { RESULT_BLOCK_HELP, compactClaim, parseWorkerResult } = await load("/shared/worker.ts");
const { turnFacts } = await load("/server/guard.ts");
const { GreenState, Guards } = await load("/server/guards.ts");
const { recordRun, treeOf } = await load("/server/lab.ts");
const { SHORT_CACHE_TTL, cacheTtlFor, claudeEnv } = await load("/server/turns.ts");

// 1. Fastlane: quick and fastlane are the small-task kinds; the note is the short instruction.
{
  assert.ok(FASTLANE_KINDS.has("quick"));
  assert.ok(FASTLANE_KINDS.has("fastlane"));
  assert.equal(FASTLANE_KINDS.has("build"), false);
  assert.equal(FASTLANE_KINDS.size, 2);
  assert.ok(LITE_KINDS.has("quick"), "the short discipline still applies to quick");
  assert.equal(
    FASTLANE_NOTE,
    "## Fastlane\n- This fits one file and under 200 lines: do it yourself in one turn. Don't delegate, start a checks track or a review. Run the project check once and stop.",
  );
  console.log("ok: fastlane kinds");
}

// 2. Worker results: the compact line is what Faro asks for, and both forms still parse.
{
  const claim = { status: "DONE", files: ["src/a.ts"], check: "pnpm test", checkPassed: true, blockers: [] };
  const line = compactClaim(claim);
  assert.equal(line, 'faro-result {"status":"DONE","files":["src/a.ts"],"check":"pnpm test","checkPassed":true,"blockers":[]}');
  assert.deepEqual(parseWorkerResult(`Done.\n${line}`), claim);
  assert.deepEqual(parseWorkerResult(`\`faro-result ${JSON.stringify(claim)}\``), claim);

  const blocked = parseWorkerResult(
    'faro-result {"status":"BLOCKED","files":[],"check":null,"checkPassed":null,"blockers":["needs a key"]}\nReport follows.',
  );
  assert.deepEqual(blocked, { status: "BLOCKED", files: [], check: null, checkPassed: null, blockers: ["needs a key"] });

  // The inline claim wins over an older fenced one, and a broken inline line falls back to the fence.
  const both = `faro-result {"status":"DONE","files":["src/a.ts"],"check":null,"checkPassed":null,"blockers":[]}\n\`\`\`faro-result\n{"status":"BLOCKED","files":[]}\n\`\`\``;
  assert.equal(parseWorkerResult(both).status, "DONE");
  const fallback = 'faro-result {broken}\n```faro-result\n{"status":"DONE","files":["src/b.ts"],"check":null,"checkPassed":null,"blockers":[]}\n```';
  assert.deepEqual(parseWorkerResult(fallback).files, ["src/b.ts"]);
  assert.equal(parseWorkerResult("All good.\n**Status:** DONE WITH CONCERNS").status, "DONE_WITH_CONCERNS");

  assert.ok(RESULT_BLOCK_HELP.includes("faro-result"), "the token older tests look for is still there");
  assert.ok(RESULT_BLOCK_HELP.includes("End with one line, filled in:"));
  assert.ok(RESULT_BLOCK_HELP.includes('faro-result {"status":"DONE","files":["src/a.ts"],"check":"pnpm test","checkPassed":true,"blockers":[]}'));
  assert.ok(RESULT_BLOCK_HELP.includes("status is DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT or BLOCKED."));
  assert.ok(!RESULT_BLOCK_HELP.includes("```"), "the compact help asks for a line, not a fence");
  console.log("ok: compact worker claims");
}

// 3. Turn facts tell a pass from a failure, and either clears the other.
{
  const cwd = process.platform === "win32" ? "C:\\repo" : "/repo";
  const tool = (detail, status = "completed") => ({ item: { type: "tool_call", status, detail } });
  const green = turnFacts([tool({ type: "shell", command: "npm test 2>&1 | tail -20", exitCode: 0 })], cwd);
  assert.equal(green.passed, "npm test");
  assert.equal(green.failing, null);
  const red = turnFacts([tool({ type: "shell", command: "npm test", exitCode: 1 })], cwd);
  assert.equal(red.passed, null);
  assert.equal(red.failing, "npm test");
  const lastPass = turnFacts(
    [tool({ type: "shell", command: "pnpm lint", exitCode: 1 }), tool({ type: "shell", command: "pnpm lint", exitCode: 0 })],
    cwd,
  );
  assert.equal(lastPass.passed, "pnpm lint");
  assert.equal(lastPass.failing, null);
  const lastFail = turnFacts(
    [tool({ type: "shell", command: "pnpm lint", exitCode: 0 }), tool({ type: "shell", command: "pnpm lint", exitCode: 2 })],
    cwd,
  );
  assert.equal(lastFail.passed, null);
  assert.equal(lastFail.failing, "pnpm lint");
  const noCheck = turnFacts([tool({ type: "shell", command: "ls -la", exitCode: 0 })], cwd);
  assert.equal(noCheck.passed, null);
  assert.equal(noCheck.failing, null);
  console.log("ok: turn facts passed");
}

// 4. GreenState: green is remembered from a passing check, matched by folder + tree + command.
{
  const dir = await mkdtemp(join(tmpdir(), "faro-green-"));
  const red = await mkdtemp(join(tmpdir(), "faro-red-"));
  try {
    const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    g("init", "-q");
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    await writeFile(join(dir, "a.txt"), "one\n");
    g("add", "-A");
    g("commit", "-qm", "init");
    const tree = await treeOf(dir);
    assert.ok(tree);
    recordRun(dir, { tree, command: "npm test", ok: true, at: new Date().toISOString(), ms: 12 });

    const state = new GreenState();
    await state.note(dir, { passed: "npm test", failing: null });
    assert.equal(state.isPostGreen(dir, "npm test"), true);
    assert.equal(state.isPostGreen(dir, "npm test", "a1"), true);
    assert.equal(state.isPostGreen(dir, "npm test", "a2"), true, "each agent gets its own first denial");
    assert.equal(state.isPostGreen(dir, "ls -la"), false, "not a check");
    assert.equal(state.isPostGreen(dir, "npm run lint"), false, "a check with no passing run");
    assert.equal(state.isPostGreen(dir, null), false, "a request with no command");

    // Denials are once per agent and tree; a second call is what stops the loop.
    state.deny(dir, "a1");
    assert.equal(state.isPostGreen(dir, "npm test", "a1"), false);
    assert.equal(state.isPostGreen(dir, "npm test", "a2"), true, "another agent is unaffected");
    state.forget("a1");
    assert.equal(state.isPostGreen(dir, "npm test", "a1"), true, "forget lets a new episode be stopped");

    // A turn where no check passed (or a check failed) records no green tree.
    const fresh = new GreenState();
    await fresh.note(dir, { passed: null, failing: null });
    assert.equal(fresh.isPostGreen(dir, "npm test"), false, "no check ran");
    await fresh.note(dir, { passed: "npm test", failing: "npm test" });
    assert.equal(fresh.isPostGreen(dir, "npm test"), false, "a failing check is not green");

    // The same tree with a failing run, or a tree never seen, is not post-green either.
    const r = (...args) => execFileSync("git", args, { cwd: red, encoding: "utf8" });
    r("init", "-q");
    r("config", "user.email", "t@t");
    r("config", "user.name", "t");
    await writeFile(join(red, "b.txt"), "one\n");
    r("add", "-A");
    r("commit", "-qm", "init");
    const redTree = await treeOf(red);
    recordRun(red, { tree: redTree, command: "npm test", ok: false, at: new Date().toISOString(), ms: 9 });
    const redState = new GreenState();
    await redState.note(red, { passed: "npm test", failing: null });
    assert.equal(redState.isPostGreen(red, "npm test"), false, "the run log says it failed");
    assert.equal(new GreenState().isPostGreen(dir, "npm test"), false, "nothing noted yet");

    console.log("ok: green state");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(red, { recursive: true, force: true });
  }
}

// 5. Guards.respondToPermission denies a post-green check once per tree, and forget cleans it up.
{
  const dir = await mkdtemp(join(tmpdir(), "faro-green-guard-"));
  try {
    const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    g("init", "-q");
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    await writeFile(join(dir, "a.txt"), "one\n");
    g("add", "-A");
    g("commit", "-qm", "init");
    const tree = await treeOf(dir);
    recordRun(dir, { tree, command: "npm test", ok: true, at: new Date().toISOString(), ms: 12 });

    const guards = new Guards();
    await guards.green.note(dir, { passed: "npm test", failing: null });
    const calls = [];
    const paseo = {
      agents: {
        ref: (agentId) => ({
          respondToPermission: async (input) => {
            calls.push({ agentId, ...input });
          },
        }),
      },
    };
    const request = (id, command = "npm test") => ({ id, command, cwd: dir });

    assert.equal(await guards.respondToPermission(paseo, "a1", request("r1")), true);
    assert.deepEqual(calls, [
      {
        agentId: "a1",
        requestId: "r1",
        response: { behavior: "deny", message: "The project check already passed on this exact tree. Stop here (post-green guard)." },
      },
    ]);
    assert.equal(await guards.respondToPermission(paseo, "a1", request("r2")), false, "no loop on denials");
    assert.equal(calls.length, 1);

    assert.equal(await guards.respondToPermission(paseo, "a1", request("r3", null)), false, "a request with no command is left alone");
    assert.equal(await guards.respondToPermission(paseo, "a1", request("r4", "ls")), false, "a non-check is left alone");
    assert.equal(await guards.respondToPermission(paseo, "a1", request("r5", "npm run lint")), false, "a check without a pass is left alone");
    assert.equal(calls.length, 1);

    assert.equal(await guards.respondToPermission(paseo, "a2", request("r6")), true, "each agent is denied once on the tree");
    assert.equal(calls.length, 2);

    // A new green tree earns a new denial, even for an agent denied on the old one.
    await writeFile(join(dir, "a.txt"), "one\ntwo\n");
    const nextTree = await treeOf(dir);
    assert.notEqual(nextTree, tree);
    recordRun(dir, { tree: nextTree, command: "npm test", ok: true, at: new Date().toISOString(), ms: 10 });
    await guards.green.note(dir, { passed: "npm test", failing: null });
    assert.equal(await guards.respondToPermission(paseo, "a1", request("r7")), true);
    assert.equal(await guards.respondToPermission(paseo, "a1", request("r8")), false);
    assert.equal(calls.length, 3, "r1, r6, r7 and nothing after");

    guards.forget("a1");
    assert.equal(await guards.respondToPermission(paseo, "a1", request("r9")), true, "forget drops the denial memory");
    console.log("ok: post-green guard");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// 6. Cache TTL: unattended work goes short; a human thread earns the hour only after five idle minutes.
{
  assert.equal(cacheTtlFor(null), null);
  assert.equal(cacheTtlFor({ claudeShortCache: false }), null);
  assert.equal(cacheTtlFor({}), null);
  assert.equal(cacheTtlFor({}, { unattended: true }), "5m");
  assert.equal(cacheTtlFor({ claudeShortCache: false }, { unattended: true }), null);
  assert.equal(cacheTtlFor({}, { idleMinutes: 0 }), "5m");
  assert.equal(cacheTtlFor({}, { idleMinutes: 4.9 }), "5m");
  assert.equal(cacheTtlFor({}, { idleMinutes: 5 }), "1h");
  assert.equal(cacheTtlFor({}, { idleMinutes: 120 }), "1h");
  assert.equal(cacheTtlFor({}, { unattended: true, idleMinutes: 30 }), "5m", "unattended wins over idle");
  assert.equal(SHORT_CACHE_TTL, "5m");

  const base = { claudeCompactAt: 0, claudeReadCap: 0 };
  assert.deepEqual(claudeEnv(base, null, { inherited: {} }), { CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "5m" });
  assert.deepEqual(claudeEnv(base, null, { unattended: true, inherited: {} }), {
    CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "5m",
    CLAUDE_CODE_PROMPT_CACHE_TTL: "5m",
  });
  assert.deepEqual(claudeEnv(base, null, { idleMinutes: 2, inherited: {} }), {
    CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "5m",
    CLAUDE_CODE_PROMPT_CACHE_TTL: "5m",
  });
  assert.deepEqual(claudeEnv(base, null, { idleMinutes: 20, inherited: {} }), {
    CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "5m",
    CLAUDE_CODE_PROMPT_CACHE_TTL: "1h",
  });
  assert.deepEqual(claudeEnv({ ...base, claudeShortCache: false }, null, { idleMinutes: 20, inherited: {} }), {});
  assert.deepEqual(
    claudeEnv(base, null, { idleMinutes: 20, inherited: { CLAUDE_CODE_PROMPT_CACHE_TTL: "5m", CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: "1h" } }),
    {},
    "a TTL already in the daemon's environment wins",
  );
  assert.deepEqual(claudeEnv(null), {});
  console.log("ok: cache ttl");
}

console.log("v1.23.1 tokens & greenstate: all passed");
