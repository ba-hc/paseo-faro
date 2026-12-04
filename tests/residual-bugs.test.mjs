import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const V = await load("/server/visual.ts");
const H = await load("/server/handoff.ts");
const P = await load("/server/pr.ts");
const M = await load("/server/mission-pr.ts");
const S = await load("/server/ship.ts");
const Pr = await load("/server/problems.ts");
const B = await load("/server/breaking.ts");
const R = await load("/server/ripple.ts");
const Sh = await load("/server/shell.ts");
const { resetTrust, trustRepo } = await load("/server/trust.ts");
const { faroState } = await load("/server/state.ts");
const { ROUTE_META } = await load("/shared/contracts.ts");
const { VISUAL_LIVE_META, VISUAL_PINS_META } = await load("/shared/pin-contracts.ts");

const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};
const clone = (value) => JSON.parse(JSON.stringify(value));
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
async function makeRepo(prefix = "faro-residual-") {
  const dir = await tmp(prefix);
  git(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "README.md"), "# repo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

// 1. Visual metadata: concurrent cards keep both live frames and both sets of pins; forgetting an
//    agent aborts the capture that is still running.
test("visual metadata writes are serialized and forget aborts the capture", async () => {
  function fakeVisualAgent(agent, writeDelay = 40) {
    const log = { sent: [], appended: [], writes: 0 };
    const handle = {
      refresh: async () => ({ agent: clone(agent) }),
      current: () => clone(agent),
      setMetadata: async (patch) => {
        await delay(writeDelay);
        log.writes++;
        for (const [key, value] of Object.entries(patch)) agent.metadata[key] = clone(value);
      },
      send: async (text, opts) => void log.sent.push({ text, opts }),
      timeline: { append: async (item) => void log.appended.push(item) },
    };
    return { agent, log, paseo: { agents: { ref: () => handle } } };
  }

  const dir = await tmp("faro-visual-meta-");
  await mkdir(join(dir, ".faro"), { recursive: true });
  await writeFile(
    join(dir, ".faro", "config.json"),
    JSON.stringify({ preview: { url: "file:///preview", capture: `node -e "require('fs').copyFileSync('seed.bin', process.argv[1])" {out}` } }),
  );
  await writeFile(join(dir, "seed.bin"), Buffer.from([1, 2, 3, 4]));
  resetTrust();
  assert.deepEqual(await trustRepo(dir), [".faro/config.json"]);
  const f = fakeVisualAgent({ id: "a1", cwd: dir, metadata: {} });
  const visual = new V.Visual();

  await Promise.all([visual.fresh(f.paseo, "a1", "c1"), visual.fresh(f.paseo, "a1", "c2")]);
  assert.deepEqual(Object.keys(f.agent.metadata[VISUAL_LIVE_META]).sort(), ["c1", "c2"], "both live frames survive concurrent writes");

  const pin = (id) => ({ id, frame: "after", x: 0.5, y: 0.5, text: id });
  await Promise.all([V.setPins(f.paseo, "a1", "c1", [pin("p1")]), V.setPins(f.paseo, "a1", "c2", [pin("p2")])]);
  assert.deepEqual(Object.keys(f.agent.metadata[VISUAL_PINS_META]).sort(), ["c1", "c2"], "both cards' pins survive concurrent writes");
  assert.equal(f.log.writes, 4);

  // A capture still running when the agent is forgotten is aborted instead of holding on.
  const slow = await tmp("faro-visual-abort-");
  await mkdir(join(slow, ".faro"), { recursive: true });
  await writeFile(
    join(slow, ".faro", "config.json"),
    JSON.stringify({
      preview: {
        url: "file:///preview",
        capture: `node -e "require('fs').writeFileSync('started.txt','1');setTimeout(()=>{},10000)"`,
      },
    }),
  );
  resetTrust();
  assert.deepEqual(await trustRepo(slow), [".faro/config.json"]);
  const appended = [];
  const paseo = { agents: { ref: () => ({ timeline: { append: async (item) => void appended.push(item) } }) } };
  const abortVisual = new V.Visual();
  const agent = { id: "abcdef01-2345-6789", cwd: slow, metadata: { [ROUTE_META.kind]: "ui" } };
  const shot = abortVisual.before(agent, true);
  const marker = join(slow, "started.txt");
  const until = Date.now() + 8_000;
  let started = false;
  while (Date.now() < until) {
    try {
      await stat(marker);
      started = true;
      break;
    } catch {
      await delay(25);
    }
  }
  assert.equal(started, true, "the background capture started");
  const at = Date.now();
  abortVisual.forget(agent.id);
  await shot;
  assert.ok(Date.now() - at < 6_000, `forget aborted the capture (${Date.now() - at} ms)`);
  await abortVisual.after(paseo, agent);
  assert.equal(appended.length, 0, "a forgotten agent leaves no card");
  resetTrust();
});

// 2. Handoff: the second tap is refused before the first await, and the reservation is released.
test("handoff start reserves the agent synchronously", async () => {
  let release;
  const gate = new Promise((resolve) => void (release = resolve));
  let refreshes = 0;
  const created = [];
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => {
          refreshes++;
          if (refreshes === 1) await gate;
          return { agent: { id: "a1", title: "Work", cwd: "/x", provider: "p", model: "m", status: "idle", workspaceId: null, metadata: {}, labels: null } };
        },
        setMetadata: async () => undefined,
        timeline: { append: async () => undefined },
      }),
      create: async (options) => {
        created.push(options);
        return { id: "child" };
      },
    },
    workspaces: { ref: () => ({ agents: { create: async () => ({ id: "child" }) } }) },
  };
  const handoffs = new H.Handoffs({ values: async () => ({ paidCredits: "ask" }) });
  const input = { agentId: "a1", goal: "Keep going", done: [], next: "", files: [] };
  const first = handoffs.start(paseo, input);
  const second = await handoffs.start(paseo, input);
  assert.deepEqual(second, { ok: false, message: "Handoff is already starting.", agentId: null });
  assert.equal(refreshes, 1, "the second tap didn't even read the agent");
  release();
  const result = await first;
  assert.equal(result.ok, true);
  assert.equal(created.length, 1);

  // Once it finished, the same agent can start again (it is the reservation, not a permanent ban).
  const again = await handoffs.start(paseo, { ...input, goal: "Again" });
  assert.equal(again.ok, true);
  assert.equal(created.length, 2);
});

