import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const H = await load("/server/handoff.ts");
const P = await load("/server/pr.ts");
const Sh = await load("/server/shell.ts");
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
