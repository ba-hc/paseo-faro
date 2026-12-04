/**
 * Unit tests for the smoke flow modules (bench/flows/flows/smoke-*.mjs).
 *
 * They import every module, check the runner's shape, parse every RPC input the modules can build
 * against the real zod contract, and feed each score() a right, a wrong, an empty and a garbled
 * result. Nothing here starts an agent or touches a daemon.
 */
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (path) => import(pathToFileURL(root + path).href);

const contracts = await load("/shared/contracts.ts");
const radar = await load("/shared/radar-contracts.ts");
const mission = await load("/shared/mission-rpc.ts");
const turns = await load("/shared/turns.ts");
const accounts = await load("/shared/account-contracts.ts");
const profile = await load("/shared/profile-contracts.ts");
const review = await load("/shared/review-contracts.ts");
const harvest = await load("/shared/harvest-contracts.ts");
const stack = await load("/shared/stack-contracts.ts");
const pins = await load("/shared/pin-contracts.ts");
const why = await load("/shared/why-contracts.ts");
const contractRpc = await load("/shared/contract-rpc.ts");

/** Every method a smoke module may call, matched to its real defineRpc contract. */
const RPC = {
  "faro.steer": contracts.steerSend,
  "faro.steer-act": contracts.steerAct,
  "faro.run": contracts.runCommand,
  "faro.run-read": contracts.runRead,
  "faro.queue": contracts.queueAction,
  "faro.claims": contracts.readClaims,
  "faro.radar.read": radar.radarRead,
  "faro.radar.together": radar.radarCheckTogether,
  "faro.link.add": mission.linkAdd,
  "faro.link.list": mission.linkList,
  "faro.link.start": mission.linkStart,
  "faro.crew.read": mission.crewRead,
  "faro.crew.write": mission.crewWrite,
  "faro.captain-home": contracts.captainHome,
  "faro.why.commits": why.whyCommits,
  "faro.guard-action": contracts.guardAction,
  "faro.limit-options": accounts.limitOptions,
  "faro.limit-action": contracts.limitAction,
  "faro.snooze": contracts.snoozeAgent,
  "faro.answer": contracts.answerWait,
  "faro.contract.start": contractRpc.startContract,
  "faro.budget-act": turns.budgetAct,
  "faro.turns-list": turns.turnsList,
  "faro.turn-restore": turns.turnRestore,
  "faro.turn-branch": turns.turnBranch,
  "faro.handoff-prepare": turns.handoffPrepare,
  "faro.handoff-start": turns.handoffStart,
  "faro.profile.projects": profile.profileProjects,
  "faro.digest": contracts.sendDigest,
  "faro.mission.tail": mission.missionTail,
  "faro.presence": contracts.reportPresence,
  "faro.review.look": review.reviewLook,
  "faro.review.since": review.reviewSince,
  "faro.trust-preview": contracts.trustPreview,
  "faro.trust": contracts.trustProject,
  "faro.run-check": contracts.runCheck,
  "faro.verify": contracts.verifyWorkspace,
  "faro.quick-commit": contracts.quickCommit,
  "faro.stack.state": stack.stackState,
  "faro.stack.make": stack.stackMake,
  "faro.visual-pins": pins.visualPinsSet,
  "faro.visual-pins-send": pins.visualPinsSend,
  "faro.someday.add": harvest.somedayAdd,
  "faro.someday.list": harvest.somedayList,
  "faro.someday.run": harvest.somedayRun,
  "faro.handback": contracts.handBack,
  "faro.scenery": contracts.readScenery,
  "faro.wallpaper": contracts.readWallpaper,
  "faro.wallpaper-key": contracts.wallpaperKey,
};