// 3. PR URLs on GitHub Enterprise hosts, and a watch that survives three transient failures.
test("PR URLs support Enterprise hosts and a watch retries transient failures", async () => {
  assert.deepEqual(P.parsePrUrl("https://github.com/acme/app/pull/42"), { owner: "acme", repo: "app", number: 42 });
  assert.deepEqual(P.parsePrUrl("https://ghe.example.com/acme/app/pull/7/files"), { owner: "acme", repo: "app", number: 7 });
  assert.deepEqual(P.parsePrUrl("http://github.local:8080/team/repo/pull/12?diff=split"), { owner: "team", repo: "repo", number: 12 });
  assert.equal(P.parsePrUrl("https://ghe.example.com/acme/app/issues/7"), null);
  assert.equal(P.parsePrUrl("ftp://github.com/acme/app/pull/7"), null);
  assert.equal(P.parsePrUrl("https://github.com/acme/app/pull/not-a-number"), null);

  const open = {
    available: true,
    reason: null,
    pr: { number: 13, url: "https://github.com/acme/app/pull/13", title: "t", state: "OPEN", draft: false, mergeable: "MERGEABLE", review: null, branch: "b", head: "a".repeat(40) },
    checks: { passing: 0, failing: 0, pending: 0, failed: [] },
    threads: [],
    watching: null,
  };
  // Three reads that couldn't answer: the first two are retried, the third stops the watch.
  faroState.set("prWatch", {});
  let reads = 0;
  const notes = [];
  const watch = new P.PrWatch(async (note) => void notes.push(note), async () => {
    reads++;
    return { ...open, available: false, reason: "gh hiccup", pr: null };
  });
  watch.watch("/r", "A1", 3);
  await watch.tick({});
  await watch.tick({});
  assert.equal(notes.length, 0, "two transient failures are tolerated");
  assert.equal(reads, 2);
  await watch.tick({});
  assert.equal(notes.length, 1, "the third consecutive failure stops the watch");
  assert.match(notes[0].title, /PR watch stopped/);
  assert.match(notes[0].body, /gh hiccup/);
  await watch.tick({});
  assert.equal(reads, 3, "and the watch is gone");

  // An agent refresh that rejects is retried the same way, and a good read resets the streak.
  faroState.set("prWatch", {});
  const refreshNotes = [];
  let refreshes = 0;
  const refreshWatch = new P.PrWatch(async (note) => void refreshNotes.push(note), async () => ({ ...open, checks: { passing: 0, failing: 1, pending: 0, failed: ["build"] } }));
  refreshWatch.watch("/r", "A1", 3);
  const paseo = { agents: { ref: () => ({ refresh: async () => { refreshes++; throw new Error("gone"); } }) } };
  await refreshWatch.tick(paseo);
  await refreshWatch.tick(paseo);
  assert.equal(refreshNotes.length, 0);
  await refreshWatch.tick(paseo);
  assert.equal(refreshNotes.length, 1);
  assert.match(refreshNotes[0].title, /PR watch stopped/);
  assert.match(refreshNotes[0].body, /agent/);
});

