import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { startMode, faroSettings, ROLE_JUDGE, ROLE_CRITIC, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR } = await load("/shared/contracts.ts");
const { isSecretPath } = await load("/shared/redact.ts");
const { repoSnapshot } = await load("/server/snapshot.ts");
const { webhookBody } = await load("/server/events.ts");

// 1. Read-only helpers never start in full access; everyone else only when you chose it.
{
  for (const role of [ROLE_JUDGE, ROLE_CRITIC, ROLE_COUNCIL, ROLE_COUNCIL_CHAIR]) {
    assert.equal(startMode("claude", null, role, true), "default", `${role}: Claude asks`);
    assert.equal(startMode("claude", "default", role, true), undefined, `${role}: Always Ask stays`);
    assert.equal(startMode("claude", "bypassPermissions", role, true), "default", `${role}: a carried-over bypass is dropped`);
    assert.equal(startMode("codex", "full-access", role, false), "auto");
    assert.equal(startMode("opencode/opencode-go", null, role, true), "plan");
    assert.equal(startMode("claude", "plan", role, true), undefined, "a stricter mode you picked stays");
    assert.equal(startMode("pi", null, role, true), undefined, "a provider without modes is left alone");
  }
  assert.equal(startMode("claude", null, "captain", true), "bypassPermissions");
  assert.equal(startMode("claude", "default", undefined, true), "bypassPermissions", "Claude's default counts as no mode");
  assert.equal(startMode("claude", "acceptEdits", undefined, true), undefined, "a mode you picked stays");
  assert.equal(startMode("codex", null, undefined, false), undefined, "off: Paseo's own default");
  assert.equal(startMode("committer-provider", null, "committer", true), undefined);
  console.log("ok: helper modes");
}

// 2. Risky conveniences are off until you turn them on; the turn guard only reads, so it stays on.
{
  const d = faroSettings.schema.parse({});
  assert.equal(d.bypassByDefault, false);
  assert.equal(d.autoArchive, false);
  assert.equal(d.autoResume, false);
  assert.equal(d.guardTurns, true);
  console.log("ok: defaults");
}

// 3. A council's snapshot never reads env files or keys, and redacts what it does read.
{
  assert.equal(isSecretPath(".env.local"), true);
  assert.equal(isSecretPath("config\\prod.pem"), true);
  assert.equal(isSecretPath("src/env.ts"), false);
  const dir = await mkdtemp(join(tmpdir(), "faro-snap-"));
  try {
    await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    await writeFile(join(dir, ".env.local"), "DATABASE_URL=postgres://admin:hunter2@db/prod\n");
    await writeFile(join(dir, "config.ts"), 'export const key = "sk-' + 'ant-abcdefghijklmnopqrstuvwxyz012345";\n');
    const snap = await repoSnapshot(dir, "Why does .env.local break config.ts?");
    assert.ok(snap, "a project with a check gets a snapshot");
    assert.doesNotMatch(snap, /hunter2/, "the env file isn't read");
    assert.doesNotMatch(snap, /### \.env\.local/);
    assert.match(snap, /### config\.ts/, "other named files are");
    assert.doesNotMatch(snap, /sk-ant-abcdef/, "and redacted");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log("ok: snapshot secrets");
}

// 4. The webhook carries no tokens a failing check printed.
{
  const body = webhookBody("https://example.invalid/hook", {
    event: "onVerifyFail",
    cwd: "/work/app",
    title: "npm test fails",
    detail: "Error: 401 for token ghp" + "_abcdefghijklmnopqrstuvwxyz0123456789",
    ok: false,
  });
  assert.doesNotMatch(JSON.stringify(body), /ghp_abcdef/);
  assert.match(body.detail, /\[key\]/);
  const discord = webhookBody("https://discord.com/api/webhooks/1/x", { event: "onLimit", cwd: "/w", title: "API_KEY=abc123 hit a limit" });
  assert.doesNotMatch(discord.content, /abc123/);
  console.log("ok: webhook redaction");
}

console.log("privacy: all passed");
