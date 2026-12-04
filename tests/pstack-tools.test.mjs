// Faro 1.25 pstack rigor: interrogate, blast radius and verify setup, pure logic and against real temp git repositories.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const P = await load("/shared/pstack.ts");
const I = await load("/server/interrogate.ts");
const B = await load("/server/blast-radius.ts");
const V = await load("/server/verify-setup.ts");

const temps = [];
async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), "faro-pstack-"));
  temps.push(dir);
  return dir;
}
const gitIn = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Faro Test", "-c", "user.email=faro@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" }).toString();
async function put(dir, path, text) {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), text);
}
async function repo(files) {
  const dir = await tempDir();
  gitIn(dir, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(files)) await put(dir, path, text);
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-q", "-m", "init");
  return dir;
}

test.after(async () => {
  for (const d of temps) await rm(d, { recursive: true, force: true }).catch(() => undefined);
});

const finding = (o) => ({ id: "x", title: "Crash on empty input", vendor: "anthropic", command: "node probe.mjs", expected: "ok", observed: "exit 1", verified: true, rootCauseKey: "empty-input", ...o });

// ── Pure ──────────────────────────────────────────────────────────────────────

test("proof levels have the pstack labels and grade from the strongest evidence", () => {
  assert.deepEqual(P.PROOF_LABELS, { 1: "Asserted", 2: "Line-cited", 3: "Path-walked", 4: "Executed proof", 5: "Live repro" });
  assert.equal(P.gradeProof({}), 1);
  assert.equal(P.gradeProof({ cited: true }), 2);
  assert.equal(P.gradeProof({ cited: true, walked: true }), 3);
  assert.equal(P.gradeProof({ cited: true, walked: true, executed: true }), 4);
  assert.equal(P.gradeProof({ executed: true, live: true }), 5);
});