// 4. Mission PR chips: a git read that throws is not remembered as "this branch has no PR".
test("a transient git error is not cached as a missing PR", async () => {
  let now = 1_000_000;
  let branches = 0;
  const cards = new M.CardPrs({
    branchOf: async () => {
      branches++;
      if (branches === 1) throw new Error("index.lock");
      return "main";
    },
    read: async () => {
      throw new Error("git should say main before gh is asked");
    },
    now: () => now,
  });
  const first = cards.lookup([{ cwd: "/w/sub" }]);
  assert.equal(first.pending, 1);
  await settle();
  const second = cards.lookup([{ cwd: "/w/sub" }]);
  assert.equal(branches, 2, "a failed git read is asked again");
  assert.equal(second.pending, 1, "and it isn't cached as a null chip");
  await settle();
  const third = cards.lookup([{ cwd: "/w/sub" }]);
  assert.equal(third.pending, 0);
  assert.equal(third.prs["/w/sub"], null, "a real main branch is cached as no PR");
  now += 60_000;
});

// 5. Ship: a synchronous optional reader that throws leaves its line out instead of failing the gather.
test("a synchronous optional ship reader cannot crash the gather", async () => {
  const boom = (name) => () => {
    throw new Error(name);
  };
  const io = {
    now: () => 1,
    tree: async () => null,
    runs: () => [],
    hard: async () => null,
    agent: async () => null,
    threads: async () => [],
    radar: async () => null,
    coverage: boom("cover"),
    boot: boom("boot"),
    problems: boom("problems"),
    size: boom("size"),
    bench: boom("bench"),
  };
  const facts = await S.gatherShip(io, { cwd: "/x" });
  for (const key of ["cover", "boot", "problems", "size", "bench"]) assert.equal(facts[key], null, `${key} is left out`);
  const working = await S.gatherShip({ ...io, coverage: () => ({ at: "now", verdict: "read", scope: "turn", lines: 1, ran: 1, never: 0, unmeasured: 0, tree: null, failed: false }), problems: () => Promise.reject(new Error("async")) }, { cwd: "/x" });
  assert.equal(working.cover.lines, 1);
  assert.equal(working.problems, null, "an async rejection is left out too");
});

