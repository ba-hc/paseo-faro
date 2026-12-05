// 2.0 Loop 3: self-improving rules, proposal-only. A review whose findings were reproduced (the daemon re-ran each
// command in a trusted repo and it failed as claimed) leaves rule candidates in project memory, never in the repo.
// `suggestRules` offers one only once two threads raised it; "Add to rules" (`memoryAcceptRule`) is the one thing that
// writes `.faro/config.json`, through `addRuleToConfig` (so the file is trusted again as it is written); Dismiss hides it.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.FARO_NATIVE = "0";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (...p) => import(pathToFileURL(join(root, ...p)).href);

const F = await load("server", "fleet.ts");
const Mem = await load("server", "memory.ts");
const W = await load("server", "memory-wire.ts");
const C = await load("shared", "memory-contracts.ts");
const Trust = await load("server", "trust.ts");

const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
});
const temp = async (name) => {
  const dir = await mkdtemp(join(tmpdir(), `faro-rules-${name}-`));
  made.push(dir);
  return dir;
};
const put = async (dir, rel, body) => {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), body);
};
const exists = (path) => stat(path).then(() => true, () => false);

/** Every file under `dir` with its bytes, so "nothing was written to the repo" is one comparison. */
async function snapshot(dir, base = dir) {
  const out = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, await snapshot(path, base));
    else out[path.slice(base.length + 1)] = (await readFile(path)).toString("utf8");
  }
  return out;
}

function fakeServer() {
  const handlers = new Map();
  return { handlers, handle: (rpc, fn) => void handlers.set(rpc.name, fn), call: (rpc, input) => handlers.get(rpc.name)(rpc.input.parse(input), {}) };
}

/** A registered memory wire over its own store; always disposed, so the next test hears nothing from this one. */
async function withWire(opts, fn) {
  const store = new Mem.MemoryStore();
  const server = fakeServer();
  const values = { ...(opts.values ?? { memory: true }) };
  const wire = W.registerMemory(server, { store, values: async () => values, plainChat: opts.plainChat ?? (() => false) });
  try {
    return await fn({ store, server, values });
  } finally {
    wire.dispose();
  }
}

const fence = (findings) => `Here is what I found.\n\n\`\`\`json\n${JSON.stringify(findings)}\n\`\`\``;
/** A runner that fails the commands naming one of `failing` and passes the rest. */
const runner = (failing = []) => async (cmd, args) => {
  const line = [cmd, ...args].join(" ");
  const code = failing.some((f) => line.includes(f)) ? 1 : 0;
  return { code, stdout: code ? `FAIL ${line}\nAssertionError: expected 3, got 2\n` : "ok\n", stderr: "" };
};
const trusted = async () => true;
let reviewSeq = 0;
/** One review, proven in `dir` the way the daemon does when the review delegate finishes, then everything the sinks were told is awaited. */
async function review(dir, lead, findings, deps = {}) {
  const proof = await F.proveReview(`rules-review-${++reviewSeq}`, lead, dir, typeof findings === "string" ? findings : fence(findings), { exec: runner(["fails"]), trusted, ...deps });
  await F.lessonsSettled();
  return proof;
}
/** A finding whose command fails (it names `fails`), or one that passes. */
const bad = (file, fix, extra = {}) => ({ file, line: 12, sev: "high", repro_cmd: `node --test tests/fails-${reviewSeq}-${Math.abs(hash(file + fix))}.test.mjs`, fix, ...extra });
const ok = (file, fix, extra = {}) => ({ file, line: 12, sev: "high", repro_cmd: `node --test tests/passes-${Math.abs(hash(file + fix))}.test.mjs`, fix, ...extra });
function hash(text) {
  let h = 0;
  for (const ch of text) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return h;
}
const rulesIn = async (store) => (await store.records()).filter((r) => r.kind === "rule");

// ── The candidates, pure ────────────────────────────────────────────────────────────────────────

