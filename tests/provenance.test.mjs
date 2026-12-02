import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("provenance: git not installed, skipped");
  process.exit(0);
}

const S = await load("/shared/provenance.ts");
const P = await load("/server/provenance.ts");
const W = await load("/server/why-tool.ts");
const M = await load("/shared/memory.ts");
const C = await load("/shared/why-contracts.ts");
const { faroSettings } = await load("/shared/contracts.ts");

const made = [];
const tmp = async (name) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), `faro-prov-${name}-`)));
  made.push(dir);
  return dir;
};
process.on("exit", () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const GIT = (cwd, env, ...args) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } }).trim();
const git = (cwd, ...args) => GIT(cwd, {}, ...args);
const put = async (repo, rel, body) => {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), body);
};
const head = (repo) => git(repo, "rev-parse", "HEAD");
const commit = async (repo, rel, body, message, env = {}) => {
  await put(repo, rel, body);
  git(repo, "add", "-A");
  GIT(repo, env, "commit", "-q", "-m", message);
  return head(repo);
};

/** A repository with a base commit by hand: a.txt (3 lines) and src/b.ts. */
async function makeRepo() {
  const repo = await tmp("repo");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "t@t");
  await put(repo, "a.txt", "one\ntwo\nthree\n");
  await put(repo, "src/b.ts", "export const b = 1;\nexport const c = 2;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Base");
  return repo;
}

const VALUES = { provenance: true, provenanceNotes: false };
const AGENT = (repo, over = {}) => ({ id: "agent-1", title: "Fix the auth redirect", cwd: repo, provider: "claude", background: false, metadata: {}, ...over });
/** The slice of the Paseo API the recorder uses: a timeline with the turn's first message, a model, and a metadata sink. */
const fakePaseo = ({ model = "claude-sonnet-5-5", ask = "Login redirects forever after signing in" } = {}) => {
  const writes = [];
  return {
    writes,
    agents: {
      ref: (id) => ({
        setMetadata: async (meta) => void writes.push({ id, meta }),
        refresh: async () => ({ agent: { model } }),
        timeline: {
          refetch: async () => ({
            entries: [
              { item: { type: "user_message", text: ask }, turnId: "turn-1" },
              { item: { type: "assistant_message", text: "Done." }, turnId: "turn-1" },
            ],
          }),
        },
      }),
    },
  };
};
const recorder = (values = VALUES, store = new P.ProvStore()) => ({ store, rec: new P.Provenance({ values: async () => values, store }) });
const memoryOf = (records) => ({ records: async () => records });
const depsOf = (store, memory = []) => ({ prov: store, memory: memoryOf(memory), patchIds: P.patchIdsOf });

// ── Pure: what a person types, git's words, the record ──
test("/why takes a path with an optional line, on either kind of path", () => {
  assert.deepEqual(S.parseWhyArg("src/a.ts"), { path: "src/a.ts", line: null });
  assert.deepEqual(S.parseWhyArg("src/a.ts:42"), { path: "src/a.ts", line: 42 });
  assert.deepEqual(S.parseWhyArg("src/a.ts:42:7"), { path: "src/a.ts", line: 42 });
  assert.deepEqual(S.parseWhyArg("src/a.ts#L42"), { path: "src/a.ts", line: 42 });
  assert.deepEqual(S.parseWhyArg("src/a.ts#L42-L50"), { path: "src/a.ts", line: 42 });
  assert.deepEqual(S.parseWhyArg('  "src/my file.ts:9"  '), { path: "src/my file.ts", line: 9 });
  // A drive letter is not a line.
  assert.deepEqual(S.parseWhyArg("C:\\work\\a.ts"), { path: "C:\\work\\a.ts", line: null });
  assert.deepEqual(S.parseWhyArg("C:\\work\\a.ts:12"), { path: "C:\\work\\a.ts", line: 12 });
  assert.deepEqual(S.parseWhyArg("C:12"), { path: "C:12", line: null });
  assert.deepEqual(S.parseWhyArg("src\\a.ts:0"), { path: "src\\a.ts:0", line: null });
});

