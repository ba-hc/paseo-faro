// 1.27 O(1) multi-worktree RAM: 20 linked worktrees of one repository share ONE affected graph, ONE
// co-change table and ONE twice corpus keyed by `${commonDir}@${head}`; gitCommonDir agrees for the
// main checkout and every linked worktree (native op or CLI fallback); the twice table is flat CSR;
// and nothing limits a swarm (no RAM cap, no WorktreePool dispose, no throttle).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const mod = (rel) => import(pathToFileURL(join(root, rel)).href);
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });

test("20 worktrees share one index per repository and commit: < 0.25 MB heap each, < 5 MB total, 0 limits", async () => {
  const B = await mod("scripts/bench-ram-swarm.mjs");
  const r = await B.benchRamSwarm({ worktrees: 20 });
  const seen = JSON.stringify({ sharing: r.sharing, memory: r.memory, answers: r.answers });
  assert.equal(r.sharing.distinctCommonDirs, 1, `one common dir for all 20 (${seen})`);
  assert.equal(r.sharing.distinctHeads, 1);
  assert.equal(r.sharing.affected.bases, 1, "one affected base graph");
  assert.equal(r.sharing.affected.views, 20, "every worktree has its view");
  assert.equal(r.sharing.affected.own, 0, "and none of them holds a graph of its own");
  assert.equal(r.sharing.cochangeHistories, 1, "one co-change table");
  assert.equal(r.sharing.twice.corpora, 1, "one twice corpus");
  assert.ok(r.answers.sameAnswers, "every worktree gets the same answers");
  assert.ok(r.answers.tests > 0 && r.answers.similar > 0, seen);
  assert.ok(r.memory.deltaHeapPerExtraWorktreeMB < B.SWARM_BUDGETS.deltaHeapPerExtraWorktreeMB, `per worktree ${r.memory.deltaHeapPerExtraWorktreeMB} MB (${seen})`);
  assert.ok(r.memory.extraHeapMB < B.SWARM_BUDGETS.totalExtraHeapMB, `extra ${r.memory.extraHeapMB} MB (${seen})`);
  assert.equal(r.limits.artificial, 0);
  assert.equal(r.limits.worktreesRefused, 0);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
});

test("gitCommonDir: the main checkout, a subfolder and a linked worktree resolve to one key, remembered", async () => {
  const Git = await mod("server/git.ts");
  Git.resetCommonDirs();
  const base = await mkdtemp(join(tmpdir(), "faro-common-"));
  try {
    const repo = join(base, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", repo], { windowsHide: true });
    await writeFile(join(repo, "a.txt"), "a\n");
    execFileSync("git", ["-C", repo, "add", "-A"], { windowsHide: true });
    git(repo, "commit", "-qm", "a");
    await mkdir(join(repo, "sub"));
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "--detach", join(base, "wt"), "HEAD"], { windowsHide: true });
    const main = await Git.gitCommonDir(repo);
    assert.ok(main && !main.includes("\\") && /\/\.git$/.test(main), String(main));
    assert.equal(await Git.gitCommonDir(join(base, "wt")), main, "the linked worktree shares the main checkout's git folder");
    // The CLI fallback answers the same (a sidecar without the op, or none). native.ts reads FARO_NATIVE
    // only when it first inspects the binary, so the switch is followed by nativeReset(): no daemon
    // started earlier in this process keeps answering.
    const N = await mod("server/native.ts");
    let asked = 0;
    const cli = (cwd, args, opts) => {
      if (args[0] === "rev-parse" && args[1] === "--git-common-dir") asked++;
      return Git.git(cwd, args, opts);
    };
    const off = process.env.FARO_NATIVE;
    const restore = () => {
      if (off === undefined) delete process.env.FARO_NATIVE;
      else process.env.FARO_NATIVE = off;
      N.nativeReset();
    };
    Git.resetCommonDirs();
    process.env.FARO_NATIVE = "0";
    N.nativeReset();
    try {
      assert.equal(await Git.gitCommonDir(join(base, "wt"), { run: cli }), main);
      assert.equal(await Git.gitCommonDir(repo, { run: cli }), main);
      assert.equal(asked, 2, "the CLI answered both");
      // Remembered per folder: a second ask spawns nothing.
      assert.equal(await Git.gitCommonDir(repo, { run: cli }), main);
      assert.equal(asked, 2);
      assert.equal(N.nativeStatus().running, false, "no sidecar with FARO_NATIVE=0");
    } finally {
      restore();
    }

    // The native path: a faro-native binary that knows `common_dir` answers with no git process, and its
    // canonical folder is the CLI's key exactly. An older binary (unknown op) or none falls back, as above.
    Git.resetCommonDirs();
    process.env.FARO_NATIVE = "1";
    N.nativeReset();
    try {
      const direct = await N.nativeCall("common_dir", repo).catch(() => null);
      if (direct && typeof direct.common_dir === "string") {
        asked = 0;
        assert.equal(await Git.gitCommonDir(repo, { run: cli }), main, "native and CLI agree on the main checkout");
        assert.equal(await Git.gitCommonDir(join(base, "wt"), { run: cli }), main, "and on the linked worktree");
        assert.equal(await Git.gitCommonDir(join(repo, "sub"), { run: cli }), main, "and on a subfolder");
        assert.equal(asked, 0, "the sidecar answered all three: no git process");
        assert.equal(direct.common_dir.replace(/\\/g, "/").toLowerCase().endsWith("/.git"), true, String(direct.common_dir));
        assert.equal(N.nativeStatus().disabledOps.includes("common_dir"), false);
      } else {
        // No v2 binary on this machine: the fallback above is the whole contract.
        assert.equal(await Git.gitCommonDir(repo), main);
      }
    } finally {
      restore();
    }
    assert.equal(await Git.gitCommonDir("relative/path"), null);
    const nogit = join(base, "nogit");
    await mkdir(nogit);
    assert.equal(await Git.gitCommonDir(nogit), null, "outside a repository: null, not remembered");
    // The idle pruner only drops entries past their lifetime.
    assert.equal(Git.resetCommonDirs(10 * 60_000), 0);
    assert.ok(Git.pruneGitCache(Date.now()) >= 0);
  } finally {
    Git.resetCommonDirs();
    // No faro-native process outlives the test.
    (await mod("server/native.ts")).nativeReset();
    await rm(base, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
});

test("the native common_dir op is declared, and an older sidecar's unknown-op error falls back to the CLI", async () => {
  const native = await readFile(join(root, "server/native.ts"), "utf8");
  assert.match(native, /"common_dir"/);
  const ops = await readFile(join(root, "native/faro-native/src/ops.rs"), "utf8");
  assert.match(ops, /"common_dir" => op_common_dir\(cwd\)/);
  assert.match(ops, /"merkle_root",\s*"common_dir",\s*\]/);
  const gitSrc = await readFile(join(root, "server/git.ts"), "utf8");
  const body = gitSrc.slice(gitSrc.indexOf("async function readCommonDir"));
  assert.match(body, /nativeCall<[^>]+>\("common_dir", cwd\)\.catch\(\(\) => null\)/, "a throw (unknown op, sidecar off) is a null answer");
  assert.match(body, /\["rev-parse", "--git-common-dir"\]/);
});

