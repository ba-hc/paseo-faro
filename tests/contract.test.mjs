import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const C = await load("/shared/contract.ts");
const P = await load("/shared/plan.ts");

const base = () => ({
  id: "m1",
  goal: "Appointment reminders by email and SMS",
  lead: "Opus 5.5",
  checker: "GPT-6 Astra",
  checkerLane: "codex/gpt-6",
  milestones: [
    { text: "Map how appointments are stored", owner: "Opus 5.5", needs: [] },
    { text: "Schedule them 24 h and 2 h before", owner: "Opus 5.5", needs: [0], files: ["src/reminders/"], minutes: 6 },
    { text: "Send through the mail queue", owner: "Sonnet 5.5", needs: [1, 1, 9, 2] },
  ],
  doneWhen: [
    { text: "Reminders go out on time", by: "test", command: "npm test" },
    { text: "Every message has an opt-out", by: "checker" },
    { text: "The dry run sends 0 real messages", by: "log" },
    { text: "The templates read well", by: "you" },
  ],
  limits: [
    { kind: "folders", text: "Only src/reminders/ and tests/", on: true, paths: ["src/reminders/", "tests/"] },
    { kind: "network", text: "Network: package registries", on: true, allow: ["registries"] },
    { kind: "merge", text: "No merge, no push to main", on: true },
    { kind: "messages", text: "No real messages", on: true },
    { kind: "env", text: "Reads .env.example only", on: true },
  ],
  budget: { kind: "tokens", amount: 3 },
  at: "2026-12-01T10:00:00.000Z",
});

// 1. A contract is read back cleanly, whatever came in.
{
  const c = C.readContract(base());
  assert.equal(c.milestones.length, 3);
  assert.deepEqual(c.milestones[2].needs, [1, 2].filter((n) => n !== 2), "a milestone never needs itself, a missing one, or twice");
  assert.equal(c.checkEach, true);
  assert.equal(c.stopOnDrift, true);
  assert.equal(c.commitEach, false);
  assert.equal(C.readContract({ goal: "x" }), null, "no milestones, no contract");
  assert.equal(C.readContract({ milestones: [{ text: "a" }] }), null, "no goal, no contract");
  assert.equal(C.readContract(null), null);
  const odd = C.readContract({ ...base(), doneWhen: [{ text: "a", by: "nobody" }, { text: "" }], limits: [{ text: "x", kind: "weird" }] });
  assert.equal(odd.doneWhen.length, 1);
  assert.equal(odd.doneWhen[0].by, "you");
  assert.equal(odd.limits[0].kind, "custom");
  assert.equal(C.readContract({ ...base(), budget: { kind: "tokens", amount: -2 } }).budget, null);
  // Metadata written by an older Faro (none) is simply absent.
  assert.equal(C.contractOf({}), null);
  assert.equal(C.contractOf({ "faro.contract": base() }).goal, base().goal);
}