test("git's output is read: blame, patch-ids, rev-list, log", () => {
  const sha = "a".repeat(40);
  const blame = S.parseBlame(`${sha} 3 3 1\nauthor Ana\nauthor-mail <a@b>\nauthor-time 1764547200\nauthor-tz +0000\ncommitter Ana\nsummary Fix the loop\nfilename src/b.ts\n\texport const b = 1;\n`);
  assert.equal(blame.sha, sha);
  assert.equal(blame.subject, "Fix the loop");
  assert.equal(blame.time, 1764547200);
  assert.equal(blame.author, "Ana");
  assert.equal(blame.uncommitted, false);
  // The source line may itself look like a header: it is after the tab and ignored.
  assert.equal(S.parseBlame(`${sha} 1 1 1\nsummary Real\nfilename x\n\tsummary Fake\n`).subject, "Real");
  assert.equal(S.parseBlame(`${"0".repeat(40)} 1 1 1\nauthor Not Committed Yet\nsummary Version of x from x\n\tx\n`).uncommitted, true);
  assert.equal(S.parseBlame("fatal: nope"), null);

  const patch = "b".repeat(40);
  const map = S.parsePatchIds(`${patch} ${sha}\nnot a line\n${"c".repeat(40)} ${"d".repeat(40)}\n`);
  assert.equal(map.get(sha), patch);
  assert.equal(map.size, 2);

  assert.deepEqual(S.parseRevList(`${sha}\n${"e".repeat(40)}\n\n${sha}\nxyz\n`), [sha, "e".repeat(40)]);
  assert.equal(S.parseRevList(Array.from({ length: 80 }, (_, i) => i.toString(16).padStart(40, "0")).join("\n")).length, S.MAX_COMMITS);

  assert.deepEqual(S.parseLog(`${sha}\t1764547200\tFix: the\tloop\nbroken line\n`), [{ sha, time: 1764547200, subject: "Fix: the\tloop" }]);
});

test("a record is masked and capped, and anything that isn't a commit is refused", () => {
  const sha = "1234567890abcdef".repeat(2) + "12345678";
  const r = S.cleanProv({ sha: sha.toUpperCase(), agentId: "a1", title: "T".repeat(300), ask: `Use key sk-ant-api03-${"x".repeat(30)} please ${"word ".repeat(200)}`, provider: "claude", model: "m", kind: "build", at: "2026-11-30T10:00:00.000Z", repo: "/r", project: "/r" });
  assert.equal(r.sha, sha);
  assert.ok(r.title.length <= S.CAPS.title);
  assert.ok(r.ask.length <= S.CAPS.ask);
  assert.ok(!r.ask.includes("sk-ant"), r.ask);
  assert.equal(r.turnId, null);
  assert.equal(S.cleanProv({ sha: "not hex", agentId: "a" }), null);
  assert.equal(S.cleanProv({ sha, agentId: "" }), null);
  assert.equal(S.cleanProv({ sha, agentId: "a", patch: "zz" }).patch, "");
  // A stored file tolerates a hand-edited line and a repeated key (the last copy wins).
  const line = S.provLine(r);
  const text = `${line}\n{broken\n${JSON.stringify({ ...r, title: "Newer" })}\n{"v":2}\n`;
  const parsed = S.parseProvs(text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, "Newer");
  assert.equal(S.newest([1, 2, 3, 4, 5], 2).join(), "4,5");
});

test("a commit is found by hash, by the start of its hash, or by its change, inside its own project", () => {
  const rec = (sha, over = {}) => S.cleanProv({ sha, patch: "", agentId: "a1", title: "T", project: "p", at: "2026-11-30T10:00:00Z", ...over });
  const a = rec("a".repeat(40), { patch: "f".repeat(40) });
  const b = rec("b".repeat(40), { project: "other" });
  const all = [a, b];
  assert.equal(S.findProv(all, { sha: "a".repeat(40), project: "p" }).how, "sha");
  assert.equal(S.findProv(all, { sha: "aaaaaaa", project: "p" }).records[0].sha, a.sha);
  // Another project's commit is not this project's.
  assert.equal(S.findProv(all, { sha: "b".repeat(7), project: "p" }).how, null);
  // A rebased copy: a different hash, the same change.
  const copy = S.findProv(all, { sha: "c".repeat(40), patch: "f".repeat(40), project: "p" });
  assert.equal(copy.how, "patch");
  assert.equal(copy.records[0].sha, a.sha);
  assert.equal(S.findProv(all, { sha: "c".repeat(40), patch: "9".repeat(40), project: "p" }).how, null);
  // Too short a prefix matches nothing.
  assert.equal(S.findProv(all, { sha: "aa", project: "p" }).how, null);
  // Two threads credited with one commit: a shared answer.
  const two = [rec("d".repeat(40), { agentId: "x", title: "X" }), rec("d".repeat(40), { agentId: "y", title: "Y" })];
  assert.equal(S.threadView(S.findProv(two, { sha: "d".repeat(40) })).shared, true);
  assert.equal(S.threadView(S.findProv([a], { sha: a.sha })).shared, false);
});

