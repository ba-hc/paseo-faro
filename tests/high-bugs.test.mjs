import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { dirtyPathsOrNull, dirtyPaths } = await load("/server/git.ts");
const { Schedules, SCHEDULE_META, SCHEDULE_RESULT_META } = await load("/server/schedules.ts");
const { readFleet, invalidateFleet, routeNow } = await load("/server/fleet.ts");
const { hashCommandFiles } = await load("/server/trust.ts");
const { planPath, overlapPaths } = await load("/shared/plan.ts");
const { readHardChecks } = await load("/server/hardchecks.ts");
const { ApproveForMe } = await load("/server/approve.ts");
const { ACCESS_META, ACCESS_APPROVE } = await load("/shared/approve.ts");
const { fileDiff } = await load("/server/actions.ts");
const { gitSummary } = await load("/server/git.ts");
const Lab = await load("/server/lab.ts");
const LabRun = await load("/server/lab-run.ts");
const { Hives } = await load("/server/hive.ts");

const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
async function makeRepo() {
  const dir = await tmp("faro-high-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  await writeFile(join(dir, "README.md"), "# repo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}
const canLink = async (target, path, type) => {
  try {
    await symlink(target, path, type);
    return true;
  } catch {
    return false;
  }
};

// ── dirtyPathsOrNull: an unreadable tree is null, a clean one is [] ─────────────────────────────

test("dirtyPathsOrNull tells a failed git read from a clean tree", async () => {
  const repo = await makeRepo();
  assert.deepEqual(await dirtyPathsOrNull(repo), []);
  assert.deepEqual(await dirtyPaths(repo), []);
  await writeFile(join(repo, "dirty.txt"), "work\n");
  assert.deepEqual(await dirtyPathsOrNull(repo), ["dirty.txt"]);

  const plain = await tmp("faro-high-plain-");
  assert.equal(await dirtyPathsOrNull(plain), null, "not a repository is unknown, not clean");
  assert.equal(await dirtyPathsOrNull("relative/folder"), null);
  assert.deepEqual(await dirtyPaths(plain), [], "the old entry point still tolerates a failed read");
});

test("a schedule never archives a run whose tree git could not read", async () => {
  const plain = await tmp("faro-high-schedule-");
  const archived = [];
  const patches = [];
  const paseo = {
    workspaces: { archive: async (id) => void archived.push(id) },
    agents: {
      ref: () => ({
        archive: async () => void archived.push("agent"),
        setMetadata: async (patch) => void patches.push(patch),
      }),
    },
  };
  const schedule = new Schedules();
  await schedule.settle(paseo, {
    id: "a",
    cwd: plain,
    metadata: { [SCHEDULE_META]: { id: "s", base: "a".repeat(40), workspaceId: "ws" } },
  });
  assert.deepEqual(archived, [], "an unreadable dirty check must not archive");
  assert.equal(patches.length, 1, "the result is still recorded");
  assert.ok(!("dirty" in patches[0][SCHEDULE_RESULT_META]), "an unknown dirty count is not reported as zero");

  const repo = await makeRepo();
  const base = git(repo, "rev-parse", "HEAD");
  archived.length = 0;
  await schedule.settle(paseo, {
    id: "b",
    cwd: repo,
    metadata: { [SCHEDULE_META]: { id: "s2", base, workspaceId: "ws2" } },
  });
  assert.deepEqual(archived, ["ws2"], "a truly clean run is still archived as a no-op");
});

// ── Fleet cache freshness ──────────────────────────────────────────────────────────────────────

test("invalidateFleet drops the kept fleet and routeNow can ask fresh", async () => {
  const calls = { usage: 0, load: 0 };
  const entries = [{ provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }] }];
  const paseo = {
    providers: {
      snapshot: async () => ({ entries }),
      waitForReady: async () => ({ entries }),
      listUsage: async () => {
        calls.usage++;
        return { providers: [{ providerId: "claude", displayName: "Claude", status: "available", windows: [] }] };
      },
    },
    agents: {
      list: async () => {
        calls.load++;
        return { entries: [], pageInfo: { hasMore: false } };
      },
    },
  };
  invalidateFleet();
  const first = await readFleet(paseo);
  assert.equal(first.providers.length, 1);
  const used = calls.usage;
  await readFleet(paseo);
  assert.equal(calls.usage, used, "inside a minute the kept fleet answers");

  invalidateFleet();
  await readFleet(paseo);
  assert.equal(calls.usage, used + 1, "invalidateFleet makes the next read ask the daemon");

  const forced = await routeNow(paseo, null, { kind: "build" }, null, { fresh: true });
  assert.ok(forced.picks.length > 0);
  assert.equal(calls.usage, used + 2, "routeNow passes fresh through to readFleet");
  await routeNow(paseo, null, { kind: "build" }, null, true);
  assert.equal(calls.usage, used + 3, "plain `true` is accepted too");
});

