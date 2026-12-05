// 2.0.1: the daily-driver fixes on the daemon's side (the Rule of Two card is in cards.test.mjs, the
// swarm on Home in v2-0-1-client.test.mjs).
// 1. A thread or swarm step on OpenCode Go that runs out of quota moves to the same model's free twin.
// 3. A swarm's planner carries its swarm's state, and a worker's mark finds its swarm by id.
// 4. Custom providers ("claude-orq", "codex-lean") take the modes of the provider they extend.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Limits } = await load("/server/limits.ts");
const Fleet = await load("/server/fleet.ts");
const Contracts = await load("/shared/contracts.ts");
const { isFreeTwin } = await load("/shared/prices.ts");
const { Hives } = await load("/server/hive.ts");
const { HIVE_META } = await load("/shared/hive.ts");
const { faroState } = await load("/server/state.ts");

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
const quiet = async (fn) => {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await fn();
  } finally {
    console.error = was;
  }
};

const GO = "opencode-go/deepseek-v4.1-flash";
const TWIN = "opencode/deepseek-v4.1-flash-free";
const ocModel = (id) => ({ id, label: id, thinkingOptions: [{ id: "max" }] });

test("isFreeTwin: the same model on a free gateway, nothing else", () => {
  assert.equal(isFreeTwin(GO, TWIN), true);
  assert.equal(isFreeTwin(GO, "opencode-go/deepseek-v4.1-flash-free"), true);
  assert.equal(isFreeTwin(GO, "OPENCODE/DEEPSEEK-V4.1-FLASH-FREE"), true, "case does not matter");
  assert.equal(isFreeTwin(GO, "opencode/mimo-v3-flash-free"), false, "another model is not a twin");
  assert.equal(isFreeTwin(TWIN, TWIN), false, "a free model has no twin");
  assert.equal(isFreeTwin(undefined, TWIN), false);
  assert.equal(isFreeTwin(GO, null), false);
});

test("a subagent on OpenCode Go out of quota continues on its free twin on its own", async () => {
  const entries = [{ provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: [ocModel(GO), ocModel(TWIN)] }];
  const log = { created: [], appended: [] };
  const agent = {
    id: "a1",
    workspaceId: "w1",
    cwd: "/nonexistent-faro-test",
    provider: "opencode",
    title: "Port the parser",
    metadata: { "faro.route.kind": "build" },
    model: GO,
    parentAgentId: "lead",
    labels: null,
    modeId: null,
    status: "idle",
  };
  const paseo = {
    providers: { snapshot: async () => ({ entries }), waitForReady: async () => ({ entries }), listUsage: async () => ({ providers: [] }) },
    config: { get: async () => ({ config: { pluginsEnabled: true, plugins: {} } }) },
    agents: {
      list: async () => ({ entries: [{ agent: { id: "a1", provider: "opencode", status: "idle" } }], pageInfo: { hasMore: false } }),
      create: async (options) => {
        log.created.push(options);
        return { id: "child-1" };
      },
      ref: (id) => ({
        refresh: async () => null,
        current: () => (id === "a1" ? agent : null),
        setMetadata: async () => undefined,
        send: async () => undefined,
        timeline: {
          append: async (item) => void log.appended.push({ id, item }),
          refetch: async () => ({ entries: [{ item: { type: "user_message", text: "Port the parser" } }], hasOlder: false }),
        },
      }),
    },
    workspaces: {
      ref: (workspaceId) => ({
        agents: {
          create: async (options) => {
            log.created.push({ ...options, workspaceId });
            return { id: "child-1" };
          },
        },
      }),
    },
  };
  Fleet.invalidateFleet();
  await Fleet.readFleet(paseo, true);
  const notes = [];
  const limits = new Limits(async (n) => void notes.push(n));
  const values = Contracts.faroSettings.schema.parse({ autoHandoff: "subagents", routeSpend: "cheap" });
  await quiet(() => limits.onLimit(paseo, agent, "You've hit your usage limit for OpenCode Go. Try again next week.", values));
  assert.equal(log.created.length, 1, `one hand-off child: ${JSON.stringify(notes)}`);
  assert.equal(log.created[0].config.provider, `opencode/${TWIN}`, "the same model, on the free gateway");
  assert.match(notes.at(-1)?.body ?? "", /Continued on .* on its own/);
});

