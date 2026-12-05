// 2.0.2: OpenCode Go's own words for a spent quota ("Your OpenCode Go limit is used up") are a
// quota limit, so a thread hands off to the free twin and the gateway is marked spent; and a swarm
// whose planner runs out of quota plans on another lane instead of failing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const Limits = await load("/server/limits.ts");
const Fleet = await load("/server/fleet.ts");
const Contracts = await load("/shared/contracts.ts");
const { Hives } = await load("/server/hive.ts");
const { LIMIT_CONTINUE_TEXT } = await load("/shared/hive.ts");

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
/** What OpenCode Go answered on 2026-12-05 once its weekly limit was spent, word for word but the workspace id. */
const GO_SPENT =
  "[System Error] Your OpenCode Go limit is used up. Extra usage is on, but your balance is empty. Add balance at https://opencode.ai/console/wrk_TEST/billing?credits=1 to keep going, or wait until the limit resets.";

test("OpenCode Go's 'limit is used up' is a spent quota; a passing rate limit and a project's error are not", () => {
  assert.equal(Limits.isLimitError(GO_SPENT), true, "before 2.0.2 this read as no limit at all");
  assert.equal(Limits.quotaGone(GO_SPENT), true);
  assert.equal(Limits.isLimitError("Your monthly quota has been used up."), true);
  assert.equal(Limits.quotaGone("You've hit your usage limit. Try again at 3pm."), true);
  // A rate limit passes: it is a limit, but not a spent quota.
  assert.equal(Limits.isLimitError("429 Too Many Requests: rate limit exceeded"), true);
  assert.equal(Limits.quotaGone("429 Too Many Requests: rate limit exceeded"), false);
  // Code under test that says "used up" is not the provider.
  assert.equal(Limits.isLimitError("AssertionError: expected the pool limit is used up to be false"), false);
  assert.equal(Limits.isLimitError("the tank is used up"), false, "'used up' alone is nothing");
  assert.equal(Limits.quotaGone(null), false);
});

test("a subagent cut by OpenCode Go's real message continues on the free twin on its own", async () => {
  const entries = [{ provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: [ocModel(GO), ocModel(TWIN)] }];
  const log = { created: [] };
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
          append: async () => undefined,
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
  const limits = new Limits.Limits(async (n) => void notes.push(n));
  const values = Contracts.faroSettings.schema.parse({ autoHandoff: "subagents", routeSpend: "cheap" });
  await quiet(() => limits.onLimit(paseo, agent, GO_SPENT, values));
  assert.equal(log.created.length, 1, `one hand-off child: ${JSON.stringify(notes)}`);
  assert.equal(log.created[0].config.provider, `opencode/${TWIN}`, "the same model, on the free gateway");
  assert.match(notes.at(-1)?.body ?? "", /Continued on .* on its own/);
  // The gateway itself is marked spent: the next route ranks the paid Go lane under the line.
  const next = await Fleet.routeNow(paseo, values, { kind: "build", cheap: true, count: 4 }, "/nonexistent-faro-test", { fresh: true });
  const goLane = next.ranked.find((p) => p.lane.model === GO);
  assert.ok(!goLane || goLane.score <= -5, `the spent Go lane is not picked again: ${JSON.stringify(next.ranked.map((p) => [p.lane.model, p.score]))}`);
});

/**
 * A swarm whose first planner is on the paid Go lane. `firstPlanner` is how that planner's turn
 * ends; Sonnet shows up once it started, so a hop has somewhere to go.
 */