// ── Trust hashes ignore CRLF ───────────────────────────────────────────────────────────────────

test("trust hashes are the same for LF and CRLF checkouts", () => {
  const lf = hashCommandFiles([{ name: ".faro/check", body: Buffer.from("node check.js\n") }]);
  const crlf = hashCommandFiles([{ name: ".faro/check", body: Buffer.from("node check.js\r\n") }]);
  assert.equal(lf, crlf);
  const a = hashCommandFiles([
    { name: ".faro/check", body: Buffer.from("node check.js\n") },
    { name: ".faro/config.json", body: Buffer.from('{"route":{}}\n') },
  ]);
  const b = hashCommandFiles([
    { name: ".faro/check", body: Buffer.from("node check.js\r\n") },
    { name: ".faro/config.json", body: Buffer.from('{"route":{}}\r\n') },
  ]);
  assert.equal(a, b);
  assert.notEqual(lf, hashCommandFiles([{ name: ".faro/check", body: Buffer.from("node other.js\n") }]));
});

// ── Plan paths fold case on Windows ───────────────────────────────────────────────────────────

test("planPath folds Windows case so two spellings of one file overlap", () => {
  assert.equal(planPath("./src\\Feature.ts/"), planPath("src/Feature.ts"));
  if (process.platform === "win32") {
    assert.equal(planPath("src/Foo.ts"), planPath("src/foo.ts"));
    assert.equal(overlapPaths(["src/Foo.ts"], ["src/foo.ts"]), true);
  } else {
    assert.notEqual(planPath("src/Foo.ts"), planPath("src/foo.ts"));
    assert.equal(overlapPaths(["src/Foo.ts"], ["src/foo.ts"]), false);
  }
});

// ── Hard checks keep repo-relative paths in a subfolder ───────────────────────────────────────

test("hard checks read untracked files from the repo top, not from the cwd spelling", async () => {
  const repo = await makeRepo();
  const sub = join(repo, "sub");
  await writeFile(join(repo, "sub-file.txt"), "x\n");
  await rm(join(repo, "README.md"));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "subdir");
  await mkdir(sub, { recursive: true });
  await writeFile(join(sub, "secret.ts"), 'export const key = "AKIA1234567890ABCDEF";\n');

  const h = await readHardChecks(sub, { fresh: true });
  const paths = h.secrets.map((s) => s.path);
  assert.deepEqual(paths, ["sub/secret.ts"], "the path is the repo-relative one git diff uses");
  assert.equal(h.files, 1);
});

// ── Approve: an inside symlink that points out is not an inside edit ─────────────────────────

function approveWorld() {
  const responses = [];
  const deps = {
    judge: async () => null,
    respond: async (agentId, requestId, response) => void responses.push({ agentId, requestId, response }),
    setMeta: async () => undefined,
    append: async () => undefined,
    push: async () => undefined,
    now: () => Date.now(),
  };
  return { responses, approve: new ApproveForMe(deps) };
}
const approveAgent = (cwd) => ({ id: "agent-1234567", background: false, cwd, metadata: { [ACCESS_META]: ACCESS_APPROVE } });
const editRequest = (id, filePath) => ({
  id,
  kind: "tool",
  name: "Write",
  detail: { type: "write", filePath },
  actions: [
    { id: "allow-once", behavior: "allow", label: "Allow once" },
    { id: "deny", behavior: "deny", label: "Deny" },
  ],
});

test("approve asks when a repo symlink leads outside the project", async (t) => {
  const repo = await makeRepo();
  const outside = await tmp("faro-high-outside-");
  await writeFile(join(outside, "secret.txt"), "TOKEN=secret\n");
  if (!(await canLink(outside, join(repo, "link"), process.platform === "win32" ? "junction" : "dir"))) {
    t.skip("symlinks are not available here");
    return;
  }
  await writeFile(join(repo, "inside.txt"), "hello\n");

  const { responses, approve } = approveWorld();
  const agent = approveAgent(repo);
  assert.equal(await approve.handle(agent, editRequest("r1", join(repo, "link", "secret.txt")), true), false, "an escaping symlink is left to you");
  assert.equal(responses.length, 0);

  assert.equal(await approve.handle(agent, editRequest("r2", join(repo, "inside.txt")), true), true, "a real file inside is still routine");
  assert.equal(responses.length, 1);
  assert.equal(responses[0].response.behavior, "allow");
});

