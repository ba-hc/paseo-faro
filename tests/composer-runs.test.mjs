import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { commandsFor, offerCommands, createRuns } = await load("/server/capsule.ts");
const { searchThreads, threadText } = await load("/server/attach.ts");

const ANSWER = "Done. To try it:\n```bash\nnpm install\nnpm test\n```\nTo start over:\n```sh\nrm -rf node_modules\n```\nNext: run the migration.";

/** A daemon with one agent, a timeline to read, and terminals to start. */
function fakeDaemon({ answer = ANSWER, turnId = "t1", cwd = "/repo" } = {}) {
  const log = { appended: [], created: [], written: [], captured: null, killed: [] };
  const screens = new Map();
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => null,
        current: () => ({ id: "a", cwd, workspaceId: "w1", status: "idle", metadata: {} }),
        timeline: {
          refetch: async () => ({ entries: [{ item: { type: "user_message", text: "go" }, turnId }, { item: { type: "assistant_message", text: answer }, turnId }] }),
          append: async (item) => {
            log.appended.push(item);
          },
        },
      }),
      list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
    },
    workspaces: {
      ref: (id) => ({
        terminals: {
          create: async (options) => {
            log.created.push({ id, options });
            return {
              id: "term1",
              write: (data) => {
                log.written.push(data);
                return data.length;
              },
            };
          },
        },
      }),
    },
    terminals: {
      ref: (id) => ({
        capture: async (options) => {
          log.captured = { id, options };
          if (!screens.has(id)) throw new Error("gone");
          return { lines: screens.get(id).split("\n"), totalLines: 1 };
        },
        kill: async () => {
          log.killed.push(id);
        },
      }),
    },
  };
  return { paseo, log, screens };
}