test("a candidate is the fix sentence, scoped to its file's folder, and only when it reads as a general rule", () => {
  const cwd = join(tmpdir(), "proj");
  const got = W.ruleCandidates(
    [
      { file: "src/api/handler.ts", sev: "high", fix: "Validate the limit parameter before using it as an offset." },
      { file: "index.ts", sev: "medium", fix: "Await the shutdown hook so pending writes finish" },
      // Not rules: about one place, a question, too short, not a sentence about what to do next time.
      { file: "src/a.ts", sev: "high", fix: "Change line 12 to return early" },
      { file: "src/a.ts", sev: "high", fix: "Return early here" },
      { file: "src/a.ts", sev: "high", fix: "This function leaks the handle on error" },
      { file: "src/a.ts", sev: "high", fix: "Why is this null?" },
      { file: "src/a.ts", sev: "high", fix: "Fix it" },
      { file: "src/a.ts", sev: "high", fix: "" },
    ],
    cwd,
  );
  assert.deepEqual(got, [
    { text: "src/api/: Validate the limit parameter before using it as an offset", file: "src/api/handler.ts" },
    { text: "index.ts: Await the shutdown hook so pending writes finish", file: "index.ts" },
  ]);
});

test("candidates: absolute files become relative, files outside the project are skipped, long fixes and long scopes are cut", () => {
  const cwd = join(tmpdir(), "proj");
  const long = `Always close every handle the helper opens, ${"and keep the cleanup next to the open call ".repeat(8)}`;
  const deep = `${"packages/very-long-workspace-name/".repeat(3)}src/x.ts`;
  const got = W.ruleCandidates(
    [
      { file: join(cwd, "src", "db", "pool.ts"), sev: "high", fix: "Release the connection in a finally block" },
      { file: join(tmpdir(), "elsewhere", "x.ts"), sev: "high", fix: "Release the connection in a finally block everywhere" },
      { file: "../up/x.ts", sev: "high", fix: "Release the connection in a finally block always" },
      { file: "src/x.ts", sev: "medium", fix: long },
      { file: deep, sev: "low", fix: "Keep the workspace names short in imports" },
    ],
    cwd,
  );
  assert.equal(got.length, 3);
  assert.equal(got[0].text, "src/db/: Release the connection in a finally block");
  assert.equal(got[0].file, "src/db/pool.ts");
  // The long fix keeps its scope and is cut at a word, with the scope and the fix still inside a rule record (200).
  assert.ok(got[1].text.startsWith("src/: Always close every handle"));
  assert.ok(got[1].text.endsWith("…") && got[1].text.length <= 200, got[1].text);
  assert.ok(got[1].text.length - "src/: ".length <= W.CANDIDATE_FIX_MAX);
  // A scope too long to be read leaves the sentence alone; the file still rides on the record.
  assert.equal(got[2].text, "Keep the workspace names short in imports");
  assert.equal(got[2].file, deep);
});

test("candidates: worst findings first, the same words once, at most three a review", () => {
  const cwd = join(tmpdir(), "proj");
  const got = W.ruleCandidates(
    [
      { file: "src/a.ts", sev: "low", fix: "Name every timer so it can be cleared" },
      { file: "src/a.ts", sev: "info", fix: "Prefer const for values never reassigned" },
      { file: "src/a.ts", sev: "medium", fix: "Check the response status before reading the body" },
      { file: "src/a.ts", sev: "critical", fix: "Never log the session token" },
      { file: "src/a.ts", sev: "high", fix: "Hash passwords with a salt" },
      // The same words in the same folder: once, whatever the case and the full stop.
      { file: "src/b.ts", sev: "critical", fix: "never log the SESSION token." },
    ],
    cwd,
  );
  assert.deepEqual(got.map((c) => c.text), ["src/: Never log the session token", "src/: Hash passwords with a salt", "src/: Check the response status before reading the body"]);
  assert.equal(W.CANDIDATES_PER_REVIEW, 3);
});

// ── Capture from a proven review ────────────────────────────────────────────────────────────────