async function plannerRig(firstPlanner, clock) {
  const repo = await tmp("faro-202-repo-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  await writeFile(join(repo, "README.md"), "# t\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const opencode = { provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: [ocModel(GO)] };
  const sonnet = { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: [{ id: "low" }] };
  const claude = { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [] };
  const entries = [claude, opencode];
  const log = { created: [], archived: [], runs: [] };
  const agents = new Map();
  const hiveRoot = await tmp("faro-202-hive-");
  let workspaces = 0;
  const rig = Math.random().toString(36).slice(2, 8);
  let agentSeq = 0;
  let planners = 0;
  const writePlan = async (dir) => {
    await mkdir(join(dir, ".faro"), { recursive: true });
    await writeFile(join(dir, ".faro", "swarm.md"), "- [ ] Add the helper (files: src/helper.ts)\n");
    return { status: "idle" };
  };
  const behave = async ({ role, dir, nth, turn }) => {
    if (role === "planner") return nth === 1 && turn === 1 ? firstPlanner : writePlan(dir);
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "helper.ts"), "export const helper = 1;\n");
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
      log.runs.push({ id, text });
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
      return { agent: { id, metadata: {} } };
    },
    async setMetadata() {},
  });
  const paseo = {
    providers: { snapshot: async () => ({ entries }), waitForReady: async () => ({ entries }), listUsage: async () => ({ providers: [] }) },
    agents: { ref: (id) => handle(id), list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
    config: { get: async () => ({ config: {} }) },
    workspaces: {
      async create() {
        // Unique across rigs: Hives keeps every swarm in one store, found by its workspace.
        const id = `ws-${rig}-${++workspaces}`;
        const dir = join(hiveRoot, id);
        git(repo, "worktree", "add", "-q", "-b", `b-${id}`, dir, "HEAD");
        return {
          id,
          directory: dir,
          agents: {
            async create(opts) {
              const meta = opts.metadata?.["faro.hive"] ?? {};
              const agentId = `ag${++agentSeq}`;
              const nth = meta.role === "planner" ? ++planners : 0;
              const info = { id: agentId, role: meta.role, dir, nth };
              log.created.push({ ...info, provider: opts.config.provider });
              // Sonnet's plan has quota from here on: the hop has a lane to take.
              if (meta.role === "planner" && nth === 1) claude.models = [sonnet];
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
  Fleet.clearExhaustedFor("opencode", GO);
  Fleet.invalidateFleet();
  const values = Contracts.faroSettings.schema.parse({ routeSpend: "cheap" });
  const hives = new Hives(async () => undefined, { pollMs: 20, ...clock });
  const { workspaceId } = await hives.start(paseo, values, { cwd: repo, projectId: "p", task: "Add the helper", size: 2 });
  const until = Date.now() + 25_000;
  for (;;) {
    const view = hives.byWorkspace(workspaceId);
    if (view && ["done", "partial", "failed", "stopped"].includes(view.state)) return { view, log };
    if (Date.now() > until) throw new Error(`timed out: ${JSON.stringify(view)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("a swarm whose planner hits OpenCode Go's spent quota plans on another lane at once, and builds", async () => {
  const { view, log } = await quiet(() => plannerRig({ status: "error", error: GO_SPENT }, { limitMs: 1, limitTries: 2 }));
  const planners = log.created.filter((c) => c.role === "planner");
  assert.equal(view.state, "done", JSON.stringify({ message: view.message, steps: view.steps, created: log.created }));
  assert.equal(planners.length, 2, JSON.stringify(planners));
  assert.equal(planners[0].provider, `opencode/${GO}`, "the plan's first lane is the paid Go one");
  assert.equal(planners[1].provider, "claude/claude-sonnet-5-5", "the plan moves to the lane with quota");
  assert.ok(log.archived.includes(planners[0].id), "the spent planner is archived");
  assert.equal(view.planner.agentId, planners[1].id, "the swarm follows the new planner");
  assert.equal(view.planner.model, "claude-sonnet-5-5");
  assert.equal(log.runs.filter((r) => r.id === planners[0].id && r.text === LIMIT_CONTINUE_TEXT).length, 0, "a spent quota is not waited out on the same gateway");
});

test("a planner cut by a passing rate limit still continues on its own lane after a cooldown", async () => {
  const { view, log } = await quiet(() => plannerRig({ status: "error", error: "429 Too Many Requests: rate limit exceeded" }, { limitMs: 1, limitTries: 2 }));
  const planners = log.created.filter((c) => c.role === "planner");
  assert.equal(view.state, "done", JSON.stringify({ message: view.message, steps: view.steps }));
  assert.equal(planners.length, 1, "no new planner for a limit that passes");
  assert.equal(log.runs.filter((r) => r.id === planners[0].id && r.text === LIMIT_CONTINUE_TEXT).length, 1, "it continued once the cooldown ended");
});