// 6. A quoted Win32 PATH entry is read, and a quoted root drive keeps its separator.
test("quoted PATH entries and a root drive survive onPath", async () => {
  assert.deepEqual(Pr.pathDirs('"C:\\Program Files\\nodejs";"C:\\";C:\\Tools;"D:\\a;b"', true), ["C:\\Program Files\\nodejs", "C:\\", "C:\\Tools", "D:\\a;b"]);
  assert.deepEqual(Pr.pathDirs('"/opt/a":/opt/b', false), ["/opt/a", "/opt/b"]);

  const dir = await tmp("faro-path-");
  const name = `faro-probe-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const win = process.platform === "win32";
  await writeFile(join(dir, win ? `${name}.EXE` : name), "");
  const old = process.env.PATH;
  try {
    process.env.PATH = win ? `"${dir}";"C:\\"` : `"${dir}"`;
    assert.equal(await Pr.onPath(name), true, "a quoted PATH entry is looked in");
    assert.equal(await Pr.onPath(`${name}-absent`), false);
  } finally {
    process.env.PATH = old;
  }
});

// 7. Breaking: a pathological schema is skipped by the parse budget instead of stalling the read.
test("pathological schemas are bounded by the parse budget", async () => {
  if (!hasGit) {
    return;
  } else {
    const dir = await makeRepo("faro-breaking-budget-");
    git(dir, "checkout", "-q", "-b", "feature");
    // Five valid schemas of 500 KB each: under the per-file cap, over the 2 MB total parse budget.
    const schema = `schema { query: Query }\ntype Query { value: String }\n# ${"x".repeat(500 * 1024)}\n`;
    for (let i = 0; i < 5; i++) await writeFile(join(dir, `schema-${i}.graphql`), schema);
    B.resetBreaking();
    const view = await B.readBreaking(dir, { fresh: true });
    assert.ok(view.skipped.some((s) => s.path === "schema-4.graphql" && s.why.kind === "skipped-time"), JSON.stringify(view.skipped));
    assert.equal(view.changed, 5, "what wasn't parsed is still counted as changed");
    B.resetBreaking();
  }
});

// 8. Ripple: a subfolder's fingerprint ignores changes outside it, and a long change list is
//    stat'ed in parallel without losing the symbols.
test("ripple fingerprints only the folder and handles a long change list", async () => {
  if (!hasGit) {
    return;
  } else {
    const dir = await makeRepo("faro-ripple-residual-");
    const sub = join(dir, "sub");
    await mkdir(join(sub, "src"), { recursive: true });
    await mkdir(join(dir, "other"), { recursive: true });
    const config = ["export function parseConfig(path: string, opts: Opts) {", "  return read(path, opts);", "}", ""].join("\n");
    await writeFile(join(sub, "src", "config.ts"), config);
    await writeFile(join(sub, "src", "app.ts"), "import { parseConfig } from './config';\nexport const boot = () => parseConfig('a.json', {});\n");
    await writeFile(join(dir, "other", "notes.txt"), "base\n");
    for (let i = 0; i < 40; i++) await writeFile(join(sub, `file-${i}.txt`), `base ${i}\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
    git(dir, "checkout", "-q", "-b", "feature");

    await writeFile(join(sub, "src", "config.ts"), config.replace("path: string, opts: Opts", "path: string").replace("read(path, opts)", "read(path)"));
    await writeFile(join(sub, "src", "app.ts"), "import { parseConfig } from './config';\nexport const boot = () => parseConfig('a.json');\n");
    for (let i = 0; i < 40; i++) await writeFile(join(sub, `file-${i}.txt`), `changed ${i}\n`);
    R.resetRipple();
    const first = await R.readRipple(sub);
    assert.deepEqual(first.symbols.map((s) => s.name), ["parseConfig"]);
    assert.equal(first.symbols[0].uses.total, 0, "the only caller was updated");

    await writeFile(join(dir, "other", "notes.txt"), "changed outside the project\n");
    const cached = await R.readRipple(sub);
    assert.equal(cached, first, "a sibling folder's change doesn't invalidate this folder's answer");

    await writeFile(join(sub, "src", "config.ts"), `${config.replace("path: string, opts: Opts", "path: string").replace("read(path, opts)", "read(path)")}// edit\n`);
    const changed = await R.readRipple(sub);
    assert.notEqual(changed, first, "a change inside the folder is read again");
    R.resetRipple();
  }
});

// 9. Win32 cmd.exe refuses a command line over 8191 characters before spawning anything.
test("a Win32 command line over 8191 characters is refused", async () => {
  if (process.platform === "win32") {
    const line = `node -e 0 ${"x".repeat(8_200)}`;
    const out = await Sh.runShell(process.cwd(), line, { timeoutMs: 1_000 });
    assert.deepEqual(out, {
      command: line,
      ok: false,
      code: null,
      output: "Refused: command exceeds Windows 8191-character limit.",
      ms: 0,
      timedOut: false,
    });
  } else {
    const out = await Sh.runShell(process.cwd(), `node -e 0 ${"x".repeat(8_200)}`, { timeoutMs: 1_000 });
    assert.equal(out.ok, false);
  }
});