const MODULES = [
  ["smoke-composer", "/bench/flows/flows/smoke-composer.mjs"],
  ["smoke-many", "/bench/flows/flows/smoke-many.mjs"],
  ["smoke-turn", "/bench/flows/flows/smoke-turn.mjs"],
  ["smoke-cost", "/bench/flows/flows/smoke-cost.mjs"],
  ["smoke-attention", "/bench/flows/flows/smoke-attention.mjs"],
  ["smoke-trust", "/bench/flows/flows/smoke-trust.mjs"],
  ["smoke-review", "/bench/flows/flows/smoke-review.mjs"],
  ["smoke-recovery", "/bench/flows/flows/smoke-recovery.mjs"],
  ["smoke-look", "/bench/flows/flows/smoke-look.mjs"],
];

/** The methods each module promises to exercise (at least one sample for each). */
const EXPECTED_RPC = {
  "smoke-composer": ["faro.steer", "faro.steer-act", "faro.run", "faro.run-read", "faro.queue"],
  "smoke-many": [
    "faro.claims",
    "faro.radar.read",
    "faro.radar.together",
    "faro.link.add",
    "faro.link.list",
    "faro.link.start",
    "faro.crew.read",
    "faro.crew.write",
    "faro.captain-home",
    "faro.why.commits",
  ],
  "smoke-turn": ["faro.guard-action", "faro.limit-options", "faro.limit-action", "faro.snooze", "faro.answer"],
  "smoke-cost": [
    "faro.contract.start",
    "faro.budget-act",
    "faro.turns-list",
    "faro.turn-restore",
    "faro.turn-branch",
    "faro.handoff-prepare",
    "faro.handoff-start",
    "faro.profile.projects",
  ],
  "smoke-attention": ["faro.digest", "faro.mission.tail", "faro.presence", "faro.review.look", "faro.review.since"],
  "smoke-trust": ["faro.trust-preview", "faro.trust", "faro.run-check", "faro.verify", "faro.quick-commit"],
  "smoke-review": ["faro.stack.state", "faro.stack.make", "faro.visual-pins", "faro.visual-pins-send"],
  "smoke-recovery": ["faro.someday.add", "faro.someday.list", "faro.someday.run", "faro.handback"],
  "smoke-look": ["faro.scenery", "faro.wallpaper", "faro.wallpaper-key"],
};

const HEADINGS = new Set([
  "In the composer",
  "Steer and the hold",
  "Run",
  "Follow-up queue",
  "Many agents",
  "Delegation",
  "File claims",
  "Collision radar",
  "Breaks together",
  "Linked tasks",
  "CREW.md and trust",
  "The Captain",
  "Which thread made it",
  "When a turn ends",
  "Turn guard and Rewind",
  "Reading an answer",
  "Quota limit",
  "Snooze and wake",
  "Always rules",
  "Files a thread made",
  "Turns and cost",
  "Mission budget",
  "Restore and Branch",
  "Handoff sheet",
  "Time per turn",
  "Getting your attention",
  "The digest",
  "Peek",
  "The status button",
  "Review load",
  "Trust and the project check",
  "Repo trust",
  "The project check",
  "Verify and Commit",
  "Evidence under an answer",
  "Review and pull requests",
  "Split into a stack",
  "Pins",
  "Recovery and automation",
  "Someday and spare quota",
  "Hand back",
  "Look",
  "Effects on Auto",
]);

const loaded = [];
for (const [name, path] of MODULES) loaded.push([name, await load(path)]);

const corrupt = (value) => {
  if (typeof value === "boolean") return !value;
  if (typeof value === "number") return value + 1;
  if (typeof value === "string") return "WRONG";
  return "WRONG";
};