test("mergeInterrogateFindings drops style and unproven findings and merges root causes across vendors", () => {
  const out = P.mergeInterrogateFindings([
    finding({ id: "a1", vendor: "anthropic", files: ["src/a.ts"] }),
    finding({ id: "b1", vendor: "openai", rootCauseKey: "  Empty-Input ", title: "Empty input throws", files: ["src/a.ts", "src/b.ts"] }),
    finding({ id: "s1", title: "Nit: rename variable for readability", rootCauseKey: "style" }),
    finding({ id: "u1", title: "Race in queue", verified: false, rootCauseKey: "race" }),
    finding({ id: "c1", title: "No command given", command: "  ", rootCauseKey: "nocmd" }),
    finding({ id: "o1", title: "Claimed without output", observed: "", rootCauseKey: "noobs" }),
    finding({ id: "k1", title: "Wrong total on refund", vendor: "deepseek", rootCauseKey: "refund-total" }),
  ]);
  assert.equal(out.findings.length, 2);
  const empty = out.findings.find((f) => f.rootCauseKey === "empty-input");
  assert.equal(empty.vendor, "anthropic, openai");
  assert.deepEqual(empty.files, ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(out.vendors, ["anthropic", "openai", "deepseek"]);
  assert.equal(out.droppedCount, 4);
  assert.equal(out.droppedReasons.length, 4);
  assert.ok(out.droppedReasons.some((r) => /style/.test(r)));
  assert.ok(out.droppedReasons.some((r) => /no observed proof/.test(r)));
  assert.ok(out.droppedReasons.some((r) => /no command/.test(r)));
});

test("proofHolds and isSafeProofCommand", () => {
  assert.equal(P.proofHolds({ code: 1, output: "ok" }, "ok"), true);
  assert.equal(P.proofHolds({ code: 0, output: "got 3" }, "got 4"), true);
  assert.equal(P.proofHolds({ code: 0, output: "got 4" }, "got 4"), false);
  assert.equal(P.proofHolds({ code: 0, output: "anything" }, ""), false);
  assert.equal(P.proofHolds({ code: null, output: "", timedOut: true }, "x"), true);
  for (const ok of ["node probe.mjs", "npm test", "git diff HEAD", "rg -n foo src", "curl -s http://localhost:3000/health"]) assert.equal(P.isSafeProofCommand(ok), true, ok);
  for (const bad of ["rm -rf .", "node a.mjs && rm x", "git push", "git commit -m x", "cat a > b", "echo $(whoami)", "curl https://evil.example", "curl -X POST http://localhost:1/x", "node `x`", ""]) assert.equal(P.isSafeProofCommand(bad), false, bad);
});

test("parseInterrogateAnswer reads the JSON array and never trusts the adversary's verification", () => {
  const got = P.parseInterrogateAnswer('Here:\n[{"title":"Off by one","command":"node t.mjs","expected":"3","observed":"2","rootCauseKey":"obo","files":["a.ts"]},{"nope":1}]', "openai", "o-");
  assert.equal(got.length, 1);
  assert.equal(got[0].id, "o-1");
  assert.equal(got[0].vendor, "openai");
  assert.equal(got[0].verified, false);
  assert.deepEqual(P.parseInterrogateAnswer("no json", "x"), []);
  assert.deepEqual(P.parseInterrogateAnswer(null, "x"), []);
});

test("boundaryOf classifies the non-grep boundaries", () => {
  assert.equal(P.boundaryOf("shared/envs-contracts.ts"), "wire");
  assert.equal(P.boundaryOf("shared/contract-rpc.ts"), "wire");
  assert.equal(P.boundaryOf("api/schema.proto"), "wire");
  assert.equal(P.boundaryOf("native/src/lib.rs"), "ffi-wasm");
  assert.equal(P.boundaryOf("server/faro-core.wasm"), "ffi-wasm");
  assert.equal(P.boundaryOf("server/native.ts"), "sidecar");
  assert.equal(P.boundaryOf("server/hooks/turn.ts"), "hook");
  assert.equal(P.boundaryOf("package.json"), "config");
  assert.equal(P.boundaryOf("scripts/build.mjs"), "config");
  assert.equal(P.boundaryOf("client/panel.tsx"), "ui");
  assert.equal(P.boundaryOf("shared/router.ts"), "type");
  assert.equal(P.boundaryOf("server/envs.ts"), null);
});

// ── Interrogate against a real repository ─────────────────────────────────────

test("interrogate re-runs each candidate's proof in the repository and keeps only what it proves", async () => {
  I.resetInterrogate();
  const dir = await repo({ "src/a.mjs": "export const a = 1;\n", "fail.mjs": "console.log('got 2'); process.exit(3);\n", "pass.mjs": "console.log('ok');\n" });
  await put(dir, "src/a.mjs", "export const a = 2;\n");
  const report = await I.interrogate(dir, {
    intent: "bump a",
    now: 42,
    candidates: [
      // The client claims it is verified and unproven both ways: the daemon decides.
      finding({ id: "p1", title: "a returns 2", command: "node fail.mjs", expected: "got 1", observed: "", verified: false, rootCauseKey: "a-value", vendor: "anthropic" }),
      finding({ id: "p2", title: "a returns the wrong value", command: "node fail.mjs", expected: "got 1", rootCauseKey: "A-Value", vendor: "openai" }),
      finding({ id: "d1", title: "pass is broken", command: "node pass.mjs", expected: "ok", rootCauseKey: "pass", verified: true }),
      finding({ id: "x1", title: "dangerous", command: "rm -rf src", expected: "", rootCauseKey: "rm", verified: true }),
      finding({ id: "n1", title: "Style: prefer const", command: "node fail.mjs", rootCauseKey: "style" }),
    ],
  });
  assert.ok(report);
  assert.equal(report.ranAt, 42);
  assert.equal(report.intent, "bump a");
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].vendor, "anthropic, openai");
  assert.equal(report.findings[0].verified, true);
  assert.match(report.findings[0].observed, /exit 3/);
  assert.match(report.findings[0].observed, /got 2/);
  assert.deepEqual(report.vendors, ["anthropic", "openai"]);
  assert.equal(report.droppedCount, 3);
  // Nothing outside the read-only allowlist ran.
  assert.equal(await readFile(join(dir, "src/a.mjs"), "utf8"), "export const a = 2;\n");
  assert.deepEqual(await I.lastInterrogate(join(dir, "src")), report);
  const diff = await I.workingDiff(dir);
  assert.match(diff.diff, /export const a = 2/);
});

test("interrogate takes an adversary's findings and still re-verifies them", async () => {
  I.resetInterrogate();
  const dir = await repo({ "x.mjs": "process.exit(1);\n", "y.mjs": "1;\n" });
  await put(dir, "y.mjs", "2;\n");
  let saw = null;
  const report = await I.interrogate(dir, {
    adversary: async (top, diff, intent) => {
      saw = { diff, intent };
      return [
        { id: "a", title: "x exits 1", vendor: "deepseek", command: "node x.mjs", expected: "", observed: "", verified: false, rootCauseKey: "x" },
        { id: "b", title: "x exits 1 too", vendor: "google", command: "node x.mjs", expected: "", observed: "", verified: false, rootCauseKey: "x" },
      ];
    },
  });
  assert.match(saw.diff, /\+2;/);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].vendor, "deepseek, google");
});