test("only reproduced findings leave rule records, tagged with the project, the thread and the file, and the repo is untouched", async () => {
  const dir = await temp("capture");
  await put(dir, "src/api/handler.ts", "export {};\n");
  await put(dir, "package.json", '{"name":"p"}\n');
  const before = await snapshot(dir);
  await withWire({}, async ({ store }) => {
    const proof = await review(dir, "lead-1", [
      bad("src/api/handler.ts", "Validate the limit parameter before using it as an offset"),
      ok("src/api/handler.ts", "Escape the title before rendering it as HTML"),
      // No command at all: never proven.
      { file: "src/db.ts", line: 4, sev: "medium", fix: "Close the connection in a finally block" },
      bad("src/util.ts", "Handle empty arrays in the helper", { sev: "medium" }),
    ]);
    assert.equal(proof.checked, true);
    assert.equal(proof.reproduced.length, 2);
    assert.equal(proof.dropped.length, 2);

    const rules = (await rulesIn(store)).sort((a, b) => (a.ask < b.ask ? -1 : 1));
    const project = await Mem.projectOf(dir);
    assert.deepEqual(
      rules.map((r) => [r.ask, r.files, r.agentId, r.project]),
      [
        ["src/: Handle empty arrays in the helper", ["src/util.ts"], "lead-1", project.project],
        ["src/api/: Validate the limit parameter before using it as an offset", ["src/api/handler.ts"], "lead-1", project.project],
      ],
    );
    assert.ok(rules.every((r) => r.kind === "rule" && r.cwd === dir && r.root === project.root));
    // Nothing that did not reproduce, and nothing but rules.
    assert.equal((await store.records()).length, 2);
    // Never a write to the repo from this path: no .faro, no CREW.md, and every file as it was.
    assert.equal(await exists(join(dir, ".faro")), false);
    assert.equal(await exists(join(dir, "CREW.md")), false);
    assert.deepEqual(await snapshot(dir), before);
  });
});

test("nothing is kept for a review in prose, an untrusted repo, a quick chat, memory turned off, or a fix that is not a rule", async () => {
  const dir = await temp("none");
  const good = [bad("src/a.ts", "Validate the limit parameter before using it as an offset")];

  await withWire({}, async ({ store }) => {
    // In prose: forwarded as it is, nothing parsed.
    assert.equal(await review(dir, "lead-p", "I read the diff and it looks fine to me."), null);
    // Not trusted: the commands are not run, so nothing is proven.
    const unsafe = await review(dir, "lead-u", good, { trusted: async () => false });
    assert.equal(unsafe.checked, false);
    // Reproduced, but the fixes read as being about one place.
    const specific = await review(dir, "lead-s", [bad("src/a.ts", "Change line 12 to return early"), bad("src/b.ts", "This function leaks the handle")]);
    assert.equal(specific.reproduced.length, 2);
    // Nothing reproduced.
    await review(dir, "lead-n", [ok("src/a.ts", "Validate the limit parameter before using it as an offset")]);
    assert.equal((await store.records()).length, 0);
    // The wire was listening all along: a reproduced finding that reads as a rule is kept.
    await review(dir, "lead-ok", good);
    assert.equal((await rulesIn(store)).length, 1);
  });

  await withWire({ values: { memory: false } }, async ({ store, values }) => {
    await review(dir, "lead-off", good);
    assert.equal((await store.records()).length, 0);
    values.memory = true;
    await review(dir, "lead-on", good);
    assert.equal((await rulesIn(store)).length, 1);
  });
  let chat = true;
  await withWire({ plainChat: () => chat }, async ({ store }) => {
    await review(dir, "lead-chat", good);
    assert.equal((await store.records()).length, 0);
    chat = false;
    await review(dir, "lead-work", good);
    assert.equal((await rulesIn(store)).length, 1);
  });
  // A wire that was disposed hears nothing: a later review still returns its proof.
  const store = new Mem.MemoryStore();
  W.registerMemory(fakeServer(), { store, values: async () => ({ memory: true }), plainChat: () => false }).dispose();
  const proof = await review(dir, "lead-late", good);
  assert.equal(proof.checked, true);
  assert.equal((await store.records()).length, 0);
});

