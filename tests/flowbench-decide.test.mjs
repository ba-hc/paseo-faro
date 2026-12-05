// The decision flow that is left, Council rounds: shape, its RPC input against the real zod contract, and
// score() against canned right, wrong, empty and garbled answers. No model runs here. Guided review, Approve
// for me, the critic and the side check went with Faro 2.0, and their flows with them.
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import council, { councilInput, letterOf } from "../bench/flows/flows/council.mjs";

import { startCouncil } from "../shared/contracts.ts";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const flows = [{ name: "council", title: "Council rounds", module: council, count: 6 }];
const prep = { cwd: "/bench/work", workspaceId: "ws-1" };

/** A recursive walk of fixture files, for the size budget. */
async function filesIn(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesIn(path)));
    else out.push(path);
  }
  return out;
}

// ── Shape: every module is the file it says it is, with runnable items ──

test("flow modules have the contract's shape", async () => {
  // Flow titles are 1.x headings: a title only has to be a heading in the 2.0 FLOWS.md or in the archived 1.x one.
  const docs = [await readFile(join(root, "docs", "FLOWS.md"), "utf8"), await readFile(join(root, "docs", "archive", "FLOWS-1.x.md"), "utf8")].join("\n");
  for (const { name, title, module, count } of flows) {
    assert.equal(module.id, name, `${name}: id equals the file name`);
    assert.equal(module.title, title, `${name}: title matches the FLOWS heading`);
    assert.match(docs, new RegExp(`^#{2,3} ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"), `${name}: FLOWS.md or the 1.x archive has the heading`);
    assert.equal(module.kind, "quality", `${name}: quality`);
    assert.ok(Number.isInteger(module.limitS) && module.limitS > 0 && module.limitS <= 900, `${name}: limitS <= 900`);
    assert.ok(Array.isArray(module.items) && module.items.length === count, `${name}: ${count} items`);
    assert.equal(new Set(module.items.map((item) => item.id)).size, module.items.length, `${name}: item ids are unique`);
    for (const fn of ["setup", "faro", "plain", "score"]) assert.equal(typeof module[fn], "function", `${name}: ${fn}()`);
  }
});

// ── The real zod schemas accept every input the modules build ──

test("every RPC input parses against its defineRpc schema", () => {
  for (const item of council.items) {
    const parsed = startCouncil.input.parse(councilInput(item, prep.workspaceId));
    assert.equal(parsed.size, 3);
    assert.ok(parsed.question.length >= 3 && parsed.question.length <= 8000);
  }
});

// ── Fixtures: tiny, Node-only projects with `npm test` = node --test ──

test("fixtures are small Node-only projects", async () => {
  const names = ["council"];
  for (const name of names) {
    const dir = join(root, "bench", "flows", "fixtures", name);
    const files = await filesIn(dir);
    assert.ok(files.length > 0, `${name}: fixtures exist`);
    let total = 0;
    for (const file of files) total += (await stat(file)).size;
    assert.ok(total < 30 * 1024, `${name}: ${total} bytes is under 30 KB`);
    const packages = files.filter((file) => basename(file) === "package.json");
    assert.ok(packages.length > 0, `${name}: has a package.json`);
    for (const file of packages) {
      const pkg = JSON.parse(await readFile(file, "utf8"));
      assert.equal(pkg.scripts?.test, "node --test", `${name}/${basename(join(file, ".."))}: node --test`);
    }
  }
});

// ── Council scoring ──

test("council score reads a decision letter exactly", () => {
  const item = council.items[0];
  assert.equal(council.score(item, { output: `Decision: ${item.answer} — the transaction wins.` }).score, 1);
  assert.equal(council.score(item, { output: `ANSWER: ${item.answer}` }).score, 1);
  const wrong = item.answer === "A" ? "B" : "A";
  assert.equal(council.score(item, { output: `Decision: ${wrong}) something else` }).score, 0);
  assert.equal(council.score(item, { output: "" }).score, 0);
  assert.equal(council.score(item, { output: "It depends on the team; both have merit." }).score, 0);
  for (const question of council.items) assert.equal(council.score(question, { output: `ANSWER: ${question.answer}` }).score, 1);
  assert.equal(letterOf("**Decision:** B) keep the lock"), "B");
  assert.equal(letterOf("the answer is option C because…"), "C");
  assert.equal(letterOf("no letter here"), null);
});
