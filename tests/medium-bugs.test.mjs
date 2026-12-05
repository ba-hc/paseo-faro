import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const Hard = await load("/server/hardchecks.ts");
const Actions = await load("/server/actions.ts");
const { gitSummary } = await load("/server/git.ts");
const Trust = await load("/server/trust.ts");
const Check = await load("/server/check.ts");
const Project = await load("/server/project.ts");
const Router = await load("/shared/router.ts");

const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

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
async function makeRepo(prefix = "faro-medium-") {
  const dir = await tmp(prefix);
  git(dir, "init", "-q", "-b", "main");
  await writeFile(join(dir, "README.md"), "# repo\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}
async function canLink(target, path, type) {
  try {
    await symlink(target, path, type);
    return true;
  } catch {
    return false;
  }
}

// ── Hard checks: untracked files keep the same repo-relative base from a subfolder ─────────────
test("hard checks read untracked files from the repository top when cwd is a subfolder", async (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const repo = await makeRepo("faro-medium-hard-");
  const sub = join(repo, "sub");
  await mkdir(sub, { recursive: true });
  await writeFile(join(sub, "secret.ts"), 'export const key = "AKIA1234567890ABCDEF";\n');

  Hard.resetHardChecks();
  const h = await Hard.readHardChecks(sub, { fresh: true });
  assert.deepEqual(h.secrets.map((s) => s.path), ["sub/secret.ts"], "the path is the repo-relative one git diff uses");
  assert.equal(h.files, 1);
});

// ── Actions: an untracked symlink is masked, not followed out of the repo ─────────────────────
test("fileDiff masks an untracked symlink instead of reading its target", async (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const repo = await makeRepo("faro-medium-diff-");
  const outside = await tmp("faro-medium-diff-out-");
  await writeFile(join(outside, "secret.txt"), "TOKEN=super-secret-value\n");
  if (!(await canLink(outside, join(repo, "leak"), process.platform === "win32" ? "junction" : "dir"))) {
    return t.skip("symlinks are not available here");
  }
  await writeFile(join(repo, "plain.txt"), "hello\n");

  const summary = await gitSummary(repo);
  const leaked = summary.files.find((f) => f.path.startsWith("leak"));
  assert.ok(leaked, "the linked folder is listed as an untracked change");
  const masked = await Actions.fileDiff(repo, leaked.path);
  assert.match(masked.diff, /symlink/i);
  assert.doesNotMatch(masked.diff, /super-secret-value/);
  const plain = await Actions.fileDiff(repo, "plain.txt");
  assert.match(plain.diff, /\+hello/);
});

// ── Trust: CRLF and LF checkouts hash the same; the card shows the preview URL ────────────────
test("trust hashes ignore CRLF and the trust card exposes preview.url", async () => {
  const lf = Trust.hashCommandFiles([{ name: ".faro/check", body: Buffer.from("node check.js\n") }]);
  const crlf = Trust.hashCommandFiles([{ name: ".faro/check", body: Buffer.from("node check.js\r\n") }]);
  assert.equal(lf, crlf);
  const a = Trust.hashCommandFiles([
    { name: ".faro/check", body: Buffer.from("node check.js\n") },
    { name: ".faro/config.json", body: Buffer.from('{"check":"node check.js"}\n') },
  ]);
  const b = Trust.hashCommandFiles([
    { name: ".faro/check", body: Buffer.from("node check.js\r\n") },
    { name: ".faro/config.json", body: Buffer.from('{"check":"node check.js"}\r\n') },
  ]);
  assert.equal(a, b);
  assert.notEqual(lf, Trust.hashCommandFiles([{ name: ".faro/check", body: Buffer.from("node other.js\n") }]));

  const config = Project.parseProjectConfig(
    JSON.stringify({ preview: { url: "http://localhost:3000/", capture: "npx playwright screenshot {url} {out}" } }),
  );
  assert.ok(Check.configCommands(config).includes("preview.capture: npx playwright screenshot {url} {out}"));

  const dir = await tmp("faro-medium-trust-");
  await mkdir(join(dir, ".faro"), { recursive: true });
  await writeFile(
    join(dir, ".faro", "config.json"),
    JSON.stringify({ check: "node check.js", preview: { url: "http://localhost:4321/", capture: "npx shot {url} {out}" } }),
  );
  Trust.resetTrust();
  const pending = await Check.pendingRepoCommands(dir);
  assert.equal(pending?.previewUrl, "http://localhost:4321/", "the trust card data carries the URL it would capture");
  assert.equal(pending?.preview?.url, "http://localhost:4321/");
});

// ── Router: an invalid or past run-out time is ignored, never returned as a warning ────────────
test("windowPace ignores invalid, non-finite and past run-out times", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const reset = new Date(now + 2.5 * 3600_000).toISOString();
  const w = (runsOutAt) => ({ id: "five_hour", label: "5-hour", remainingPct: 20, resetsAt: reset, durationSeconds: 5 * 3600, runsOutAt });
  for (const bad of ["not a date", "Infinity", "NaN", new Date(0).toISOString(), new Date(now - 60_000).toISOString(), Infinity]) {
    const p = Router.windowPace(w(bad), now);
    assert.ok(p, String(bad));
    assert.notEqual(p.runsOutAt, bad, String(bad));
    if (p.runsOutAt !== null) {
      const at = Date.parse(p.runsOutAt);
      assert.ok(Number.isFinite(at) && at > now && at < Date.parse(reset), `${bad} -> ${p.runsOutAt}`);
    }
  }
  // A valid reported time before the reset is still shown.
  const good = new Date(now + 30 * 60_000).toISOString();
  assert.equal(Router.windowPace(w(good), now).runsOutAt, good);
});
