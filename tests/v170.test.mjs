import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { planTasks, nextTask, tickTask, planProgress } = await load("/shared/plan.ts");
const { parseWorkerResult, verifyClaim, RESULT_BLOCK_HELP } = await load("/shared/worker.ts");
const { Claims, overlapsPath } = await load("/server/claims.ts");
const { portFor } = await load("/server/bootstrap.ts");
const { summarizeChecks, parsePrUrl, fixCiPrompt, reviewPrompt } = await load("/server/pr.ts");
const { parseProjectConfig, insideRepo } = await load("/server/project.ts");
const { afterTurn, readQueue } = await load("/shared/queue.ts");
const { isDue, localClock, schedulePrompt } = await load("/server/schedules.ts");
const { webhookBody } = await load("/server/events.ts");
const { snapshotTree } = await load("/server/handback.ts");
const { autorunPrompt } = await load("/server/autorun.ts");
const { faroSettings } = await load("/shared/contracts.ts");

// 1. Plan checklist: order, [HUMAN] checkpoints, ticking keeps line endings.
{
  const plan = "# Plan\r\n- [x] Scaffold\r\n- [ ] Add the parser\r\n  - [ ] [HUMAN] Review the API\r\n* [ ] Wire it\r\nNot a task\r\n";
  const tasks = planTasks(plan);
  assert.equal(tasks.length, 4);
  assert.deepEqual(planProgress(plan), { done: 1, total: 4 });
  const next = nextTask(plan);
  assert.equal(next.text, "Add the parser");
  assert.equal(next.human, false);
  assert.equal(tasks[2].human, true);
  assert.equal(tasks[2].text, "Review the API");
  const ticked = tickTask(plan, next.line);
  assert.ok(ticked.includes("- [x] Add the parser\r\n"), "ticked in place");
  assert.equal(ticked.split("\r\n").length, plan.split("\r\n").length, "CRLF kept");
  assert.equal(nextTask(ticked).human, true, "the checkpoint is next");
  assert.equal(tickTask(plan, 0), plan, "a non-task line is left alone");
}

// 2. Worker results: the block, the prose fallback, and what Faro trusts.
{
  const block = 'Done.\n```faro-result\n{"status": "done", "files": ["src/a.ts", "src/b.ts"], "check": "npm test", "checkPassed": true, "blockers": []}\n```';
  const claim = parseWorkerResult(block);
  assert.equal(claim.status, "DONE");
  assert.deepEqual(claim.files, ["src/a.ts", "src/b.ts"]);
  assert.equal(parseWorkerResult("All good.\n**Status:** DONE WITH CONCERNS").status, "DONE_WITH_CONCERNS");
  assert.equal(parseWorkerResult("no status here"), null);
  assert.ok(RESULT_BLOCK_HELP.includes("faro-result"));

  assert.equal(verifyClaim(null, "build", ["x.ts"], null).status, "UNVERIFIED", "no block");
  assert.equal(verifyClaim(claim, "build", [], null).status, "UNVERIFIED", "DONE with nothing changed");
  assert.equal(verifyClaim(claim, "explore", [], null).status, "DONE", "explore writes nothing");
  const ok = verifyClaim(claim, "build", ["src/a.ts", "src/b.ts"], { ok: true, excerpt: "" });
  assert.equal(ok.status, "DONE");
  const red = verifyClaim(claim, "build", ["src/a.ts", "src/b.ts", "src/c.ts"], { ok: false, excerpt: "1 failing" });
  assert.equal(red.status, "DONE_WITH_CONCERNS", "a failing check downgrades DONE");
  assert.ok(red.notes.some((n) => n.includes("src/c.ts")), "unlisted file noted");
  assert.ok(red.notes.some((n) => n.includes("It said it passed")));
  const phantom = verifyClaim(claim, "build", ["src/a.ts"], null);
  assert.ok(phantom.notes.some((n) => n.includes("src/b.ts")), "phantom file noted");
}

