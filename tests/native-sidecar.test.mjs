/**
 * The native sidecar's contract with the daemon: NDJSON framing, the manifest check, missing
 * binaries falling back to git, `FARO_NATIVE=0`, and the parity guard that turns an op off when
 * it disagrees with the CLI. A fake sidecar is a `node` script speaking the same protocol, so the
 * behaviour is tested on machines where Rust (and therefore the real binary) is not installed.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const Git = await load("/server/git.ts");
const Native = await load("/server/native.ts");

const made = [];
const saved = {};
for (const key of ["FARO_NATIVE", "FARO_NATIVE_BIN", "FARO_NATIVE_MANIFEST"]) saved[key] = process.env[key];

after(async () => {
  Native.nativeReset();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});

beforeEach(() => {
  Native.nativeReset();
  delete process.env.FARO_NATIVE;
  delete process.env.FARO_NATIVE_BIN;
  delete process.env.FARO_NATIVE_MANIFEST;
  // Every knob the fake sidecar reads, so one test's crash or bad answer cannot leak into the next.
  for (const key of Object.keys(process.env)) if (key.startsWith("FAKE_")) delete process.env[key];
});

const temp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

async function makeRepo() {
  const dir = await temp("faro-native-repo-");
  git(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "README.md"), "# repo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

/** A sidecar that speaks the same NDJSON as the Rust binary, with knobs for the failure tests. */
const FAKE = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const answers = JSON.parse(process.env.FAKE_ANSWERS ?? "{}");
const head = process.env.FAKE_HEAD ?? null;
const badAfter = Number(process.env.FAKE_HEAD_BAD_AFTER ?? 0);
const crashHeads = Number(process.env.FAKE_CRASH_HEADS ?? 0);
const crashFile = process.env.FAKE_CRASH_FILE;
let heads = 0;
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, line + "\\n");
  const reply = (data) => process.stdout.write(JSON.stringify({ id: request.id, ok: true, data }) + "\\n");
  const fail = (error) => process.stdout.write(JSON.stringify({ id: request.id, ok: false, error }) + "\\n");
  if (answers[request.op] !== undefined) return reply(answers[request.op]);
  switch (request.op) {
    case "ping": return reply({ version: "fake-1.0.0" });
    case "head":
      heads++;
      if (crashFile && heads <= crashHeads) {
        const crashes = Number(readFileSync(crashFile, "utf8"));
        writeFileSync(crashFile, String(crashes + 1));
        process.exit(7);
      }
      return reply({ head: badAfter && heads > badAfter ? "f".repeat(40) : head });
    case "top": return reply({ top: process.env.FAKE_TOP ?? null });
    case "status": return reply({ head: { branch: "main", upstream: null, ahead: 0, behind: 0 }, entries: [], hasHead: true });
    case "ls_files": return reply({ files: [] });
    case "hash_files": return reply({ hashes: Object.fromEntries((request.args ?? []).map((path) => [path, null])) });
    case "summary": return reply({ branch: "main", upstream: null, ahead: 0, behind: 0, dirty: 0, head, hasHead: true });
    default: return fail("unknown op");
  }
});
`;

/** Write the fake sidecar and a manifest that matches it. Returns the paths for failure tests. */
async function fakeSidecar(env = {}) {
  const dir = await temp("faro-native-bin-");
  const script = join(dir, "fake.mjs");
  await writeFile(script, FAKE);
  const sha256 = createHash("sha256").update(await readFile(script)).digest("hex");
  const manifest = join(dir, "manifest.json");
  await writeFile(manifest, JSON.stringify({ version: 1, binaries: { [`${process.platform}-${process.arch}`]: { sha256, version: "fake-1.0.0" } } }));
  process.env.FARO_NATIVE_BIN = script;
  process.env.FARO_NATIVE_MANIFEST = manifest;
  process.env.FAKE_ANSWERS = JSON.stringify(env.answers ?? {});
  for (const [key, value] of Object.entries(env)) if (key !== "answers") process.env[key] = String(value);
  return { dir, script, manifest };
}

const logLines = async (path) =>
  (await readFile(path, "utf8").catch(() => ""))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

test("NDJSON: one request per line, ids echoed, several ops through one process", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  const top = git(repo, "rev-parse", "--show-toplevel");
  const log = join(await temp("faro-native-log-"), "requests.log");
  await fakeSidecar({ FAKE_HEAD: full, FAKE_TOP: top, FAKE_LOG: log });

  assert.equal(await Git.gitHead(repo), head);
  assert.equal(await Git.gitTopOf(repo), top);
  assert.equal(await Git.gitHead(repo), head);

  const lines = await logLines(log);
  assert.equal(lines.length, 4, "the ping, two heads and the top, one line each");
  const calls = lines.filter((line) => line.op !== "ping");
  assert.deepEqual(
    calls.map((line) => line.op),
    ["head", "top", "head"],
  );
  assert.deepEqual(
    calls.map((line) => line.id),
    [...calls.map((line) => line.id)].sort((a, b) => a - b),
    "ids grow",
  );
  assert.ok(calls.every((line) => line.cwd === repo), "the folder travels with every request");

  const status = Native.nativeStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.running, true);
  assert.equal(status.version, "fake-1.0.0");
  assert.deepEqual(status.disabledOps, []);
});

test("a hash mismatch disables the sidecar before it is spawned", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  const fake = await fakeSidecar({ FAKE_HEAD: full });
  const manifest = JSON.parse(await readFile(fake.manifest, "utf8"));
  manifest.binaries[`${process.platform}-${process.arch}`].sha256 = "0".repeat(64);
  await writeFile(fake.manifest, JSON.stringify(manifest));

  assert.equal(await Git.gitHead(repo), head, "the CLI still answers");
  const status = Native.nativeStatus();
  assert.equal(status.enabled, false);
  assert.match(status.reason, /sha256 mismatch/);
  assert.equal(status.running, false, "nothing was started");
});

test("a missing binary falls back to git", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  process.env.FARO_NATIVE_BIN = join(await temp("faro-native-none-"), "faro-native");
  assert.equal(await Git.gitHead(repo), head);
  const status = Native.nativeStatus();
  assert.equal(status.enabled, false);
  assert.match(status.reason, /no native binary/);
});

test("a manifest with no entry for this machine leaves the sidecar off", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  const fake = await fakeSidecar({ FAKE_HEAD: full });
  await writeFile(fake.manifest, JSON.stringify({ version: 1, binaries: {} }));
  assert.equal(await Git.gitHead(repo), head);
  const status = Native.nativeStatus();
  assert.equal(status.enabled, false);
  assert.match(status.reason, /has no .* entry/);
});

test("FARO_NATIVE=0 forces the CLI even when the binary is valid", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  const log = join(await temp("faro-native-log-"), "requests.log");
  await fakeSidecar({ FAKE_HEAD: full, FAKE_LOG: log });
  process.env.FARO_NATIVE = "0";

  assert.equal(await Git.gitHead(repo), head);
  const status = Native.nativeStatus();
  assert.equal(status.enabled, false);
  assert.equal(status.reason, "FARO_NATIVE=0");
  assert.equal((await logLines(log)).length, 0, "no process was started");
});

test("the parity guard disables an op after its first three answers disagree", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  const log = join(await temp("faro-native-log-"), "requests.log");
  // Right twice, then a wrong hash on the third call: the guard's N is three.
  await fakeSidecar({ FAKE_HEAD: full, FAKE_HEAD_BAD_AFTER: 2, FAKE_LOG: log });

  // 1.24: the comparison runs in the background, off the caller's path, so the third (wrong)
  // answer is what that call sees; the op is off once the comparison has finished.
  for (let i = 0; i < 2; i++) assert.equal(await Git.gitHead(repo), head, `call ${i + 1} answers`);
  assert.equal(await Git.gitHead(repo), "f".repeat(12), "call 3 returns the sidecar's answer at once");
  await Native.nativeSettled();
  const status = Native.nativeStatus();
  assert.deepEqual(status.disabledOps, ["head"]);
  assert.equal(await Git.gitHead(repo), head, "call 4: the CLI answers from now on");
  const heads = (await logLines(log)).filter((line) => line.op === "head");
  assert.equal(heads.length, 3, "the fourth call never reached the sidecar");
});

test("a crash is restarted once; a second crash turns the sidecar off", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  const counter = join(await temp("faro-native-crash-"), "count");
  await writeFile(counter, "0");
  await fakeSidecar({ FAKE_HEAD: full, FAKE_CRASH_HEADS: 2, FAKE_CRASH_FILE: counter });

  assert.equal(await Git.gitHead(repo), head, "the read that crashed falls back to the CLI");
  assert.equal(await Git.gitHead(repo), head, "the restarted process crashes again, so the CLI answers");
  // The second crash is not restarted; later reads keep the CLI and the sidecar stays off.
  assert.equal(await Git.gitHead(repo), head);
  const status = Native.nativeStatus();
  assert.equal(status.restarts, 1, "exactly one restart");
  assert.equal(status.enabled, false);
  assert.match(status.reason, /exited twice/);
  assert.equal(await readFile(counter, "utf8"), "2", "both processes reached the crash");
});

test("a status answer that carries only the promised entries is accepted", async () => {
  const repo = await makeRepo();
  await writeFile(join(repo, "dirty.txt"), "work\n");
  await fakeSidecar({
    answers: { status: { entries: [{ path: "dirty.txt", index: "?", worktree: "?", untracked: true }] } },
  });

  assert.deepEqual(await Git.dirtyPathsOrNull(repo), ["dirty.txt"]);
  assert.deepEqual(Native.nativeStatus().disabledOps, [], "the entries agree, so status stays on");
});

test("a mutable status is never compared with the CLI; an immutable head mismatch still turns head off", async () => {
  const repo = await makeRepo();
  await writeFile(join(repo, "dirty.txt"), "work\n");
  const full = git(repo, "rev-parse", "HEAD");
  const wrong = "f".repeat(40);
  // The sidecar says clean while the CLI sees dirty.txt: what a concurrent agent edit between the
  // two reads looks like. Comparing would turn status off for good; 1.24 never compares it.
  await fakeSidecar({ FAKE_HEAD: wrong, answers: { status: { head: { branch: "main", upstream: null, ahead: 0, behind: 0 }, entries: [], hasHead: true } } });

  for (let i = 0; i < 4; i++) assert.deepEqual(await Git.dirtyPathsOrNull(repo), [], `status call ${i + 1} is the sidecar's answer`);
  await Native.nativeSettled();
  assert.deepEqual(Native.nativeStatus().disabledOps, [], "status stays on: it is never parity-checked");

  // head is immutable under an agent's edits: a wrong answer is caught in the background.
  assert.equal(await Git.gitHead(repo), wrong.slice(0, 12), "the first answer is not held up by the comparison");
  await Native.nativeSettled();
  assert.deepEqual(Native.nativeStatus().disabledOps, ["head"]);
  assert.equal(await Git.gitHead(repo), full.slice(0, 12), "the CLI answers head from now on");
});

test("a summary that matches the CLI stays enabled", async () => {
  const repo = await makeRepo();
  const full = git(repo, "rev-parse", "HEAD");
  const head = full.slice(0, 12);
  await fakeSidecar({ FAKE_HEAD: full });

  const summary = await Native.nativeCall("summary", repo);
  assert.equal(summary.branch, "main");
  assert.equal(summary.head, full);
  assert.equal(summary.dirty, 0);
  assert.deepEqual(Native.nativeStatus().disabledOps, [], "agreement keeps the op");

  const gitSummary = await Git.gitSummary(repo);
  assert.equal(gitSummary.isRepo, true);
  assert.equal(gitSummary.branch, "main");
  assert.deepEqual(gitSummary.files, []);
  assert.deepEqual(gitSummary.commits.map((commit) => commit.subject), ["init"]);
});
