import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const P = await load("/shared/profile.ts");
const PC = await load("/shared/profile-contracts.ts");
const SP = await load("/server/profile.ts");
const { ES_PROFILE } = await load("/client/i18n/profile.ts");

// Fabricated timelines. Times are seconds from the start of the turn; a call is a running row and an end row with one `callId`.
const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const row = (s, item) => ({ timestamp: iso(s), item });
const user = (s) => row(s, { type: "user_message", text: "go" });
const think = (s) => row(s, { type: "reasoning", text: "hmm" });
const say = (s) => row(s, { type: "assistant_message", text: "done" });
const call = (a, b, id, detail, name = "tool", extra = {}, status = "completed") => [
  row(a, { type: "tool_call", callId: id, name, status: "running", detail, ...extra }),
  row(b, { type: "tool_call", callId: id, name, status, detail, ...extra }),
];
const sh = (command) => ({ type: "shell", command });
const read = (filePath, more = {}) => ({ type: "read", filePath, ...more });
const sum = (ms) => Object.values(ms).reduce((a, b) => a + b, 0);
const zero = { check: 0, command: 0, read: 0, edit: 0, web: 0, agents: 0, waiting: 0, thinking: 0 };

// ── A turn split by kind of work; the parts add up to the turn ──
{
  const turn = [
    user(0),
    think(2),
    ...call(3, 5, "r1", read("/w/src/a.ts")),
    ...call(10, 12, "e1", { type: "edit", filePath: "/w/src/a.ts" }),
    ...call(20, 80, "t1", sh("npm test")),
    say(90),
  ];
  const p = P.profileOf(turn, { turnId: "t-1" });
  assert.equal(p.v, 1);
  assert.equal(p.totalMs, 90_000);
  assert.deepEqual(p.ms, { ...zero, check: 60_000, read: 2000, edit: 2000, thinking: 26_000 });
  assert.equal(sum(p.ms), p.totalMs, "the kinds add up to the turn");
  assert.equal(p.calls, 3);
  assert.equal(p.checks, 1);
  assert.equal(p.checkWhat, "npm test");
  assert.equal(p.turnId, "t-1");
  assert.equal(p.at, iso(90));
  assert.deepEqual(p.sinks, [], "one two-minute-or-less run is nothing to say");
  // Plain JSON: it goes on the agent as it is.
  assert.deepEqual(JSON.parse(JSON.stringify(p)), p);
  // Faro's own cards arrive after the turn and are not the agent's time; rows with no time or no item are skipped; numbers are times too.
  const noisy = [...turn, row(3600, { type: "plugin", kind: "faro-evidence", data: {} }), { item: { type: "reasoning" } }, { timestamp: iso(5), item: null }, { timestamp: "soon", item: { type: "reasoning" } }];
  assert.deepEqual(P.profileOf(noisy).ms, p.ms);
  assert.equal(P.profileOf(turn.map((e) => ({ ...e, timestamp: Date.parse(e.timestamp) }))).totalMs, 90_000);
  // Order in the list doesn't matter, the times do.
  assert.deepEqual(P.profileOf([...turn].reverse()).ms, p.ms);
}

// ── Parallel calls count once: the wall time, not the sum ──
{
  const turn = [
    user(0),
    think(2),
    ...call(10, 50, "r1", read("/w/a.ts")),
    ...call(20, 60, "r2", read("/w/b.ts")),
    ...call(40, 100, "t1", sh("npm test")),
    say(110),
  ];
  const p = P.profileOf(turn);
  // The reads together are 10 s to 60 s, but 40 s to 60 s is also the check: the check says more.
  assert.deepEqual(p.ms, { ...zero, check: 60_000, read: 30_000, thinking: 20_000 });
  assert.equal(sum(p.ms), 110_000);
  // Two identical reads at once are one stretch.
  const twin = P.profileOf([user(0), think(1), think(2), ...call(10, 40, "a", read("/w/a.ts")), ...call(10, 40, "b", read("/w/b.ts")), say(50)]);
  assert.equal(twin.ms.read, 30_000);
}

// ── Waiting for you: from the request to the answer, whatever else was going on ──
{
  const turn = [user(0), think(5), think(50), ...call(100, 400, "g1", sh("git push origin main")), say(410)];
  const waits = [{ from: T0 + 100_000, to: T0 + 280_000 }];
  const p = P.profileOf(turn, { waits });
  assert.deepEqual(p.ms, { ...zero, waiting: 180_000, command: 120_000, thinking: 110_000 });
  assert.equal(sum(p.ms), 410_000);
  // The command's own time leaves out the wait: it took two minutes, not five, so it is no "very long command".
  assert.deepEqual(p.sinks, [{ kind: "waiting", n: 1, ms: 180_000, what: null }]);
  assert.equal(P.sinkText(p.sinks[0], p.totalMs), "Waited 3 min for your answer");
  // Without the hooks' waits the same turn is five minutes of command, and that is.
  const blind = P.profileOf(turn);
  assert.equal(blind.ms.command, 300_000);
  assert.equal(blind.ms.waiting, 0);
  assert.deepEqual(blind.sinks, [{ kind: "long", n: 1, ms: 300_000, what: "git push origin main" }]);
  // A wait that began before the turn or ran past it counts from or to the edge; waits that overlap are one.
  const edges = P.profileOf([user(0), think(5), think(10), ...call(20, 60, "x", sh("sleep 40")), say(70)], {
    waits: [{ from: T0 - 50_000, to: T0 + 20_000 }, { from: T0 + 10_000, to: T0 + 30_000 }, { from: T0 + 65_000, to: T0 + 999_000 }, { from: T0 + 80_000, to: T0 + 70_000 }],
  });
  assert.equal(edges.ms.waiting, 30_000 + 5_000, "0 to 30 s merged, and 65 to 70 s");
  assert.equal(sum(edges.ms), 70_000);
  // A check that is waited on is waiting while it is.
  const mid = P.profileOf([user(0), think(2), think(3), ...call(10, 70, "t", sh("npm test")), say(80)], { waits: [{ from: T0 + 30_000, to: T0 + 50_000 }] });
  assert.equal(mid.ms.check, 40_000);
  assert.equal(mid.ms.waiting, 20_000);
}