// 3. File claims: folders cover files, other agents conflict, release frees.
{
  assert.ok(overlapsPath("src/", "src/a.ts"));
  assert.ok(overlapsPath("./src/a.ts", "src/a.ts"));
  assert.ok(!overlapsPath("src/a.ts", "src/ab.ts"));
  let now = 1_000;
  const claims = new Claims(() => now);
  const cwd = join(tmpdir(), "repo");
  assert.deepEqual(claims.claim(cwd, "A", "Agent A", ["src/api/"]).granted, ["src/api/"]);
  const second = claims.claim(cwd, "B", "Agent B", ["src/api/users.ts", "README.md"]);
  assert.deepEqual(second.granted, ["README.md"]);
  assert.equal(second.conflicts[0].holder.agentId, "A");
  assert.equal(claims.board(cwd).length, 2);
  assert.equal(claims.release("A"), 1);
  assert.deepEqual(claims.claim(cwd, "B", "Agent B", ["src/api/users.ts"]).granted, ["src/api/users.ts"]);
  now += 3 * 3_600_000;
  assert.equal(claims.board(cwd).length, 0, "claims expire after two hours");
}

// 4. Ports: stable per path, blocks of ten, probing past taken ones.
{
  const p = portFor("/work/repo/worktrees/feature-a", new Set());
  assert.equal(p, portFor("/work/repo/worktrees/feature-a/", new Set()), "trailing slash is the same worktree");
  assert.ok(p >= 4100 && p < 9100 && (p - 4100) % 10 === 0);
  const q = portFor("/work/repo/worktrees/feature-a", new Set([p]));
  assert.notEqual(q, p);
  assert.ok((q - 4100) % 10 === 0);
}

