import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { seatPool, seatsFor, readCouncil, COUNCIL_STATE_KEY } = await load("/shared/council.ts");
const { readGuardDone } = await load("/shared/contracts.ts");
const { presetName, samePreset } = await load("/client/logic.ts");
const { fileDiff } = await load("/server/actions.ts");

// 1. Council seats: Home previews exactly what the daemon runs.
{
  const p = (key, tier, score = 1) => ({ key, tier, score });
  const picks = [p("claude", "strong"), p("codex", "strong"), p("opencode", "fast")];
  assert.deepEqual(seatPool(picks).map((x) => x.key), ["claude", "codex"], "best tier when it has two");
  assert.deepEqual(seatPool([p("claude", "strong"), p("opencode", "fast")]).map((x) => x.key), ["claude", "opencode"], "else the top two");
  assert.deepEqual(seatPool([p("dead", "strong", -9)]), [], "no quota, no pool");
  // Four seats over two vendors: models repeat in turn.
  assert.deepEqual(seatsFor(picks, picks, 4).map((x) => x.key), ["claude", "codex", "claude", "codex"]);
  // A user's pick holds while it is available; a pick without quota falls back to the pool.
  const known = [...picks, p("gemini", "strong"), p("broke", "strong", -9)];
  assert.deepEqual(seatsFor(picks, known, 3, [undefined, "gemini", "broke"]).map((x) => x.key), ["claude", "gemini", "claude"]);
  assert.deepEqual(seatsFor([], known, 3), [], "nothing routed, no seats");
}

// 2. A council read back from metadata keeps its mode, lens pack, nonce and follow-ups.
{
  const state = {
    id: "c1",
    chairId: "chair",
    question: "Monorepo or not?",
    stage: "done",
    members: [{ id: "m1", lens: "Risk", lane: "claude", status: "done" }],
    quick: true,
    pack: "security",
    nonce: "ab12cd34",
    v: 1,
    followUps: { built: "agent-9", adr: "docs/adr/0001-monorepo.md" },
  };
  const back = readCouncil({ [COUNCIL_STATE_KEY]: state });
  assert.equal(back.quick, true);
  assert.equal(back.pack, "security");
  assert.equal(back.nonce, "ab12cd34");
  assert.deepEqual(back.followUps, { built: "agent-9", adr: "docs/adr/0001-monorepo.md" });
  // Junk is dropped, not trusted.
  const junk = readCouncil({ [COUNCIL_STATE_KEY]: { ...state, pack: "evil", nonce: "<x>", followUps: { built: 5, captain: true, adr: ["x"] } } });
  assert.equal(junk.pack, undefined);
  assert.equal(junk.nonce, undefined);
  assert.deepEqual(junk.followUps, { captain: true });
}

// 3. Guard cards acted on: strings only, the last 20.
{
  assert.deepEqual(readGuardDone(null), []);
  assert.deepEqual(readGuardDone(["a", 3, "b"]), ["a", "b"]);
  const many = Array.from({ length: 25 }, (_, i) => `t${i}`);
  assert.deepEqual(readGuardDone(many), many.slice(-20));
}

// 4. Presets keep the council's lens pack and quick round.
{
  const base = { mode: "council", choice: null, arenaIds: [], councilSize: 3, debate: false, isolate: false, planFirst: false };
  const name = (x) => presetName(x, () => "Profile");
  assert.equal(name({ ...base, councilPack: "security", quickCouncil: true }), "Council · 3 · security · quick");
  assert.equal(name({ ...base, councilPack: "general", debate: true }), "Council · 3 · always rebut");
  // Presets saved before 1.6.1 have no pack: they mean "general".
  assert.equal(samePreset(base, { ...base, councilPack: "general", quickCouncil: false }), true);
  assert.equal(samePreset(base, { ...base, councilPack: "product" }), false);
  assert.equal(samePreset(base, { ...base, quickCouncil: true }), false);
}

// 5. A file's diff for the Overview panel: git only, changed files only.
{
  const dir = await mkdtemp(join(tmpdir(), "faro-diff-"));
  try {
    const run = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    run("init", "-q");
    run("config", "user.email", "t@example.com");
    run("config", "user.name", "t");
    run("config", "commit.gpgsign", "false");
    await writeFile(join(dir, "a.txt"), "one\ntwo\n");
    await writeFile(join(dir, "same.txt"), "unchanged\n");
    run("add", ".");
    run("commit", "-qm", "init");
    await writeFile(join(dir, "a.txt"), "one\nthree\n");
    await writeFile(join(dir, "new.txt"), "fresh line\n");

    const changed = await fileDiff(dir, "a.txt");
    assert.match(changed.diff, /^-two$/m);
    assert.match(changed.diff, /^\+three$/m);
    assert.equal(changed.cut, false);

    const added = await fileDiff(dir, "new.txt");
    assert.match(added.diff, /^\+fresh line$/m, "an untracked file shows as additions");

    await assert.rejects(fileDiff(dir, "same.txt"), /no changes/, "an unchanged file is refused");
    await assert.rejects(fileDiff(dir, "../outside.txt"), /no changes/, "paths git doesn't report are refused");
    await assert.rejects(fileDiff("relative/dir", "a.txt"), /absolute/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

console.log("v1.6.1 ok");
