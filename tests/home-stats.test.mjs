// Home's numbers: the per-turn log (server/stats.ts) and its sums (shared/home.ts). Pure sums, a JSONL
// file that survives a restart, expired rows dropped, and the mode and lane read from the agent.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const H = await import("../shared/home.ts");
const S = await import("../server/stats.ts");

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 5, 15, 30); // 15:30 UTC
const row = (o = {}) => ({ at: NOW - 10 * 60_000, agent: "a1", lane: "Sonnet 5.5", vendor: "anthropic", tokens: 1000, usd: 0.5, secs: 30, billed: "plan", crew: "agent", ok: true, ...o });

test("summarize: today, the week, hours, days, lanes and modes", () => {
  const rows = [
    row(),
    row({ at: NOW - 2 * HOUR, tokens: 3000, lane: "GPT-6.2 Astra", vendor: "openai", billed: "api", usd: 0.2, crew: "orchestrator" }),
    row({ at: NOW - 3 * DAY, tokens: 500, crew: "worker" }),
    row({ at: NOW - 10 * DAY, tokens: 9999 }), // in the 14 days, not the week
    row({ at: NOW - 40 * DAY }), // too old for anything but `since`
    row({ at: NOW - HOUR, tokens: 0, usd: null, ok: false, crew: "swarm" }),
  ];
  const s = H.summarize(rows, NOW, 0);
  assert.equal(s.today.turns, 3);
  assert.equal(s.today.tokens, 4000);
  assert.equal(s.today.failed, 1);
  assert.equal(s.today.usd, 0.2, "per-token spend");
  assert.equal(s.today.covered, 0.5, "what the plan covered, at API prices");
  assert.equal(s.week.turns, 4);
  assert.equal(s.hours.length, 24);
  assert.equal(s.hours[23].turns, 1, "the last ten minutes land in the last hour");
  assert.equal(s.hours[21].tokens, 3000);
  assert.equal(s.days.length, 14);
  assert.equal(s.days[13].day, "2026-12-05");
  assert.equal(s.days[13].turns, 3);
  assert.equal(s.days[3].tokens, 9999);
  assert.deepEqual(s.lanes.map((l) => l.lane), ["GPT-6.2 Astra", "Sonnet 5.5"]);
  assert.equal(Math.round(s.lanes.reduce((n, l) => n + l.share, 0)), 100);
  assert.deepEqual(Object.fromEntries(s.crews.map((c) => [c.crew, c.turns])), { agent: 1, orchestrator: 1, worker: 1, swarm: 1 });
  assert.equal(s.since, new Date(NOW - 40 * DAY).toISOString());
  assert.ok(H.homeStatsOut.safeParse(s).success, "fits its own schema");
});

test("summarize: today follows the client's time zone", () => {
  const late = row({ at: Date.UTC(2026, 11, 5, 2, 0) }); // 02:00 UTC = 23:00 on the 4th in UTC-3
  assert.equal(H.summarize([late], NOW, 0).today.turns, 1);
  assert.equal(H.summarize([late], NOW, -180).today.turns, 0);
  assert.equal(H.summarize([late], NOW, -180).days[12].turns, 1, "yesterday, there");
});

test("summarize: nothing yet", () => {
  const s = H.summarize([], NOW, 0);
  assert.equal(s.since, null);
  assert.equal(s.today.turns, 0);
  assert.deepEqual(s.lanes, []);
  assert.deepEqual(s.crews, []);
});

test("prettyModel says a model id the way people do", () => {
  const cases = {
    "claude-opus-5-5": "Opus 5.5",
    "claude-sonnet-5[1m]": "Sonnet 5 1M",
    "gpt-6.2-astra": "GPT-6.2 Astra",
    "opencode/deepseek-v4.1-flash-free": "DeepSeek V4.1 Flash (free)",
    "opencode-go/glm-5.4": "GLM 5.4",
    "gemini-4-neon": "Gemini 4 Neon",
    "Opus 5.5 · xhigh": "Opus 5.5 · xhigh",
  };
  for (const [id, want] of Object.entries(cases)) assert.equal(H.prettyModel(id), want, id);
});

test("cleanRow keeps good rows and refuses junk", () => {
  assert.equal(H.cleanRow(null), null);
  assert.equal(H.cleanRow({ at: "x", tokens: 1, agent: "a", lane: "l" }), null);
  const r = H.cleanRow({ at: 1, tokens: -5, agent: "a", lane: "l", crew: "nope", billed: "maybe" });
  assert.equal(r.tokens, 0);
  assert.equal(r.crew, "agent");
  assert.equal(r.billed, "unknown");
  assert.equal(r.ok, true);
});

test("crewKind and laneName read what Faro put on the agent", () => {
  assert.equal(S.crewKind({ metadata: { "faro.hive": { id: "h" } } }), "swarm");
  assert.equal(S.crewKind({ metadata: { "faro.swarm.id": "sw-1" } }), "arena");
  assert.equal(S.crewKind({ metadata: { "faro.council": "running" } }), "council");
  assert.equal(S.crewKind({ parentAgentId: "lead", metadata: {} }), "worker");
  assert.equal(S.crewKind({ metadata: { "faro.crew": "orchestrator" } }), "orchestrator");
  assert.equal(S.crewKind({ metadata: {} }), "agent");
  assert.equal(S.laneName({ provider: "claude", metadata: { "faro.route.lane": "Opus 5.5 · xhigh" } }, "claude-opus-5-5"), "Opus 5.5 · xhigh");
  assert.equal(S.laneName({ provider: "claude", metadata: {} }, "claude-sonnet-5-5"), "Sonnet 5.5");
  assert.equal(S.laneName({ provider: "codex", metadata: {} }, "gpt-6.2-sol"), "GPT-6.2 Sol");
  assert.equal(S.laneName({ provider: "claude", metadata: {} }, null), "Claude");
});

test("StatsLog: appends lines, reloads them, drops expired rows on load", async () => {
  const dir = await mkdtemp(join(tmpdir(), "faro-stats-"));
  try {
    const file = join(dir, "faro-stats.jsonl");
    const old = JSON.stringify(row({ at: Date.now() - 45 * DAY, agent: "old" }));
    await writeFile(file, `${old}\nnot json\n`);
    const log = new S.StatsLog();
    await log.enable(file);
    log.record(row({ at: Date.now() - 60_000 }));
    log.record({ at: "bad" });
    await log.flush();
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    assert.equal(lines.length, 3, "the new row is one appended line; bad input writes nothing");
    assert.equal(log.summary(Date.now(), 0).week.turns, 1, "the expired row isn't counted");

    const again = new S.StatsLog();
    await again.enable(file);
    assert.equal(again.summary(Date.now(), 0).week.turns, 1, "it survives a restart");
    again.dispose();
    log.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
