/**
 * The sidecar must never be what keeps a host alive. A CLI script or a test file that makes one
 * git read through `nativeCall` has to exit on its own once its work is done, without calling
 * `nativeDispose()`; the `faro-native` it started must go with it. Inside a long-lived host the
 * same process stays warm and answers every later call (no respawn between calls).
 *
 * A fake sidecar (a `node` script speaking the NDJSON protocol) covers every machine; the real
 * binary is also exercised when it is installed for this platform and matches the manifest.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const nativeUrl = pathToFileURL(join(root, "server", "native.ts")).href;
const Native = await import(nativeUrl);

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
});

const temp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

/**
 * Answers every op with its own pid, records each start in FAKE_SPAWNS, and holds each answer for
 * FAKE_DELAY_MS so a host that forgot to keep the loop referenced mid-request would exit early.
 */
const FAKE = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.env.FAKE_SPAWNS) appendFileSync(process.env.FAKE_SPAWNS, process.pid + "\\n");
const delay = Number(process.env.FAKE_DELAY_MS ?? 0);
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  const data = request.op === "ping" ? { version: "fake-1.0.0", pid: process.pid } : { head: null, pid: process.pid };
  setTimeout(() => process.stdout.write(JSON.stringify({ id: request.id, ok: true, data }) + "\\n"), request.op === "ping" ? 0 : delay);
});
`;

async function fakeSidecar() {
  const dir = await temp("faro-native-exit-");
  const script = join(dir, "fake.mjs");
  await writeFile(script, FAKE);
  const sha256 = createHash("sha256").update(await readFile(script)).digest("hex");
  const manifest = join(dir, "manifest.json");
  await writeFile(manifest, JSON.stringify({ version: 1, binaries: { [`${process.platform}-${process.arch}`]: { sha256, version: "fake-1.0.0" } } }));
  return { dir, script, manifest, spawns: join(dir, "spawns.log") };
}

/** A host script that makes native calls and then simply ends: no dispose, no reset, no exit(). */
const HOST = (op) => `
const { nativeCall, nativeStatus } = await import(${JSON.stringify(nativeUrl)});
const first = await nativeCall(${JSON.stringify(op)}, process.cwd());
const second = await nativeCall(${JSON.stringify(op)}, process.cwd());
console.log(JSON.stringify({ first, second, status: nativeStatus() }));
`;

/** Runs a host in a fresh `node`; resolves with its exit code, or a timeout marker after 5 s. */
async function runHost(script, env) {
  return new Promise((resolve) => {
    const started = Date.now();
    execFile(
      process.execPath,
      ["--no-warnings", "--import", "./tests/register.mjs", script],
      { cwd: root, env: { ...process.env, ...env }, timeout: 5000, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (error.killed ? "timeout" : error.code) : 0,
          ms: Date.now() - started,
          stdout: String(stdout),
          stderr: String(stderr),
        });
      },
    );
  });
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid, ms = 2000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((done) => setTimeout(done, 50));
  }
  return !alive(pid);
}

test("a host exits on its own after native calls, and its sidecar goes with it", async () => {
  const fake = await fakeSidecar();
  const host = join(fake.dir, "host.mjs");
  await writeFile(host, HOST("head"));
  const run = await runHost(host, {
    FARO_NATIVE_BIN: fake.script,
    FARO_NATIVE_MANIFEST: fake.manifest,
    FAKE_SPAWNS: fake.spawns,
    // Long enough that an unreferenced sidecar mid-request would let Node quit with code 13.
    FAKE_DELAY_MS: "300",
  });
  assert.equal(run.code, 0, `host did not exit cleanly (${run.code}): ${run.stderr}`);
  const out = JSON.parse(run.stdout.trim().split("\n").pop());
  assert.equal(out.status.enabled, true);
  assert.equal(out.status.restarts, 0);
  assert.equal(out.first.pid, out.second.pid, "both calls must use the same warm sidecar");
  const pids = (await readFile(fake.spawns, "utf8")).trim().split("\n").map(Number);
  assert.equal(pids.length, 1, "one sidecar per host");
  assert.ok(await gone(pids[0]), `the sidecar (pid ${pids[0]}) outlived its host`);
});

test("a host using the real faro-native binary exits on its own", async (t) => {
  const dir = await temp("faro-native-real-");
  const host = join(dir, "host.mjs");
  await writeFile(host, HOST("head"));
  const run = await runHost(host, {});
  assert.equal(run.code, 0, `host did not exit cleanly (${run.code}): ${run.stderr}`);
  const out = JSON.parse(run.stdout.trim().split("\n").pop() || "{}");
  if (!out.status?.enabled) {
    t.skip(`real sidecar not enabled here: ${out.status?.reason ?? run.stderr.trim()}`);
    return;
  }
  assert.equal(out.status.restarts, 0);
  assert.equal(typeof out.first.head, "string");
  assert.equal(out.first.head, out.second.head);
});

test("sequential calls inside a long-lived host reuse one warm sidecar", async () => {
  const fake = await fakeSidecar();
  process.env.FARO_NATIVE_BIN = fake.script;
  process.env.FARO_NATIVE_MANIFEST = fake.manifest;
  process.env.FAKE_SPAWNS = fake.spawns;
  try {
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push(await Native.nativeCall("ping", root));
    // Idle between calls: the process is unreferenced, not stopped.
    await new Promise((done) => setTimeout(done, 100));
    answers.push(await Native.nativeCall("ping", root));
    const status = Native.nativeStatus();
    assert.equal(status.running, true);
    assert.equal(status.restarts, 0);
    assert.equal(new Set(answers.map((answer) => answer.pid)).size, 1, "every call answered by the same process");
    const pids = (await readFile(fake.spawns, "utf8")).trim().split("\n");
    assert.equal(pids.length, 1, "no respawn between calls");
  } finally {
    delete process.env.FAKE_SPAWNS;
    Native.nativeReset();
  }
});