test("a review leaves at most three, and the same lead raising the same rule again keeps one record", async () => {
  const dir = await temp("cap");
  await withWire({}, async ({ store }) => {
    await review(dir, "lead-1", [
      bad("src/a.ts", "Never log the session token", { sev: "critical" }),
      bad("src/a.ts", "Hash passwords with a salt"),
      bad("src/a.ts", "Check the response status before reading the body", { sev: "medium" }),
      bad("src/a.ts", "Name every timer so it can be cleared", { sev: "low" }),
      bad("src/a.ts", "Prefer const for values never reassigned", { sev: "low" }),
      // The same words, differently cased, in the same folder: one rule.
      bad("src/b.ts", "never log the session token.", { sev: "critical" }),
    ]);
    const first = (await rulesIn(store)).map((r) => r.ask).sort();
    assert.deepEqual(first, ["src/: Check the response status before reading the body", "src/: Hash passwords with a salt", "src/: Never log the session token"]);

    // The next review of the same job says it again: still one record for it, and the job is still one thread.
    await review(dir, "lead-1", [bad("src/a.ts", "Never log the session token", { sev: "critical" })]);
    await review(dir, "lead-1", [bad("src/a.ts", "NEVER log the session token", { sev: "high" })]);
    assert.equal((await rulesIn(store)).length, 3);
    assert.equal(new Set((await rulesIn(store)).map((r) => r.agentId)).size, 1);
  });
});

// ── Surfacing: two threads, accept, dismiss ─────────────────────────────────────────────────────

const RULE = "Validate the limit parameter before using it as an offset";
const SCOPED = `src/api/: ${RULE}`;
const raise = (dir, lead, fix = RULE) => review(dir, lead, [bad("src/api/handler.ts", fix)]);

test("a captured rule is offered only after a second thread raised it", async () => {
  const dir = await temp("gate");
  await withWire({}, async ({ store, server }) => {
    await raise(dir, "lead-a");
    assert.equal((await rulesIn(store)).length, 1);
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    // The same thread again is not a second thread.
    await raise(dir, "lead-a");
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    // Another thread says it, a little differently: now it is one suggestion in two threads.
    await raise(dir, "lead-b", "Validate the limit parameter before it is used as an offset");
    const { items } = await server.call(C.memorySuggestions, { cwd: dir });
    assert.equal(items.length, 1);
    assert.equal(items[0].threads, 2);
    assert.ok(items[0].text.startsWith("src/api/: Validate the limit parameter"));
    assert.equal(items[0].project, (await Mem.projectOf(dir)).project);
    // Other projects are not shown this one's.
    const other = await temp("gate-other");
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: other })).items, []);
  });
});

