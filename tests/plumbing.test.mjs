import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { gh, GH_MISSING } = await load("/server/shell.ts");
const { gitSummary, sharedGitSummary, excludeScratch } = await load("/server/git.ts");
const { portFor, freePortFor } = await load("/server/bootstrap.ts");
const { Calm } = await load("/server/guard.ts");
const { pushTitle, pushBody } = await load("/shared/push-i18n.ts");
const { readProfiles, captainHome } = await load("/server/faro.ts");

let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. No gh on the host reads as "not installed", and only then.
{
  const path = process.env.PATH;
  const empty = await mkdtemp(join(tmpdir(), "faro-nogh-"));
  try {
    process.env.PATH = empty;
    const res = await gh(empty, ["--version"]);
    assert.equal(res.ok, false);
    assert.equal(res.missing, true);
    assert.equal(res.stderr, GH_MISSING);
  } finally {
    process.env.PATH = path;
    await rm(empty, { recursive: true, force: true });
  }
  console.log("ok: gh missing");
}

if (hasGit) {
  // 2. A new folder shows its files; Faro's scratch stays out of status through info/exclude.
  const dir = await mkdtemp(join(tmpdir(), "faro-plumb-"));
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
  try {
    g("init", "-q");
    await writeFile(join(dir, "a.txt"), "a\n");
    g("add", ".");
    g("commit", "-qm", "init");
    await mkdir(join(dir, "src", "feature"), { recursive: true });
    await writeFile(join(dir, "src", "feature", "one.ts"), "export const one = 1;\n");
    await writeFile(join(dir, "src", "feature", "two.ts"), "export const two = 2;\n");
    const s = await gitSummary(dir);
    assert.deepEqual(s.files.map((f) => f.path).sort(), ["src/feature/one.ts", "src/feature/two.ts"], "files, not one folder line");
    assert.equal(s.additions, 2);

    await excludeScratch(dir);
    const exclude = await readFile(join(dir, ".git", "info", "exclude"), "utf8");
    assert.match(exclude, /^\.faro\/shots\/$/m);
    assert.match(exclude, /^\.faro\/ledger\.md$/m);
    await mkdir(join(dir, ".faro", "shots"), { recursive: true });
    await writeFile(join(dir, ".faro", "shots", "x-before.png"), "png");
    await writeFile(join(dir, ".faro", "progress-abc.md"), "# progress");
    await writeFile(join(dir, ".faro", "plan.md"), "- [ ] task");
    const paths = (await gitSummary(dir)).files.map((f) => f.path);
    assert.ok(!paths.some((p) => p.includes("shots") || p.includes("progress")), paths.join(","));
    assert.ok(paths.includes(".faro/plan.md"), "the plan is yours, not scratch");
    await excludeScratch(dir);
    assert.equal(await readFile(join(dir, ".git", "info", "exclude"), "utf8"), exclude, "added once");

    // Panels polling one folder share a read.
    const [x, y] = [sharedGitSummary(dir), sharedGitSummary(dir)];
    assert.equal(x, y);
    await x;
    assert.equal(sharedGitSummary(dir), x, "and a fresh one is reused for a moment");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log("ok: untracked folders and scratch");
}

// 3. Worktree ports skip well-known blocks, and a block something already listens on.
{
  for (let i = 0; i < 200; i++) {
    const p = portFor(`/work/repo/worktrees/w${i}`, new Set());
    for (const known of [5173, 5432, 6379, 8000, 8080, 9000]) assert.ok(!(known >= p && known < p + 10), `${p} holds ${known}`);
  }
  const path = "/work/repo/worktrees/busy";
  const first = portFor(path, new Set());
  const server = createServer();
  const held = await new Promise((done) => {
    server.once("error", () => done(false));
    server.listen({ port: first }, () => done(true));
  });
  try {
    if (held) {
      const chosen = await freePortFor(path, new Set());
      assert.notEqual(chosen, first, "a busy block is skipped");
      assert.ok(chosen);
    }
  } finally {
    server.close();
  }
  console.log("ok: ports");
}

// 4. Calm pushes: a steady stream still goes out within the cap.
{
  const sent = [];
  const calm = new Calm(async (note) => void sent.push({ note, at: Date.now() }), 100, Date.now, 90_000, 250);
  const start = Date.now();
  for (let i = 0; i < 10; i++) {
    calm.add({ title: `A${i}`, body: "Finished.", key: `k${i}`, open: { type: "agent", agentId: `a${i}` } });
    await sleep(60);
  }
  assert.ok(sent.length >= 1, "something went out during the stream");
  assert.ok(sent[0].at - start < 450, `first push after ${sent[0].at - start} ms`);
  calm.dispose();
  console.log("ok: calm cap");
}

// 5. Pushes in Spanish: Faro's words translate, an agent's stay.
{
  assert.equal(pushTitle("es", "Fix login · app asks"), "Fix login · app pregunta");
  assert.equal(pushTitle("es", "2 need you · 1 failed · 3 working"), "2 te necesitan · 1 fallaron · 3 trabajando");
  assert.equal(pushTitle("es", "Refactor auth failed"), "Refactor auth falló");
  assert.equal(pushTitle("es", 'Arena "Dark mode" finished'), "Arena «Dark mode» terminada");
  assert.equal(pushTitle("es", "PR #42 is green"), "PR #42 en verde");
  assert.equal(pushTitle("en", "PR #42 is green"), "PR #42 is green");
  assert.equal(pushBody("es", "Moved the cache.\nNext: run the migration\nNot verified."), "Moved the cache.\nSiguiente: run the migration\nSin verificar.");
  assert.equal(pushBody("es", "Login · app: finished\nCron · api: Next: ship it\n+2 more"), "Login · app: terminó\nCron · api: Siguiente: ship it\n+2 más");
  assert.equal(pushBody("es", "Nightly · app: 2 commits, 1 uncommitted on its branch, check passes"), "Nightly · app: 2 commits, 1 sin commit en su rama, el check pasa");
  assert.equal(pushBody("es", "The deploy failed on staging"), "The deploy failed on staging", "an agent's sentence stays");
  console.log("ok: push language");
}

// 6. Profiles: tags in notes, not one person's profile ids.
{
  const paseo = (agentProfiles) => ({ config: { get: async () => ({ config: { agentProfiles } }) } });
  const list = [
    { id: "fast", name: "Fast", provider: "claude", model: "haiku" },
    { id: "main", name: "Main", provider: "claude", model: "opus", notes: "My usual [faro:default]" },
    { id: "lead", name: "Lead", provider: "codex", model: "gpt", notes: "[faro:captain]" },
    { id: "router-helper", name: "Helper", provider: "claude", model: "sonnet", notes: "[SUBAGENTE] only for the router" },
  ];
  const r = await readProfiles(paseo(list));
  assert.deepEqual(r.profiles.map((p) => p.id), ["fast", "main", "lead"], "tagged helpers are hidden");
  assert.equal(r.defaultId, "main");
  assert.equal(r.captainId, "lead");
  const plain = await readProfiles(paseo(list.slice(0, 1)));
  assert.equal(plain.defaultId, "fast", "no tag: the first profile");
  assert.equal(plain.captainId, null);
  const home = await captainHome(paseo(list), { chatsDir: join(tmpdir(), "faro-chats-test", "Chats") });
  assert.equal(home.profile?.id, "lead");
  assert.equal(home.pinned, true);
  const routed = await captainHome(paseo(list.slice(0, 2)), { chatsDir: join(tmpdir(), "faro-chats-test", "Chats") });
  assert.equal(routed.pinned, false, "no captain profile: the captain is routed");
  await rm(join(tmpdir(), "faro-chats-test"), { recursive: true, force: true });
  console.log("ok: profile tags");
}

console.log("plumbing: all passed");
