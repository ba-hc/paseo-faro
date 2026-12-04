/**
 * Faro 1.24 core: the live-tree post-green verifier, the settings cache, the Single agent runtime
 * maps, state flush/dispose, the native/git fallbacks, the 5 s check trust window, the async spec
 * size, the token-pack accelerator, and the fixed shared helpers (tickTask, planPath, escalation
 * cap, lockfiles on Windows, loosened tests).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { GreenState, Guards, isPostGreenLoop, GREEN_TREES_MAX } = await load("/server/guards.ts");
const { recordRun, treeOf } = await load("/server/lab.ts");
const { createContext } = await load("/server/plugin/context.ts");
const { createRuntime } = await load("/server/plugin/runtime.ts");
const { faroState } = await load("/server/state.ts");
const Native = await load("/server/native.ts");
const Git = await load("/server/git.ts");
const Check = await load("/server/check.ts");
const Size = await load("/server/task-size.ts");
const T = await load("/shared/token-pack.ts");
const P = await load("/shared/plan.ts");
const H = await load("/shared/hive.ts");
const G = await load("/server/guard.ts");
const { Claims } = await load("/server/claims.ts");

const made = [];
after(async () => {
  Native.nativeDispose();
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});
const temp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
async function repo() {
  const dir = await temp("faro-v124-");
  const git = (...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  await writeFile(join(dir, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  return { dir, git };
}

// ── Post-green verifier ──────────────────────────────────────────────────────────────────────

test("post-green: a loop after green is recognised, an ordinary command is not", () => {
  for (const c of [
    "node /tmp/stress-parser.mjs",
    "python3 /tmp/fuzz_csv.py --n 10000",
    "bash /tmp/mutant-run.sh",
    "for i in $(seq 1 50); do npm test; done",
    "for i in 1 2 3; do node ./bench.js; done",
    "while true; do pytest -q; done",
  ])
    assert.equal(isPostGreenLoop(c), true, c);
  for (const c of [null, "", "npm test", "ls /tmp", "cat /tmp/notes.txt", "node /tmp/build.mjs", "git status", "for f in *.md; do echo $f; done"])
    assert.equal(isPostGreenLoop(c), false, String(c));
  assert.equal(GREEN_TREES_MAX, 500);
});

test("post-green: the live tree decides; an edit since green is never denied", async () => {
  const { dir } = await repo();
  const tree = await treeOf(dir);
  recordRun(dir, { tree, command: "npm test", ok: true, at: new Date().toISOString(), ms: 5 });
  const green = new GreenState();
  await green.note(dir, { passed: "npm test", failing: null });
  assert.equal(await green.isPostGreenLive(dir, "npm test", "a1"), "check", "same files: the re-run is post-green");
  assert.equal(await green.isPostGreenLive(dir, "node /tmp/stress.mjs", "a1"), "loop", "an ad-hoc loop on the same files");
  assert.equal(await green.isPostGreenLive(dir, "ls -la", "a1"), null);
  green.deny(dir, "a1", "loop");
  assert.equal(await green.isPostGreenLive(dir, "node /tmp/stress.mjs", "a1"), null, "one loop denial per tree");
  assert.equal(await green.isPostGreenLive(dir, "npm test", "a1"), "check", "the check denial is separate");

  // Injected reads: a different live tree drops the stored one.
  assert.equal(await green.isPostGreenLive(dir, "npm test", "a2", async () => "f".repeat(40)), null);
  assert.equal(green.isPostGreen(dir, "npm test"), false, "the stale green tree is gone");

  // The bug it fixes: green, then an edit, then the check again must be allowed.
  await green.note(dir, { passed: "npm test", failing: null });
  await writeFile(join(dir, "a.txt"), "two\n");
  const sent = [];
  const guards = new Guards();
  guards.green = green;
  const paseo = { agents: { ref: () => ({ respondToPermission: async (x) => void sent.push(x) }) } };
  assert.equal(await guards.respondToPermission(paseo, "a3", { id: "r1", command: "npm test", cwd: dir }), false, "an edited tree is a new attempt");
  assert.equal(sent.length, 0);
  // Back to the green content: denied once, with the loop message for a loop.
  await writeFile(join(dir, "a.txt"), "one\n");
  await green.note(dir, { passed: "npm test", failing: null });
  assert.equal(await guards.respondToPermission(paseo, "a3", { id: "r2", command: "for i in 1 2 3; do npm test; done", cwd: dir }), true);
  assert.match(sent[0].response.message, /stress, fuzz or benchmark loop/);
  assert.equal(await guards.respondToPermission(paseo, "a3", { id: "r3", command: "for i in 1 2 3; do npm test; done", cwd: dir }), false, "only once");
});

test("post-green: before() leaves no pending timer when the checkpoint is quick", async () => {
  const guards = new Guards();
  const started = Date.now();
  await guards.before({ agents: { ref: () => ({ setMetadata: async () => undefined }) } }, { id: "x", cwd: "", title: null, background: false, parentAgentId: null }, null);
  assert.ok(Date.now() - started < 1000);
});

// ── Settings cache ───────────────────────────────────────────────────────────────────────────

test("settings: one read per change, shared while in flight", async () => {
  let reads = 0;
  const listeners = [];
  const values = { routeTools: true };
  const host = {
    registerSettings: () => ({
      read: async () => {
        reads++;
        await new Promise((r) => setTimeout(r, 5));
        return { status: "ready", values: { ...values } };
      },
      subscribe: (fn) => {
        listeners.push(fn);
        return () => listeners.splice(listeners.indexOf(fn), 1);
      },
    }),
    handle: () => () => undefined,
    addHook: () => () => undefined,
  };
  const ctx = createContext(host);
  try {
    const [a, b, c] = await Promise.all([ctx.values(), ctx.valuesOrNull(), ctx.settings.read()]);
    assert.equal(reads, 1, "three callers, one read");
    assert.equal(a.routeTools, true);
    assert.equal(b.routeTools, true);
    assert.equal(c.status, "ready");
    await ctx.values();
    assert.equal(reads, 1, "cached");
    values.routeTools = false;
    for (const fn of [...listeners]) fn();
    assert.equal((await ctx.values()).routeTools, false, "a change is seen at once");
    assert.equal(reads, 2);
  } finally {
    ctx.unsubscribeSettings();
    ctx.releaseLogs();
  }
});

// ── Runtime maps ─────────────────────────────────────────────────────────────────────────────

test("runtime: idle minutes, the commit-count cache and archive pruning", async () => {
  const rt = createRuntime({ onWarm: () => undefined }, {});
  assert.equal(rt.idleMinutes("a", true), 0, "a new session is a burst");
  assert.equal(rt.idleMinutes("a", false), undefined, "never seen: the daemon's default");
  rt.turnEnded("a", 1_000_000);
  assert.equal(rt.idleMinutes("a", false, 1_000_000 + 3 * 60_000), 3);
  let spawned = 0;
  const read = async () => (spawned++, 2);
  assert.equal(await rt.commitCount("/r", read), 2);
  assert.equal(await rt.commitCount("/r", read), 2);
  assert.equal(spawned, 1, "a deep repo is never asked again");
  let young = 0;
  assert.equal(await rt.commitCount("/y", async () => (young++, 1)), 1);
  assert.equal(await rt.commitCount("/y", async () => (young++, 1)), 1);
  assert.equal(young, 1, "a young repo is cached for a minute");
  rt.titles.set("a", "T");
  rt.checksEvaluated.add("a");
  rt.closedQuestionFor.set("a", "turn");
  rt.forgetAgent("a");
  assert.equal(rt.titles.has("a") || rt.lastTurnAt.has("a") || rt.checksEvaluated.has("a") || rt.closedQuestionFor.has("a"), false);
});

// ── State ────────────────────────────────────────────────────────────────────────────────────

test("state: a write before the file is read keeps the keys on disk; flush and dispose write now", async () => {
  const dir = await temp("faro-v124-state-");
  const file = join(dir, "faro-state.json");
  await writeFile(file, JSON.stringify({ kept: 1, over: "disk" }));
  const loading = faroState.enable(file);
  faroState.set("over", "memory");
  faroState.set("fresh", true);
  await faroState.flush();
  await loading;
  const disk = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual({ kept: disk.kept, over: disk.over, fresh: disk.fresh }, { kept: 1, over: "memory", fresh: true });
  faroState.set("late", 2);
  await faroState.dispose();
  assert.equal(JSON.parse(await readFile(file, "utf8")).late, 2, "dispose flushes");
  faroState.set("after", 3);
  await faroState.flush();
  assert.equal(JSON.parse(await readFile(file, "utf8")).after, undefined, "nothing written after dispose");
});

// ── Native and git ───────────────────────────────────────────────────────────────────────────

test("git: the CLI answers ls_files, hash_files and summary when the sidecar is off", async () => {
  const saved = process.env.FARO_NATIVE;
  process.env.FARO_NATIVE = "0";
  Native.nativeReset();
  try {
    const { dir, git } = await repo();
    await writeFile(join(dir, "b.txt"), "new\n");
    assert.deepEqual(await Git.gitLsFiles(dir), ["a.txt"]);
    const hashes = await Git.fileHashes(dir, ["a.txt", "missing.txt"]);
    assert.match(hashes["a.txt"], /^[0-9a-f]{64}$/);
    assert.equal(hashes["missing.txt"], null);
    const summary = await Git.gitStatusSummary(dir);
    assert.equal(summary.branch, "main");
    assert.equal(summary.dirty, 1);
    assert.equal(summary.head, git("rev-parse", "HEAD").trim());
    assert.equal(summary.hasHead, true);
    assert.equal(await Git.gitTopOf(join(dir)) !== null, true);
    Native.nativeDispose();
    Native.nativeDispose();
    assert.equal(Native.nativeStatus().running, false, "dispose is safe twice");
  } finally {
    if (saved === undefined) delete process.env.FARO_NATIVE;
    else process.env.FARO_NATIVE = saved;
    Native.nativeReset();
  }
});

// ── Check, task size ─────────────────────────────────────────────────────────────────────────

test("check: an explicit watch=false is never a watcher; a fresh answer skips the stat storm", async () => {
  for (const s of ["tsc --watch=false", "tsc --watch false", "tsc --watchAll=false --noEmit", "jest --no-watch"]) assert.equal(Check.watches(s), false, s);
  for (const s of ["tsc --watch", "tsc -w", "vitest --watch", "nodemon x.js", "npm run watch"]) assert.equal(Check.watches(s), true, s);
  const dir = await temp("faro-v124-check-");
  await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node t.js" } }));
  const now = Date.now();
  const first = await Check.checkCommand(dir, now);
  assert.match(first?.command ?? "", /test/);
  // A file outside the hot three (a Makefile) waits out the 5 s window or an invalidateCheck.
  await writeFile(join(dir, "Makefile"), "verify:\n\ttrue\n");
  assert.deepEqual(await Check.checkCommand(dir, now + 1000), first, "inside 5 s the cached answer stands");
  // package.json is one of the hot files: an edit there is seen at once.
  await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { verify: "node v.js" } }));
  assert.match((await Check.checkCommand(dir, now + 1500))?.command ?? "", /verify/, "an edited package.json is seen at once");
  Check.invalidateCheck(dir);
  assert.match((await Check.checkCommand(dir, now + 1500))?.command ?? "", /verify/, "invalidateCheck forces a fresh read");
});

test("task size: the async answer matches the sync one", async () => {
  const dir = await temp("faro-v124-size-");
  await writeFile(join(dir, "TASK.md"), "x".repeat(2000));
  for (const req of ["Do the task in TASK.md", "Fix it.", "Read MISSING.md", "a".repeat(Size.SMALL_SPEC_BYTES + 1)]) {
    assert.equal(await Size.smallSpecAsync(req, dir), Size.smallSpec(req, dir), req.slice(0, 30));
  }
  assert.equal(await Size.smallSpecAsync("Fix it.", null), true);
});

// ── Token pack ───────────────────────────────────────────────────────────────────────────────

test("token-pack: monotone across the Spanish 200-character edge; the accelerator is used and can be removed", () => {
  let prev = 0;
  let text = "";
  for (let i = 0; i < 120; i++) {
    text += i % 3 === 0 ? "el " : i % 3 === 1 ? "la " : "casa ";
    const n = T.estimateTokens(text, "prose").tokens;
    assert.ok(n >= prev, `${prev} -> ${n} at ${text.length}`);
    prev = n;
  }
  const a = "el ".repeat(66) + "x";
  assert.ok(T.estimateTokens(a + "x", "prose").tokens >= T.estimateTokens(a, "prose").tokens);
  const js = T.estimateTokens("hello world", "prose").tokens;
  T.setTokenWasm(() => 999);
  try {
    assert.equal(T.estimateTokens("hello world", "prose").tokens, 999);
    T.setTokenWasm(() => null);
    assert.equal(T.estimateTokens("hello world", "prose").tokens, js, "null falls back to JS");
    T.setTokenWasm(() => {
      throw new Error("boom");
    });
    assert.equal(T.estimateTokens("hello world", "prose").tokens, js, "a throw falls back to JS");
  } finally {
    T.setTokenWasm(null);
  }
});

// ── Shared fixes ─────────────────────────────────────────────────────────────────────────────

test("plan, hive, guard, claims: the 1.24 fixes", () => {
  assert.equal(P.tickTask("- [ ] a\r\n- [ ] b\n", 1), "- [ ] a\r\n- [x] b\n");
  assert.equal(P.tickTask("  * [ ] keep [ ] inner\n", 0), "  * [x] keep [ ] inner\n");
  assert.equal(P.tickTask("- [x] done [ ] inner\n", 0), "- [x] done [ ] inner\n");
  assert.equal(P.tickTask("- [ ] a\n", 5), "- [ ] a\n");
  assert.equal(P.planPath("./././src//ui///a.ts/"), P.planPath("src/ui/a.ts"));
  assert.equal(P.planPath("src/./a.ts"), P.planPath("src/a.ts"));
  for (let total = 1; total <= 40; total++) assert.equal(H.escalationsAllowed(total), Math.max(1, Math.ceil(total * 0.3)));
  assert.deepEqual([0, 3, 4, 10, 16].map(H.escalationsAllowed), [0, 1, 2, 3, 5]);
  assert.deepEqual(H.outOfScope(["Cargo.lock", "Gemfile.lock", "src/x.ts"], ["Cargo.toml", "Gemfile"]), ["src/x.ts"]);
  const loose = { skipped: [], tests: { deletedFiles: [], removedTests: 0, removedAssertions: 0, loosened: [{ path: "a.test.ts", line: 1, text: "x" }] } };
  assert.equal(H.stepHolds(loose, "fix the parser").length, 1, "not asked: loosening holds");
  assert.equal(H.stepHolds(loose, "rewrite the tests").length, 1, "asked: loosening still holds");
  assert.equal(G.escalationReason("DONE", 5), null);
  assert.equal(G.overlaps({ agentId: "a", title: "A", cwd: "/r", files: ["x"], at: 0 }, [{ agentId: "b", title: "B", cwd: "/r", files: ["x"], at: 10 * 60 * 60_000 }]).length, 0, "a future touch outside the window");
  const claims = new Claims(() => 1);
  claims.claim("/r", "a", "A", ["x", "y"]);
  assert.equal(claims.release("a", "/r", []), 0, "an empty list releases nothing");
  assert.equal(claims.release("a", "/r", ["x"]), 1);
  assert.equal(claims.release("a", "/r"), 1, "no list releases the rest");
});