test("a batcher asks once for the keys asked within its window", async () => {
  const ask = S.createBatcher(5);
  const calls = [];
  const load = async (keys) => {
    calls.push([...keys]);
    return new Map(keys.filter((k) => k !== "none").map((k) => [k, k.toUpperCase()]));
  };
  const got = await Promise.all([ask("a", load), ask("b", load), ask("a", load), ask("none", load)]);
  assert.deepEqual(got, ["A", "B", "A", null]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].sort(), ["a", "b", "none"]);
  // A failing loader fails every asker.
  await assert.rejects(Promise.all([ask("x", async () => { throw new Error("down"); }), ask("y", load)]), /down/);
  assert.equal(await ask("z", load), "Z");
});

test("the answer is capped, masked and says what it doesn't know", () => {
  const sha = "a".repeat(40);
  const found = { records: [], how: null };
  const none = S.lineAnswer({ path: "src/a.ts", line: 3, commit: { sha, subject: "Fix with key sk-ant-api03-" + "x".repeat(30), time: 1764547200 }, found, turn: null });
  assert.match(none, /src\/a\.ts:3 was last changed by aaaaaaa/);
  assert.match(none, /Not made in a Faro thread/);
  assert.ok(!none.includes("sk-ant"), none);
  assert.ok(!none.includes(sha), "only the short hash is printed");
  assert.match(S.lineAnswer({ path: "a", line: 1, commit: null, found, turn: null }), /isn't committed yet/);
  const long = S.fit("line\n".repeat(2000));
  assert.ok(long.length <= S.CAPS.answer);
  assert.match(long, /\(cut to fit\)$/);
  const r = S.cleanProv({ sha, agentId: "a1", title: "Fix", model: "m1", provider: "p", kind: "debug", ask: "Why 500s?", project: "p", at: "2026-11-30T10:00:00Z" });
  const note = S.noteText(r);
  assert.match(note, /Made in a Faro thread: "Fix" \(m1\), debug\./);
  assert.match(note, /Asked: Why 500s\?/);
});

test("the settings exist, the first on and the second off", () => {
  const values = faroSettings.schema.parse({});
  assert.equal(values.provenance, true);
  assert.equal(values.provenanceNotes, false);
});

test("the RPC contracts take short or full hashes and refuse anything else", () => {
  assert.equal(C.whyCommits.name, "faro.why.commits");
  assert.equal(C.whyLine.name, "faro.why.line");
  assert.ok(C.whyCommits.input.safeParse({ cwd: "/r", hashes: ["abc1234", "a".repeat(40)] }).success);
  assert.ok(!C.whyCommits.input.safeParse({ cwd: "/r", hashes: ["--output=x"] }).success);
  assert.ok(!C.whyCommits.input.safeParse({ cwd: "/r", hashes: Array(41).fill("abc1234") }).success);
  assert.ok(C.whyLine.input.safeParse({ cwd: "/r", path: "src/a.ts", line: 3 }).success);
  assert.ok(!C.whyLine.input.safeParse({ cwd: "/r", path: "src/a.ts", line: 0 }).success);
});

// ── The store ──
test("the store keeps the newest records on disk and survives a restart and a bad line", async () => {
  const dir = await tmp("store");
  const file = join(dir, "sub", "faro-provenance.jsonl");
  const rec = (n) => S.cleanProv({ sha: n.toString(16).padStart(40, "0"), agentId: "a", title: `T${n}`, project: "p", at: "2026-11-30T10:00:00Z" });
  const store = new P.ProvStore(5);
  store.enable(file);
  assert.equal(await store.add([rec(1), rec(2), rec(3)]), 3);
  assert.equal(await store.add([rec(2), rec(4)]), 1, "a commit already credited to that thread is not added twice");
  await store.flush();
  assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 4);
  // Past the limit (and the tenth of slack) it is rewritten to the newest five.
  await store.add([rec(5), rec(6), rec(7)]);
  await store.flush();
  assert.deepEqual((await store.records()).map((r) => r.title), ["T3", "T4", "T5", "T6", "T7"]);
  const lines = (await readFile(file, "utf8")).trim().split("\n");
  assert.equal(lines.length, 5);
  // A new daemon reads it back, tolerating a damaged line, and keeps the same.
  await writeFile(file, `${lines.join("\n")}\n{not json\n`);
  const again = new P.ProvStore(5);
  again.enable(file);
  assert.deepEqual((await again.records()).map((r) => r.title), ["T3", "T4", "T5", "T6", "T7"]);
  await again.flush();
  assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 5, "the damaged line was dropped from the file");
  await rm(dir, { recursive: true, force: true });
});

