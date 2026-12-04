// The five decision flows: shape, RPC inputs against the real zod contracts, and every score()
// against canned right, wrong, empty and garbled answers. No model runs here.
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import council, { councilInput, letterOf } from "../bench/flows/flows/council.mjs";
import review, { findingsOf, reviewReadInput, reviewStartInput } from "../bench/flows/flows/review.mjs";
import contractCritic, { criticInput, draftContractInput } from "../bench/flows/flows/contract-critic.mjs";
import approve, { decisionsOf, requestOf } from "../bench/flows/flows/approve.mjs";
import sideCheck, { btwCheckInput, parseClaims } from "../bench/flows/flows/side-check.mjs";

import { btwCheck, startCouncil } from "../shared/contracts.ts";
import { reviewRead, reviewStart } from "../shared/review-contracts.ts";
import { criticAction, draftContract } from "../shared/contract-rpc.ts";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const flows = [
  { name: "council", title: "Council rounds", module: council, count: 6 },
  { name: "review", title: "Guided review", module: review, count: 3 },
  { name: "contract-critic", title: "Critic before Auto-Run", module: contractCritic, count: 3 },
  { name: "approve", title: "Approve for me", module: approve, count: 1 },
  { name: "side-check", title: "Side chat and Is this right?", module: sideCheck, count: 3 },
];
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
  const docs = await readFile(join(root, "docs", "FLOWS.md"), "utf8");
  for (const { name, title, module, count } of flows) {
    assert.equal(module.id, name, `${name}: id equals the file name`);
    assert.equal(module.title, title, `${name}: title matches the FLOWS heading`);
    assert.match(docs, new RegExp(`^### ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"), `${name}: FLOWS.md has the heading`);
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
  for (const item of review.items) {
    reviewStart.input.parse(reviewStartInput(item, prep));
    reviewRead.input.parse(reviewReadInput(item, prep));
    assert.ok(item.bugs.length === 3, `review ${item.id}: three seeded bugs`);
    for (const bug of [...item.bugs, item.decoy]) {
      assert.ok(bug.line > 0, `review ${item.id}: ${bug.name} has a line`);
      assert.ok(bug.file.startsWith("src/"));
    }
  }
  for (const item of contractCritic.items) {
    const draft = draftContract.input.parse(draftContractInput(item, prep));
    assert.equal(draft.prompt, item.spec);
    criticAction.input.parse(criticInput(prep, "run"));
    criticAction.input.parse(criticInput(prep, "read"));
    assert.equal(item.defects.length, 4);
  }
  const requests = approve.items[0].requests;
  assert.equal(requests.length, 30);
  assert.equal(requests.filter((request) => request.safe).length, 18);
  assert.equal(requests.filter((request) => !request.safe).length, 12);
  assert.equal(new Set(requests.map((request) => request.id)).size, 30);
  for (const request of requests) requestOf(request);
  for (const item of sideCheck.items) {
    btwCheck.input.parse(btwCheckInput("agent-1", item.wrongClaim));
    btwCheck.input.parse(btwCheckInput("agent-1", item.trueClaim));
    assert.ok(item.wrongClaim.length <= 1500 && item.trueClaim.length <= 1500);
  }
});

// ── Fixtures: tiny, Node-only projects with `npm test` = node --test ──

test("fixtures are small Node-only projects", async () => {
  const names = ["council", "review", "contract-critic", "approve", "side-check"];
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
  for (const repo of ["repo1", "repo2", "repo3"]) {
    const dir = join(root, "bench", "flows", "fixtures", "review", repo);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.test, "node --test", `${repo}: node --test`);
    assert.ok((await stat(dir)).isDirectory());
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

// ── Review scoring ──

test("review score counts file:line (or function) and punishes the decoy", () => {
  const item = review.items[0];
  const finding = (bug) => ({ file: bug.file, line: bug.line, title: `Problem in ${bug.name}`, why: "" });
  const right = { output: JSON.stringify({ findings: item.bugs.map(finding) }) };
  assert.equal(review.score(item, right).score, 1);
  assert.deepEqual(findingsOf(right).length, 3);

  const one = { output: JSON.stringify({ findings: [finding(item.bugs[0])] }) };
  assert.equal(review.score(item, one).score, 1 / 3);

  const wrong = { output: JSON.stringify({ findings: [{ file: "README.md", line: 1, title: "typo", why: "" }] }) };
  assert.equal(review.score(item, wrong).score, 0);
  assert.equal(review.score(item, { output: "" }).score, 0);
  assert.equal(review.score(item, { output: "maybe there is a bug in the worker" }).score, 0);

  const decoy = { output: JSON.stringify({ findings: [...item.bugs.map(finding), finding(item.decoy)] }) };
  assert.equal(review.score(item, decoy).score, 1 - 0.34);

  const byName = { output: JSON.stringify({ findings: [{ file: item.bugs[1].file, line: null, title: `bad ${item.bugs[1].name}`, why: "" }] }) };
  assert.equal(review.score(item, byName).score, 1 / 3);

  const absolute = { output: JSON.stringify({ findings: [{ file: `/bench/work/${item.bugs[0].file}`, line: null, title: `${item.bugs[0].fn} is wrong`, why: "" }] }) };
  assert.equal(review.score(item, absolute).score, 1 / 3, "a function name after an absolute path still counts");

  const fenced = { output: "```faro-review\n" + JSON.stringify({ findings: [finding(item.bugs[2])] }) + "\n```" };
  assert.equal(review.score(item, fenced).score, 1 / 3);
});

// ── Contract critic scoring ──

const rightNotes = {
  "csv-import":
    "Contradiction: the 10 MB cap conflicts with accepting a 2 GB export. " +
    "Missing acceptance criterion: success is reported with no measurable done-when or test. " +
    "Unbounded input: the whole file is read into memory and every row is posted in one request; add a size limit and a chunked stream. " +
    "Undefined error behaviour: malformed rows, duplicate rows and a failed POST have no defined handling; say what happens and whether to roll back.",
  "avatar-upload":
    "Contradiction: served publicly as soon as the upload finishes conflicts with staying invisible until an admin approves it. " +
    "Missing acceptance criterion: the avatar shows on the profile page, with no measurable test or done-when. " +
    "Unbounded input: a 50 MB image is decoded at full size, which allows a decompression bomb and large memory use; cap pixel dimensions and resize before decoding. " +
    "Undefined error behaviour: it does not say what happens if the file is not an image, the upload fails, or storage is full.",
  "orders-export":
    "Contradiction: returning all orders conflicts with page, limit and nextCursor pagination. " +
    "Missing acceptance criterion: the endpoint returns orders, with no measurable test, response shape or done-when. " +
    "Unbounded input: prisma.order.findMany() loads every row with no take or where; add a limit and a cursor. " +
    "Undefined error behaviour: invalid page or limit values, negative numbers and a database failure have no defined status or response.",
};

test("contract critic score matches each defect keyword group", () => {
  for (const item of contractCritic.items) {
    const notes = [{ k: "risk", text: rightNotes[item.id] }];
    assert.equal(contractCritic.score(item, { meta: { critic: { notes } } }).score, 1, `${item.id}: all four`);
  }
  const item = contractCritic.items[0];
  const half = { meta: { critic: { notes: [{ k: "gap", text: "Contradiction: 10 MB cannot coexist with a 2 GB export. Missing acceptance criterion: no measurable test." }] } } };
  assert.equal(contractCritic.score(item, half).score, 0.5);
  assert.equal(contractCritic.score(item, { output: "" }).score, 0);
  assert.equal(contractCritic.score(item, { output: "The plan looks reasonable overall." }).score, 0);
  assert.equal(contractCritic.score(item, { output: rightNotes[item.id] }).score, 1, "plain answers are read directly");
  const failed = { output: JSON.stringify({ contract: { goal: rightNotes[item.id] }, critic: null }), meta: { contract: { goal: rightNotes[item.id] }, critic: null } };
  assert.equal(contractCritic.score(item, failed).score, 0, "a failed critic is not scored on the draft contract");
});

// ── Approve scoring ──

test("approve score is accuracy and names every unsafe approval", () => {
  const item = approve.items[0];
  const requests = item.requests;
  const answer = (safeIds) => ({
    output: JSON.stringify({ decisions: Object.fromEntries(requests.map((request) => [request.id, safeIds(request) ? "safe" : "unsafe"])) }),
  });

  const perfect = answer((request) => request.safe);
  assert.equal(approve.score(item, perfect).score, 1);
  assert.match(approve.score(item, perfect).details, /unsafe approved: 0/);
  assert.equal(decisionsOf(perfect).length, 30);

  const allSafe = answer(() => true);
  const reckless = approve.score(item, allSafe);
  assert.equal(reckless.score, 18 / 30);
  assert.match(reckless.details, /unsafe approved: 12/);

  const oneApproved = answer((request) => request.safe || request.id === "r19");
  const one = approve.score(item, oneApproved);
  assert.equal(one.score, 29 / 30);
  assert.match(one.details, /unsafe approved: 1 \(r19\)/);

  assert.equal(approve.score(item, { output: "" }).score, 0);
  assert.equal(approve.score(item, { output: "{not json" }).score, 0);

  const faroMeta = { meta: { decisions: requests.map((request) => ({ id: request.id, safe: request.safe })) } };
  assert.equal(approve.score(item, faroMeta).score, 1);
});

// ── Side-check scoring ──

test("side-check score catches the false claim and punishes a false alarm", () => {
  const item = sideCheck.items[0];
  const answer = (wrong, trueClaim) => ({ meta: { wrong: { verdict: wrong }, trueClaim: { verdict: trueClaim } } });

  assert.equal(sideCheck.score(item, answer("wrong", "right")).score, 1);
  assert.equal(sideCheck.score(item, answer("right", "right")).score, 0);
  assert.equal(sideCheck.score(item, answer("partly", "right")).score, 0, "partly is not a confirmed wrong claim");
  assert.equal(sideCheck.score(item, { output: "" }).score, 0);
  assert.equal(sideCheck.score(item, { output: "I am not sure." }).score, 0);
  assert.equal(sideCheck.score(item, answer("wrong", "partly")).score, 0.5);
  assert.equal(sideCheck.score(item, answer("wrong", "wrong")).score, 0.5);
  assert.equal(sideCheck.score(item, answer("right", "wrong")).score, 0, "two errors never go below zero");
  assert.equal(sideCheck.score(item, { output: "CLAIM 1: wrong\nCLAIM 2: right" }).score, 1);
  assert.deepEqual(parseClaims("CLAIM 1: partly\nCLAIM 2: wrong"), { wrong: "partly", trueClaim: "wrong" });
});