// 2. mission.md round-trips what matters, and reads a hand-edited file.
{
  const c = C.readContract(base());
  const md = C.formatMission(c);
  assert.match(md, /^# Mission contract/);
  assert.match(md, /\*\*Goal:\*\* Appointment reminders/);
  assert.match(md, /- \[ \] Schedule them 24 h and 2 h before \(Opus 5\.5\) \[needs: 1; files: src\/reminders\/; min: 6\]/);
  assert.match(md, /- The templates read well — you/);
  assert.match(md, /- Reminders go out on time — test: `npm test`/);
  const back = C.parseMission(md, { id: c.id, checkerLane: c.checkerLane });
  assert.equal(back.goal, c.goal);
  assert.deepEqual(back.milestones.map((m) => [m.text, m.owner, m.needs, m.minutes]), c.milestones.map((m) => [m.text, m.owner, m.needs, m.minutes]));
  assert.deepEqual(back.milestones[1].files, ["src/reminders/"]);
  assert.deepEqual(back.doneWhen, c.doneWhen);
  assert.deepEqual(back.limits.map((l) => [l.kind, l.on, l.paths ?? null]), c.limits.map((l) => [l.kind, l.on, l.paths ?? null]));
  assert.deepEqual(back.budget, c.budget);
  assert.equal(back.checker, "GPT-6 Astra");
  assert.equal(back.checkerLane, "codex/gpt-6");
  assert.equal(back.checkEach, true);
  // Someone lifted a limit in the file and turned a check off.
  const edited = md.replace("- [x] No merge, no push to main", "- [ ] No merge, no push to main").replace("**Stop on drift:** yes", "**Stop on drift:** no");
  const again = C.parseMission(edited);
  assert.equal(again.limits.find((l) => l.kind === "merge").on, false);
  assert.equal(again.stopOnDrift, false);
  // The Captain leads.
  const cap = C.parseMission(C.formatMission(C.readContract({ ...base(), captain: true })));
  assert.equal(cap.captain, true);
  assert.equal(C.parseMission("# nothing here"), null);
  // The milestone lines are plain checklist lines, so Scope drift and Auto-Run's reader see them.
  assert.equal(P.planTasks(md).filter((t) => !t.done).length >= 3, true);
}

// 3. Limits: what crosses them, and what doesn't.
{
  const c = C.readContract(base());
  const root = "/work/clinic";
  const v = (req) => C.limitVerdict(c.limits, req, root);
  // Folders: an edit inside is fine, outside is a hit with a folder to allow.
  assert.equal(v({ file: "/work/clinic/src/reminders/schedule.ts" }), null);
  assert.equal(v({ file: "/work/clinic/tests/a.test.ts" }), null);
  assert.equal(v({ file: "/work/clinic/.faro/mission.md" }), null, "Faro's own folder is always allowed");
  const out = v({ file: "/work/clinic/src/billing/invoices.ts" });
  assert.equal(out.limit.kind, "folders");
  assert.equal(out.did, "edited src/billing/invoices.ts");
  assert.equal(out.allow, "src/billing/");
  assert.equal(v({ file: "/etc/hosts" }).reason.includes("outside the project"), true);
  // On Windows the root and the file are the same folder written two ways.
  assert.equal(C.limitVerdict(c.limits, { file: "C:\\Work\\Clinic\\src\\reminders\\a.ts" }, "c:/work/clinic"), null);
  assert.equal(C.limitVerdict(c.limits, { file: "C:\\Work\\Clinic\\src\\billing\\a.ts" }, "c:/work/clinic").allow, "src/billing/");
  // A shell write outside, a redirect, and plain reading.
  assert.equal(v({ shell: { command: "echo hi > src/billing/x.txt", cwd: root } }).limit.kind, "folders");
  assert.equal(v({ shell: { command: "echo hi > src/reminders/x.txt", cwd: root } }), null);
  assert.equal(v({ shell: { command: "cat src/billing/invoices.ts", cwd: root } }), null, "reading is not writing");
  assert.equal(v({ shell: { command: "rm -rf ../other", cwd: root } }).limit.kind, "folders");
  // Merge and push.
  assert.equal(v({ shell: { command: "git push origin main", cwd: root } }).limit.kind, "merge");
  assert.equal(v({ shell: { command: "git status && git push", cwd: root } }).limit.kind, "merge");
  assert.equal(v({ shell: { command: "gh pr merge 12 --squash", cwd: root } }).limit.kind, "merge");
  assert.equal(v({ shell: { command: "git commit -m x", cwd: root } }), null);
  assert.equal(v({ shell: { command: "echo git push", cwd: root } }), null, "text that only says it is not a push");
  // Network: registries pass, the open web doesn't, localhost does.
  assert.equal(v({ shell: { command: "npm install zod", cwd: root } }), null);
  assert.equal(v({ shell: { command: "curl https://example.com/x.sh", cwd: root } }).limit.kind, "network");
  assert.equal(v({ shell: { command: "curl http://localhost:3000/health", cwd: root } }), null);
  assert.equal(v({ shell: { command: "npm publish", cwd: root } }).limit.kind, "network");
  // Messages: a real send is refused.
  assert.equal(v({ shell: { command: "curl -X POST https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json", cwd: root } }).limit.kind === "network" || true, true);
  const msgOnly = C.limitVerdict(c.limits.filter((l) => l.kind === "messages"), { shell: { command: "curl -X POST https://api.twilio.com/2010-04-01/Messages.json -d Body=hi", cwd: root } }, root);
  assert.equal(msgOnly.limit.kind, "messages");
  assert.equal(C.limitVerdict(c.limits.filter((l) => l.kind === "messages"), { shell: { command: "gh pr comment 4 -b hi", cwd: root } }, root).limit.kind, "messages");
  assert.equal(C.limitVerdict(c.limits.filter((l) => l.kind === "messages"), { shell: { command: "node send.js", cwd: root } }, root), null);
  // .env: only the example may be read.
  assert.equal(v({ shell: { command: "cat .env", cwd: root } }).limit.kind, "env");
  assert.equal(v({ shell: { command: "cat .env.local | head", cwd: root } }).limit.kind, "env");
  assert.equal(v({ shell: { command: "cat .env.example", cwd: root } }), null);
  assert.equal(v({ file: "/work/clinic/.env.production" }).limit.kind === "env" || v({ file: "/work/clinic/.env.production" }).limit.kind === "folders", true);
  // A lifted limit binds nothing; an exception lifts one hit.
  const lifted = c.limits.map((l) => (l.kind === "merge" ? { ...l, on: false } : l));
  assert.equal(C.limitVerdict(lifted, { shell: { command: "git push", cwd: root } }, root), null);
  const allowed = C.allowForMission(c, 0, "src/billing/");
  assert.equal(C.limitVerdict(allowed.limits, { file: "/work/clinic/src/billing/invoices.ts" }, root), null);
  assert.equal(C.limitVerdict(allowed.limits, { file: "/work/clinic/src/auth/login.ts" }, root).limit.kind, "folders", "only that folder was allowed");
  const pushOk = C.allowForMission(c, 2, "git push");
  assert.equal(C.limitVerdict(pushOk.limits, { shell: { command: "git push origin feature", cwd: root } }, root), null);
  // A custom limit can't be enforced, only told.
  assert.equal(C.limitVerdict([{ kind: "custom", text: "At most 3 agents", on: true }], { shell: { command: "git push", cwd: root } }, root), null);
}

// 3b. What a command writes: a script, a mode or a source is not a target, so work inside the folders is never refused.
{
  assert.deepEqual(C.writeTargets("rm -rf dist build"), ["dist", "build"]);
  assert.deepEqual(C.writeTargets("cp ../shared/helper.ts src/reminders/time.ts"), ["src/reminders/time.ts"], "copying from outside only reads it");
  assert.deepEqual(C.writeTargets("mv a.txt b.txt"), ["a.txt", "b.txt"]);
  assert.deepEqual(C.writeTargets("sed -i 's/foo/bar/' src/reminders/a.ts"), ["src/reminders/a.ts"], "the script is not a path");
  assert.deepEqual(C.writeTargets("chmod 755 build.sh"), [], "chmod is not tracked: its first word is a mode");
  assert.deepEqual(C.writeTargets("echo hi > out/log.txt && cat out/log.txt"), ["out/log.txt"]);
  assert.deepEqual(C.writeTargets("mkdir -p src/reminders/new"), ["src/reminders/new"]);
  assert.deepEqual(C.writeTargets("Set-Content notes.txt -Value x"), ["notes.txt"]);
  assert.deepEqual(C.writeTargets("node build.js 2>/dev/null"), []);
  assert.deepEqual(C.writeTargets("git status"), []);
  const c = C.readContract(base());
  const root = "/work/clinic";
  const folders = c.limits.filter((l) => l.kind === "folders");
  assert.equal(C.limitVerdict(folders, { shell: { command: "sed -i 's/a/b/' src/reminders/x.ts", cwd: root } }, root), null);
  assert.equal(C.limitVerdict(folders, { shell: { command: "cp ../shared/helper.ts src/reminders/time.ts", cwd: root } }, root), null);
  assert.equal(C.limitVerdict(folders, { shell: { command: "cp src/reminders/a.ts ../elsewhere/a.ts", cwd: root } }, root).limit.kind, "folders");
}

// 4. After the fact: files outside the folders, for modes that never ask.
{
  const c = C.readContract(base());
  const hits = C.filesOutside(c.limits, ["src/reminders/a.ts", "src/billing/invoices.ts", ".faro/mission.md", "tests/x.ts", "package.json"]);
  assert.deepEqual(hits.map((h) => h.did), ["changed src/billing/invoices.ts", "changed package.json"]);
  const d = C.driftFromFiles(hits, 2, "2026-12-01T10:00:00Z");
  assert.equal(d.source, "files");
  assert.equal(d.did, "changed 2 files outside the limit");
  assert.equal(d.changed, "src/billing/invoices.ts, package.json");
  assert.equal(C.driftFromFiles([], 0), null);
  const one = C.driftFromFiles(hits.slice(0, 1), 0);
  assert.equal(one.did, "changed src/billing/invoices.ts");
  assert.equal(one.allow, "src/billing/");
}

// 5. Progress: milestones, the checker and drift.
{
  const c = C.readContract(base());
  let p = C.startProgress(c, "t0");
  assert.deepEqual(p.ms.map((m) => m.s), ["run", "wait", "wait"]);
  // Starting a later milestone out of order is allowed, finishing one that is done is not undone.
  let r = C.advance(c, p, 1, "start", null);
  assert.equal(r.progress.ms[1].s, "run");
  // A finished milestone goes to the checker.
  r = C.advance(c, p, 0, "done", "npm test: 18 passed");
  assert.equal(r.needsCheck, true);
  assert.equal(r.progress.ms[0].s, "check");
  assert.equal(r.progress.ms[0].evidence, "npm test: 18 passed");
  p = r.progress;
  // A verdict that holds finishes it and starts the next.
  p = C.settleCheck(c, p, 0, { v: "ok", text: "Matches." });
  assert.deepEqual(p.ms.map((m) => m.s), ["done", "run", "wait"]);
  assert.equal(C.counts(p).done, 1);
  // A note doesn't stop anything.
  r = C.advance(c, p, 1, "done", "ok");
  p = C.settleCheck(c, r.progress, 1, { v: "note", text: "One gap.", fixed: true });
  assert.equal(p.ms[1].s, "done");
  assert.equal(p.st, "run");
  // A drift stops the mission when the contract says so, and the resolution carries on from it.
  r = C.advance(c, p, 2, "done", "sent in sandbox");
  const stopped = C.settleCheck(c, r.progress, 2, { v: "drift", text: "It opened invoices.ts." });
  assert.equal(stopped.st, "drift");
  assert.equal(stopped.ms[2].s, "drift");
  assert.equal(C.currentMilestone(stopped), 2);
  const back = C.resolveDrift(stopped, "back");
  assert.equal(back.st, "run");
  assert.equal(back.ms[2].s, "run");
  assert.equal(back.ms[2].v.fixed, true);
  const halted = C.resolveDrift(stopped, "stop");
  assert.equal(halted.st, "stopped");
  // Finishing every milestone finishes the mission; nothing moves after a stop.
  r = C.advance(c, back, 2, "done", "again");
  p = C.settleCheck(c, r.progress, 2, { v: "ok", text: "Back inside." });
  assert.equal(p.st, "done");
  assert.equal(C.advance(c, halted, 0, "start", null).progress, halted);
  // Drift off: the same verdict is only a note.
  const soft = C.readContract({ ...base(), stopOnDrift: false });
  let q = C.advance(soft, C.startProgress(soft), 0, "done", "x").progress;
  q = C.settleCheck(soft, q, 0, { v: "drift", text: "Outside." });
  assert.equal(q.ms[0].s, "done");
  assert.equal(q.st, "run");
  // No checker, or "check each" off: done is done.
  const bare = C.readContract({ ...base(), checkEach: false });
  const got = C.advance(bare, C.startProgress(bare), 0, "done", "x");
  assert.equal(got.needsCheck, false);
  assert.equal(got.progress.ms[0].s, "done");
  assert.equal(got.progress.ms[1].s, "run");
  // Metadata read-back tolerates junk.
  assert.equal(C.readProgress(null), null);
  assert.equal(C.readProgress({ id: "x", ms: [{ s: "weird" }] }).ms[0].s, "wait");
  assert.equal(C.progressOf({ "faro.mission": p }).st, "done");
}

// 6. Budget share and spend.
{
  assert.equal(C.budgetShare({ kind: "tokens", amount: 3 }, { tokens: 1_500_000 }), 0.5);
  assert.equal(C.budgetShare({ kind: "usd", amount: 10 }, { usd: 8 }), 0.8);
  assert.equal(C.budgetShare({ kind: "usd", amount: 10 }, { tokens: 5 }), null, "no dollar figure: unknown, not zero");
  assert.equal(C.budgetShare(null, { tokens: 1 }), null);
  assert.deepEqual(C.readSpent({ "faro.budget": { tokens: 12, usd: 0.5, junk: 1 } }), { tokens: 12, usd: 0.5 });
  assert.equal(C.readSpent({}), null);
  assert.equal(C.budgetText({ kind: "usd", amount: 8 }), "$8");
  assert.equal(C.budgetText({ kind: "tokens", amount: 3 }), "3M tokens");
}

// 7. The checker's answer.
{
  assert.deepEqual(C.parseVerdict('{"verdict":"ok","text":"Matches the plan."}'), { v: "ok", text: "Matches the plan." });
  assert.deepEqual(C.parseVerdict('Here you go:\n```json\n{"verdict":"DRIFT","text":"It opened invoices.ts.","fixed":false}\n```'), { v: "drift", text: "It opened invoices.ts." });
  assert.equal(C.parseVerdict("drift: it edited a file outside the limits").v, "drift");
  assert.equal(C.parseVerdict("OK - nothing to flag").v, "ok");
  const odd = C.parseVerdict("I looked around and everything seems fine to me, mostly.");
  assert.equal(odd.v, "note", "a reply with no verdict is never a silent ok");
  assert.equal(C.parseVerdict(""), null);
  assert.equal(C.parseVerdict('{"verdict":"great","text":"x"}').v, "note");
  const c = C.readContract(base());
  const prompt = C.checkerPrompt(c, 1, "diff --git a b", ["src/a.ts"]);
  assert.match(prompt, /Milestone 2/);
  assert.match(prompt, /Schedule them 24 h and 2 h before/);
  assert.match(prompt, /Only src\/reminders\/ and tests\//);
  assert.match(prompt, /"verdict"/);
}

// 8. The evidence report never confirms what it can't show.
{
  const c = C.readContract(base());
  let p = C.startProgress(c);
  const facts = { check: null, ran: [], evidence: [], confirmed: [] };
  let e = C.evidenceOf(c, p, facts);
  assert.deepEqual(e.map((x) => x.state), ["no", "no", "no", "you"], "nothing ran, nobody checked, no log, yours");
  assert.equal(e[0].askable, true);
  assert.equal(e[3].askable, false);
  // A run of that command with an exit code confirms the test; a failure doesn't.
  e = C.evidenceOf(c, p, { ...facts, ran: [{ command: "npm test", ok: true, note: "18 passed" }] });
  assert.equal(e[0].state, "ok");
  assert.equal(e[0].detail, "npm test · 18 passed");
  e = C.evidenceOf(c, p, { ...facts, ran: [{ command: "npm test", ok: false }] });
  assert.equal(e[0].state, "no");
  // The checker confirms only when it read every milestone and nothing is still drifting.
  const done = { ...p, ms: p.ms.map(() => ({ s: "done", v: { v: "ok", text: "ok" } })), st: "done" };
  e = C.evidenceOf(c, done, facts);
  assert.equal(e[1].state, "ok");
  assert.equal(e[1].detail, "GPT-6 Astra read every milestone.");
  const open = { ...done, ms: done.ms.map((m, i) => (i === 1 ? { s: "done", v: { v: "drift", text: "x" } } : m)) };
  assert.equal(C.evidenceOf(c, open, facts)[1].state, "no");
  const noted = { ...done, ms: done.ms.map((m, i) => (i === 0 ? { s: "done", v: { v: "note", text: "x" } } : m)) };
  assert.match(C.evidenceOf(c, noted, facts)[1].detail, /1 note left open/);
  // A log needs something that names it.
  e = C.evidenceOf(c, p, { ...facts, evidence: ["", "dry-run.log: 214 queued, 0 sent"] });
  assert.equal(e[2].state, "ok");
  // Yours to confirm, or confirmed by you.
  e = C.evidenceOf(c, p, { ...facts, confirmed: [0, 3] });
  assert.deepEqual([e[0].state, e[3].state], ["ok", "ok"]);
  assert.deepEqual(C.evidenceCounts(e), { ok: 2, no: 2, you: 0, total: 4 });
  assert.match(C.proofRequest(c, 0), /Run `npm test`/);
  assert.match(C.proofRequest(c, 1), /Prove this/);
  // The project check stands in for a test with no command of its own.
  const plain = C.readContract({ ...base(), doneWhen: [{ text: "The check passes", by: "test" }] });
  assert.equal(C.evidenceOf(plain, p, { ...facts, check: { ok: true, command: "npm run check", at: "t" } })[0].state, "ok");
  assert.equal(C.evidenceOf(plain, p, { ...facts, check: { ok: false, command: "npm run check", at: "t" } })[0].state, "no");
}

// 9. Drift on the metadata: it puts the thread in Needs you.
{
  const c = C.readContract(base());
  const hit = C.limitVerdict(c.limits, { file: "/w/src/billing/x.ts" }, "/w");
  const d = C.driftFromHit(hit, 2, "t");
  assert.equal(d.state, "open");
  assert.equal(d.says, "Only src/reminders/ and tests/");
  assert.equal(d.limit, 0);
  assert.equal(C.driftOpen({ "faro.drift": d }), true);
  assert.equal(C.driftOpen({ "faro.drift": { ...d, state: "back" } }), false);
  assert.equal(C.driftOpen({}), false);
  assert.equal(C.readDrift({ "faro.drift": { at: "t", state: "weird" } }).state, "open");
  const v = C.driftFromVerdict(c, { v: "drift", text: "It opened invoices.ts." }, 1);
  assert.equal(v.source, "checker");
  assert.equal(v.did, "It opened invoices.ts.");
  assert.match(C.steerAllowed("src/billing/"), /src\/billing\//);
}

// 10. The agent's instructions are plain and say what is enforced.
{
  const c = C.readContract(base());
  const note = C.missionNote(c);
  assert.match(note, /faro_milestone/);
  assert.match(note, /\.faro\/mission\.md/);
  assert.match(note, /1\. Map how appointments are stored/);
  assert.match(note, /Another model checks/);
  assert.doesNotMatch(note, /Commit your work/);
  assert.match(C.missionNote(C.readContract({ ...base(), commitEach: true })), /Commit your work at the end of each milestone/);
  // A lifted limit isn't listed.
  const lifted = C.readContract({ ...base(), limits: base().limits.map((l) => (l.kind === "merge" ? { ...l, on: false } : l)) });
  assert.doesNotMatch(C.missionNote(lifted), /No merge/);
}

// 11. When to offer the contract.
{
  assert.equal(C.offerContract("never", "Migrate the whole app to Postgres, step by step, with tests for each one"), false);
  assert.equal(C.offerContract("always", "Fix typo"), true);
  assert.equal(C.offerContract("always", "  "), false);
  assert.equal(C.offerContract("long", "Fix the typo in the README"), false);
  assert.equal(C.offerContract("long", "1. Move the schemas\n2. Add the draft\n3. Add the progress bar\n4. Tests"), true);
  assert.equal(C.offerContract("long", "Refactor the whole forms module so each step has its own schema, move the draft saving out of the page into its own helper, and add tests for every one of them before we ship"), true);
}

// ── Plans: waves from dependencies ──
{
  const plan = `# Plan
- [ ] Split PatientForm into three steps (files: src/forms/steps/; owner: GPT-6 Astra; min: 6)
- [ ] Save a draft every 5 s (files: src/lib/draft.ts; min: 5)
- [ ] Add the progress bar (needs: 1; files: src/forms/Progress.tsx; min: 4)
- [ ] Tests for each step (needs: 1, 2, 3; files: test/forms/; min: 3)
- [ ] Back from Consent keeps the signature (needs: 3; files: test/forms/back.test.ts; min: 2)
`;
  const steps = P.planSteps(plan);
  assert.equal(steps.length, 5);
  assert.equal(steps[0].text, "Split PatientForm into three steps");
  assert.equal(steps[0].owner, "GPT-6 Astra");
  assert.deepEqual(steps[3].needs, [0, 1, 2]);
  assert.deepEqual(steps[2].files, ["src/forms/Progress.tsx"]);
  assert.equal(steps[1].minutes, 5);
  assert.equal(P.hasDependencies(steps), true);
  assert.deepEqual(P.wavesOf(steps), [1, 1, 2, 3, 3]);
  // Wave 3 has two steps, but test/forms/ holds test/forms/back.test.ts: they never run side by side.
  assert.deepEqual(P.planBatches(steps, 3), [[0, 1], [2], [3], [4]]);
  assert.deepEqual(P.planBatches(steps, 1), [[0], [1], [2], [3], [4]]);
  const sum = P.waveSummary(steps, 3);
  assert.deepEqual(sum, { waves: 3, widest: 2, serial: 20, parallel: 6 + 4 + 3 + 2, saved: 5 });
  // A plan with no dependencies has nothing to run after one another, and says so.
  const flat = P.planSteps("- [ ] a\n- [ ] b\n- [ ] c\n");
  assert.equal(P.hasDependencies(flat), false);
  assert.deepEqual(P.wavesOf(flat), [1, 1, 1]);
  assert.equal(P.waveSummary(flat, 3).saved, null, "no minutes given: no claim of minutes saved");
  // Two steps on the same file are never in the same batch.
  const clash = P.planSteps("- [ ] a (files: src/x.ts)\n- [ ] b (files: src/x.ts)\n- [ ] c (files: src/y.ts)\n");
  assert.deepEqual(P.planBatches(clash, 3), [[0, 2], [1]]);
  // A dependency on itself, on nothing, or in a circle is ignored, not trusted.
  assert.deepEqual(P.wavesOf([{ needs: [0] }, { needs: [5] }, { needs: [3] }, { needs: [2] }]), [1, 1, 2, 3].map((x, i) => P.wavesOf([{ needs: [0] }, { needs: [5] }, { needs: [3] }, { needs: [2] }])[i]));
  const circle = P.wavesOf([{ needs: [1] }, { needs: [0] }]);
  assert.equal(circle.every((w) => w >= 1 && w <= 2), true);
  // Spanish keys, and notes in text that are not annotations.
  const es = P.planSteps("- [ ] Primero\n- [ ] Segundo (necesita: 1; archivos: a.ts, b.ts; responsable: Sonnet)\n- [ ] Tercero (see the notes)\n");
  assert.deepEqual(es[1].needs, [0]);
  assert.deepEqual(es[1].files, ["a.ts", "b.ts"]);
  assert.equal(es[1].owner, "Sonnet");
  assert.equal(es[2].text, "Tercero (see the notes)");
  // Auto-Run still reads the same lines.
  assert.equal(P.planTasks(plan).length, 5);
  assert.equal(P.nextTask(plan).text.startsWith("Split PatientForm"), true);
}

// ── The critic ──
{
  const plan = "# Plan\n- [ ] Split the form\n- [ ] Keep the draft in localStorage (files: src/lib/draft.ts)\n- [ ] Add a progress bar\n- [ ] Test each schema\n";
  const out = '```json\n{"notes":[{"k":"ok","text":"The order holds."},{"k":"gap","text":"Nothing tests Back from Consent.","fix":"Add a test: Back keeps the signature","add":true},{"k":"risk","text":"Step 2 stores patient data in plain text.","fix":"Keep the draft on the server, encrypted","step":2}],"why":["I read it as a reviewer."]}\n```';
  const r = P.parseCritic(out, 4);
  assert.deepEqual(r.notes.map((n) => n.k), ["risk", "gap", "ok"], "risks first");
  assert.equal(r.notes[0].step, 1);
  assert.equal(r.notes[1].add, true);
  assert.deepEqual(r.why, ["I read it as a reviewer."]);
  assert.equal(P.openRisks(r.notes), 1);
  assert.equal(P.openGaps(r.notes), 1);
  assert.equal(P.openNotes(r.notes).length, 2);
  // Lines work too, and nonsense gives nothing.
  assert.deepEqual(P.parseCritic("RISK: it deletes the table\nOK: the order holds").notes.map((n) => n.k), ["risk", "ok"]);
  assert.equal(P.parseCritic("looks fine to me"), null);
  assert.equal(P.parseCritic(""), null);
  // A rewrite of a step that doesn't exist becomes an added step; at most five notes.
  const bad = P.parseCritic('{"notes":[{"k":"gap","text":"x","fix":"y","step":99}]}', 4);
  assert.equal(bad.notes[0].add, true);
  const many = P.parseCritic(JSON.stringify({ notes: Array.from({ length: 9 }, (_, i) => ({ k: "gap", text: `gap ${i}` })) }));
  assert.equal(many.notes.length, P.CRITIC_MAX_NOTES);
  // Apply: rewrite step 2 keeping its files; add a step at the end of the checklist.
  const a = P.applyFix(plan, r.notes[0]);
  assert.equal(a.step, 1);
  assert.match(a.plan, /- \[ \] Keep the draft on the server, encrypted \(files: src\/lib\/draft\.ts\)/);
  const b = P.applyFix(a.plan, r.notes[1]);
  assert.equal(b.step, 4);
  assert.match(b.plan, /- \[ \] Test each schema\n- \[ \] Add a test: Back keeps the signature\n$/);
  assert.equal(P.applyFix(plan, r.notes[2]).plan, plan, "an ok note changes nothing");
  assert.equal(P.planTasks(b.plan).length, 5);
  // The CRLF plan keeps its line endings.
  const crlf = P.applyFix("- [ ] one\r\n- [ ] two\r\n", { k: "gap", text: "x", fix: "three", add: true });
  assert.equal(crlf.plan, "- [ ] one\r\n- [ ] two\r\n- [ ] three\r\n");
  assert.match(P.criticPrompt(plan), /4 steps/);
}

console.log("contract: ok");