// ── Recording: a turn's commits ──
test("the commits a turn made are credited to its thread; blame of a line finds it", async () => {
  const repo = await makeRepo();
  const { store, rec } = recorder();
  const agent = AGENT(repo);
  const paseo = fakePaseo({ ask: "Login redirects forever after signing in. The key is sk-ant-api03-" + "x".repeat(30) });
  await rec.begin(paseo, agent, "turn-1");
  assert.equal(rec.began(agent.id, "turn-1").sha, head(repo));
  assert.equal(paseo.writes.at(-1).meta["faro.prov.head"].sha, head(repo), "HEAD is also kept in the agent's metadata");
  const c1 = await commit(repo, "src/b.ts", "export const b = 10;\nexport const c = 2;\n", "Fix the redirect loop");
  const c2 = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Add a fourth line");
  const records = await rec.end(paseo, agent, "turn-1");
  assert.deepEqual(records.map((r) => r.sha).sort(), [c1, c2].sort());
  assert.equal(paseo.writes.at(-1).meta["faro.prov.head"], null, "the note of where the turn began is cleared");
  const r1 = records.find((r) => r.sha === c1);
  assert.match(r1.patch, /^[0-9a-f]{40}$/);
  assert.equal(r1.agentId, "agent-1");
  assert.equal(r1.title, "Fix the auth redirect");
  assert.equal(r1.provider, "claude");
  assert.equal(r1.model, "claude-sonnet-5-5");
  assert.ok(["plan", "build", "debug", "review", "ui", "explore", "quick"].includes(r1.kind), r1.kind);
  assert.equal(r1.turnId, "turn-1");
  assert.ok(r1.ask.startsWith("Login redirects forever") && !r1.ask.includes("sk-ant"), r1.ask);
  assert.equal(r1.repo.replace(/\\/g, "/").toLowerCase(), repo.replace(/\\/g, "/").toLowerCase());
  assert.equal((await store.records()).length, 2);
  // Ending it again (a repeated hook) adds nothing: the turn is no longer known.
  assert.deepEqual(await rec.end(paseo, agent, "turn-1"), []);

  // The memory of that turn: what it found.
  const project = (await load("/server/memory.ts")).projectOf;
  const id = await project(repo);
  const memoryRecord = M.cleanRecord({ kind: "turn", id: `t-${M.hashId("agent-1", "turn-1")}`, project: id.project, root: id.root, cwd: repo, agentId: "agent-1", title: "Fix the auth redirect", ask: "Login redirects", said: "The loop came from the session cookie being set after the redirect; the write now comes first.", next: "Add a test for expired sessions.", at: records[0].at });
  const deps = depsOf(store, [memoryRecord]);

  const line = await W.whyFor(repo, "src/b.ts", 1, deps);
  assert.equal(line.ok, true);
  assert.match(line.text, /src\/b\.ts:1 was last changed by [0-9a-f]{7} "Fix the redirect loop"/);
  assert.match(line.text, /Made in the thread "Fix the auth redirect" by claude-sonnet-5-5/);
  assert.match(line.text, /That turn was asked: "Login redirects forever after signing in/);
  assert.match(line.text, /That turn found: The loop came from the session cookie/);
  assert.match(line.text, /It suggested next: Add a test for expired sessions\./);
  assert.ok(!line.text.includes("sk-ant"));
  assert.ok(line.text.length <= 3000);
  assert.equal(line.commit, c1.slice(0, 7));
  assert.equal(line.thread.agentId, "agent-1");
  assert.equal(line.thread.model, "claude-sonnet-5-5");

  // A line the thread did not change: the base commit was made by hand.
  const byHand = await W.whyFor(repo, "src/b.ts", 2, deps);
  assert.match(byHand.text, /"Base"/);
  assert.match(byHand.text, /Not made in a Faro thread/);
  assert.equal(byHand.thread, null);

  // A Windows-style path and an absolute one inside the project are the same file.
  assert.equal((await W.whyFor(repo, "src\\b.ts", 1, deps)).commit, line.commit);
  assert.equal((await W.whyFor(repo, join(repo, "src", "b.ts"), 1, deps)).commit, line.commit);

  // With no line: the file's last commits, each with its thread when known.
  const history = await W.whyFor(repo, "src/b.ts", null, deps);
  assert.match(history.text, /^Last 2 commits of src\/b\.ts:/);
  assert.match(history.text, /"Fix the redirect loop".*thread "Fix the auth redirect" \(claude-sonnet-5-5\)/);
  assert.match(history.text, /"Base".*not made in a Faro thread/);

  // The commit rows ask by short hash.
  const rows = await W.commitThreads(repo, [c1.slice(0, 7), "0123456", c2.slice(0, 7)], deps);
  assert.equal(rows[0].thread.title, "Fix the auth redirect");
  assert.equal(rows[1].thread, null);
  assert.equal(rows[2].thread.agentId, "agent-1");
});

test("a rebased or cherry-picked commit is still found, by its change", async () => {
  const repo = await makeRepo();
  const { store, rec } = recorder();
  const agent = AGENT(repo, { title: "Add a feature" });
  const paseo = fakePaseo({ ask: "Add the d line" });
  const base = head(repo);
  git(repo, "checkout", "-q", "-b", "feature");
  await rec.begin(paseo, agent, "turn-1");
  const original = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Add the d line");
  const [credited] = await rec.end(paseo, agent, "turn-1");
  assert.equal(credited.sha, original);

  // main moves on by hand, then the feature is rebased onto it: a new hash, the same change.
  git(repo, "checkout", "-q", "main");
  await commit(repo, "src/other.ts", "export {};\n", "Unrelated work on main");
  git(repo, "checkout", "-q", "feature");
  git(repo, "rebase", "-q", "main");
  const rebased = head(repo);
  assert.notEqual(rebased, original);
  const deps = depsOf(store);
  P.resetPatchCache();
  const viaRebase = await W.whyFor(repo, "a.txt", 4, deps);
  assert.match(viaRebase.text, /Made in the thread "Add a feature"/);
  assert.match(viaRebase.text, /rebased or cherry-picked/);
  assert.equal(viaRebase.thread.agentId, "agent-1");

  // A cherry-pick onto a branch from the base, the same way.
  git(repo, "checkout", "-q", "-b", "pick", base);
  // A later committer date: picked within the same second onto the same parent, git would make the very same commit.
  GIT(repo, { GIT_COMMITTER_DATE: new Date(Date.now() + 5_000).toISOString() }, "cherry-pick", original);
  const picked = head(repo);
  assert.notEqual(picked, original);
  const rows = await W.commitThreads(repo, [picked.slice(0, 8)], deps);
  assert.equal(rows[0].thread?.title, "Add a feature");
  // And its own patch-id is the original's.
  const ids = await P.patchIdsOf(repo, [picked, original]);
  assert.equal(ids.get(picked), ids.get(original));
  assert.match(ids.get(picked), /^[0-9a-f]{40}$/);
});

test("a turn that made no commit, an unknown start, or Provenance off credits nothing", async () => {
  const repo = await makeRepo();
  const paseo = fakePaseo();
  const agent = AGENT(repo);

  // HEAD didn't move.
  const quiet = recorder();
  await quiet.rec.begin(paseo, agent, "turn-1");
  await put(repo, "a.txt", "changed but not committed\n");
  assert.deepEqual(await quiet.rec.end(paseo, agent, "turn-1"), []);
  git(repo, "checkout", "-q", "--", "a.txt");

  // The start is unknown: a turn that began before Faro could note it (a plugin installed mid-turn).
  const unknown = recorder();
  await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Made by hand");
  assert.deepEqual(await unknown.rec.end(paseo, agent, "turn-1"), []);
  assert.equal((await unknown.store.records()).length, 0);

  // Off: nothing is noted or recorded.
  const off = recorder({ provenance: false, provenanceNotes: false });
  await off.rec.begin(paseo, agent, "turn-1");
  assert.equal(off.rec.began(agent.id, "turn-1"), undefined);
  await commit(repo, "a.txt", "five\n", "While it was off");
  assert.deepEqual(await off.rec.end(paseo, agent, "turn-1"), []);

  // Turned off during the turn: the end sees it too.
  const mid = recorder();
  await mid.rec.begin(paseo, agent, "turn-1");
  await commit(repo, "a.txt", "six\n", "Before it was turned off");
  mid.rec.deps.values = async () => ({ provenance: false });
  assert.deepEqual(await mid.rec.end(paseo, agent, "turn-1"), []);

  // A helper agent, and a folder that isn't a repository.
  const helper = recorder();
  await helper.rec.begin(paseo, AGENT(repo, { background: true }), "turn-1");
  assert.equal(helper.rec.began("agent-1", "turn-1"), undefined);
  const plain = await tmp("plain");
  await helper.rec.begin(paseo, AGENT(plain), "turn-1");
  assert.equal(helper.rec.began("agent-1", "turn-1"), undefined);
});

test("after a daemon restart the turn's start is read from the agent's metadata", async () => {
  const repo = await makeRepo();
  const paseo = fakePaseo();
  const first = recorder();
  const agent = AGENT(repo);
  await first.rec.begin(paseo, agent, "turn-1");
  const kept = paseo.writes.at(-1).meta["faro.prov.head"];
  assert.equal(kept.sha, head(repo));
  assert.ok(kept.top && typeof kept.at === "number");
  const c = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Written across a restart");
  // A new daemon: nothing in memory, but the agent comes back with its metadata.
  const second = recorder(VALUES, new P.ProvStore());
  const records = await second.rec.end(paseo, AGENT(repo, { metadata: { "faro.prov.head": JSON.parse(JSON.stringify(kept)) } }), "turn-1");
  assert.deepEqual(records.map((r) => r.sha), [c]);
  // Metadata that isn't ours (an old or hand-edited value) is ignored.
  assert.deepEqual(await recorder().rec.end(paseo, AGENT(repo, { metadata: { "faro.prov.head": "garbage" } }), "turn-1"), []);
});

test("a note left by a turn that never ended is not the next turn's start", async () => {
  const repo = await makeRepo();
  const paseo = fakePaseo();
  const first = recorder();
  await first.rec.begin(paseo, AGENT(repo), "turn-old");
  const stale = JSON.parse(JSON.stringify(paseo.writes.at(-1).meta["faro.prov.head"]));
  await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Made after the old turn");
  // The daemon restarted and turn-old never ended. A later turn that Faro did not see begin must not inherit its start.
  const later = recorder();
  assert.deepEqual(await later.rec.end(paseo, AGENT(repo, { metadata: { "faro.prov.head": stale } }), "turn-new"), []);
});

test("a follow-up turn that begins before the last one's hook has run keeps its own start", async () => {
  const repo = await makeRepo();
  const { rec, store } = recorder();
  const paseo = fakePaseo();
  const agent = AGENT(repo);
  await rec.begin(paseo, agent, "turn-1");
  const c1 = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Made in the first turn");
  // The second turn starts (HEAD is c1) before the first one's end hook has run.
  await rec.begin(paseo, agent, "turn-2");
  assert.equal(rec.began(agent.id, "turn-2").sha, c1);
  assert.equal(rec.began(agent.id, "turn-2").shared, false, "a thread is not working beside itself");
  const first = await rec.end(paseo, agent, "turn-1");
  assert.deepEqual(first.map((r) => r.sha), [c1]);
  const c2 = await commit(repo, "a.txt", "five\n", "Made in the second turn");
  const second = await rec.end(paseo, agent, "turn-2");
  assert.deepEqual(second.map((r) => r.sha), [c2]);
  assert.deepEqual((await store.records()).map((r) => r.turnId), ["turn-1", "turn-2"]);
});

test("a repository with no commit yet: its first commits belong to the turn that made them", async () => {
  const repo = await tmp("unborn");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "t@t");
  const { rec, store } = recorder();
  const paseo = fakePaseo();
  const agent = AGENT(repo);
  await rec.begin(paseo, agent, "turn-1");
  assert.equal(rec.began(agent.id, "turn-1").sha, "");
  const first = await commit(repo, "a.txt", "hello\n", "Initial commit");
  const second = await commit(repo, "b.txt", "world\n", "Second");
  const records = await rec.end(paseo, agent, "turn-1");
  assert.deepEqual(records.map((r) => r.sha).sort(), [first, second].sort());
  assert.equal((await store.records()).length, 2);
});