// ── The same tests again and again ──
const series = ({ n, len, command = "npm test", gap = 5, commands = null }) => {
  const rows = [user(0)];
  let at = 10;
  for (let i = 0; i < n; i++) {
    rows.push(...call(at, at + len, `s${i}`, sh(commands ? commands[i % commands.length] : command)), think(at + len + 1));
    at += len + gap + 20;
  }
  rows.push(say(at));
  return rows;
};
{
  const p = P.profileOf(series({ n: 6, len: 120, command: "cd app && npm test 2>&1 | tail -20", gap: 5 }));
  // Six two-minute runs, each followed by 25 s: 6 * 120 s = 12 min of a 14 min 50 s turn.
  assert.equal(p.ms.check, 720_000);
  assert.equal(p.checks, 6);
  assert.equal(p.checkWhat, "npm test", "the check without its cd and its pipe");
  assert.deepEqual(p.sinks, [{ kind: "tests", n: 6, ms: 720_000, what: null }]);
  assert.equal(P.durText(p.totalMs), "15 min");
  assert.equal(P.sinkText(p.sinks[0], p.totalMs), "Ran the tests 6 times (12 min of 15)");
  // Other checks than tests are "the checks".
  const builds = P.profileOf(series({ n: 6, len: 120, commands: ["tsc --noEmit", "npm run lint", "npm run build"] }));
  assert.equal(builds.sinks[0].kind, "checks");
  assert.match(P.sinkText(builds.sinks[0], builds.totalMs), /^Ran the checks 6 times \(12 min of /);
  // Under the thresholds: two runs, short runs, or a small part of a long turn.
  assert.deepEqual(P.profileOf(series({ n: 2, len: 120 })).sinks, [], "twice is ordinary: before the fix and after");
  assert.deepEqual(P.profileOf(series({ n: 3, len: 10 })).sinks, [], "30 s of checks");
  const long = series({ n: 4, len: 100 });
  long.pop();
  long.push(say(3600));
  assert.deepEqual(P.profileOf(long).sinks, [], "400 s of an hour is not a sink");
}

// ── The same file read again with nothing changed ──
{
  const big = "C:\\w\\src\\big.ts";
  const reads = (n, more = () => ({})) => Array.from({ length: n }, (_, i) => call(5 + i * 8, 6 + i * 8, `r${i}`, read(big, more(i)))).flat();
  const turn = (middle) => [user(0), ...middle, ...call(50, 70, "t", sh("npm test")), say(75)];
  const p = P.profileOf(turn(reads(5)));
  assert.deepEqual(p.sinks, [{ kind: "reads", n: 5, ms: 5000, what: "src/big.ts" }]);
  assert.equal(P.sinkText(p.sinks[0], p.totalMs), "Read src/big.ts 5 times");
  assert.equal(P.profileOf(turn(reads(3))).sinks.length, 0, "three is not worth a line");
  // An edit to the file in between: it is new to the agent, so reading it again is not waste.
  const edited = [...reads(2), ...call(20, 21, "e", { type: "edit", filePath: big }), ...call(22, 23, "x1", read(big)), ...call(24, 25, "x2", read(big)), ...call(26, 27, "x3", read(big))];
  assert.equal(P.profileOf(turn(edited)).sinks.length, 0);
  // Different parts of a big file are different reads.
  assert.equal(P.profileOf(turn(reads(5, (i) => ({ offset: i * 200, limit: 200 })))).sinks.length, 0);
  // Backslashes or slashes, the same file.
  const mixed = [...reads(2), ...call(30, 31, "m1", read("C:/w/src/big.ts")), ...call(32, 33, "m2", read("C:/w/src/big.ts"))];
  assert.deepEqual(P.profileOf(turn(mixed)).sinks, [{ kind: "reads", n: 4, ms: 4000, what: "src/big.ts" }]);
}

// ── The same command, not a check, again and again ──
{
  const rows = [user(0), think(2)];
  for (let i = 0; i < 4; i++) rows.push(...call(20 + i * 60, 45 + i * 60, `d${i}`, sh("docker compose up -d")), think(50 + i * 60));
  rows.push(say(300));
  const p = P.profileOf(rows);
  assert.equal(p.ms.command, 100_000);
  assert.deepEqual(p.sinks, [{ kind: "same", n: 4, ms: 100_000, what: "docker compose up -d" }]);
  assert.equal(P.sinkText(p.sinks[0], p.totalMs), "The same command 4 times: docker compose up -d");
  // Three times is not.
  assert.deepEqual(P.profileOf(rows.filter((e) => !/d3/.test(e.item.callId ?? ""))).sinks, []);
}

// ── One command that took very long, and secrets masked ──
{
  const secret = "sk-" + "ant-api03-" + "x".repeat(24);
  const rows = [user(0), think(2), think(3), ...call(60, 360, "m1", sh(`API_TOKEN=${secret} node scripts/migrate.js`)), say(400)];
  const p = P.profileOf(rows);
  assert.equal(p.ms.command, 300_000);
  assert.equal(p.sinks.length, 1);
  assert.equal(p.sinks[0].kind, "long");
  assert.equal(p.sinks[0].what, "API_TOKEN=[redacted] node scripts/migrate.js");
  assert.ok(!JSON.stringify(p).includes("xxxxxxxx"), "the secret is in nothing that is kept");
  assert.equal(P.sinkText(p.sinks[0], p.totalMs), "One command took 5 min: API_TOKEN=[redacted] node scripts/migrate.js");
  // A long command is cut to a line.
  const wide = P.profileOf([user(0), think(2), think(3), ...call(60, 360, "m1", sh(`node ${"a".repeat(200)}.js`)), say(400)]);
  assert.ok(wide.sinks[0].what.length <= 60);
  // Under three minutes, or under 30% of the turn, is not "very long".
  assert.deepEqual(P.profileOf([user(0), think(2), think(3), ...call(60, 150, "m1", sh("node a.js")), say(200)]).sinks, []);
  assert.deepEqual(P.profileOf([user(0), think(2), think(3), ...call(60, 200, "m1", sh("node a.js")), say(900)]).sinks, []);
}

// ── At most three, the biggest first ──
{
  const rows = [user(0)];
  for (let i = 0; i < 4; i++) rows.push(...call(20 + i * 120, 110 + i * 120, `t${i}`, sh("npm test")), think(115 + i * 120));
  for (let i = 0; i < 5; i++) rows.push(...call(500 + i * 60, 540 + i * 60, `d${i}`, sh("docker compose up -d")), think(545 + i * 60));
  for (let i = 0; i < 4; i++) rows.push(...call(800 + i * 2, 801 + i * 2, `r${i}`, read("/w/src/big.ts")));
  rows.push(say(1200));
  const waits = [{ from: T0 + 900_000, to: T0 + 1_100_000 }];
  const p = P.profileOf(rows, { waits });
  assert.deepEqual(
    p.sinks.map((s) => [s.kind, s.ms]),
    [["tests", 360_000], ["same", 200_000], ["waiting", 200_000]],
    "tests first; same beats waiting on the tie by count; the reads are the fourth and are left out",
  );
  assert.equal(p.sinks.length, P.MAX_SINKS);
}

// ── No profile ──
{
  const turn = (end, ...more) => [user(0), think(1), think(2), ...more, say(end)];
  assert.equal(P.profileOf([]), null);
  assert.equal(P.profileOf([user(0)]), null);
  assert.equal(P.profileOf(turn(25, ...call(5, 20, "a", sh("npm test")))), null, "25 s");
  assert.equal(P.profileOf(turn(29.9, ...call(5, 20, "a", sh("npm test")))), null);
  assert.notEqual(P.profileOf(turn(30, ...call(5, 20, "a", sh("npm test")))), null, "30 s is the first that has one");
  // Too few items.
  assert.equal(P.profileOf([user(0), ...call(5, 50, "a", sh("npm test")), say(60)]), null);
  assert.equal(P.profileOf([user(0), think(10), say(60)]), null);
  // Left open for hours: nobody worked on it.
  assert.equal(P.profileOf(turn(6 * 3600 + 1)), null);
  assert.notEqual(P.profileOf(turn(6 * 3600, ...call(5, 20, "a", sh("npm test")))), null);
  // Calls that never say when they began would read as all thinking: better nothing.
  const bare = turn(60, row(10, { type: "tool_call", callId: "a", name: "Bash", status: "completed", detail: sh("npm test") }), row(20, { type: "tool_call", callId: "b", name: "Read", status: "completed", detail: read("/w/a.ts") }));
  assert.equal(P.profileOf(bare), null);
  // ...unless the call says how long it took.
  const timed = turn(60, row(20, { type: "tool_call", callId: "w", name: "WebSearch", status: "completed", detail: { type: "search", toolName: "web_search", query: "x", durationMs: 8000 } }));
  assert.equal(P.profileOf(timed).ms.web, 8000);
  assert.equal(P.profileOf(timed).ms.thinking, 52_000);
  // A chat with no calls at all is a profile of thinking and writing.
  assert.deepEqual(P.profileOf(turn(60, think(30))).ms, { ...zero, thinking: 60_000 });
  // A call still running when the next thing happened lasted until then.
  const orphan = P.profileOf(turn(40, row(10, { type: "tool_call", callId: "dev", name: "Bash", status: "running", detail: sh("npm run dev") }), think(30)));
  assert.equal(orphan.ms.command, 20_000);
  // A call that failed or was canceled still took its time; a plan or a note is not a kind of work.
  assert.equal(P.profileOf(turn(60, ...call(10, 40, "f", sh("make ship"), "Bash", {}, "failed"))).ms.command, 30_000);
  assert.equal(P.profileOf(turn(60, ...call(10, 40, "p", { type: "plan", text: "do it" }))).ms.thinking, 60_000);
}

// ── What each call is ──
{
  const catOf = (detail, { name = "tool", input, checks } = {}) => {
    const p = P.profileOf([user(0), think(2), think(3), ...call(10, 50, "x", detail, name, input ? { input } : {}), say(55)], { checks });
    const hit = Object.entries(p.ms).find(([k, v]) => k !== "thinking" && v === 40_000);
    return hit ? hit[0] : "none";
  };
  const shell = [
    ["npm test", "check"],
    ["pnpm run build", "check"],
    ["cd app && npm run build 2>&1 | tail -20", "check"],
    ["npx vitest run", "check"],
    ["node --test tests/*.test.mjs", "check"],
    ["cargo test -q", "check"],
    ["pytest -x", "check"],
    ["timeout 600 pytest -q", "check"],
    ["FOO=1 npm test", "check"],
    ["sudo npm test", "check"],
    ['bash -c "npm test"', "check"],
    ["cmd /c npm test", "check"],
    ['pwsh -Command "npm test"', "check"],
    ["git status && npm test", "check"],
    ["cat src/a.ts | head -50", "read"],
    ["rg -n foo src", "read"],
    ["git status", "read"],
    ["git -C app log --oneline -5", "read"],
    ["git diff --stat", "read"],
    ["ls -la", "read"],
    ["find . -name '*.ts'", "read"],
    ["sed -n '1,20p' a.ts", "read"],
    ["Get-Content a.txt", "read"],
    ["cd app && ls", "read"],
    ['bash -c "cat a.ts"', "read"],
    ['grep -rn "npm test" docs', "read"],
    ['git commit -m "fix npm test"', "command"],
    ["git push", "command"],
    ["find . -name x -delete", "command"],
    ["sed -i s/a/b/ f.ts", "command"],
    ["docker compose up -d", "command"],
    ["npm install", "command"],
    ["node scripts/gen.js", "command"],
    ["sleep 30", "command"],
    ["cat a.ts && npm install", "command"],
    ["echo hi", "command"],
  ];
  for (const [command, want] of shell) assert.equal(catOf(sh(command)), want, command);
  // The project's own check is a check, whatever it is called.
  assert.equal(catOf(sh("./scripts/ci.sh --fast 2>&1 | tail -5")), "command");
  assert.equal(catOf(sh("./scripts/ci.sh --fast 2>&1 | tail -5"), { checks: ["./scripts/ci.sh --fast"] }), "check");
  assert.equal(catOf(sh("pnpm e2e --headed"), { checks: ["pnpm test && pnpm e2e"] }), "check");
  assert.equal(catOf(sh("pnpm e2e-other"), { checks: ["pnpm test && pnpm e2e"] }), "command", "a prefix of a word is not the command");
  // By what the provider says the call did.
  assert.equal(catOf(read("/w/a.ts")), "read");
  assert.equal(catOf({ type: "edit", filePath: "/w/a.ts" }), "edit");
  assert.equal(catOf({ type: "write", filePath: "/w/a.ts" }), "edit");
  assert.equal(catOf({ type: "search", toolName: "grep", query: "x" }), "read");
  assert.equal(catOf({ type: "search", toolName: "glob", query: "x" }), "read");
  assert.equal(catOf({ type: "search", toolName: "web_search", query: "x" }), "web");
  assert.equal(catOf({ type: "search", query: "x", webResults: [{ title: "a", url: "https://a.test" }] }), "web");
  assert.equal(catOf({ type: "fetch", url: "https://a.test" }), "web");
  assert.equal(catOf({ type: "sub_agent", description: "x", log: "" }), "agents");
  assert.equal(catOf({ type: "worktree_setup", worktreePath: "/w", branchName: "b", log: "", commands: [] }), "command");
  assert.equal(catOf({ type: "plan", text: "x" }), "none");
  assert.equal(catOf({ type: "plain_text", label: "x" }), "none");
  // And, with nothing Faro reads, by its name.
  const named = [
    ["mcp__faro__faro_result", "agents"],
    ["mcp__faro__faro_delegate", "agents"],
    ["Task", "agents"],
    ["mcp__paseo__create_agent", "agents"],
    ["mcp__playwright__browser_click", "web"],
    ["mcp__Claude_Browser__navigate", "web"],
    ["WebFetch", "web"],
    ["WebSearch", "web"],
    ["Edit", "edit"],
    ["MultiEdit", "edit"],
    ["apply_patch", "edit"],
    ["Read", "read"],
    ["Grep", "read"],
    ["Glob", "read"],
    ["mcp__faro__faro_recall", "read"],
    ["mcp__linear__get_issue", "command"],
  ];
  for (const [name, want] of named) assert.equal(catOf({ type: "unknown", input: {}, output: {} }, { name }), want, name);
  assert.equal(catOf({ type: "unknown", input: {}, output: {} }, { name: "Bash", input: { command: "npm test" } }), "check");
  assert.equal(catOf({ type: "unknown", input: {}, output: {} }, { name: "Bash", input: { command: "cat a.ts" } }), "read");
  assert.equal(catOf(undefined, { name: "Read" }), "read");
}

// ── Reading it back from the agent ──
{
  const turn = [user(0), think(2), ...call(10, 70, "a", sh("npm test")), say(80)];
  const p = P.profileOf(turn);
  assert.deepEqual(P.readProfile({ "faro.profile": JSON.parse(JSON.stringify(p)) }), p);
  for (const meta of [null, undefined, {}, { "faro.profile": null }, { "faro.profile": [] }, { "faro.profile": "x" }, { "faro.profile": { at: "x", totalMs: 5 } }, { "faro.profile": { at: iso(1), totalMs: 0 } }]) assert.equal(P.readProfile(meta), null);
  const odd = P.readProfile({ "faro.profile": { at: iso(1), totalMs: 5000, ms: { check: -3, read: "no", edit: 1.6 }, sinks: [{ kind: "nope", n: 1, ms: 1 }, { kind: "tests", n: -2, ms: 9.4, what: 7 }, { kind: "waiting" }, { kind: "same" }, { kind: "long" }] } });
  assert.deepEqual(odd.ms, { ...zero, edit: 2 });
  assert.deepEqual(odd.sinks, [{ kind: "tests", n: 0, ms: 9, what: null }, { kind: "waiting", n: 0, ms: 0, what: null }, { kind: "same", n: 0, ms: 0, what: null }], "an unknown kind is dropped and no more than three are read");
  assert.equal(odd.turnId, null);
}

// ── Words ──
{
  const d = P.durText;
  assert.deepEqual([0, 400, 45_000, 59_000].map(d), ["0 s", "0 s", "45 s", "59 s"]);
  assert.deepEqual([59_600, 60_000, 90_000, 120_000, 150_000, 599_000, 600_000, 725_000, 3_599_000].map(d), ["1 min", "1 min", "1 min 30 s", "2 min", "2 min 30 s", "10 min", "10 min", "12 min", "60 min"].map((x) => (x === "60 min" ? "1 h" : x)));
  assert.deepEqual([3_600_000, 3_900_000, 7_200_000, 9_000_000].map(d), ["1 h", "1 h 05 min", "2 h", "2 h 30 min"]);
  assert.deepEqual(P.ofText(240_000, 720_000), { spent: "4 min", total: "12" });
  assert.deepEqual(P.ofText(40_000, 90_000), { spent: "40 s", total: "1 min 30 s" });
  assert.deepEqual(P.ofText(3_000_000, 7_200_000), { spent: "50 min", total: "2 h" });
  assert.deepEqual([P.percentText(0, 100), P.percentText(1, 1000), P.percentText(500, 1000), P.percentText(1, 0), P.percentText(999, 1000)], ["0%", "<1%", "50%", "0%", "100%"]);
  // Sentences go through the screen's translator, with the numbers filled in.
  const es = (en, vars) => (ES_PROFILE[en] ?? en).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  assert.equal(P.sinkText({ kind: "tests", n: 6, ms: 720_000, what: null }, 890_000, es), "Ejecutó los tests 6 veces (12 min de 15)");
  assert.equal(P.sinkText({ kind: "waiting", n: 1, ms: 180_000, what: null }, 410_000, es), "Esperó 3 min tu respuesta");
  // Every sentence and name Faro says here has its Spanish.
  const said = [...Object.values(P.CATEGORY_LABEL), ...Object.values(P.SINK_WORDS), ...Object.values(P.ADVICE_WORDS)];
  for (const en of said) {
    assert.ok(en in ES_PROFILE, `Spanish for "${en}"`);
    assert.deepEqual((ES_PROFILE[en].match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), `placeholders of "${en}"`);
  }
  assert.deepEqual(P.CATEGORIES, ["check", "command", "read", "edit", "web", "agents", "waiting", "thinking"], "the order the bar reads in");
  assert.deepEqual(Object.keys(P.CATEGORY_LABEL), [...P.CATEGORIES]);
}

// ── The project's record: the last 200 turns, and the projects capped ──
const turnAt = (i, over = {}) => ({ at: iso(i * 60), ms: 1_470_000, c: { ...zero, check: 600_000, thinking: 870_000 }, runs: 5, what: "npm test", ...over });
{
  const proj = { key: "/w/app", root: "/w/app", name: "app" };
  let store = {};
  for (let i = 0; i < 205; i++) store = P.addTurn(store, proj, turnAt(i));
  assert.equal(store["/w/app"].turns.length, P.KEEP_TURNS);
  assert.equal(P.KEEP_TURNS, 200);
  assert.equal(store["/w/app"].turns[0].at, iso(5 * 60), "the oldest five fell off");
  assert.equal(store["/w/app"].turns.at(-1).at, iso(204 * 60));
  // Sixty projects; the one whose newest turn is oldest goes first.
  let many = {};
  for (let i = 0; i < 61; i++) many = P.addTurn(many, { key: `/w/p${i}`, root: `/w/p${i}`, name: `p${i}` }, turnAt(i));
  assert.equal(Object.keys(many).length, P.KEEP_PROJECTS);
  assert.ok(!("/w/p0" in many));
  assert.ok("/w/p60" in many);
  // The record goes to disk as lists and comes back the same; it reads what a hand-edited or older file has.
  const round = P.readStore(JSON.parse(JSON.stringify(P.storable(store))));
  assert.deepEqual(round, store);
  assert.deepEqual(JSON.parse(JSON.stringify(P.storable(store)))["/w/app"].turns[0].c, [600_000, 0, 0, 0, 0, 0, 0, 870_000]);
  assert.deepEqual(P.readStore(null), {});
  assert.deepEqual(P.readStore("x"), {});
  assert.deepEqual(P.readStore([]), {});
  const junk = P.readStore({
    a: { root: "/a", name: "a", turns: [{ at: iso(0), ms: 60_000, c: [1, 2, 3, 4, 5, 6, 7, 8], runs: 2, what: "npm test" }, { at: "bad", ms: 1 }, null, { at: iso(1), ms: -5 }, { at: iso(2), ms: 7 * 3_600_000 }, { at: iso(3), ms: 5000, c: { read: 5 } }] },
    b: "no",
    c: { turns: [] },
    d: { turns: [{ at: iso(0), ms: 9000 }] },
  });
  assert.deepEqual(Object.keys(junk).sort(), ["a", "d"]);
  assert.deepEqual(junk.a.turns[0], { at: iso(0), ms: 60_000, c: { check: 1, command: 2, read: 3, edit: 4, web: 5, agents: 6, waiting: 7, thinking: 8 }, runs: 2, what: "npm test" });
  assert.equal(junk.a.turns.length, 2, "a turn over six hours and ones with no time are not kept");
  assert.equal(junk.d.root, "d", "a project with no folder is its key");
  // A turn as the record keeps it.
  const prof = P.profileOf(series({ n: 6, len: 120, command: "npm test" }));
  assert.deepEqual(P.recordOf(prof), { at: prof.at, ms: prof.totalMs, c: prof.ms, runs: 6, what: "npm test" });
}

// ── Advice: only when the numbers clearly support it ──
{
  const base = (n = 10, over = {}) => Array.from({ length: n }, (_, i) => turnAt(i, over));
  const advice = P.adviceOf(base(), false);
  assert.deepEqual(advice, { kind: "check", share: 41, runMs: 120_000, runs: 5, savedMs: 360_000, what: "npm test" });
  assert.equal(
    P.adviceText(advice),
    "Agents here spend 41% of their time running npm test, which takes 2 min, 5 times a turn. A quicker `check` for agents in .faro/config.json, with this one as `fullCheck`, would save about 6 min a turn.",
  );
  assert.match(P.adviceText({ ...advice, what: null }), /^Agents here spend 41% of their time running a check that takes 2 min, 5 times a turn\./);
  // Each number has to hold.
  assert.equal(P.adviceOf(base(5), false), null, "five turns are not a pattern");
  assert.equal(P.adviceOf([...base(6, { runs: 0, c: { ...zero, thinking: 1_470_000 } }), ...base(3)], false), null, "three turns that ran the check");
  assert.equal(P.adviceOf(base(10, { c: { ...zero, check: 150_000, thinking: 1_320_000 } }), false), null, "a 30 s check is quick");
  assert.equal(P.adviceOf(base(10, { runs: 2, c: { ...zero, check: 240_000, thinking: 1_230_000 } }), false), null, "twice a turn is ordinary");
  assert.equal(P.adviceOf(base(10, { ms: 3_600_000, c: { ...zero, check: 600_000, thinking: 3_000_000 } }), false), null, "a sixth of the time is not much");
  assert.equal(P.adviceOf(base(10, { ms: 600_000, runs: 3, c: { ...zero, check: 180_000, thinking: 420_000 } }), false), null, "it would save two minutes a turn");
  assert.equal(P.adviceOf(base(), true), null, "a project that already has a fullCheck has nothing to split");
  // The time spent waiting for you is not the agents' time: 6 of 20 working minutes.
  const waited = P.adviceOf(base(10, { ms: 2_400_000, runs: 3, c: { ...zero, check: 360_000, waiting: 1_200_000, thinking: 840_000 } }), false);
  assert.deepEqual(waited, { kind: "check", share: 30, runMs: 120_000, runs: 3, savedMs: 240_000, what: "npm test" });
  // Only the newest forty turns count: it goes soon after the cause does.
  const quiet = { runs: 0, what: null, c: { ...zero, thinking: 1_470_000 } };
  assert.equal(P.adviceOf([...base(40), ...Array.from({ length: 40 }, (_, i) => turnAt(100 + i, quiet))], false), null);
  assert.notEqual(P.adviceOf([...Array.from({ length: 40 }, (_, i) => turnAt(i, quiet)), ...base(40).map((t, i) => ({ ...t, at: iso(1000 + i) }))], false), null);
  // The check named most often; none when no turn named one.
  const names = [...base(7), ...base(3, { what: "npm run verify" })];
  assert.equal(P.adviceOf(names, false).what, "npm test");
  assert.equal(P.adviceOf(base(10, { what: null }), false).what, null);
  // A project's summary: its turns summed, and its advice.
  const s = P.summarize("/w/app", { root: "/w/app", name: "app", turns: base(10) }, false);
  assert.equal(s.turns, 10);
  assert.equal(s.totalMs, 14_700_000);
  assert.deepEqual(s.ms, { ...zero, check: 6_000_000, thinking: 8_700_000 });
  assert.equal(s.last, iso(9 * 60));
  assert.equal(s.advice.share, 41);
  assert.equal(P.summarize("/w/app", { root: "/w/app", name: "app", turns: base(10) }, true).advice, null);
  // And the contract takes it as it is.
  PC.profileProjects.output.parse({ projects: [s], turns: 10 });
}

// ── The record on disk: atomic, capped, tolerant ──
{
  const dir = await mkdtemp(join(tmpdir(), "faro-profile-"));
  try {
    const file = join(dir, "faro-profile.json");
    const proj = { key: "/w/app", root: "/w/app", name: "app" };
    const a = new SP.Profiles();
    await a.enable(file);
    assert.deepEqual(a.entries(), []);
    for (let i = 0; i < 205; i++) a.add(proj, turnAt(i));
    assert.equal(a.turns(), 200);
    await a.flush();
    const disk = JSON.parse(await readFile(file, "utf8"));
    assert.equal(disk.v, 1);
    assert.equal(disk.projects["/w/app"].turns.length, 200);
    assert.equal(disk.projects["/w/app"].turns[0].c.length, 8, "each turn's times are one short list");
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), [], "written whole, no temp file left");
    // A second daemon run reads it; what it added before the read finished comes after.
    const b = new SP.Profiles();
    b.add(proj, turnAt(300));
    await b.enable(file);
    assert.equal(b.turns(), 200);
    assert.equal(b.entries()[0][1].turns.at(-1).at, iso(300 * 60));
    // Forgetting one project writes the others as they were.
    b.add({ key: "/w/other", root: "/w/other", name: "other" }, turnAt(400));
    assert.deepEqual(b.entries().map(([k]) => k), ["/w/other", "/w/app"], "the project used last first");
    assert.equal(b.forget("/w/other"), true);
    assert.equal(b.forget("/w/other"), false);
    await b.flush();
    assert.deepEqual(Object.keys(JSON.parse(await readFile(file, "utf8")).projects), ["/w/app"]);
    // Junk on disk starts from here instead of failing.
    await writeFile(file, "{ not json");
    const c = new SP.Profiles();
    await c.enable(file);
    c.add(proj, turnAt(1));
    assert.equal(c.turns(), 1);
    await writeFile(file, JSON.stringify({ v: 1, projects: { x: "no", y: { turns: [{ at: "x" }] } } }));
    const d = new SP.Profiles();
    await d.enable(file);
    assert.equal(d.turns(), 0);
    for (const x of [a, b, c, d]) x.reset();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── The hooks: a turn ends and its profile is written, with the waits the permission hooks saw ──
{
  const handlers = new Map();
  const rpcs = new Map();
  const server = {
    addHook(name, fn) {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
      return () => handlers.set(name, (handlers.get(name) ?? []).filter((x) => x !== fn));
    },
    handle(contract, fn) {
      rpcs.set(contract.name, fn);
    },
  };
  let wireRef = null;
  const fire = async (name, payload, ctx) => {
    for (const fn of handlers.get(name) ?? []) await fn(payload, ctx);
    // The profile is read and written behind the hook.
    if (name === "agent.turn.after") await wireRef?.settled();
  };
  let clock = T0;
  const writes = [];
  const asked = [];
  let entries = [];
  const paseo = {
    agents: {
      ref: () => ({
        setMetadata: async (patch) => void writes.push(patch),
        timeline: {
          refetch: async (opts) => {
            asked.push(opts);
            return { entries };
          },
        },
      }),
    },
  };
  const ctx = { paseo };
  const agent = (o = {}) => ({ id: "a1", provider: "claude", cwd: "/w/app", background: false, parentAgentId: null, title: "t", workspaceId: null, metadata: {}, ...o });
  const tagged = (list, turnId) => list.map((e) => ({ ...e, turnId }));
  let setting = { profile: true };
  const store = new SP.Profiles();
  const wire = SP.registerProfile(server, {
    values: async () => setting,
    plainChat: (cwd) => cwd.includes("chats"),
    store,
    now: () => clock,
    project: async () => ({ project: "/w/app", root: "/w/app" }),
    checks: async () => ["make verify"],
    hasFullCheck: async () => false,
  });
  wireRef = wire;
  const last = () => writes.at(-1)?.["faro.profile"];
  const turnWith = (...more) => [user(0), think(5), think(50), ...more, say(410)];
  const waited = turnWith(...call(100, 400, "g1", sh("git push origin main")));

  // The agent asked at 100 s and was answered at 280 s: three minutes of the 6 min 50 s were yours.
  await fire("agent.turn.before", { agent: agent(), turnId: "t1" }, ctx);
  clock = T0 + 100_000;
  await fire("agent.permission.before", { agent: agent(), request: { id: "r1" } }, ctx);
  clock = T0 + 280_000;
  await fire("agent.permission.after", { agent: agent(), requestId: "r1", resolution: {} }, ctx);
  clock = T0 + 410_000;
  entries = tagged(waited, "t1");
  await fire("agent.turn.after", { agent: agent(), turnId: "t1", outcome: { kind: "completed" } }, ctx);
  assert.equal(last().ms.waiting, 180_000);
  assert.equal(last().ms.command, 120_000);
  assert.equal(last().turnId, "t1");
  assert.deepEqual(last().sinks.map((s) => s.kind), ["waiting"]);
  // It read the canonical projection (the default folds a call's running and end updates into one) and the whole turn.
  assert.deepEqual(asked.at(-1), { direction: "tail", limit: 1, wholeTurns: true, projection: "canonical" });
  assert.equal(store.turns(), 1);
  assert.deepEqual((await wire.projects()).map((p) => [p.project, p.name, p.turns]), [["/w/app", "app", 1]]);

  // What Settings reads, and forgetting a project's record.
  const listed = await rpcs.get(PC.profileProjects.name)({}, ctx);
  PC.profileProjects.output.parse(listed);
  assert.equal(listed.projects[0].advice, null, "one turn suggests nothing");
  assert.equal(listed.turns, 1);

  // Only this turn's entries: the older turn's rows in the same read are left out.
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent(), turnId: "t2" }, ctx);
  entries = [...tagged([user(0), think(1), ...call(2, 3000, "old", sh("npm test")), say(3100)], "t0"), ...tagged(turnWith(...call(100, 160, "n1", sh("make verify"))), "t2")];
  clock = T0 + 410_000;
  await fire("agent.turn.after", { agent: agent(), turnId: "t2", outcome: { kind: "completed" } }, ctx);
  assert.equal(last().totalMs, 410_000);
  assert.equal(last().ms.check, 60_000, "the project's own check, though no runner's name is in it");
  assert.equal(store.turns(), 2);

  // A request still open when the turn ends was waited on to its end.
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent(), turnId: "t3" }, ctx);
  clock = T0 + 300_000;
  await fire("agent.permission.before", { agent: agent(), request: { id: "r9" } }, ctx);
  clock = T0 + 410_000;
  entries = tagged(turnWith(...call(100, 280, "o1", sh("git push"))), "t3");
  await fire("agent.turn.after", { agent: agent(), turnId: "t3", outcome: { kind: "completed" } }, ctx);
  assert.equal(last().ms.waiting, 110_000);
  // An answer for a request it never saw still closes one; two at once are one stretch.
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent(), turnId: "t4" }, ctx);
  clock = T0 + 100_000;
  await fire("agent.permission.before", { agent: agent(), request: { id: "a" } }, ctx);
  clock = T0 + 150_000;
  await fire("agent.permission.before", { agent: agent(), request: { id: "b" } }, ctx);
  clock = T0 + 200_000;
  await fire("agent.permission.after", { agent: agent(), requestId: "zzz", resolution: {} }, ctx);
  clock = T0 + 250_000;
  await fire("agent.permission.after", { agent: agent(), requestId: "b", resolution: {} }, ctx);
  clock = T0 + 410_000;
  entries = tagged(turnWith(...call(100, 280, "o2", sh("git push"))), "t4");
  await fire("agent.turn.after", { agent: agent(), turnId: "t4", outcome: { kind: "completed" } }, ctx);
  assert.equal(last().ms.waiting, 150_000, "100 s to 250 s");

  // A turn that failed or was stopped, a hidden helper, a quick chat and a council seat are not profiled.
  const total = store.turns();
  writes.length = 0;
  entries = tagged(waited, "x");
  for (const [who, outcome] of [
    [agent(), { kind: "failed", error: { message: "x" } }],
    [agent(), { kind: "canceled", reason: "stopped" }],
    [agent({ background: true }), { kind: "completed" }],
    [agent({ cwd: "/home/me/chats/one" }), { kind: "completed" }],
    [agent({ metadata: { "faro.council.id": "c1" } }), { kind: "completed" }],
    [agent({ metadata: { "faro.role": "council" } }), { kind: "completed" }],
  ]) {
    await fire("agent.turn.before", { agent: who, turnId: "x" }, ctx);
    await fire("agent.turn.after", { agent: who, turnId: "x", outcome }, ctx);
  }
  assert.deepEqual(writes, []);
  assert.equal(store.turns(), total);

  // The setting off records nothing new and writes nothing.
  setting = { profile: false };
  await fire("agent.turn.before", { agent: agent(), turnId: "o1" }, ctx);
  await fire("agent.turn.after", { agent: agent(), turnId: "o1", outcome: { kind: "completed" } }, ctx);
  assert.deepEqual(writes, []);
  assert.equal(store.turns(), total);
  setting = { profile: true };

  // A turn too short to have one takes down the summary of the turn before, which would read as its own.
  entries = tagged([user(0), think(1), say(10)], "s1");
  await fire("agent.turn.before", { agent: agent(), turnId: "s1" }, ctx);
  await fire("agent.turn.after", { agent: agent({ metadata: { "faro.profile": { at: iso(1) } } }), turnId: "s1", outcome: { kind: "completed" } }, ctx);
  assert.deepEqual(writes, [{ "faro.profile": null }]);
  writes.length = 0;
  await fire("agent.turn.before", { agent: agent(), turnId: "s2" }, ctx);
  await fire("agent.turn.after", { agent: agent(), turnId: "s2", outcome: { kind: "completed" } }, ctx);
  assert.deepEqual(writes, [], "and nothing is written when there was nothing to take down");
  assert.equal(store.turns(), total);

  // The read comes back empty when a newer turn began: nothing is guessed.
  entries = [];
  await fire("agent.turn.before", { agent: agent(), turnId: "e1" }, ctx);
  await fire("agent.turn.after", { agent: agent({ metadata: { "faro.profile": { at: iso(1) } } }), turnId: "e1", outcome: { kind: "completed" } }, ctx);
  assert.deepEqual(writes, []);

  // An older turn's end that arrives after the next one began isn't the next one's end.
  entries = tagged(waited, "n2");
  await fire("agent.turn.before", { agent: agent(), turnId: "n2" }, ctx);
  await fire("agent.turn.after", { agent: agent(), turnId: "n1", outcome: { kind: "completed" } }, ctx);
  assert.deepEqual(writes, []);
  clock = T0 + 410_000;
  await fire("agent.turn.after", { agent: agent(), turnId: "n2", outcome: { kind: "completed" } }, ctx);
  assert.equal(writes.length, 1);

  // An error in the read is logged, not thrown: the turn's end goes on.
  const logged = console.error;
  console.error = () => {};
  try {
    const failing = SP.registerProfile({ addHook: () => () => {}, handle: () => {} }, { values: async () => ({}), plainChat: () => false, store: new SP.Profiles(), read: async () => { throw new Error("gone"); }, project: async () => ({ project: "p", root: "p" }), checks: async () => [] });
    assert.equal(await failing.afterTurn(paseo, agent(), "t"), null);
  } finally {
    console.error = logged;
  }

  // Forgetting one project through the RPC.
  assert.deepEqual(await rpcs.get(PC.profileForget.name)({ project: "/w/app" }, ctx), { ok: true });
  assert.deepEqual(await rpcs.get(PC.profileForget.name)({ project: "/w/app" }, ctx), { ok: false });
  assert.equal(store.turns(), 0);

  // Taken off with the plugin.
  wire.dispose();
  for (const name of ["agent.turn.before", "agent.turn.after", "agent.permission.before", "agent.permission.after"]) assert.equal((handlers.get(name) ?? []).length, 0, name);
  store.reset();
}

// ── The advice, seen by Settings: a quick check split from a full one is only suggested where there is none ──
{
  const server = { addHook: () => () => {}, handle: () => {} };
  const store = new SP.Profiles();
  for (let i = 0; i < 10; i++) store.add({ key: "/w/app", root: "/w/app", name: "app" }, turnAt(i));
  let full = false;
  const wire = SP.registerProfile(server, { values: async () => ({}), plainChat: () => false, store, hasFullCheck: async () => full });
  assert.equal((await wire.projects())[0].advice.share, 41);
  full = true;
  assert.equal((await wire.projects())[0].advice, null, "it has a fullCheck already");
  wire.dispose();
  store.reset();
}

console.log("profile: ok");
