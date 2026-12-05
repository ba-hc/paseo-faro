import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { isTrusted, trustRepo, trustIfUnchanged, repoFiles, resetTrust, oversizedCommandFiles, COMMAND_FILE_MAX_BYTES } = await load("/server/trust.ts");
const { configureRepo } = await load("/server/repofiles.ts");
const { redactSecrets } = await load("/shared/redact.ts");
const { voteOf } = await load("/shared/council.ts");
const guard = await load("/server/guard.ts");

// 1. Trust fails closed: a command file over 64 KB can't be trusted, and an existing trust stops counting.
{
  resetTrust();
  const dir = await mkdtemp(join(tmpdir(), "faro-trust-big-"));
  try {
    await mkdir(join(dir, ".faro"));
    await writeFile(join(dir, ".faro", "check"), "make verify\n");
    assert.deepEqual(await trustRepo(dir), [".faro/check"]);
    assert.equal(await isTrusted(dir), true);
    // Grown past the cap: the hash no longer covers it, so the old trust must not carry over.
    await writeFile(join(dir, ".faro", "check"), "make verify\n" + "#".repeat(COMMAND_FILE_MAX_BYTES));
    assert.deepEqual(await oversizedCommandFiles(dir), [".faro/check"]);
    assert.equal(await isTrusted(dir), false, "an oversized file is never trusted");
    await assert.rejects(trustRepo(dir), /64 KB|too big|larger/i);
    const now = await repoFiles(dir);
    await assert.rejects(trustIfUnchanged(dir, now?.hash ?? "0".repeat(64)), /64 KB|too big|larger/i);
    // Setting up the repo refuses before it writes anything.
    await assert.rejects(configureRepo(dir), /64 KB/);
    await assert.rejects(readFile(join(dir, ".faro", "config.json")), /ENOENT/, "no config left behind");
    // Back under the cap and unchanged from what was trusted: trusted again.
    await writeFile(join(dir, ".faro", "check"), "make verify\n");
    assert.deepEqual(await oversizedCommandFiles(dir), []);
    assert.equal(await isTrusted(dir), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
    resetTrust();
  }
  console.log("ok: trust fails closed on big files");
}

// 2. Redaction: a bare 40-character AWS secret near "secret" or "aws"; a git sha stays.
{
  const aws = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  assert.equal(aws.length, 40);
  const out = redactSecrets(`my aws secret is ${aws} ok`);
  assert.ok(!out.includes(aws), out);
  assert.match(out, /\[key\]/);
  assert.ok(!redactSecrets(`aws_secret_access_key="${aws}"`).includes(aws));
  console.log("ok: aws secrets");
}

// 3. Votes: a lowercase letter followed by a space is a letter; "a …" stays text.
{
  assert.equal(voteOf("Voto: c porque la tercera es más simple"), "C");
  assert.equal(voteOf("Vote: b, with a caveat"), "B");
  assert.equal(voteOf("Vote: b) the second"), "B");
  assert.equal(voteOf("Vote: B"), "B");
  assert.equal(voteOf("Vote: a phased rollout"), "a phased rollout");
  assert.equal(voteOf("Vote: d"), "D");
  assert.equal(voteOf("Vote: e.g. keep it as is"), "e.g. keep it as is", "e.g. is prose");
  assert.equal(voteOf("Voto: i.e. no cambiar nada"), "i.e. no cambiar nada");
  assert.equal(voteOf("Vote: E. the fifth"), "E");
  console.log("ok: lowercase votes");
}

// 4. A rewind whose pre-turn changes don't apply back says so, and where they are.
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
if (hasGit) {
  const repo = await mkdtemp(join(tmpdir(), "faro-partial-"));
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, encoding: "utf8" });
  try {
    g("init", "-q");
    await writeFile(join(repo, "a.txt"), "one\n");
    g("add", ".");
    g("commit", "-qm", "init");
    // Before the turn: a new file staged, so the checkpoint's stash carries it.
    await writeFile(join(repo, "b.txt"), "staged\n");
    g("add", "b.txt");
    const cp = await guard.takeCheckpoint(repo);
    assert.ok(cp && cp.stash);
    // The turn unstages it and writes something else there: applying the stash back can't create it.
    g("rm", "-q", "--cached", "b.txt");
    await writeFile(join(repo, "b.txt"), "the turn's own\n");
    await assert.rejects(guard.rewindTo(cp), (error) => {
      assert.ok(error instanceof guard.PartialRewind, String(error));
      assert.match(error.message, new RegExp(`git stash apply ${cp.stash.slice(0, 12)}`));
      return true;
    });
    assert.equal(g("rev-parse", "HEAD").trim(), cp.head, "the reset itself happened");
    assert.equal((await readFile(join(repo, "b.txt"), "utf8")).replace(/\r\n/g, "\n"), "the turn's own\n", "nothing overwritten");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
  console.log("ok: partial rewind");
}

console.log("v1.9: all passed");