test("commits that came in with a checkout, dated before the turn, are not the turn's", async () => {
  const repo = await makeRepo();
  git(repo, "checkout", "-q", "-b", "old");
  await commit(repo, "old.txt", "from last year\n", "Made last year", { GIT_AUTHOR_DATE: "2025-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2025-01-01T00:00:00Z" });
  git(repo, "checkout", "-q", "main");
  const { rec } = recorder();
  const paseo = fakePaseo();
  const agent = AGENT(repo);
  await rec.begin(paseo, agent, "turn-1");
  git(repo, "checkout", "-q", "old");
  assert.deepEqual(await rec.end(paseo, agent, "turn-1"), [], "HEAD moved, but to a commit the turn didn't make");
});

test("a turn is credited with at most 50 commits", async () => {
  const repo = await makeRepo();
  const { rec } = recorder();
  const paseo = fakePaseo();
  const agent = AGENT(repo);
  await rec.begin(paseo, agent, "turn-1");
  // 53 empty commits in one go: fast-import writes them without running git 53 times.
  const now = Math.floor(Date.now() / 1000);
  const stream = Array.from({ length: 53 }, (_, i) => {
    const message = `Empty ${i}`;
    const from = i === 0 ? "from refs/heads/main^0\n" : "";
    return `commit refs/heads/main\ncommitter T <t@t> ${now} +0000\ndata ${message.length}\n${message}\n${from}\n`;
  }).join("");
  execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input: stream });
  git(repo, "reset", "-q", "--hard");
  const records = await rec.end(paseo, agent, "turn-1");
  assert.equal(records.length, S.MAX_COMMITS);
  // Empty commits have no change to fingerprint.
  assert.ok(records.every((r) => r.patch === ""));
});