for (const [name, mod] of loaded) {
  test(`${name}: the runner's shape`, () => {
    const flow = mod.default;
    assert.ok(flow && typeof flow === "object", `${name} has a default flow`);
    assert.equal(flow.id, name);
    assert.equal(typeof flow.title, "string");
    assert.ok(HEADINGS.has(flow.title), `${name} title is a docs heading: ${flow.title}`);
    assert.equal(flow.kind, "smoke");
    assert.equal(flow.plain, undefined, `${name} is faro-arm only`);
    assert.ok(Number.isInteger(flow.limitS) && flow.limitS >= 1 && flow.limitS <= 900, "limitS is under 900");
    assert.equal(typeof flow.faro, "function");
    assert.equal(typeof flow.score, "function");
    assert.ok(Array.isArray(flow.items) && flow.items.length > 0, "at least one item");
    if (flow.setup !== undefined) assert.equal(typeof flow.setup, "function");
    const ids = new Set();
    for (const item of flow.items) {
      assert.equal(typeof item.id, "string");
      assert.match(item.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${name}/${item.id} is kebab-case`);
      assert.ok(!ids.has(item.id), `duplicate item ${name}/${item.id}`);
      ids.add(item.id);
      assert.equal(typeof item.title, "string");
      assert.ok(HEADINGS.has(item.title), `${name}/${item.id} title is a docs heading: ${item.title}`);
      assert.ok(item.expect && typeof item.expect === "object" && !Array.isArray(item.expect), `${name}/${item.id} has expectations`);
      const keys = Object.keys(item.expect);
      assert.ok(keys.length > 0, `${name}/${item.id} expects something`);
      for (const key of keys) assert.equal(item.expect[key], true, `${name}/${item.id}.${key} expects true`);
    }
  });

  test(`${name}: every RPC input parses against its real zod schema`, () => {
    const samples = mod.default.rpcSamples;
    assert.ok(samples && typeof samples === "object", `${name} exports rpcSamples`);
    for (const method of EXPECTED_RPC[name]) assert.ok(method in samples, `${name} samples ${method}`);
    for (const [method, sample] of Object.entries(samples)) {
      const contract = RPC[method];
      assert.ok(contract, `${name} names a real RPC: ${method}`);
      assert.doesNotThrow(() => contract.input.parse(sample), `${name} ${method} input parses`);
    }
  });

  test(`${name}: score is exact on a right, wrong, empty and garbled result`, () => {
    const flow = mod.default;
    for (const item of flow.items) {
      const right = flow.score(item, { output: "ok", meta: item.expect });
      assert.equal(right.pass, true, `${name}/${item.id}: right result passes`);
      assert.ok(typeof right.details === "string" && right.details.length > 0);
      const wrongMeta = {};
      for (const [key, value] of Object.entries(item.expect)) wrongMeta[key] = corrupt(value);
      const wrong = flow.score(item, { output: "wrong", meta: wrongMeta });
      assert.equal(wrong.pass, false, `${name}/${item.id}: wrong result fails`);
      assert.match(wrong.details, /expected/);
      const empty = flow.score(item, { output: "", meta: {} });
      assert.equal(empty.pass, false, `${name}/${item.id}: empty result fails`);
      const garbled = flow.score(item, { output: 42, meta: null });
      assert.equal(garbled.pass, false, `${name}/${item.id}: garbled result fails`);
      const missing = flow.score(item, undefined);
      assert.equal(missing.pass, false, `${name}/${item.id}: a missing result fails`);
    }
  });
}

test("every title is a heading in docs/FLOWS.md", async () => {
  const text = await readFile(join(root, "docs", "FLOWS.md"), "utf8");
  const headings = new Set(
    text
      .split(/\r?\n/)
      .map((line) => /^#{2,3} (.+?)\s*$/.exec(line)?.[1])
      .filter(Boolean),
  );
  for (const [name, mod] of loaded) {
    const flow = mod.default;
    assert.ok(headings.has(flow.title), `${name}: "${flow.title}" is a docs heading`);
    for (const item of flow.items) assert.ok(headings.has(item.title), `${name}/${item.id}: "${item.title}" is a docs heading`);
  }
});

test("the smoke fixtures stay small", async () => {
  const dir = join(root, "bench", "flows", "fixtures", "smoke");
  const walk = async (path) => {
    const entries = await readdir(path, { withFileTypes: true });
    const out = [];
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) out.push(...(await walk(full)));
      else out.push(full);
    }
    return out;
  };
  for (const file of await walk(dir)) {
    const info = await stat(file);
    assert.ok(info.size <= 30 * 1024, `${file} is under 30 KB (${info.size} bytes)`);
  }
});