// ── Actions: an untracked symlink is masked, not followed ─────────────────────────────────────

test("fileDiff masks an untracked symlink instead of reading its target", async (t) => {
  const repo = await makeRepo();
  const outside = await tmp("faro-high-diff-outside-");
  await writeFile(join(outside, "secret.txt"), "TOKEN=super-secret-value\n");
  if (!(await canLink(outside, join(repo, "leak"), process.platform === "win32" ? "junction" : "dir"))) {
    t.skip("symlinks are not available here");
    return;
  }
  await writeFile(join(repo, "plain.txt"), "hello\n");

  const summary = await gitSummary(repo);
  const leaked = summary.files.find((f) => f.path.startsWith("leak"));
  assert.ok(leaked, "the linked folder is listed as an untracked change");
  const masked = await fileDiff(repo, leaked.path);
  assert.match(masked.diff, /symlink/i);
  assert.doesNotMatch(masked.diff, /super-secret-value/);
  const plain = await fileDiff(repo, "plain.txt");
  assert.match(plain.diff, /\+hello/);
});

// ── Lab: SHA-256 commits, abort, and stale temp files ─────────────────────────────────────────

test("the lab accepts 40..64 hex commits and rejects a non-commit the same way", async () => {
  const repo = await makeRepo();
  await assert.rejects(() => Lab.createSandbox(repo, "--detach"), /isn't a commit/);
  await assert.rejects(() => Lab.createSandbox(repo, "a".repeat(64)), (error) => !/isn't a commit/.test(String(error?.message)));
  await assert.rejects(() => LabRun.changesSince(repo, "a".repeat(64)), (error) => !/isn't a commit/.test(String(error?.message)));
});

test("the lab works on a SHA-256 repository", async (t) => {
  const repo = await tmp("faro-high-sha256-");
  try {
    git(repo, "init", "-q", "-b", "main", "--object-format=sha256");
  } catch {
    t.skip("this git cannot make SHA-256 repositories");
    return;
  }
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  await writeFile(join(repo, "README.md"), "# sha256\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  const head = git(repo, "rev-parse", "HEAD");
  assert.equal(head.length, 64);
  const sb = await Lab.createSandbox(repo, head);
  try {
    assert.ok(existsSync(join(sb.dir, "README.md")));
    await sb.overlay({ write: ["README.md"], remove: [] });
    assert.equal(await sb.tree(), await Lab.treeOf(repo));
  } finally {
    await sb.dispose();
  }
});

test("createSandbox stops at an aborted signal and leaves no worktree behind", async () => {
  const repo = await makeRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(() => Lab.createSandbox(repo, head, ctl.signal));
  assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
});

test("the lab overlay refuses a symlink that points out of the repository", async (t) => {
  const repo = await makeRepo();
  const outside = await tmp("faro-high-overlay-outside-");
  await writeFile(join(outside, "secret.txt"), "TOKEN=overlay-secret\n");
  if (!(await canLink(outside, join(repo, "link"), process.platform === "win32" ? "junction" : "dir"))) {
    t.skip("symlinks are not available here");
    return;
  }
  const head = git(repo, "rev-parse", "HEAD");
  const sb = await Lab.createSandbox(repo, head);
  try {
    const result = await sb.overlay({ write: ["link/secret.txt"], remove: [] });
    assert.deepEqual(result.skipped, ["link/secret.txt"]);
    assert.equal(existsSync(join(sb.dir, "link", "secret.txt")), false, "nothing was copied through the link");
  } finally {
    await sb.dispose();
  }
});

test("cleanStale reaps old faro-idx and faro-stack temp files too", async () => {
  const dir = await tmp("faro-high-tmp-");
  const old = new Date(Date.now() - 2 * 3600_000);
  const names = [`faro-idx-${"a".repeat(12)}`, `faro-idx-${"b".repeat(12)}.lock`, `faro-stack-${"c".repeat(12)}`];
  for (const name of names) {
    await writeFile(join(dir, name), "left behind\n");
    await utimes(join(dir, name), old, old);
  }
  const young = join(dir, `faro-idx-${"d".repeat(12)}`);
  await writeFile(young, "young\n");
  const untouched = join(dir, `faro-idx-${"e".repeat(12)}`);
  await mkdir(untouched);
  await utimes(untouched, old, old);

  await Lab.cleanStale({ tmp: dir, now: Date.now() });
  for (const name of names) assert.equal(existsSync(join(dir, name)), false, name);
  assert.equal(existsSync(young), true, "a young index is still in use");
  assert.equal(existsSync(untouched), true, "only files are reaped");
  assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith("faro-idx-")).length, 2);
});

// ── Hive: a long quota window hops to another same-tier vendor ───────────────────────────────

test("a rate-limited hive step hops to another vendor at the same tier", async () => {
  const repo = await makeRepo();
  const entries = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }] },
    { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", thinkingOptions: [] }] },
  ];
  const log = { created: [], archived: [] };
  const agents = new Map();
  const hiveRoot = await tmp("faro-high-hive-");
  let workspaces = 0;
  let agentSeq = 0;
  let workerTurns = 0;
  const behave = async ({ role, dir }) => {
    if (role === "planner") {
      await mkdir(join(dir, ".faro"), { recursive: true });
      await writeFile(join(dir, ".faro", "swarm.md"), "- [ ] Hop (files: src/hop.ts)\n");
      return { status: "idle" };
    }
    workerTurns++;
    if (workerTurns === 1) return { status: "error", error: "429 Too Many Requests: rate limit exceeded" };
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "hop.ts"), "export const hop = 1;\n");
    return { status: "idle" };
  };
  const handle = (id) => ({
    id,
    async waitForFinish() {
      return agents.get(id).first;
    },
    async run(text) {
      const a = agents.get(id);
      a.turn++;
      return behave({ ...a.info, prompt: text, turn: a.turn });
    },
    async reload() {
      return null;
    },
    async archive() {
      log.archived.push(id);
      return { archivedAt: "now" };
    },
    async refresh() {
      return { agent: { id, metadata: { "faro.usage": { tokens: 1000, usd: 0.01 } } } };
    },
  });
  const paseo = {
    providers: { snapshot: async () => ({ entries }), waitForReady: async () => ({ entries }), listUsage: async () => ({ providers: [] }) },
    agents: { ref: (id) => handle(id), list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
    config: { get: async () => ({ config: {} }) },
    workspaces: {
      async create(o) {
        const id = `ws${++workspaces}`;
        const dir = join(hiveRoot, id);
        git(repo, "worktree", "add", "-q", "-b", `b-${id}`, dir, "HEAD");
        return {
          id,
          directory: dir,
          agents: {
            async create(opts) {
              const meta = opts.metadata?.["faro.hive"] ?? {};
              const agentId = `ag${++agentSeq}`;
              const info = { id: agentId, role: meta.role, step: meta.step, rung: meta.rung, dir };
              log.created.push({ ...info, provider: opts.config.provider });
              const entry = { info, turn: 1, first: null };
              agents.set(agentId, entry);
              entry.first = Promise.resolve().then(() => behave({ ...info, prompt: opts.prompt, turn: 1 }));
              return { id: agentId };
            },
          },
        };
      },
      async archive() {
        return { archivedAt: "now" };
      },
    },
  };

  const hives = new Hives(async () => undefined, { limitMs: 1, limitTries: 0, pollMs: 20, crossVendorFallback: true });
  const { workspaceId } = await hives.start(paseo, null, { cwd: repo, projectId: "p", task: "Hop once", size: 2 });
  const end = await (async () => {
    const until = Date.now() + 25_000;
    for (;;) {
      const view = hives.byWorkspace(workspaceId);
      if (view && ["done", "partial", "failed", "stopped"].includes(view.state)) return view;
      if (Date.now() > until) throw new Error(`timed out: ${JSON.stringify(view?.steps)}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  })();
  assert.equal(end.state, "done", JSON.stringify(end.steps));
  const workers = log.created.filter((c) => c.role === "worker");
  assert.equal(workers.length, 2, "the first vendor was replaced, not retried forever");
  assert.notEqual(workers[0].provider.split("/")[0], workers[1].provider.split("/")[0], "the hop changes vendor");
  assert.equal(log.archived.length, 1, "the rate-limited agent was archived");
});

console.log("high bugs: ok");