test("interrogate outside a repository is null", async () => {
  assert.equal(await I.interrogate(await tempDir()), null);
});

// ── Blast radius against a real repository ────────────────────────────────────

test("analyzeBlastRadius finds wire, WASM/FFI and sidecar boundaries and grades proof 2 → 4", async () => {
  B.resetBlastRadius();
  const dir = await repo({
    "shared/thing-contracts.ts": "export const a = 1;\n",
    "server/user.ts": 'import { a } from "../shared/thing-contracts";\nexport const b = a;\n',
    "native/src/lib.rs": "pub fn f() {}\n",
    "server/native.ts": "export const wire = {};\n",
    "src/plain.ts": "export const p = 1;\n",
    "ok.mjs": "console.log('typecheck clean');\n",
    "bad.mjs": "console.error('TS2322'); process.exit(2);\n",
  });
  await put(dir, "shared/thing-contracts.ts", "export const a = 1;\nexport const added = 2;\n");
  await put(dir, "native/src/lib.rs", "pub fn f() {}\npub fn g() {}\n");
  await put(dir, "server/native.ts", "export const wire = { v: 2 };\n");
  await put(dir, "src/plain.ts", "export const p = 2;\n");

  const cited = await B.analyzeBlastRadius(dir, { now: 7 });
  assert.equal(cited.ranAt, 7);
  assert.equal(cited.proofLevel, 2, "lines cited; the contract's importer is outside the diff, so not walked");
  const kinds = cited.risks.map((r) => r.boundary).sort();
  assert.deepEqual(kinds, ["ffi-wasm", "sidecar", "wire"]);
  const wire = cited.risks.find((r) => r.boundary === "wire");
  assert.match(wire.location, /shared\/thing-contracts\.ts:2/);
  assert.match(wire.title, /server\/user\.ts/);
  assert.ok(cited.cleared.includes("No hook boundary touched"));
  assert.ok(cited.cleared.includes("No ui boundary touched"));
  assert.match(cited.safeBecause, /Not proven yet/);
  assert.equal(cited.proofCommand, undefined);
  assert.deepEqual(cited.boundariesChecked, ["wire", "type", "ffi-wasm", "sidecar", "hook", "config", "ui"]);

  const proven = await B.analyzeBlastRadius(dir, { proofCommand: "node ok.mjs" });
  assert.equal(proven.proofLevel, 4);
  assert.equal(proven.proofCommand, "node ok.mjs");
  assert.match(proven.proofOutput, /typecheck clean/);
  assert.match(proven.safeBecause, /`node ok\.mjs` passes/);
  assert.ok(proven.risks.every((r) => r.checkCommand === "node ok.mjs"));

  const failed = await B.analyzeBlastRadius(dir, { proofCommand: "node bad.mjs" });
  assert.equal(failed.proofLevel, 2);
  assert.match(failed.proofOutput, /TS2322/);
  assert.match(failed.safeBecause, /failed/);

  assert.deepEqual(await B.lastBlastRadius(dir), failed);
});

test("analyzeBlastRadius walks a contract whose importers all changed with it (level 3), and asserts nothing on a clean tree (level 1)", async () => {
  B.resetBlastRadius();
  const dir = await repo({
    "shared/thing-contracts.ts": "export const a = 1;\n",
    "server/user.ts": 'import { a } from "../shared/thing-contracts";\nexport const b = a;\n',
  });
  const clean = await B.analyzeBlastRadius(dir);
  assert.equal(clean.proofLevel, 1);
  assert.equal(clean.risks.length, 0);
  assert.match(clean.safeBecause, /Nothing changed/);

  await put(dir, "shared/thing-contracts.ts", "export const a = 2;\n");
  await put(dir, "server/user.ts", 'import { a } from "../shared/thing-contracts";\nexport const b = a + 1;\n');
  const walked = await B.analyzeBlastRadius(dir);
  assert.equal(walked.proofLevel, 3);
  assert.ok(walked.cleared.some((c) => /shared\/thing-contracts\.ts: every importer \(1\) changed with it/.test(c)));
});

