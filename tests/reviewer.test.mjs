import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const D = await load("/shared/reviewdoc.ts");
const V = await load("/server/reviewer.ts");

const block = (o) => "Here you go.\n```faro-review\n" + JSON.stringify(o) + "\n```\nDone.";

// ── Parsing the reviewer's block ──
{
  const good = {
    stops: [{ file: "client/web.ts", line: 120, risk: 2, title: "Glass reads a setting", detail: "Safari 15 shows it clear.", deeper: "Check -webkit-.", helper: false }, { file: "a.ts", line: 3.7, risk: 9, title: "x" }],
    findings: [
      { file: "client/web.ts", line: 120, severity: 2, confidence: 0.9, title: "Safari 15 shows no glass", why: "no prefix" },
      { file: "client/picker.tsx", severity: 1, confidence: 7, title: "Search covers the first row" },
    ],
    order: [{ path: "client/web.ts", group: "start" }, { path: "README.md", group: "folded" }, { path: "x", group: "bogus" }],
  };
  const { doc, error } = D.parseReview(block(good));
  assert.equal(error, null);
  assert.equal(doc.stops.length, 2);
  assert.equal(doc.stops[0].risk, 2);
  assert.equal(doc.stops[1].line, 4, "lines round");
  assert.equal(doc.stops[1].risk, 0, "an unknown risk is routine");
  assert.deepEqual(doc.stops[0].excerpt, []);
  assert.equal(doc.findings[1].confidence, 1, "confidence is clamped");
  assert.equal(doc.findings[1].line, null);
  assert.ok(/^f[0-9a-z]+$/.test(doc.findings[0].id));
  assert.deepEqual(doc.order, [{ path: "client/web.ts", group: "start" }, { path: "README.md", group: "folded" }]);
  // One bad entry doesn't lose the others: no file, no title, not an object, a path outside the repo.
  const messy = D.parseReview(block({ stops: [null, "x", { file: "", title: "t" }, { file: "a.ts", title: "" }, { file: "../../etc/passwd", title: "t" }, { file: "/abs/a.ts", title: "t" }, { file: "ok.ts", title: "fine" }], findings: [] }));
  assert.deepEqual(messy.doc.stops.map((s) => s.file), ["ok.ts"]);
  // Fallbacks: a json block, a bare object; and every way it can be unusable.
  assert.ok(D.parseReview("```json\n" + JSON.stringify({ stops: [{ file: "a.ts", title: "t" }] }) + "\n```").doc);
  assert.ok(D.parseReview(JSON.stringify({ findings: [{ file: "a.ts", title: "t" }] })).doc);
  assert.match(D.parseReview("I think it's fine.").error, /didn't answer/);
  assert.match(D.parseReview("```faro-review\n{not json\n```").error, /valid JSON/);
  assert.match(D.parseReview("```faro-review\n[1,2]\n```").error, /isn't an object/);
  assert.match(D.parseReview(block({ stops: [], findings: [] })).error, /no stops/);
  assert.match(D.parseReview(null).error, /didn't answer/);
  // Duplicate findings (same file and words) collapse; stops and findings are capped.
  const dup = D.parseReview(block({ findings: [{ file: "a.ts", title: "Same thing" }, { file: "a.ts", title: "same   thing!" }] }));
  assert.equal(dup.doc.findings.length, 1);
  const many = D.parseReview(block({ stops: Array.from({ length: 20 }, (_, i) => ({ file: "a.ts", title: `s${i}` })), findings: Array.from({ length: 30 }, (_, i) => ({ file: "a.ts", title: `f${i}` })) }));
  assert.equal(many.doc.stops.length, 8);
  assert.equal(many.doc.findings.length, 12);
  // Titles of the same finding give the same id and fingerprint, whatever the punctuation.
  assert.equal(D.findingId({ file: "A.ts", title: "Search covers the first row!" }), D.findingId({ file: "a.ts", title: "search covers the FIRST row" }));
}

// ── Sorting, dots, minutes ──
{
  const sorted = D.sortFindings([{ severity: 1, confidence: 0.8, title: "b" }, { severity: 2, confidence: 0.9, title: "a" }, { severity: 1, confidence: 0.4, title: "c" }, { severity: 0, confidence: 0.7, title: "d" }]);
  assert.deepEqual(sorted.map((f) => f.title), ["a", "b", "c", "d"]);
  assert.deepEqual([0.1, 0.4, 0.6, 0.84, 0.85, 1].map(D.dotsOf), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual([1, 4, 6, 8].map(D.tourMinutes), [1, 3, 5, 6]);
}

// ── Fixed only with a commit that touches its file ──
{
  const findings = [{ id: "f1", file: "client/web.ts" }, { id: "f2", file: "client/picker.tsx" }, { id: "f3", file: "README.md" }];
  const fixing = (head) => ({ state: "fixing", sha: null, headAtFix: head, at: "T0" });
  const states = { f1: fixing("aaa111"), f2: fixing("aaa111"), f3: { state: "open", sha: null, headAtFix: null, at: "" } };
  // The turn edited web.ts and committed: f1 is fixed in that commit; f2's file wasn't touched; f3 wasn't being fixed.
  let next = D.settleFixing(states, findings, { edited: ["client/web.ts", "tests/x.mjs"], head: "bbb2222333", at: "T1" });
  assert.deepEqual([next.f1.state, next.f1.sha], ["fixed", "bbb2222"]);
  assert.equal(next.f2.state, "fixing");
  assert.equal(next.f3.state, "open");
  // Edited but nothing committed (head didn't move): still fixing. Never by guessing.
  next = D.settleFixing(states, findings, { edited: ["client/web.ts"], head: "aaa111", at: "T1" });
  assert.equal(next.f1.state, "fixing");
  // No head to read: nothing settles.
  assert.equal(D.settleFixing(states, findings, { edited: ["client/web.ts"], head: null, at: "T1" }).f1.state, "fixing");
  // An absolute-ish edited path that ends with the finding's file still matches.
  assert.equal(D.settleFixing(states, findings, { edited: ["packages/app/client/web.ts"], head: "ccc3333", at: "T1" }).f1.state, "fixed");
  // States read back from junk.
  assert.deepEqual(D.readStates({ a: { state: "fixed", sha: "abc1234", at: "T" }, b: { state: "weird" }, c: 4 }), { a: { state: "fixed", sha: "abc1234", headAtFix: null, at: "T" } });
  assert.deepEqual(D.readStates(null), {});
  // What the lead is told.
  const msg = D.fixFindingsPrompt([{ file: "a.ts", line: 3, title: "Bug", why: "because" }]);
  assert.ok(msg.includes("a.ts:3: Bug (because)") && msg.includes("run the project check, and commit"));
  assert.ok(D.fixFindingsPrompt([{ file: "a.ts", line: null, title: "A", why: "" }, { file: "b.ts", line: 1, title: "B", why: "" }]).includes("found 2 problems"));
}

// ── The reviewer itself, with fakes ──
{
  V.resetReviews();
  const dir = await mkdtemp(join(tmpdir(), "faro-rev-"));
  await mkdir(join(dir, "client"), { recursive: true });
  await writeFile(join(dir, "client", "web.ts"), ["l1", "l2", "l3", "l4", "l5", "l6", "l7"].join("\n"));
  const answer = block({ stops: [{ file: "client/web.ts", line: 4, risk: 2, title: "Glass", detail: "d" }], findings: [{ file: "client/web.ts", line: 4, severity: 2, confidence: 0.9, title: "Safari 15 shows no glass", why: "w" }, { file: "a.ts", severity: 0, confidence: 0.3, title: "Typo" }] });
  const log = { spawned: [], archived: [], routed: [] };
  let reply = { text: answer, error: null };
  let material = { branch: "faro-1.10", head: "h".repeat(40), files: [{ status: "M", path: "client/web.ts" }], diff: "diff --git a/client/web.ts", cut: false };
  let pick = { config: { provider: "codex" }, label: "GPT-6 Mini", vendor: "openai" };
  let now = Date.parse("2026-01-01T10:00:00Z");
  const reviewer = new V.Reviewer({
    route: async (avoid) => (log.routed.push(avoid), pick),
    material: async () => material,
    spawn: async (i) => (log.spawned.push(i), "AG1"),
    finish: async () => reply,
    archive: async (id) => void log.archived.push(id),
    now: () => now,
  });

  // Start: the reviewer is routed away from the lead's vendor, read-only helper, background, archived after.
  let run = await reviewer.start(dir, { leadVendor: "anthropic" });
  assert.deepEqual(log.routed[0], ["anthropic"]);
  assert.equal(log.spawned[0].title, "Review · GPT-6 Mini");
  assert.ok(log.spawned[0].prompt.includes("faro-review") && log.spawned[0].prompt.includes("client/web.ts"));
  assert.equal(reviewer.get(dir).status, "running");
  await assert.rejects(reviewer.start(dir, { leadVendor: "anthropic" }), /already running/);
  await run.done;
  let rec = reviewer.get(dir);
  assert.equal(rec.status, "ready");
  assert.equal(rec.by, "GPT-6 Mini");
  assert.equal(rec.head, "h".repeat(40));
  assert.equal(rec.doc.findings.length, 2);
  assert.deepEqual(rec.doc.stops[0].excerpt, ["2\tl2", "3\tl3", "4\tl4", "5\tl5", "6\tl6"], "two lines either side of the stop, read from the file");
  assert.deepEqual(log.archived, ["AG1"]);
  const web = rec.doc.findings.find((f) => f.file === "client/web.ts");
  assert.equal(rec.states[web.id].state, "open");

  // Marking: fixing (remembers where the branch was), not valid (remembered), and back.
  reviewer.setFindings(dir, [web.id], "fixing", "head-before");
  assert.deepEqual([reviewer.get(dir).states[web.id].state, reviewer.get(dir).states[web.id].headAtFix], ["fixing", "head-before"]);
  // The lead's turn edits the file and commits: fixed in that commit.
  reviewer.settle(dir, { edited: ["client/web.ts"], head: "deadbeef00" });
  assert.deepEqual([reviewer.get(dir).states[web.id].state, reviewer.get(dir).states[web.id].sha], ["fixed", "deadbee"]);
  const typo = rec.doc.findings.find((f) => f.file === "a.ts");
  reviewer.setFindings(dir, [typo.id], "invalid", null);
  assert.equal(reviewer.get(dir).states[typo.id].state, "invalid");
  assert.equal(V.dismissedFor(dir).length, 1);

  // Review again: the dismissed stays out of the reviewer's way and stays dismissed; what was fixed is named.
  now += 3_600_000;
  log.spawned.length = 0;
  run = await reviewer.start(dir, { leadVendor: "anthropic", again: true });
  assert.ok(log.spawned[0].prompt.includes("Do not report them again") && log.spawned[0].prompt.includes("a.ts|typo"));
  assert.ok(log.spawned[0].prompt.includes("already fixed") && log.spawned[0].prompt.includes("Safari 15 shows no glass"));
  await run.done;
  rec = reviewer.get(dir);
  assert.equal(rec.states[typo.id].state, "invalid", "a dismissed finding comes back dismissed");
  assert.equal(rec.states[web.id].state, "fixed", "a fixed one stays fixed");
  // Not valid, undone: it can come back.
  reviewer.setFindings(dir, [typo.id], "open", null);
  assert.equal(V.dismissedFor(dir).length, 0);

  // A reviewer that answers badly: failed, with its plain answer kept; the earlier review stays.
  now += 3_600_000;
  reply = { text: "Looks fine to me, honestly.", error: null };
  await (await reviewer.start(dir, { leadVendor: null, again: true })).done;
  rec = reviewer.get(dir);
  assert.equal(rec.status, "failed");
  assert.match(rec.error, /didn't answer/);
  assert.equal(rec.plain, "Looks fine to me, honestly.");
  assert.equal(rec.doc.findings.length, 2, "the previous review is kept");
  // One that crashed.
  now += 3_600_000;
  await (await new V.Reviewer({ route: async () => pick, material: async () => material, spawn: async () => "AG2", finish: async () => { throw new Error("agent died"); }, archive: async () => undefined, now: () => now }).start(dir, { leadVendor: null })).done;
  assert.equal(reviewer.get(dir).status, "failed");
  assert.match(reviewer.get(dir).error, /agent died/);

  // Refusals: nothing to review, nobody to review it, a spawn that fails leaves nothing running.
  now += 3_600_000;
  const other = await mkdtemp(join(tmpdir(), "faro-rev2-"));
  const base = { route: async () => pick, material: async () => material, spawn: async () => "AG3", finish: async () => reply, archive: async () => undefined, now: () => now };
  await assert.rejects(new V.Reviewer({ ...base, material: async () => ({ ...material, files: [] }) }).start(other, { leadVendor: null }), /no changes/);
  await assert.rejects(new V.Reviewer({ ...base, route: async () => null }).start(other, { leadVendor: null }), /No reviewer/);
  const r3 = new V.Reviewer({ ...base, spawn: async () => { throw new Error("no slot"); } });
  await assert.rejects(r3.start(other, { leadVendor: null }), /no slot/);
  assert.equal(r3.get(other), null);
  await (await new V.Reviewer(base).start(other, { leadVendor: null })).done;
  assert.equal(new V.Reviewer(base).get(other).status, "failed", "a stuck 'running' review of 15+ minutes doesn't block a new one");
  // Excerpt of a file that isn't there is empty, not an error.
  assert.deepEqual(await V.excerptOf(dir, "missing.ts", 3), []);
  assert.deepEqual(await V.excerptOf(dir, "client/web.ts", 1), ["1\tl1", "2\tl2", "3\tl3"]);
}
V.resetReviews();
console.log("reviewer: all passed");