test("two threads in one folder at once: each credited commit says it can't be sure", async () => {
  const repo = await makeRepo();
  const { rec, store } = recorder();
  const paseo = fakePaseo();
  const a = AGENT(repo, { id: "agent-a", title: "Thread A" });
  const b = AGENT(repo, { id: "agent-b", title: "Thread B" });
  await rec.begin(paseo, a, "turn-1");
  await rec.begin(paseo, b, "turn-1");
  const c = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Somebody's commit");
  await rec.end(paseo, a, "turn-1");
  await rec.end(paseo, b, "turn-1");
  const records = await store.records();
  assert.equal(records.length, 2);
  assert.ok(records.every((r) => r.shared === true && r.sha === c));
  const answer = await W.whyFor(repo, "a.txt", 4, depsOf(store));
  assert.match(answer.text, /Several threads were working in this folder at the time/);
  assert.match(answer.text, /Thread A/);
  assert.match(answer.text, /Thread B/);
  assert.equal(answer.thread.shared, true);
});

// ── Git notes ──
test("a git note is written only when asked, locally, under refs/notes/faro", async () => {
  const repo = await makeRepo();
  const paseo = fakePaseo({ ask: "Add the fourth line" });

  const plain = recorder();
  await plain.rec.begin(paseo, AGENT(repo), "turn-1");
  const c1 = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Without a note");
  await plain.rec.end(paseo, AGENT(repo), "turn-1");
  assert.equal(git(repo, "for-each-ref", "refs/notes/"), "", "nothing was added to the repository");

  const noted = recorder({ provenance: true, provenanceNotes: true });
  await noted.rec.begin(paseo, AGENT(repo), "turn-1");
  const c2 = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\nfive\n", "With a note");
  await noted.rec.end(paseo, AGENT(repo), "turn-1");
  const note = git(repo, "notes", "--ref=faro", "show", c2);
  assert.match(note, /Made in a Faro thread: "Fix the auth redirect" \(claude-sonnet-5-5\)/);
  assert.match(note, /Asked: Add the fourth line/);
  assert.match(git(repo, "for-each-ref", "refs/notes/"), /refs\/notes\/faro/);
  assert.throws(() => git(repo, "notes", "--ref=faro", "show", c1), "the earlier commit has none");
});

