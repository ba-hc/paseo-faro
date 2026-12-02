import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { closingQuestion, unverifiedClaim } = await load("/shared/recap.ts");
const { classify, classifyDetail } = await load("/shared/router.ts");
const { digestOf } = await load("/server/digest.ts");
const { flowOf } = await load("/server/spend.ts");
const { verifyClaim, parseWorkerResult } = await load("/shared/worker.ts");
const { fileDiff } = await load("/server/actions.ts");

let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}

// 1. A diff is shown as git prints it: identical lines and passing-looking lines stay.
if (hasGit) {
  const dir = await mkdtemp(join(tmpdir(), "faro-diff-"));
  const g = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8" });
  try {
    g("init", "-q");
    await writeFile(join(dir, "list.txt"), "start\n");
    g("add", ".");
    g("commit", "-qm", "init");
    await writeFile(join(dir, "list.txt"), "start\n}\n}\n}\nok 1 - passes\nok 2 - passes\nok 3 - passes\n");
    const { diff } = await fileDiff(dir, "list.txt");
    assert.equal((diff.match(/^\+\}$/gm) ?? []).length, 3, "three closing braces, not one with ×3");
    assert.equal((diff.match(/^\+ok \d - passes$/gm) ?? []).length, 3, "lines that look like passing tests stay");
    assert.doesNotMatch(diff, /×3|passing lines/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log("ok: diffs untouched");
}

// 2. Questions: above a plain Next line, waiting phrases, and no rhetoric.
{
  assert.equal(closingQuestion("The fix is in. Do you want me to deploy?\n\nNext: deploy once you say so."), "Do you want me to deploy?");
  assert.equal(closingQuestion("Which one? I picked B.\n\nNext: run the migration."), null, "a question answered on the spot");
  assert.equal(closingQuestion("Turns out the cache was stale — who knew?"), null);
  assert.equal(closingQuestion("Funciona, ¿verdad?"), null);
  assert.equal(closingQuestion("¿Uso Postgres o SQLite?\n\nEspero tu respuesta."), "¿Uso Postgres o SQLite?");
  assert.equal(closingQuestion("Todo listo para publicar.\n\nWaiting for your go-ahead."), "Waiting for your go-ahead.");
  assert.equal(closingQuestion("Let me know if you need anything else."), null, "a sign-off isn't a wait");
  console.log("ok: closing questions");
}

// 3. Unverified: counts either side of the verb, negations, and ticks that are decoration.
{
  assert.equal(unverifiedClaim("Done. All 42 tests pass."), false);
  assert.equal(unverifiedClaim("Fixed. Tests passed: 42"), false);
  assert.equal(unverifiedClaim("Arreglado; pasaron 42 pruebas."), false);
  assert.equal(unverifiedClaim("Done. 3/3 passing"), false);
  assert.equal(unverifiedClaim("It's not done yet, the migration still fails."), false, "a negated claim isn't one");
  assert.equal(unverifiedClaim("El login todavía no funciona."), false);
  assert.equal(unverifiedClaim("No está listo."), false);
  assert.equal(unverifiedClaim("✓ Done"), true, "a tick alone is decoration");
  assert.equal(unverifiedClaim("Fixed the bug ✓"), true);
  assert.equal(unverifiedClaim("Fixed. ✓ 42 tests"), false);
  assert.equal(unverifiedClaim("Listo: ✓ typecheck, ✓ tests"), false);
  console.log("ok: unverified claims");
}

// 4. Router: no keyword means build work, short or not; "resume" and "tema" alone aren't kinds.
{
  assert.equal(classify("add a CSV export"), "build");
  assert.equal(classify("Añade exportar a CSV"), "build");
  assert.equal(classify("hola"), "quick");
  assert.equal(classify("gracias!"), "quick");
  assert.deepEqual(classifyDetail("resume the migration where it stopped").hits, [], "English resume is continue");
  assert.deepEqual(classifyDetail("resúmeme el módulo de pagos").hits, ["explore"]);
  assert.deepEqual(classifyDetail("sobre el tema de las facturas, añade un campo").hits, [], "tema is a topic");
  assert.deepEqual(classifyDetail("añade un tema oscuro").hits, ["ui"]);
  console.log("ok: router defaults");
}

// 5. Scheduled runs with changes reach the digest; their flow is "schedule".
{
  const now = Date.parse("2026-11-29T09:00:00Z");
  const agent = (id, result) => ({
    id,
    title: "⏰ Nightly deps",
    cwd: "/work/app/worktrees/nightly",
    status: "idle",
    requiresAttention: true,
    attentionReason: "finished",
    attentionTimestamp: "2026-11-29T07:00:00Z",
    metadata: { "faro.schedule": { id: "s1", name: "Nightly deps" }, ...(result ? { "faro.schedule.result": result } : {}) },
  });
  const d = digestOf([agent("a1", { commits: 2, dirty: 0, verdict: "check passes" }), agent("a2", { commits: 0, dirty: 3, verdict: "check fails" }), agent("a3", null)], now);
  assert.match(d.body, /2 commits on its branch, check passes/);
  assert.match(d.body, /3 uncommitted on its branch, check fails/);
  assert.match(d.title, /1 failed/);
  assert.equal(d.body.split("\n").filter((l) => l.includes("Nightly")).length, 2, "a run not yet checked isn't listed");
  assert.equal(flowOf({ metadata: { "faro.schedule": { id: "s1" } } }), "schedule");
  assert.equal(flowOf({ metadata: { "faro.autorun": "/work/app" } }), "auto-run");
  assert.equal(flowOf({ labels: { "faro/role": "hive" } }), "swarm", "a swarm's agents are not booked as chat");
  console.log("ok: schedules in the digest");
}

// 6. A child that did nothing doesn't pass as DONE on a sibling's changes in the same folder.
{
  const claim = parseWorkerResult('```faro-result\n{"status": "done", "files": ["src/a.ts"], "checkPassed": true}\n```');
  const sibling = verifyClaim(claim, "build", ["src/other.ts"], null);
  assert.equal(sibling.status, "UNVERIFIED");
  assert.ok(sibling.notes.some((n) => n.includes("none of the files it lists changed")));
  assert.ok(sibling.notes.some((n) => n.includes("another agent's")));
  assert.equal(verifyClaim(claim, "build", ["src/a.ts", "src/other.ts"], null).status, "DONE");
  const folder = parseWorkerResult('```faro-result\n{"status": "done", "files": ["src/"], "checkPassed": true}\n```');
  assert.equal(verifyClaim(folder, "build", ["src/deep/x.ts"], null).status, "DONE", "a folder covers its files");
  console.log("ok: subagent attribution");
}

console.log("accuracy: all passed");