test("a swarm step on OpenCode Go out of quota hops to the free twin, not to another vendor", async () => {
  const repo = await tmp("faro-201-repo-");
  git(repo, "init", "-q", "-b", "main");
  // The swarm commits in this repo with plain git: a runner with no global identity needs one here.
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  await writeFile(join(repo, "README.md"), "# t\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  // The free twin and another vendor's cheap model show up after the first worker started: the
  // plan's lane is the paid Go one, and the hop then has both to choose from.
  const opencode = { provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: [ocModel(GO)] };
  const sonnet = { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: [{ id: "low" }] };
  const claude = { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [sonnet] };
  const entries = [claude, opencode];
  const log = { created: [], archived: [], meta: [] };
  const agents = new Map();
  const hiveRoot = await tmp("faro-201-hive-");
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
    async setMetadata(patch) {
      log.meta.push({ id, patch });
    },
  });
  const paseo = {
    providers: { snapshot: async () => ({ entries }), waitForReady: async () => ({ entries }), listUsage: async () => ({ providers: [] }) },
    agents: { ref: (id) => handle(id), list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
    config: { get: async () => ({ config: {} }) },
    workspaces: {
      async create() {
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
              if (meta.role === "worker" && opencode.models.length === 1) {
                opencode.models = [ocModel(GO), ocModel(TWIN)];
                claude.models = [sonnet, { id: "claude-haiku-5-5", label: "Haiku 5.5", thinkingOptions: [] }];
              }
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
  // The thread test above marked the Go gateway spent: this swarm starts with its quota back.
  Fleet.clearExhaustedFor("opencode", GO);
  Fleet.invalidateFleet();
  const values = Contracts.faroSettings.schema.parse({ routeSpend: "cheap" });
  const hives = new Hives(async () => undefined, { limitMs: 1, limitTries: 0, pollMs: 20, crossVendorFallback: true });
  const { workspaceId } = await hives.start(paseo, values, { cwd: repo, projectId: "p", task: "Hop once", size: 2 });
  const end = await (async () => {
    const until = Date.now() + 25_000;
    for (;;) {
      const view = hives.byWorkspace(workspaceId);
      if (view && ["done", "partial", "failed", "stopped"].includes(view.state)) return view;
      if (Date.now() > until) throw new Error(`timed out: ${JSON.stringify(view?.steps)}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  })();
  const workers = log.created.filter((c) => c.role === "worker");
  assert.equal(end.state, "done", JSON.stringify({ steps: end.steps, workers }));
  assert.equal(workers.length, 2, JSON.stringify(workers));
  assert.equal(workers[0].provider, `opencode/${GO}`, `the plan's lane is the paid Go one: ${JSON.stringify(log.created)}`);
  assert.equal(workers[1].provider, `opencode/${TWIN}`, "the hop takes the same model's free twin");

  // 3. The planner's mark follows the swarm's state, so Home lists it under Working while it builds.
  await new Promise((r) => setTimeout(r, 20));
  const planner = log.created.find((c) => c.role === "planner").id;
  const states = log.meta.filter((m) => m.id === planner && m.patch[HIVE_META]).map((m) => m.patch[HIVE_META].state);
  assert.ok(states.includes("building"), `the planner reads building while the steps run: ${states.join(", ")}`);
  assert.equal(states.at(-1), "done", "and done once the swarm is");
  assert.ok(log.meta.every((m) => !m.patch[HIVE_META] || (m.patch[HIVE_META].id && m.patch[HIVE_META].role === "planner")), "the mark keeps its id and role");
  // A worker's mark names the swarm: the id finds it, though the worker's own workspace is another.
  const id = log.meta.find((m) => m.patch[HIVE_META])?.patch[HIVE_META].id;
  assert.equal(hives.byId(id)?.workspaceId, workspaceId);
  assert.equal(hives.byId("no-such-swarm"), null);
});

test("a swarm a restart ended brings its planner's mark up to date at the next read", async () => {
  const all = faroState.get("hive") ?? {};
  const at = new Date().toISOString();
  faroState.set("hive", { ...all, stale1: { id: "stale1", task: "t", state: "building", message: "", size: 2, workspaceId: "ws-stale", cwd: "/x", branch: null, planner: { agentId: "plan-stale", model: null, vendor: null, state: "ok", secs: 1 }, steps: [], check: null, final: null, startedAt: at, endedAt: null, gates: [], spend: null } });
  const hives = new Hives(async () => undefined);
  hives.recover();
  assert.equal(hives.byId("stale1").state, "stopped");
  const marks = [];
  const paseo = { agents: { ref: (id) => ({ setMetadata: async (patch) => void marks.push({ id, patch }) }) } };
  hives.remember(paseo);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(marks, [{ id: "plan-stale", patch: { [HIVE_META]: { id: "stale1", role: "planner", state: "stopped" } } }]);
  hives.remember(paseo);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(marks.length, 1, "once caught up, a read writes nothing");
});

// 4. Custom providers take the modes of the one they extend: "claude-orq" and "codex-lean" on the VPS.
test("startMode: a custom provider starts in its base's full access, and a reader in its base's ask mode", () => {
  const { startMode, modeBase } = Contracts;
  assert.equal(modeBase("claude-orq/claude-sonnet-5-5", "claude"), "claude");
  assert.equal(modeBase("claude/claude-sonnet-5-5", "codex"), "claude", "a built-in is its own base");
  assert.equal(modeBase("claude-orq", null), "claude-orq", "unknown base: left as it is");
  assert.equal(startMode("claude-orq", null, undefined, true, "claude"), "bypassPermissions");
  assert.equal(startMode("claude-orq", "default", undefined, true, "claude"), "bypassPermissions", "Claude's 'nothing picked' counts as none for its children too");
  assert.equal(startMode("codex-lean", null, undefined, true, "codex"), "full-access");
  assert.equal(startMode("codex-lean", null, undefined, false, "codex"), undefined, "only with Full access by default on");
  assert.equal(startMode("claude-orq", null, Contracts.ROLE_JUDGE, true, "claude"), "default", "a judge on a custom Claude still asks");
  assert.equal(startMode("claude-orq", null, undefined, true), undefined, "a provider Faro can't place is left alone");
});

test("the create hook and the hand-offs resolve a custom provider from the daemon config", async () => {
  const { registerLifecycleHooks } = await load("/server/hooks/lifecycle.ts");
  const hooks = new Map();
  const ctx = { server: { addHook: (name, fn) => (hooks.set(name, fn), () => undefined) }, valuesOrNull: async () => ({ bypassByDefault: true }) };
  registerLifecycleHooks(ctx, { bootstrap: { created: async () => undefined, archived: async () => undefined } });
  const providers = { "claude-orq": { extends: "claude" }, "codex-lean": { extends: "codex" }, "orq-deep": { extends: "claude-orq" } };
  const paseo = {
    config: { get: async () => ({ config: { agents: { providers } } }) },
    providers: { snapshot: async () => ({ entries: [] }), waitForReady: async () => ({ entries: [] }), listUsage: async () => ({ providers: [] }) },
    agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
  };
  Fleet.invalidateFleet();
  const create = hooks.get("agent.create.before");
  const modeFor = async (provider, extra = {}) => (await create({ request: { config: { provider, cwd: "", ...extra }, metadata: {} } }, { paseo })).config.modeId;
  assert.equal(await modeFor("claude-orq/claude-sonnet-5-5"), "bypassPermissions", "read on the first create after a start");
  assert.equal(await modeFor("codex-lean"), "full-access");
  assert.equal(await modeFor("orq-deep"), "bypassPermissions", "a custom provider of a custom provider reaches the built-in");
  assert.equal(await modeFor("claude"), "bypassPermissions");
  assert.equal(await modeFor("claude-orq", { modeId: "plan" }), "plan", "a mode you picked stays");
  // The hand-offs read the same bases (limits.ts and handoff.ts): bypass on claude-orq carries over to codex-lean.
  assert.equal(Fleet.modeBaseOf("claude-orq/claude-sonnet-5-5"), "claude");
  assert.equal(Fleet.modeBaseOf("codex-lean/gpt-6.2-sol"), "codex");
  assert.equal(Fleet.modeBaseOf("opencode/opencode-go/deepseek-v4.1-flash"), "opencode");
  assert.equal(Fleet.modeBaseOf("unknown-wrapper/x"), "unknown-wrapper");
});