// 5. PR helpers.
{
  const s = summarizeChecks([
    { name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
    { name: "build", status: "IN_PROGRESS", conclusion: null },
    { context: "ci/legacy", state: "ERROR" },
    { name: "skip", status: "COMPLETED", conclusion: "SKIPPED" },
  ]);
  assert.deepEqual(s, { passing: 2, failing: 2, pending: 1, failed: ["lint", "ci/legacy"] });
  assert.deepEqual(summarizeChecks(null), { passing: 0, failing: 0, pending: 0, failed: [] });
  assert.deepEqual(parsePrUrl("https://github.com/acme/app/pull/42"), { owner: "acme", repo: "app", number: 42 });
  assert.equal(parsePrUrl("https://github.com/acme/app/issues/42"), null);
  const fix = fixCiPrompt({ number: 42, url: "u" }, ["lint"], "error: x is unused");
  assert.ok(fix.includes("PR #42") && fix.includes("x is unused") && fix.includes("Don't skip"));
  assert.ok(reviewPrompt({ number: 7 }, [{ path: "a.ts", line: 3, author: "rev", body: "rename\nthis" }]).includes("a.ts:3 (rev): rename this"));
}

// 6. Repo config: worktree, hooks and preview, with paths kept inside the repo.
{
  const cfg = parseProjectConfig(
    JSON.stringify({
      worktree: { copyFiles: [".env.local", "../secrets", "/etc/passwd", "C:/x", "config/dev.json"], setup: "pnpm install", teardown: "docker compose down", ports: true },
      hooks: { onTurnAfter: "echo done", onBogus: "rm -rf /", webhook: "https://example.com/hook" },
      preview: { url: "http://localhost:{port}/", capture: "npx playwright screenshot {url} {out}" },
    }),
  );
  assert.deepEqual(cfg.worktree.copyFiles, [".env.local", "config/dev.json"]);
  assert.equal(cfg.worktree.ports, true);
  assert.deepEqual(cfg.hooks, { onTurnAfter: "echo done", webhook: "https://example.com/hook" });
  assert.equal(cfg.preview.url, "http://localhost:{port}/");
  assert.equal(parseProjectConfig("{}").worktree, null, "no worktree block, no record");
  assert.equal(parseProjectConfig(JSON.stringify({ hooks: { webhook: "javascript:alert(1)" } })).hooks.webhook, undefined);
  assert.ok(!insideRepo("a/../../b") && insideRepo("a/b.txt"));
}

// 8. Follow-up queue.
{
  const q = { items: ["one", "two"], paused: null };
  assert.deepEqual(afterTurn(q, "completed", false), { next: { items: ["two"], paused: null }, send: "one" });
  assert.equal(afterTurn(q, "completed", true).next.paused, "It asked you something.");
  assert.equal(afterTurn(q, "failed", false).send, null);
  assert.equal(afterTurn({ items: ["x"], paused: "p" }, "completed", false).send, null, "paused stays paused");
  assert.deepEqual(readQueue({ "faro.queue": { items: ["a", 3, "b", "c", "d"], paused: 1 } }), { items: ["a", "b", "c"], paused: null });
}

// 12. Schedules: due once a day, in the user's zone, with a two-hour catch-up.
{
  const at = Date.parse("2026-11-30T08:05:00Z"); // a Monday
  const c = localClock(at, "UTC");
  assert.deepEqual(c, { day: 1, date: "2026-11-30", time: "08:05" });
  const s = { id: "s1", name: "n", cwd: "/r", prompt: "p", days: [1], time: "08:00", kind: "build", enabled: true };
  assert.ok(isDue(s, at, "UTC", undefined));
  assert.ok(!isDue(s, at, "UTC", "2026-11-30"), "not twice a day");
  assert.ok(!isDue(s, at, "America/New_York", undefined), "03:05 in New York");
  assert.ok(!isDue({ ...s, days: [2] }, at, "UTC", undefined));
  assert.ok(!isDue(s, Date.parse("2026-11-30T10:30:00Z"), "UTC", undefined), "too late to catch up");
  assert.ok(!isDue({ ...s, enabled: false }, at, "UTC", undefined));
  assert.ok(schedulePrompt(s).includes("Never push"));
  const parsed = faroSettings.schema.parse({ schedules: [{ id: "a", name: "x", cwd: "/r", prompt: "p" }] });
  assert.deepEqual(parsed.schedules[0].days, [1, 2, 3, 4, 5], "defaults to weekdays");
  assert.equal(parsed.verifyResults, true);
  assert.equal(parsed.editor, "vscode");
}

// 13. Events, Auto-Run briefs.
{
  assert.ok("content" in webhookBody("https://discord.com/api/webhooks/1/x", { event: "onLimit", cwd: "/r", title: "t" }));
  assert.ok("text" in webhookBody("https://n8n.example.com/hook", { event: "onLimit", cwd: "/r", title: "t", detail: "d" }));
  const ar = autorunPrompt("- [ ] A\n- [ ] B", { line: 0, text: "A", done: false, human: false }, "npm test", "1 failing");
  assert.ok(ar.includes("## Your task\nA") && ar.includes("1 failing") && ar.includes("`npm test`"));
}

// 15. Handback snapshot in a real repo: hand edits since the turn show against it.
{
  const dir = await mkdtemp(join(tmpdir(), "faro-hb-"));
  try {
    const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    g("init", "-q");
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    await writeFile(join(dir, "a.txt"), "one\n");
    g("add", "-A");
    g("commit", "-qm", "init");
    await writeFile(join(dir, "a.txt"), "one\ntwo\n");
    await writeFile(join(dir, "agent.txt"), "made by the agent\n");
    const snap = await snapshotTree(dir);
    assert.ok(snap.sha && snap.untracked["agent.txt"], "dirty tree snapshotted with its untracked files");
    await writeFile(join(dir, "a.txt"), "one\ntwo\nthree by hand\n");
    const diff = g("diff", "--no-color", snap.sha, "--");
    assert.ok(diff.includes("+three by hand") && !diff.includes("+two"), "only the hand edit");
    assert.equal(await readFile(join(dir, "a.txt"), "utf8"), "one\ntwo\nthree by hand\n", "stash create leaves the tree alone");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// 16. Review fixes: refs from metadata are commit ids only; a subagent is judged on its own changes.
{
  const { isSha, readSnapshot, changedSinceSnapshot } = await load("/server/handback.ts");
  assert.ok(isSha("0123abcd") && !isSha("--output=/tmp/x") && !isSha("HEAD") && !isSha(undefined));
  assert.equal(readSnapshot({ sha: "--output=x", untracked: {} }), null);
  assert.equal(readSnapshot({ sha: "abcdef1" }).sha, "abcdef1");
  const dir = await mkdtemp(join(tmpdir(), "faro-start-"));
  try {
    const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    g("init", "-q");
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    await writeFile(join(dir, "lead.txt"), "1\n");
    await writeFile(join(dir, "mine.txt"), "1\n");
    g("add", "-A");
    g("commit", "-qm", "init");
    // The lead already has uncommitted work when the subagent starts.
    await writeFile(join(dir, "lead.txt"), "1\n2\n");
    await writeFile(join(dir, "lead-new.txt"), "x\n");
    const start = await snapshotTree(dir);
    assert.deepEqual(await changedSinceSnapshot(dir, start), { tracked: [], added: [] }, "nothing is the subagent's yet");
    await writeFile(join(dir, "mine.txt"), "1\nworker\n");
    await writeFile(join(dir, "worker-new.txt"), "y\n");
    const c = await changedSinceSnapshot(dir, start);
    assert.deepEqual(c.tracked, ["mine.txt"]);
    assert.deepEqual(c.added, ["worker-new.txt"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

console.log("v1.7.0 ok");