// 1. Commands are read from the answer and each says how risky it is.
{
  const cmds = commandsFor(ANSWER, "/repo");
  assert.deepEqual(cmds.map((c) => [c.command, c.risk]), [
    ["npm install", "write"],
    ["npm test", "write"],
    ["rm -rf node_modules", "destructive"],
  ]);
  assert.ok(cmds[0].notes.some((n) => /Installs packages/.test(n.text)));
  assert.ok(cmds[2].notes.some((n) => /Can't be undone/.test(n.text)));
  assert.equal(commandsFor("Just prose, no code.", "/repo").length, 0);
  const read = commandsFor("```sh\nls -la\n```", "/repo");
  assert.equal(read[0].risk, "read");
}

// 2. A completed turn whose answer has commands gets a card; nothing else does.
{
  const d = fakeDaemon();
  assert.equal(await offerCommands(d.paseo, { id: "a", cwd: "/repo" }, "t1", { runBlocks: true }), true);
  assert.equal(d.log.appended.length, 1);
  const item = d.log.appended[0];
  assert.equal(item.kind, "faro-commands");
  assert.equal(item.type, "plugin");
  assert.equal(item.id, "cmds-t1");
  assert.equal(item.data.commands.length, 3);

  assert.equal(await offerCommands(d.paseo, { id: "a", cwd: "/repo" }, "t1", { runBlocks: false }), false, "the setting turns the card off");
  assert.equal(await offerCommands(d.paseo, { id: "a", cwd: "/repo" }, "t1", null), false, "no settings, no card");
  assert.equal(await offerCommands(d.paseo, { id: "a", cwd: "/repo", background: true }, "t1", { runBlocks: true }), false, "a helper's answer gets none");
  assert.equal(await offerCommands(d.paseo, { id: "a", cwd: "/repo" }, "t2", { runBlocks: true }), false, "a newer turn already started: its answer isn't this one's");
  assert.equal(d.log.appended.length, 1);
  const prose = fakeDaemon({ answer: "All good, nothing to run." });
  assert.equal(await offerCommands(prose.paseo, { id: "a", cwd: "/repo" }, "t1", { runBlocks: true }), false);
}

// 3. Run starts a terminal in the agent's folder and types the command with its exit marker.
{
  const d = fakeDaemon();
  const runs = createRuns({ windows: false });
  const r = await runs.start(d.paseo, { agentId: "a", command: "npm test" });
  assert.deepEqual(r, { terminalId: "term1", name: "Faro · npm test" });
  assert.deepEqual(d.log.created, [{ id: "w1", options: { cwd: "/repo", name: "Faro · npm test" } }]);
  assert.equal(d.log.written.length, 1);
  assert.equal(d.log.written[0], 'npm test\r__faro=$?; echo "[faro-exit $__faro]"\r', "Enter is a carriage return");
  const win = fakeDaemon({ cwd: "C:/repo" });
  await createRuns({ windows: true }).start(win.paseo, { agentId: "a", command: "npm test" });
  assert.equal(win.log.written[0], "npm test\recho [faro-exit %ERRORLEVEL%]\r");
}

// 4. A command that can't be undone needs the hold; one that can't be shown whole isn't run; a long name is cut.
{
  const d = fakeDaemon();
  const runs = createRuns({ windows: false });
  await assert.rejects(() => runs.start(d.paseo, { agentId: "a", command: "rm -rf node_modules" }), /press and hold/);
  await assert.rejects(() => runs.start(d.paseo, { agentId: "a", command: "rm -rf node_modules", held: false }), /press and hold/);
  assert.equal(d.log.created.length, 0, "nothing started");
  await runs.start(d.paseo, { agentId: "a", command: "rm -rf node_modules", held: true });
  assert.equal(d.log.created.length, 1);
  await assert.rejects(() => runs.start(d.paseo, { agentId: "a", command: "echo hi\u0000; rm x" }), /can't be run/);
  await assert.rejects(() => runs.start(d.paseo, { agentId: "a", command: "  " }), /can't be run/);
  const long = await runs.start(d.paseo, { agentId: "a", command: `echo ${"x".repeat(200)}` });
  assert.ok(long.name.length <= 49 && long.name.endsWith("…"));
}

// 5. An agent with no absolute folder has nowhere to run.
{
  const d = fakeDaemon({ cwd: "relative/dir" });
  await assert.rejects(() => createRuns({ windows: false }).start(d.paseo, { agentId: "a", command: "ls" }), /no folder/);
}

// 6. Reading a terminal: the output without our bookkeeping, and the exit code once it is there.
{
  const d = fakeDaemon();
  const runs = createRuns({ windows: false });
  d.screens.set("term1", ['$ npm test', '$ __faro=$?; echo "[faro-exit $__faro]"', "PASS a", "PASS b"].join("\n"));
  const running = await runs.read(d.paseo, { terminalId: "term1", command: "npm test" });
  assert.deepEqual(running, { lines: ["PASS a", "PASS b"], exit: null, alive: true });
  assert.deepEqual(d.log.captured, { id: "term1", options: { start: -120, stripAnsi: true } }, "only the tail is read");
  d.screens.set("term1", ['$ npm test', '$ __faro=$?; echo "[faro-exit $__faro]"', "FAIL a", "[faro-exit 1]", "$ "].join("\n"));
  assert.deepEqual(await runs.read(d.paseo, { terminalId: "term1", command: "npm test" }), { lines: ["FAIL a"], exit: 1, alive: true });
  assert.deepEqual(await runs.read(d.paseo, { terminalId: "closed", command: "x" }), { lines: [], exit: null, alive: false }, "a closed terminal says so");
}

// 7. The threads source lists other threads by what they last said, matches a typed query, and skips helpers.
{
  const recap = (gist, next) => ({ "faro.recap": { v: 1, at: "2026-01-02T00:00:00Z", agentId: "x", gist, next, question: null, choices: null, context: null } });
  const agents = [
    { id: "1", title: "Fix the flaky tests", cwd: "/work/serafin", lastActivityAt: "2026-01-02", metadata: recap("Two tests raced on a shared clock.", "I'll rerun the suite.") },
    { id: "2", title: "Landing page copy", cwd: "/work/site", lastActivityAt: "2026-01-03", metadata: {} },
    { id: "3", title: "Helper", cwd: "/work/site", background: true, metadata: {} },
    { id: "4", title: "  ", cwd: "/work/site", metadata: {} },
  ];
  const paseo = { agents: { list: async () => ({ entries: agents.map((agent) => ({ agent })), pageInfo: { hasMore: false } }) } };
  const all = await searchThreads(paseo, "");
  assert.deepEqual(all.items.map((i) => i.id), ["2", "1"], "newest first; helpers and untitled ones are left out");
  const hit = await searchThreads(paseo, "FLAKY");
  assert.equal(hit.items.length, 1);
  assert.equal(hit.items[0].identifier, "serafin");
  assert.equal(hit.items[0].subtitle, "Two tests raced on a shared clock.");
  assert.match(hit.items[0].text, /Another thread's result: "Fix the flaky tests" \(in serafin\)\./);
  assert.match(hit.items[0].text, /It said: Two tests raced/);
  assert.match(hit.items[0].text, /Its next step: I'll rerun the suite\./);
  assert.doesNotThrow(() => new URL(hit.items[0].url));
  assert.match(threadText(agents[1]), /hasn't finished a turn yet/);
  assert.equal((await searchThreads(paseo, "serafin")).items.length, 1, "the folder name matches too");
  assert.equal((await searchThreads(paseo, "zzz")).items.length, 0);
}

console.log("composer runs: ok");