test("Add to rules writes the config through addRuleToConfig, keeps it trusted, and stops offering the rule", async () => {
  const dir = await temp("accept");
  await put(dir, ".faro/config.json", `${JSON.stringify({ check: null, rules: ["Never push to main"] }, null, 2)}\n`);
  assert.deepEqual(await Trust.trustRepo(dir), [".faro/config.json"]);
  assert.equal(await Trust.isTrusted(dir), true);
  await withWire({}, async ({ server }) => {
    await raise(dir, "lead-a");
    await raise(dir, "lead-b");
    const [offered] = (await server.call(C.memorySuggestions, { cwd: dir })).items;
    assert.equal(offered.text, SCOPED);

    const done = await server.call(C.memoryAcceptRule, { cwd: dir, text: offered.text });
    assert.equal(done.ok, true);
    assert.match(done.message, /Added to \.faro\/config\.json and trusted it/);
    const config = JSON.parse(await readFile(join(dir, ".faro", "config.json"), "utf8"));
    assert.deepEqual(config.rules, ["Never push to main", SCOPED]);
    // Writing the file changed what trust covers; it was trusted again for exactly those bytes.
    assert.equal(await Trust.isTrusted(dir), true);
    assert.equal((await Trust.repoFiles(dir)).hash, await Trust.trustedHash(dir));
    // Dismissed as part of accepting: not offered again, and a second press has nothing to add.
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    const again = await server.call(C.memoryAcceptRule, { cwd: dir, text: offered.text });
    assert.equal(again.ok, false);
    assert.match(again.message, /isn't offered any more/);
    assert.deepEqual(JSON.parse(await readFile(join(dir, ".faro", "config.json"), "utf8")).rules, ["Never push to main", SCOPED]);
    // A third thread raising it later does not bring it back.
    await raise(dir, "lead-c");
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
  });
});

test("Add to rules in a repo with no .faro files creates the config and trusts it", async () => {
  const dir = await temp("accept-new");
  await withWire({}, async ({ server }) => {
    await raise(dir, "lead-a");
    await raise(dir, "lead-b");
    const [offered] = (await server.call(C.memorySuggestions, { cwd: dir })).items;
    const done = await server.call(C.memoryAcceptRule, { cwd: dir, text: offered.text });
    assert.equal(done.ok, true, done.message);
    assert.deepEqual(JSON.parse(await readFile(join(dir, ".faro", "config.json"), "utf8")).rules, [SCOPED]);
    assert.equal(await Trust.isTrusted(dir), true);
  });
});

test("Add to rules is refused, with the reason, while the repo's .faro files are not trusted or changed since: nothing is written and the rule stays offered", async () => {
  const untrusted = await temp("untrusted");
  await put(untrusted, ".faro/config.json", `${JSON.stringify({ rules: ["Never push to main"] }, null, 2)}\n`);
  const changed = await temp("changed");
  await put(changed, ".faro/config.json", `${JSON.stringify({ rules: ["Never push to main"] }, null, 2)}\n`);
  await Trust.trustRepo(changed);
  // Edited after it was trusted, by hand or by an agent: it asks again.
  await put(changed, ".faro/config.json", `${JSON.stringify({ rules: ["Never push to main", "Run the linter"] }, null, 2)}\n`);

  await withWire({}, async ({ server }) => {
    for (const [dir, why] of [
      [untrusted, /aren't trusted yet/],
      [changed, /changed since you trusted them/],
    ]) {
      // A record's id is of thread and words (a thread works in one project), so each project has its own two threads.
      await raise(dir, `lead-a-${why.source.length}`);
      await raise(dir, `lead-b-${why.source.length}`);
      const before = await snapshot(dir);
      const [offered] = (await server.call(C.memorySuggestions, { cwd: dir })).items;
      const done = await server.call(C.memoryAcceptRule, { cwd: dir, text: offered.text });
      assert.equal(done.ok, false);
      assert.match(done.message, why);
      assert.deepEqual(await snapshot(dir), before);
      assert.equal((await server.call(C.memorySuggestions, { cwd: dir })).items.length, 1, "a refusal does not dismiss it");
    }
  });
});

test("Add to rules writes only what is offered for the folder's project", async () => {
  const dir = await temp("arbitrary");
  const other = await temp("arbitrary-other");
  await withWire({}, async ({ server }) => {
    await raise(dir, "lead-a");
    await raise(dir, "lead-b");
    const before = await snapshot(dir);
    // Words nobody raised, a candidate seen in one thread only, and another project's suggestion.
    const refused = [{ cwd: dir, text: "Always deploy on Fridays" }, { cwd: dir, text: "Never log the session token" }];
    await raise(other, "lead-x", "Never log the session token");
    refused.push({ cwd: other, text: SCOPED });
    for (const input of refused) {
      const done = await server.call(C.memoryAcceptRule, input);
      assert.equal(done.ok, false, input.text);
      assert.match(done.message, /isn't offered any more/);
    }
    assert.deepEqual(await snapshot(dir), before);
    assert.equal(await exists(join(other, ".faro")), false);
    // The inputs are checked at the edge.
    assert.throws(() => C.memoryAcceptRule.input.parse({ cwd: dir, text: "" }));
    assert.throws(() => C.memoryAcceptRule.input.parse({ cwd: "", text: "x" }));
    assert.ok(server.handlers.has("faro.memory.accept-rule"));
  });
});

test("Dismiss hides a suggestion and it does not come back when another thread raises it", async () => {
  const dir = await temp("dismiss");
  await withWire({}, async ({ server }) => {
    await raise(dir, "lead-a");
    await raise(dir, "lead-b");
    const before = await snapshot(dir);
    const [offered] = (await server.call(C.memorySuggestions, { cwd: dir })).items;
    assert.deepEqual(await server.call(C.memoryDismissSuggestion, { project: offered.project, text: offered.text }), { ok: true });
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    await raise(dir, "lead-c");
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    // A dismissed rule can't be added either, and the repo was never touched.
    assert.equal((await server.call(C.memoryAcceptRule, { cwd: dir, text: offered.text })).ok, false);
    assert.deepEqual(await snapshot(dir), before);
  });
});