// ── The tool and the refusals ──
test("faro_why refuses a path outside the project, and a file git doesn't know", async () => {
  const repo = await makeRepo();
  const { store } = recorder();
  const deps = depsOf(store);
  const outside = ["../secret.txt", "..\\secret.txt", "src/../../secret.txt", "/etc/passwd", "C:\\Windows\\win.ini", "//server/share/x", "a.txt\n--output=x"];
  for (const path of outside) {
    const r = await W.whyFor(repo, path, 1, deps);
    assert.equal(r.ok, false, path);
    assert.match(r.text, /outside this project/, path);
    assert.equal((await W.whyFor(repo, path, null, deps)).ok, false, path);
  }
  const tool = W.whyTool({ ...deps, enabled: async () => true });
  assert.equal(tool.name, "faro_why");
  const refused = await tool.execute({ path: "../x", line: 2 }, { agent: { cwd: repo } });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /outside this project/);

  await put(repo, "new.txt", "untracked\n");
  const untracked = await W.whyFor(repo, "new.txt", 1, deps);
  assert.equal(untracked.ok, false);
  assert.match(untracked.text, /no history for new\.txt/);
  const past = await W.whyFor(repo, "a.txt", 99, deps);
  assert.equal(past.ok, false);
  assert.match(past.text, /fewer than 99 lines/);

  // A line changed since the last commit is not committed yet.
  await put(repo, "a.txt", "one\nCHANGED\nthree\n");
  const dirty = await W.whyFor(repo, "a.txt", 2, deps);
  assert.equal(dirty.ok, true);
  assert.match(dirty.text, /isn't committed yet/);
  assert.equal(dirty.commit, null);

  // Not a repository at all.
  const plain = await tmp("notrepo");
  await put(plain, "x.txt", "x\n");
  const none = await W.whyFor(plain, "x.txt", 1, deps);
  assert.equal(none.ok, false);
  assert.match(none.text, /isn't a git repository|Couldn't read|no history/);
});

