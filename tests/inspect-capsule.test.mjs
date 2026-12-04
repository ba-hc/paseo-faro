// 1.24: the zero-exploration context capsule, `faro_inspect` (one op and Script Mode) and the open hook
// offering it in place of the six read tools.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const Cap = await load("/server/capsule.ts");
const Insp = await load("/server/inspect-tool.ts");
const { contextTool } = await load("/server/context-tool.ts");
const { estimateTokens } = await load("/shared/token-pack.ts");
const { registerOpenHook } = await load("/server/hooks/open.ts");
const { z } = await import("zod");

const SIX = ["faro_context", "faro_why", "faro_ripple", "faro_affected", "faro_contract_changes", "faro_similar_code"];
const gitIn = (dir, ...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

async function put(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

const SESSION = [
  'import { sign } from "./tokens";',
  "export interface SessionOptions { ttl: number }",
  "export type SessionId = string;",
  "export const SESSION_TTL = 3600;",
  "export class SessionStore {",
  "  private items = new Map();",
  "}",
  "export async function createSession(user: string, opts: SessionOptions): Promise<SessionId> {",
  "  return sign(user + opts.ttl);",
  "}",
  "function internalHelper() { return 1; }",
  "",
].join("\n");

/** A small repository: session.ts and tokens.ts change together, login.ts imports session.ts. */
async function repo() {
  const dir = await mkdtemp(join(tmpdir(), "faro-capsule-"));
  gitIn(dir, "init", "-q", "-b", "main");
  gitIn(dir, "config", "user.email", "t@example.com");
  gitIn(dir, "config", "user.name", "T");
  gitIn(dir, "config", "commit.gpgsign", "false");
  await put(dir, {
    "src/auth/session.ts": SESSION,
    "src/auth/tokens.ts": "export function sign(s: string): string { return s; }\n",
    "src/auth/login.ts": 'import { createSession } from "./session";\nexport function login(u: string) { return createSession(u, { ttl: 1 }); }\n',
    "src/billing/invoice.ts": "export function total(lines: number[]): number { return lines.reduce((a, b) => a + b, 0); }\n",
    "README.md": "# Demo\nNothing about it here.\n",
    "package-lock.json": "{}\n",
  });
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-q", "-m", "init");
  for (let i = 0; i < 4; i++) {
    await writeFile(join(dir, "src/auth/session.ts"), `${SESSION}// ${i}\n`);
    await writeFile(join(dir, "src/auth/tokens.ts"), `export function sign(s: string): string { return s; }\n// ${i}\n`);
    gitIn(dir, "add", "-A");
    gitIn(dir, "commit", "-q", "-m", `session and tokens ${i}`);
  }
  return dir;
}

test("capsule: outline of exported symbols, by regex", () => {
  const out = Cap.outlineOf("src/auth/session.ts", SESSION);
  assert.deepEqual(
    out.map((s) => [s.kind, s.name, s.line]),
    [
      ["interface", "SessionOptions", 2],
      ["type", "SessionId", 3],
      ["const", "SESSION_TTL", 4],
      ["class", "SessionStore", 5],
      ["function", "createSession", 8],
    ],
  );
  assert.equal(out[4].sig, "export async function createSession(user: string, opts: SessionOptions): Promise<SessionId>");
  assert.ok(!out.some((s) => s.name === "internalHelper"), "not exported, not listed");
  assert.deepEqual(Cap.outlineOf("a.py", "def run(x):\n    pass\nclass Store:\n    pass\ndef _hidden():\n  pass\n").map((s) => s.name), ["run", "Store"]);
  assert.deepEqual(Cap.outlineOf("a.go", "func Serve() {}\nfunc (s *S) Handle() {}\nfunc private() {}\ntype Config struct{}\n").map((s) => s.name), ["Serve", "Handle", "Config"]);
  assert.deepEqual(Cap.outlineOf("notes.md", "export function x() {}"), []);
  assert.deepEqual(Cap.termsOf("SessionStore create_session the HTTPServer"), ["create", "http", "server", "session", "store"]);
});

test("capsule: composite ranking, notes, budget and byte-identical repeats", async () => {
  const dir = await repo();
  try {
    // A query: the file that names it and exports it comes first.
    const byQuery = await Cap.buildCapsule({ cwd: dir, query: "session store" });
    assert.equal(byQuery.git, true);
    assert.equal(byQuery.files[0].path, "src/auth/session.ts");
    assert.ok(byQuery.files[0].reasons.includes("symbol") && byQuery.files[0].reasons.includes("name"));
    assert.ok(!byQuery.files.some((f) => f.path === "src/billing/invoice.ts"), "unrelated file left out");
    assert.ok(!byQuery.files.some((f) => f.path === "package-lock.json"), "lockfiles are noise");
    assert.match(byQuery.text, /^## Faro capsule\nQuery: session store\n### src\/auth\/session\.ts \(/);
    assert.match(byQuery.text, /- L5 export class SessionStore/);

    // Seeds: co-change partners and import neighbours rank next.
    const bySeed = await Cap.buildCapsule({
      cwd: dir,
      files: ["src/auth/session.ts", "../outside.ts", "/etc/passwd"],
      memoryNotes: [
        { text: "tokens.ts must stay pure: no clock reads.", files: ["src/auth/tokens.ts"] },
        { text: "Invoices round half up.", files: ["src/billing/invoice.ts"] },
        { text: "   ", files: ["src/auth/session.ts"] },
      ],
    });
    const paths = bySeed.files.map((f) => f.path);
    assert.equal(paths[0], "src/auth/session.ts");
    const tokens = bySeed.files.find((f) => f.path === "src/auth/tokens.ts");
    const login = bySeed.files.find((f) => f.path === "src/auth/login.ts");
    assert.ok(tokens.reasons.includes("co-change") && tokens.reasons.includes("imported by seed"), tokens.reasons.join());
    assert.ok(login.reasons.includes("imports seed"));
    assert.ok(tokens.score > login.score, "history and imports together outrank imports alone");
    assert.deepEqual(bySeed.skipped, ["../outside.ts", "/etc/passwd"], "paths outside the project are skipped");
    assert.deepEqual(bySeed.notes, ["[src/auth/tokens.ts] tokens.ts must stay pure: no clock reads."], "only notes about these files");
    assert.match(bySeed.text, /### Notes\n- \[src\/auth\/tokens\.ts\]/);

    // The budget: the whole text's estimate never exceeds maxTokens.
    for (const maxTokens of [40, 60, 120, 300, 2000]) {
      const small = await Cap.buildCapsule({ cwd: dir, query: "session tokens login", files: ["src/auth/session.ts"], maxTokens });
      assert.ok(estimateTokens(small.text).tokens <= Math.max(32, maxTokens), `${maxTokens}: ${estimateTokens(small.text).tokens}`);
      assert.equal(small.tokens, estimateTokens(small.text).tokens);
    }
    const tiny = await Cap.buildCapsule({ cwd: dir, query: "session", maxTokens: 40 });
    const roomy = await Cap.buildCapsule({ cwd: dir, query: "session", maxTokens: 2000 });
    assert.ok(tiny.text.length < roomy.text.length, "a smaller budget gives less");
    assert.ok(roomy.text.startsWith(tiny.text.split("\n").slice(0, 2).join("\n")), "and the same prefix");

    // Deterministic: the same ask gives the same bytes (no timestamps, stable order).
    const ask = { cwd: dir, query: "create session token", files: ["src/auth/login.ts"], maxTokens: 800 };
    const a = await Cap.buildCapsule(ask);
    const b = await Cap.buildCapsule(ask);
    const c = await Cap.buildCapsule({ ...ask, files: ["./src/auth/login.ts"] });
    assert.equal(a.text, b.text);
    assert.deepEqual(a, b);
    assert.equal(a.text, c.text, "the same file however it is spelled");
    assert.doesNotMatch(a.text, /\d{4}-\d{2}-\d{2}|ago\b/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("capsule: a folder that isn't a repository, and an empty one", async () => {
  const plain = await mkdtemp(join(tmpdir(), "faro-capsule-plain-"));
  const empty = await mkdtemp(join(tmpdir(), "faro-capsule-empty-"));
  try {
    await put(plain, {
      "app/store.py": "class OrderStore:\n    pass\ndef load_orders():\n    pass\n",
      "app/util.py": "def pad(x):\n    return x\n",
      "node_modules/x/orders.js": "export function orders() {}\n",
    });
    const cap = await Cap.buildCapsule({ cwd: plain, query: "orders" });
    assert.equal(cap.git, false);
    assert.equal(cap.files[0].path, "app/store.py");
    assert.deepEqual(cap.files[0].symbols.map((s) => s.name), ["OrderStore", "load_orders"]);
    assert.ok(!cap.files.some((f) => f.path.startsWith("node_modules/")), "dependencies are not walked");
    const none = await Cap.buildCapsule({ cwd: empty, query: "anything" });
    assert.deepEqual(none.files, []);
    assert.match(none.text, /No source files found/);
    const missing = await Cap.buildCapsule({ cwd: join(empty, "nope"), query: "x" });
    assert.deepEqual(missing.files, []);
  } finally {
    await rm(plain, { recursive: true, force: true });
    await rm(empty, { recursive: true, force: true });
  }
});

/** A stand-in for one of the wires' tools: records what it was given. */
function fakeTool(name, input, answer) {
  const calls = [];
  return {
    calls,
    tool: {
      name,
      description: name,
      input,
      async execute(args, ctx) {
        calls.push({ args, cwd: ctx.agent.cwd });
        return answer(args);
      },
    },
  };
}

test("faro_inspect: one op, Script Mode, limits and paths", async () => {
  const dir = await repo();
  try {
    const why = fakeTool("faro_why", z.object({ path: z.string(), line: z.number().int().optional() }), (a) => ({ text: `why ${a.path}:${a.line ?? "-"}` }));
    const boom = fakeTool("faro_ripple", z.object({ paths: z.array(z.string()).optional() }), () => {
      throw new Error("git exploded");
    });
    const tool = Insp.inspectTool({ tools: { context: contextTool, why: why.tool, ripple: boom.tool }, capsule: true, memoryNotes: async () => [{ text: "Keep SessionStore in memory only.", files: ["src/auth/session.ts"] }] });
    const ctx = { agent: { cwd: dir } };
    assert.equal(tool.name, "faro_inspect");
    assert.deepEqual(Insp.inspectOps({ tools: { context: contextTool, why: why.tool, ripple: boom.tool }, capsule: true }), ["context", "why", "ripple", "capsule"]);
    assert.match(tool.description, /Ops: context, why, ripple, capsule\./);

    // The schema: only offered ops, at most six in a batch.
    const op = (o) => ({ op: "why", path: "a.ts", ...o });
    assert.equal(tool.input.safeParse({ op: "why", path: "a.ts" }).success, true);
    assert.equal(tool.input.safeParse({ op: "breaking" }).success, false, "an op that is off is not in the schema");
    assert.equal(tool.input.safeParse({ ops: Array.from({ length: 6 }, () => op()) }).success, true);
    assert.equal(tool.input.safeParse({ ops: Array.from({ length: 7 }, () => op()) }).success, false);
    assert.equal(tool.input.safeParse({ ops: [] }).success, false);

    // One op: the real faro_context answers through it, unchanged.
    const direct = await contextTool.execute({ paths: ["src/auth/session.ts"] }, ctx);
    const viaInspect = await tool.execute({ op: "context", paths: ["src/auth/session.ts"] }, ctx);
    assert.equal(viaInspect.text, direct.text);
    assert.match(viaInspect.text, /Usually changes with: src\/auth\/tokens\.ts/);
    assert.equal((await tool.execute({ op: "why", path: "src/auth/session.ts", line: 3 }, ctx)).text, "why src/auth/session.ts:3");
    assert.deepEqual(why.calls.at(-1), { args: { path: "src/auth/session.ts", line: 3 }, cwd: dir }, "only the tool's own fields are passed on");
    const capsule = await tool.execute({ op: "capsule", query: "session store", maxTokens: 400 }, ctx);
    assert.match(capsule.text, /^## Faro capsule/);
    assert.match(capsule.text, /- \[src\/auth\/session\.ts\] Keep SessionStore in memory only\./, "project notes reach the capsule");
    assert.ok(estimateTokens(capsule.text).tokens <= 400);

    // Paths that climb out are refused before any tool runs.
    const before = why.calls.length;
    for (const bad of ["../secret.ts", "/etc/passwd", "a/../../b.ts", "C:/Windows/x"]) {
      const out = await tool.execute({ op: "why", path: bad }, ctx);
      assert.equal(out.isError, true, bad);
      assert.match(out.text, /outside this project/);
    }
    assert.equal((await tool.execute({ op: "capsule", files: ["../../etc/passwd"] }, ctx)).isError, true);
    assert.equal((await tool.execute({ op: "context", paths: ["ok.ts", "../no.ts"] }, ctx)).isError, true);
    assert.equal(why.calls.length, before);
    const inside = await tool.execute({ op: "why", path: join(dir, "src", "auth", "login.ts") }, ctx);
    assert.ok(!inside.isError, "an absolute path inside is fine: the tool itself reads it as relative");
    assert.equal(why.calls.length, before + 1);

    // Bad input, ops that are off, and neither op nor ops.
    assert.match((await tool.execute({ op: "context" }, ctx)).text, /Bad input for "context"/);
    assert.match((await tool.execute({ op: "breaking" }, ctx)).text, /turned off/);
    assert.match((await tool.execute({ op: "nope" }, ctx)).text, /Unknown op/);
    assert.equal((await tool.execute({}, ctx)).isError, true);

    // Script Mode: in parallel, every answer in order, one failure never sinks the rest.
    const batch = await tool.execute(
      {
        ops: [
          { op: "context", paths: ["src/auth/login.ts"] },
          { op: "why", path: "../escape.ts" },
          { op: "why", path: "src/auth/tokens.ts", line: 1 },
          { op: "ripple" },
          { op: "breaking" },
          { op: "capsule", files: ["src/auth/session.ts"], maxTokens: 300 },
        ],
      },
      ctx,
    );
    const parsed = JSON.parse(batch.text);
    assert.deepEqual(parsed, batch.structuredContent);
    assert.deepEqual(parsed.results.map((r) => [r.op, r.ok]), [
      ["context", true],
      ["why", false],
      ["why", true],
      ["ripple", false],
      ["breaking", false],
      ["capsule", true],
    ]);
    assert.match(parsed.results[1].text, /outside this project/);
    assert.equal(parsed.results[2].text, "why src/auth/tokens.ts:1");
    assert.match(parsed.results[3].text, /Couldn't read/, "a tool that throws is one failed answer");
    assert.match(parsed.results[4].text, /turned off/);
    assert.match(parsed.results[5].text, /^## Faro capsule\nSeeds: src\/auth\/session\.ts/);
    assert.equal(batch.isError, false);
    assert.equal(boom.calls.length, 1);

    // More than six is refused even when the schema is bypassed.
    const seven = await tool.execute({ ops: Array.from({ length: 7 }, () => ({ op: "capsule", query: "x" })) }, ctx);
    assert.equal(seven.isError, true);
    assert.match(seven.text, /1 to 6 ops/);
    const allBad = await tool.execute({ ops: [{ op: "why", path: "../x" }] }, ctx);
    assert.equal(allBad.isError, true);

    // Parallel: two slow ops take about as long as one.
    const slow = fakeTool("faro_why", z.object({ path: z.string(), line: z.number().int().optional() }), async () => {
      await new Promise((r) => setTimeout(r, 150));
      return { text: "slow" };
    });
    const par = Insp.inspectTool({ tools: { why: slow.tool } });
    const t0 = Date.now();
    await par.execute({ ops: Array.from({ length: 4 }, () => ({ op: "why", path: "a.ts" })) }, ctx);
    assert.ok(Date.now() - t0 < 450, `ran in parallel (${Date.now() - t0} ms)`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** The open hook with stand-in wires: every read tool on, a deep history. */
async function openHook(settings) {
  let hook = null;
  const named = (name) => ({ name, description: name, input: z.object({}), execute: async () => ({ text: name }) });
  const ctx = { server: { addHook: (name, fn) => ((hook = name === "agent.open.before" ? fn : hook), () => undefined) }, valuesOrNull: async () => settings };
  const services = { tools: [named("faro_delegate")], claimToolset: [] };
  const runtime = { workhorseNames: async () => ["codex/gpt-6.1"], commitCount: async () => 5, idleMinutes: () => null };
  const yes = async () => true;
  const wires = {
    memory: { tools: () => [] },
    provenance: { tools: () => [named("faro_why")] },
    ripple: { tools: () => [named("faro_ripple")] },
    affected: { wants: yes, tools: () => [named("faro_affected")] },
    breaking: { wants: yes, tools: () => [named("faro_contract_changes")] },
    twice: { wants: yes, tools: () => [named("faro_similar_code")] },
    fragile: { wants: () => false, note: () => null },
    house: { note: async () => null },
  };
  registerOpenHook(ctx, services, runtime, { wires });
  return hook;
}

test("open hook: one faro_inspect for project leads instead of six schemas; none for Single agent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "faro-open-"));
  try {
    const settings = { routeTools: true, contextTool: true, provenance: true, rippleTool: true, affectedTool: true, breakingTool: true, twiceTool: true, discipline: false, memory: false };
    const hook = await openHook(settings);
    const paseo = { config: { get: async () => ({ config: {} }) } };
    const req = (o = {}) => ({ agentId: "a1", reason: "create", provider: "codex", purpose: "interactive", background: false, cwd: dir, labels: {}, metadata: {}, tools: [], appendSystemPrompt: [], ...o });

    const lead = await hook({ request: req() }, { paseo });
    const names = lead.tools.map((t) => t.name);
    assert.ok(names.includes("faro_inspect"));
    for (const six of SIX) assert.ok(!names.includes(six), `${six} rides inside faro_inspect`);
    const inspect = lead.tools.find((t) => t.name === "faro_inspect");
    assert.match(inspect.description, /Ops: context, why, ripple, affected, breaking, similar, capsule\./);
    assert.equal((await inspect.execute({ op: "breaking" }, { agent: { cwd: dir } })).text, "faro_contract_changes", "the wire's own tool answers");
    const note = lead.appendSystemPrompt.join("\n");
    assert.match(note, /faro_inspect.*\{ ops: \[\.\.\.\] \}/);
    assert.match(note, /`kind: plan`, `debug` or `review`/);
    // The same request gives the same prompt prefix (prompt cache).
    assert.deepEqual((await hook({ request: req() }, { paseo })).appendSystemPrompt, lead.appendSystemPrompt);

    // Single agent: lean, none of them.
    const solo = await hook({ request: req({ metadata: { "faro.crew": "solo" } }) }, { paseo });
    const soloNames = (solo?.tools ?? []).map((t) => t.name);
    assert.ok(!soloNames.includes("faro_inspect"));
    for (const six of SIX) assert.ok(!soloNames.includes(six));

    // Fastlane keeps its single legacy faro_context and no faro_inspect.
    const fast = await hook({ request: req({ metadata: { "faro.route.kind": "quick" } }) }, { paseo });
    const fastNames = (fast?.tools ?? []).map((t) => t.name);
    assert.ok(!fastNames.includes("faro_inspect"));
    assert.ok(fastNames.includes("faro_context"));

    // Every read tool off: no faro_inspect, and the lead's note doesn't name it.
    const offHook = await openHook({ ...settings, contextTool: false, provenance: false, rippleTool: false, affectedTool: false, breakingTool: false, twiceTool: false });
    const off = await offHook({ request: req() }, { paseo });
    assert.ok(!off.tools.some((t) => t.name === "faro_inspect"));
    assert.doesNotMatch(off.appendSystemPrompt.join("\n"), /faro_inspect/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