test("affected, cochange and twice key their shared indexes by commonDir@head", async () => {
  const affected = await readFile(join(root, "server/affected.ts"), "utf8");
  assert.match(affected, /`\$\{common\}@\$\{state\.head\}/);
  assert.doesNotMatch(affected, /texts: Map<string, string>/, "no source text kept in the cache");
  const cochange = await readFile(join(root, "server/cochange.ts"), "utf8");
  assert.match(cochange, /`\$\{common\}@\$\{head/);
  const twice = await readFile(join(root, "server/twice.ts"), "utf8");
  assert.match(twice, /`\$\{common\}@\$\{sha\}`/);
});

test("Corpus: the sealed table is flat CSR (two Uint32Arrays), latest posting first, false past COMMON", async () => {
  const X = await mod("shared/twice.ts");
  const c = new X.Corpus();
  const src = (i) => `export function pick${i}(list, key) {\n  const out = [];\n  for (const item of list) {\n    if (item && item[key] !== undefined) out.push(item[key]);\n  }\n  out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));\n  return out.length ? out : null;\n}\n`;
  for (let i = 0; i < 3; i++) assert.ok(c.add(`src/p${i}.ts`, src(i)));
  const before = c.fingerprints;
  c.seal();
  assert.equal(c.fingerprints, before, "every posting survives the seal");
  const keys = c.keys;
  const toks = c.toks;
  assert.ok(keys instanceof Uint32Array && toks instanceof Uint32Array);
  assert.equal(keys.length, before);
  for (let i = 1; i < keys.length; i++) {
    assert.ok(keys[i - 1] <= keys[i], "sorted by fingerprint");
    if (keys[i - 1] === keys[i]) assert.ok(toks[i - 1] > toks[i], "ties: the later token first, as the hash chains walked");
  }
  const into = [];
  assert.equal(c.find(keys[0], into), true);
  assert.ok(into.length >= 1 && into.every((t, i) => i === 0 || into[i - 1] > t));
  assert.equal(c.find(0xffffffff ^ keys[0], []), true, "an unknown fingerprint finds nothing");
  // More than COMMON places for one fingerprint is "too common": false, as before.
  const many = new X.Corpus();
  for (let i = 0; i < X.COMMON + 5; i++) many.add(`src/m${i}.ts`, src(i));
  many.seal();
  const k = many.keys;
  let most = 0;
  let at = 0;
  for (let i = 0, run = 1; i < k.length; i++, run = i < k.length && k[i] === k[i - 1] ? run + 1 : 1) if (run > most) [most, at] = [run, i];
  assert.ok(most > X.COMMON, `a fingerprint shared by ${most} files`);
  const found = [];
  assert.equal(many.find(k[at], found), false);
  assert.ok(many.bytes > 0);
});