test("the tool follows the setting: off, it says so", async () => {
  const repo = await makeRepo();
  const { store } = recorder();
  let on = true;
  const tool = W.whyTool({ ...depsOf(store), enabled: async () => on });
  const first = await tool.execute({ path: "a.txt", line: 1 }, { agent: { cwd: repo } });
  assert.ok(!first.isError);
  assert.match(first.text, /a\.txt:1 was last changed by/);
  on = false;
  assert.match((await tool.execute({ path: "a.txt", line: 1 }, { agent: { cwd: repo } })).text, /turned off/);
  assert.match(W.WHY_NOTE, /faro_why/);
});

test("secrets in a commit subject or an ask never reach the answer", async () => {
  const repo = await makeRepo();
  const { store, rec } = recorder();
  const paseo = fakePaseo({ ask: "Rotate AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY and redeploy" });
  await rec.begin(paseo, AGENT(repo), "turn-1");
  await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Use ghp" + "_abcdefghijklmnopqrstuvwxyz0123456789");
  await rec.end(paseo, AGENT(repo), "turn-1");
  const answer = await W.whyFor(repo, "a.txt", 4, depsOf(store));
  assert.ok(!answer.text.includes("ghp_abc"), answer.text);
  assert.ok(!answer.text.includes("wJalrXUtn"), answer.text);
  assert.match(answer.text, /\[key\]/);
  const file = JSON.stringify(await store.records());
  assert.ok(!file.includes("wJalrXUtn") && !file.includes("ghp_abc"), "and none is stored");
});

// ── The wiring ──
test("the wiring answers both RPCs, records on the turn hooks whatever the outcome, and lets go on dispose", async () => {
  const repo = await makeRepo();
  const handlers = new Map();
  const hooks = new Map();
  const server = {
    handle: (rpc, fn) => void handlers.set(rpc.name, fn),
    addHook: (name, fn) => {
      hooks.set(name, fn);
      return () => hooks.delete(name);
    },
  };
  const store = new P.ProvStore();
  const wire = P.registerProvenance(server, { values: async () => VALUES, store, memory: memoryOf([]) });
  assert.deepEqual([...handlers.keys()].sort(), ["faro.why.commits", "faro.why.line"]);
  for (const name of ["agent.turn.before", "agent.turn.after", "agent.archive.after"]) assert.ok(hooks.has(name), name);
  assert.deepEqual(wire.tools().map((t) => t.name), ["faro_why"]);

  const paseo = fakePaseo({ ask: "Add a fourth line" });
  const agent = AGENT(repo);
  await hooks.get("agent.turn.before")({ agent, turnId: "turn-1" }, { paseo });
  const sha = await commit(repo, "a.txt", "one\ntwo\nthree\nfour\n", "Fourth line");
  // A turn that failed or was canceled still made its commits; the end hook doesn't wait for the reading.
  await hooks.get("agent.turn.after")({ agent, turnId: "turn-1", outcome: { kind: "failed", error: { message: "x" } } }, { paseo });
  for (let i = 0; i < 100 && !(await store.records()).length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await store.records()).length, 1);

  const line = await handlers.get("faro.why.line")({ cwd: repo, path: "a.txt", line: 4 });
  assert.equal(line.ok, true);
  assert.equal(line.commit, sha.slice(0, 7));
  assert.equal(line.thread.title, "Fix the auth redirect");
  assert.match(line.text, /Fourth line/);
  const refused = await handlers.get("faro.why.line")({ cwd: repo, path: "../../etc/passwd" });
  assert.equal(refused.ok, false);
  const rows = await handlers.get("faro.why.commits")({ cwd: repo, hashes: [sha.slice(0, 7)] });
  assert.equal(rows.items[0].thread.agentId, "agent-1");
  assert.equal(rows.items[0].hash, sha.slice(0, 7));

  // An archived thread's pending start is dropped.
  await hooks.get("agent.turn.before")({ agent, turnId: "turn-2" }, { paseo });
  assert.ok(wire.recorder.began(agent.id, "turn-2"));
  await hooks.get("agent.archive.after")({ agent });
  assert.equal(wire.recorder.began(agent.id, "turn-2"), undefined);
  wire.dispose();
  assert.equal(hooks.size, 0);
});