test("analyzeBlastRadius reads a feature branch against main", async () => {
  B.resetBlastRadius();
  const dir = await repo({ "README.md": "x\n", "package.json": "{}\n" });
  gitIn(dir, "checkout", "-q", "-b", "feature");
  await put(dir, "package.json", '{"scripts":{"build":"x"}}\n');
  gitIn(dir, "commit", "-q", "-am", "scripts");
  const r = await B.analyzeBlastRadius(dir);
  assert.deepEqual(r.risks.map((x) => x.boundary), ["config"]);
  assert.match(r.risks[0].location, /package\.json:1/);
});

// ── Verify setup ──────────────────────────────────────────────────────────────

const sections = (md) => [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

test("interviewRepoForVerify: a web app", async () => {
  const dir = await repo({
    "package.json": JSON.stringify({ name: "shop-web", scripts: { dev: "vite --port 4100", build: "vite build", test: "vitest run", typecheck: "tsc --noEmit" }, dependencies: { react: "19" }, devDependencies: { vite: "6", "@playwright/test": "1" } }),
    "index.html": "<div id=root></div>",
    "src/main.tsx": "export {};\n",
    "pnpm-lock.yaml": "",
  });
  const plan = await V.interviewRepoForVerify(dir, { now: Date.UTC(2026, 11, 4) });
  assert.equal(plan.surface, "web");
  assert.equal(plan.appName, "shop-web");
  assert.equal(plan.launch, "pnpm run dev");
  assert.equal(plan.doctor, "pnpm run typecheck");
  assert.equal(plan.drive, "npx playwright test");
  assert.match(plan.evidence, /playwright-report/);
  assert.ok(plan.features.length >= 3 && plan.features.length <= 5);
  assert.deepEqual(sections(plan.markdown), ["Launch", "Doctor", "Drive", "Evidence", "Cleanup", "Feature Map"]);
  assert.match(plan.markdown, /Generated by Faro on 2026-12-04/);
  assert.match(plan.markdown, /\| Starts \| `pnpm run dev` \|/);
});

test("interviewRepoForVerify: a CLI and a Node library, and .faro/check wins as the doctor", async () => {
  const cli = await repo({ "package.json": JSON.stringify({ name: "tool", bin: { tool: "./bin/tool.js" }, dependencies: { commander: "12" } }), "bin/tool.js": "#!/usr/bin/env node\n" });
  const c = await V.interviewRepoForVerify(cli);
  assert.equal(c.surface, "cli");
  assert.equal(c.drive, "node bin/tool.js --help");
  assert.ok(c.features.some((f) => f.name === "Help"));

  const lib = await repo({ "package.json": JSON.stringify({ name: "maths", main: "index.js", scripts: { test: "node --test" } }), "index.js": "export const add = (a, b) => a + b;\n", ".faro/check": "# the check\nnpm test\n" });
  const l = await V.interviewRepoForVerify(lib);
  assert.equal(l.surface, "library");
  assert.equal(l.doctor, "npm test");
  assert.equal(l.drive, "npm test");
  assert.match(l.evidence, /node --test/);
  assert.deepEqual(sections(l.markdown), ["Launch", "Doctor", "Drive", "Evidence", "Cleanup", "Feature Map"]);
});

test("writeVerifyPlan writes .faro/verify.md, rewrites its own, and never overwrites yours", async () => {
  const dir = await repo({ "package.json": JSON.stringify({ name: "w", scripts: { test: "node --test" } }) });
  const plan = await V.interviewRepoForVerify(dir);
  const path = await V.writeVerifyPlan(plan);
  assert.equal(path, join(plan.cwd, ".faro", "verify.md"));
  assert.equal(await readFile(path, "utf8"), plan.markdown);
  assert.equal(await V.writeVerifyPlan(plan), path, "its own file is written again");
  await writeFile(path, "# my own verify notes\n");
  assert.equal(await V.writeVerifyPlan(plan), null);
  assert.equal(await readFile(path, "utf8"), "# my own verify notes\n");
});

test("the RPCs are named and bounded", () => {
  assert.equal(P.interrogateRun.name, "faro.pstack.interrogate.run");
  assert.equal(P.interrogateRead.name, "faro.pstack.interrogate.read");
  assert.equal(P.blastRun.name, "faro.pstack.blast.run");
  assert.equal(P.blastRead.name, "faro.pstack.blast.read");
  assert.equal(P.verifySetup.name, "faro.pstack.verify.setup");
  assert.equal(P.interrogateRun.input.safeParse({ cwd: "/x", candidates: Array.from({ length: 21 }, () => finding({})) }).success, false);
});
