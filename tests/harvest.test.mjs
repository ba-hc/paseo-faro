import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const H = await load("/shared/harvest.ts");
const R = await load("/shared/router.ts");
const S = await load("/server/harvest.ts");
const F = await load("/server/fleet.ts");
const { faroSettings } = await load("/shared/contracts.ts");

const NOW = Date.now();
const MIN = 60_000;
const at = (minutes) => new Date(NOW + minutes * MIN).toISOString();
const win = (id, label, remainingPct, minutes, seconds) => ({ id, label, remainingPct, resetsAt: minutes === null ? null : at(minutes), runsOutAt: null, durationSeconds: seconds ?? null });
const five = (left, minutes) => win("session", "5 h", left, minutes, 5 * 3600);
const week = (left, minutes) => win("weekly", "Semana", left, minutes, 7 * 86400);
const source = (sourceId, windows, extra = {}) => ({ sourceId, label: sourceId[0].toUpperCase() + sourceId.slice(1), status: "available", problem: null, plan: null, windows, ...extra });

// ── Names, spans ──
assert.equal(H.windowName(five(1, 1)), "5-hour window");
assert.equal(H.windowName(week(1, 1)), "weekly window");
assert.equal(H.windowName({ id: "daily", label: "Today" }), "daily window");
assert.equal(H.windowName({ id: "x", label: "Odd one" }), "Odd one");
assert.equal(H.windowName({ id: "session", label: "Session" }), "5-hour window", "named without a length");
assert.equal(H.windowShort("weekly window"), "the week");
assert.equal(H.windowShort("5-hour window"), "the 5-hour window");
assert.equal(H.span(40), "40 min");
assert.equal(H.span(80), "1 h 20 min");
assert.equal(H.span(120), "2 h");
console.log("ok: names");

// ── A window worth using ──
{
  const found = H.harvestable([source("claude", [five(62, 40), week(81, 3 * 24 * 60)])], NOW);
  assert.equal(found.length, 1);
  assert.equal(found[0].subscription, "claude");
  assert.equal(found[0].reset.name, "5-hour window");
  assert.equal(found[0].reset.minutes, 40);
  assert.equal(found[0].reset.left, 62);
  assert.equal(found[0].reason, "5-hour window resets in 40 min with 62 % left; the week would keep 71 %");
}
{
  // The week can't spare it: it would drop under 35 % after a run of about 10 points.
  const all = H.assess([source("claude", [five(62, 40), week(40, 3 * 24 * 60)])], NOW);
  assert.equal(all.length, 1);
  assert.equal(all[0].ok, false);
  assert.equal(all[0].reason, "5-hour window resets in 40 min with 62 % left, but the week would drop to 30 %; Faro keeps at least 35 %");
  assert.deepEqual(H.harvestable([source("claude", [five(62, 40), week(40, 3 * 24 * 60)])], NOW), []);
  // Exactly the margin is enough.
  assert.equal(H.harvestable([source("claude", [five(62, 40), week(45, 3 * 24 * 60)])], NOW).length, 1);
  assert.equal(H.harvestable([source("claude", [five(62, 40), week(44, 3 * 24 * 60)])], NOW).length, 0);
}
{
  // The route reserve raises the margin: 50 % reserve means the week must keep 50 after the run.
  const q = [source("claude", [five(62, 40), week(55, 3 * 24 * 60)])];
  assert.equal(H.harvestable(q, NOW, { reserve: 10 }).length, 1);
  assert.equal(H.harvestable(q, NOW, { reserve: 50 }).length, 0);
  assert.equal(H.floorOf({ reserve: 10 }), 35);
  assert.equal(H.floorOf({ reserve: 50 }), 50);
  // A dearer run (costPct) tightens it the same way.
  assert.equal(H.harvestable(q, NOW, { costPct: 25 }).length, 0);
}
{
  // Not about to reset, not enough left, or about to reset so soon that the run would land in the next window.
  assert.deepEqual(H.assess([source("claude", [five(62, 120), week(81, 3000)])], NOW), [], "120 min is past the 90 default");
  assert.equal(H.harvestable([source("claude", [five(62, 120), week(81, 3000)])], NOW, { minutes: 120 }).length, 1);
  assert.deepEqual(H.assess([source("claude", [five(29, 40), week(81, 3000)])], NOW), [], "29 % is under 30");
  assert.equal(H.harvestable([source("claude", [five(29, 40), week(81, 3000)])], NOW, { minLeft: 20 }).length, 1);
  assert.deepEqual(H.assess([source("claude", [five(62, 3), week(81, 3000)])], NOW), [], "resets in 3 min");
  assert.deepEqual(H.assess([source("claude", [five(62, -10), week(81, 3000)])], NOW), [], "a reset already past is stale data");
  assert.deepEqual(H.assess([source("claude", [five(null, 40), week(81, 3000)])], NOW), [], "no figure, nothing to go on");
  assert.deepEqual(H.assess([source("claude", [five(62, null), week(81, 3000)])], NOW), [], "no reset time");
}
{
  // A source that isn't available, or reports a problem, is never harvestable.
  const w = [five(80, 30), week(90, 3000)];
  assert.deepEqual(H.assess([source("claude", w, { status: "unavailable", problem: "no quota data" })], NOW), []);
  assert.deepEqual(H.assess([source("claude", w, { status: "error", problem: "sign-in expired: open the CLI to sign in" })], NOW), []);
  assert.deepEqual(H.assess([source("claude", w, { problem: "account rejects requests" })], NOW), []);
  assert.equal(H.harvestable([source("claude", w)], NOW).length, 1);
}
{
  // A window that counts for one model only is neither used nor counted against the longer ones.
  const scoped = win("weekly_model-opus", "Opus weekly", 3, 3 * 24 * 60, 7 * 86400);
  const found = H.harvestable([source("claude", [five(62, 40), week(81, 3 * 24 * 60), scoped])], NOW);
  assert.equal(found.length, 1);
  assert.equal(found[0].others.length, 1);
  assert.deepEqual(H.assess([source("claude", [win("session_model-sonnet", "Sonnet", 90, 20, 5 * 3600), week(81, 3000)])], NOW), []);
}
{
  // The week is the window about to reset; the 5-hour window resets first and has to have room to run in.
  const low = H.assess([source("claude", [five(8, 20), week(70, 60)])], NOW);
  assert.equal(low.length, 1);
  assert.equal(low[0].reset.name, "weekly window");
  assert.equal(low[0].ok, false);
  assert.equal(low[0].reason, "Weekly window resets in 1 h with 70 % left, but the 5-hour window has only 8 % left to run in");
  const roomy = H.harvestable([source("claude", [five(50, 20), week(70, 60)])], NOW);
  assert.equal(roomy.length, 1, "the 5-hour window (50 %) is the one about to reset, and the week has nothing longer");
  assert.equal(roomy[0].reset.name, "5-hour window");
}
{
  // A longer window that reports nothing, or no reset time, can't be shown to be spared.
  assert.equal(H.harvestable([source("claude", [five(62, 40), week(null, 3000)])], NOW).length, 0);
  const noReset = H.assess([source("claude", [five(62, 40), win("monthly", "Month", 36, null, 30 * 86400)])], NOW);
  assert.equal(noReset[0].ok, false, "no reset time: counted as a longer window, and 36 - 10 is under 35");
  assert.equal(H.harvestable([source("claude", [five(62, 40), win("monthly", "Month", 60, null, 30 * 86400)])], NOW).length, 1);
}
{
  // Two plans: soonest reset first; codex and codex-lb are one subscription, and every source of it must qualify.
  const q = [source("claude", [five(70, 50), week(90, 3000)]), source("codex", [five(60, 20), week(90, 3000)])];
  assert.deepEqual(H.harvestable(q, NOW).map((a) => a.subscription), ["codex", "claude"]);
  const pooled = [...q, source("codex-lb", [five(60, 200), week(90, 3000)])];
  assert.deepEqual(H.harvestable(pooled, NOW).map((a) => a.subscription), ["claude"], "the pool's own window isn't about to reset");
  const both = [source("codex", [five(60, 20), week(90, 3000)]), source("codex-lb", [five(60, 30), week(90, 3000)])];
  assert.equal(H.harvestable(both, NOW).length, 1);
  assert.equal(H.harvestable(both, NOW)[0].reset.minutes, 20);
}
{
  // Through the router's own parser, as the daemon sees it.
  const q = R.quotasFromUsage([{ providerId: "claude", displayName: "Claude", status: "available", windows: [{ id: "session", label: "Session", usedPct: 38, resetsAt: at(40), durationSeconds: 5 * 3600 }, { id: "weekly", label: "Weekly", usedPct: 19, resetsAt: at(4000), durationSeconds: 7 * 86400 }] }]);
  assert.equal(H.harvestable(q, NOW)[0].reason, "5-hour window resets in 40 min with 62 % left; the week would keep 71 %");
}
console.log("ok: windows");

// ── The sentences the screens show, in both languages ──
{
  const W = await load("/client/harvest-words.ts");
  const dicts = await Promise.all(["common", "home", "inbox", "mission", "panel", "settings", "timeline", "lab", "radar", "safety", "memory", "track", "harvest", "taint"].map((f) => load(`/client/i18n/${f}.ts`)));
  const ES = Object.assign({}, ...dicts.flatMap((m) => Object.values(m)));
  const say = (lang) => (en, vars) => {
    const s = lang === "es" ? (ES[en] ?? en) : en;
    return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
  };
  const en = say("en");
  const es = say("es");
  const ok = H.assess([source("claude", [five(62, 40), week(81, 3 * 24 * 60)])], NOW)[0];
  assert.equal(W.sourceLine(en, ok, true), "Claude: the 5-hour window resets in 40 min with 62 % left; the week would keep 71 % — would harvest");
  assert.equal(W.sourceLine(en, ok, false), "Claude: the 5-hour window resets in 40 min with 62 % left; the week would keep 71 % — could harvest once it is on");
  assert.equal(W.sourceLine(es, ok, true), "Claude: la ventana de 5 horas se reinicia en 40 min y le queda un 62 %; la semana se quedaría con un 71 % — se aprovecharía");
  const held = H.assess([source("claude", [five(62, 40), week(40, 3 * 24 * 60)])], NOW)[0];
  assert.equal(W.sourceLine(en, held, true), "Claude: the 5-hour window resets in 40 min with 62 % left, but the week would drop to 30 %; Faro keeps at least 35 %");
  assert.equal(W.sourceLine(es, held, true), "Claude: la ventana de 5 horas se reinicia en 40 min y le queda un 62 %, pero la semana bajaría a un 30 %; Faro deja al menos un 35 %");
  const early = H.assess([source("claude", [five(8, 20), week(70, 80)])], NOW)[0];
  assert.equal(W.sourceLine(en, early, true), "Claude: the weekly window resets in 1 h 20 min with 70 % left, but the 5-hour window has only 8 % left to run in");
  assert.equal(W.sourceLine(es, early, true), "Claude: la ventana semanal se reinicia en 1 h 20 min y le queda un 70 %, pero la ventana de 5 horas solo tiene un 8 % para trabajar");
  const unknown = H.assess([source("claude", [five(62, 40), week(null, 3000)])], NOW)[0];
  assert.match(W.sourceLine(es, unknown, true), /pero no se informa de cuánto queda en la semana$/);
  // A length with no word of its own keeps its number; a source whose own name is long still reads.
  const odd = H.assess([source("codex", [win("w3", "3 h", 70, 30, 3 * 3600), week(90, 3000)])], NOW)[0];
  assert.match(W.sourceLine(en, odd, true), /^Codex: the 3-hour window resets in 30 min with 70 % left; the week would keep 80 % — would harvest$/);
  assert.match(W.sourceLine(es, odd, true), /la ventana de 3 horas se reinicia en 30 min/);
  assert.equal(W.spanText(es, 120), "2 h");
  assert.equal(W.spanText(es, 95), "1 h 35 min");
  assert.equal(W.verdictWords(es, "no change"), "No cambió nada");
  assert.equal(W.verdictWords(en, undefined), "Working");
  for (const v of ["no change", "check passes", "check fails", "no check", "failed", "stopped", undefined]) {
    assert.ok(!/[{}]/.test(W.verdictWords(es, v)), "no placeholder is left in " + v);
    assert.notEqual(W.verdictWords(es, v), W.verdictWords(en, v), "translated: " + v);
  }
}
console.log("ok: sentences");

// ── Which model ──
const think = (...ids) => ids.map((id) => ({ id }));
const snapshot = [
  { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [
    { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: think("low", "medium", "high"), defaultThinkingOptionId: "high" },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: think("low", "medium", "high") },
    { id: "claude-fable-5-2", label: "Fable 5.2", thinkingOptions: think("medium") },
  ] },
  { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [
    { id: "gpt-6.1", label: "GPT-6.1", isDefault: true, thinkingOptions: think("low", "medium", "high") },
  ] },
  { provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: [
    { id: "opencode/big-pickle", label: "Big Pickle", thinkingOptions: [] },
    { id: "opencode-go/deepseek-v4.1-flash", label: "DeepSeek Flash", thinkingOptions: think("max") },
  ] },
];
const providers = R.providersFromSnapshot(snapshot);
const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, opencode: "all" };
const usage = (claude, codex) => [
  { providerId: "claude", displayName: "Claude", status: "available", windows: claude },
  { providerId: "codex", displayName: "Codex", status: "available", windows: codex },
];
{
  const q = R.quotasFromUsage(usage([five(62, 40), week(81, 3000)], [five(80, 50), week(90, 3000)]));
  const route = R.route(providers, q, prefs, { kind: "build", now: NOW });
  const claude = H.pickLane(route, "claude");
  assert.ok(claude && claude.lane.provider === "claude");
  assert.notEqual(claude.lane.tier, "ultra", "Fable bills extra credits");
  const codex = H.pickLane(route, "codex");
  assert.equal(codex.lane.provider, "codex");
  assert.equal(H.pickLane(route, "nobody"), null);
  const any = H.pickLane(route, null);
  assert.ok(any, "a tap takes the best lane of any plan");
  // OpenCode Zen bills per token and its Go models report no quota: neither is ever a harvest lane, even when pinned best.
  const zen = R.route(providers, q, { ...prefs, overrides: { build: "opencode/opencode/big-pickle" } }, { kind: "build", now: NOW });
  assert.equal(zen.ranked[0].lane.key, "opencode/opencode/big-pickle");
  assert.equal(H.pickLane(zen, "opencode").lane.model, "opencode-go/deepseek-v4.1-flash", "the per-use lane is passed over for the flat one");
  assert.notEqual(H.pickLane(zen, null).lane.model, "opencode/big-pickle");
  // A fable pin doesn't make it harvestable either.
  const fable = R.route(providers, q, { ...prefs, overrides: { build: "claude/claude-fable-5-2" } }, { kind: "build", now: NOW });
  assert.equal(fable.ranked[0].lane.tier, "ultra");
  assert.notEqual(H.pickLane(fable, "claude").lane.tier, "ultra");
  // No quota left on a plan: nothing to pick there.
  const dry = R.route(providers, R.quotasFromUsage(usage([five(2, 40), week(2, 3000)], [five(80, 50), week(90, 3000)])), prefs, { kind: "build", now: NOW });
  assert.equal(H.pickLane(dry, "claude"), null);
}
{
  // A lane held by a window of its own (a weekly cap on Opus) is skipped when it would fall under the margin.
  const scoped = win("weekly_model-opus", "Opus weekly", 38, 3 * 24 * 60, 7 * 86400);
  const q = R.quotasFromUsage(usage([five(62, 40), week(81, 3000), scoped], [five(80, 50), week(90, 3000)]));
  const route = R.route(providers, q, prefs, { kind: "debug", now: NOW });
  const opus = route.ranked.find((p) => p.lane.model === "claude-opus-5-5");
  assert.equal(opus.quota.window, "Opus weekly");
  const picked = H.pickLane(route, "claude", { window: "5 h", floor: 35, costPct: 10 });
  assert.equal(picked.lane.model, "claude-sonnet-5-5", "Opus would drop to 28 %");
  assert.equal(H.pickLane({ ranked: [opus] }, "claude", { window: "5 h", floor: 35, costPct: 10 }), null);
  assert.ok(H.pickLane({ ranked: [opus] }, "claude"), "no margin asked: no check");
}
console.log("ok: lanes");

// ── Which task ──
{
  const t = (id, addedAt, extra = {}) => ({ id, addedAt, cwd: "/repo", ...extra });
  const list = [t("b", "2026-11-30T10:00:00Z"), t("a", "2026-11-29T10:00:00Z"), t("c", "2026-12-01T09:00:00Z")];
  assert.equal(H.nextTask(list, NOW).id, "a", "the oldest");
  assert.equal(H.nextTask([t("x", "2026-11-29T10:00:00Z", { cwd: "  " }), ...list.slice(0, 1)], NOW).id, "b", "no folder, no run");
  const failed = t("a", "2026-11-29T10:00:00Z", { triedAt: at(-30) });
  assert.equal(H.nextTask([failed, ...list.slice(0, 1)], NOW).id, "b", "tried 30 min ago: waits");
  assert.equal(H.nextTask([t("a", "2026-11-29T10:00:00Z", { triedAt: at(-125) }), ...list.slice(0, 1)], NOW).id, "a", "tried over 2 h ago: again");
  assert.equal(H.nextTask([], NOW), null);
  assert.equal(H.nextTask([failed], NOW), null);
}
{
  assert.equal(H.kindFor("hay un bug en el login"), "debug");
  assert.equal(H.kindFor("write the missing tests for the parser"), "build");
  assert.equal(H.kindFor("investiga por que falla el flaky test"), "debug");
  assert.equal(H.kindFor("explica como funciona el router"), "explore");
  assert.equal(H.kindFor("Diseña la arquitectura de pagos"), "explore", "plan folds into explore");
  assert.equal(H.kindFor("cambia el color del botón primario"), "build", "ui folds into build");
  assert.equal(H.kindFor("renombra la variable foo"), "quick");
  assert.equal(H.readTask({ id: "1", text: "x", cwd: "/r", addedAt: at(0), kind: "bogus" }).kind, "quick", "an unknown kind is guessed again");
  assert.equal(H.readTask({ id: "1", text: "x", cwd: "/r", addedAt: "not a date" }), null);
}
console.log("ok: tasks");

// ── The caps ──
{
  assert.equal(H.capReason("claude", { running: {}, startsToday: 0 }, 6), null);
  assert.match(H.capReason("claude", { running: {}, startsToday: 6 }, 6), /daily cap of 6/);
  assert.equal(H.capReason("claude", { running: {}, startsToday: 5 }, 6), null);
  assert.match(H.capReason("claude", { running: { claude: 1 }, startsToday: 0 }, 6), /already working on this plan/);
  assert.equal(H.capReason("codex", { running: { claude: 1 }, startsToday: 0 }, 6), null, "one per plan, not one in all");
  assert.match(H.capReason("antigravity", { running: { claude: 1, codex: 1 }, startsToday: 0 }, 6), /2 harvest runs/);
  assert.equal(H.startsWithin([at(-10), at(-60 * 23), at(-60 * 25), "nonsense"], NOW), 2, "the last 24 hours");
}
{
  const p = H.harvestPrompt("Tidy the README.", true);
  assert.match(p, /unattended in your own worktree; nobody is watching/);
  assert.match(p, /resets soon and would otherwise go unused/);
  assert.match(p, /\nTidy the README\.\n/);
  assert.match(p, /If there is nothing worth changing, change nothing and say so in one line\./);
  assert.match(p, /run the project check, and commit on this branch with a clear message once it passes\. Never push\./);
  assert.match(H.harvestPrompt("x", false), /started from the Someday list/);
  assert.equal(H.verdictOf({ commits: 0, dirty: 0 }, null), "no change");
  assert.equal(H.verdictOf({ commits: 1, dirty: 0 }, { command: null, ok: false }), "no check");
  assert.equal(H.verdictOf({ commits: 1, dirty: 2 }, { command: "npm test", ok: true }), "check passes");
  assert.equal(H.verdictOf({ commits: 0, dirty: 2 }, { command: "npm test", ok: false }), "check fails");
}
console.log("ok: caps and words");

// ── The list on disk ──
const made = [];
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
try {
  const home = await tmp("faro-someday-");
  const file = join(home, "faro-someday.json");
  const repo = await tmp("faro-someday-repo-");
  const list = new S.Someday();
  await list.enable(file);
  const a = list.add({ text: "  Write the missing tests for the parser.  ", cwd: repo }, NOW - 3000);
  assert.equal(a.text, "Write the missing tests for the parser.");
  assert.equal(a.kind, "build");
  assert.equal(list.add({ text: "Write the missing tests for the parser.", cwd: repo }), a, "the same words in the same folder are one task");
  const b = list.add({ text: "Look at why the flaky test fails. API_KEY=sk-" + "live-abcdefghijklmnop1234", cwd: repo, kind: "debug" }, NOW - 2000);
  assert.ok(!b.text.includes("abcdefghijklmnop"), "secrets are masked before they are stored");
  assert.equal(b.kind, "debug");
  assert.throws(() => list.add({ text: "   ", cwd: repo }), /Say what/);
  assert.deepEqual(list.waiting().map((t) => t.id), [a.id, b.id], "oldest first");
  await list.flush();
  const stored = JSON.parse(await readFile(file, "utf8"));
  assert.equal(stored.v, 1);
  assert.equal(stored.waiting.length, 2);

  // A restart reads it back.
  const again = new S.Someday();
  await again.enable(file);
  assert.deepEqual(again.waiting().map((t) => t.id), [a.id, b.id]);

  // A failed start waits and says why; a tap that failed only says why.
  list.tried(a.id, "No such project.", NOW);
  assert.equal(list.find(a.id).triedAt, new Date(NOW).toISOString());
  assert.equal(H.nextTask(list.waiting(), NOW).id, b.id);
  list.failed(b.id, "No model your plan includes has quota for it now.");
  assert.equal(list.find(b.id).triedAt, undefined);
  assert.equal(H.nextTask(list.waiting(), NOW).id, b.id);

  // A start moves it to done and counts the daily cap; the verdict lands on the run.
  list.started(b.id, { at: at(-1), agentId: "agent-b", lane: "Claude · Sonnet 5.5", auto: true, window: "5 h", plan: "claude" }, NOW);
  assert.deepEqual(list.waiting().map((t) => t.id), [a.id]);
  assert.equal(list.done()[0].id, b.id);
  assert.equal(list.done()[0].error, undefined);
  assert.deepEqual(list.running(NOW), { claude: 1 });
  assert.equal(list.startsToday(NOW), 1);
  assert.equal(list.open().length, 1);
  assert.equal(list.verdict("agent-b", { verdict: "check passes", commits: 1, dirty: 0 }), true);
  assert.equal(list.verdict("nobody", { verdict: "no change" }), false);
  assert.deepEqual(list.running(NOW), {});
  assert.equal(list.done()[0].runs[0].verdict, "check passes");
  // Removing a finished task doesn't give its start back.
  assert.equal(list.remove(b.id), true);
  assert.equal(list.remove(b.id), false);
  assert.equal(list.startsToday(NOW), 1);
  // A run stuck for hours stops holding its plan.
  list.started(a.id, { at: at(-7 * 60), agentId: "agent-a", lane: "Codex", auto: false, window: null, plan: "codex" }, NOW);
  assert.deepEqual(list.running(NOW), {});
  assert.equal(list.startsToday(NOW), 1, "a tap is not a harvest start");
  await list.flush();
  const reread = new S.Someday();
  await reread.enable(file);
  assert.equal(reread.startsToday(NOW), 1);
  assert.equal(reread.done()[0].id, a.id);
  assert.equal(reread.open().length, 1);

  // Caps on the list: 100 waiting, 30 done.
  const crowded = new S.Someday();
  for (let i = 0; i < 100; i++) crowded.add({ text: `task ${i}`, cwd: repo }, NOW + i);
  assert.throws(() => crowded.add({ text: "one more", cwd: repo }), /up to 100/);
  for (let i = 0; i < 35; i++) crowded.started(`${crowded.waiting()[0].id}`, { at: at(-100 + i), agentId: `ag${i}`, lane: "L", auto: false, window: null }, NOW);
  assert.equal(crowded.done().length, 30);
  assert.equal(crowded.done()[0].runs[0].agentId, "ag34", "the newest first");
  assert.equal(crowded.waiting().length, 65);

  // A damaged file starts empty rather than breaking.
  await writeFile(file, "{not json");
  const broken = new S.Someday();
  await broken.enable(file);
  assert.deepEqual(broken.waiting(), []);
  await writeFile(file, JSON.stringify({ waiting: [{ id: "q", text: "Add a test for the parser", cwd: "/r", addedAt: at(0) }, { id: 5 }, null, { id: "z", text: "", cwd: "/r", addedAt: at(0) }], done: "nope" }));
  const partial = new S.Someday();
  await partial.enable(file);
  assert.deepEqual(partial.waiting().map((t) => t.id), ["q"]);
  assert.equal(partial.waiting()[0].kind, "build");
  console.log("ok: store");

  // ── The daemon: a fake Paseo, a real repo ──
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    console.log("harvest: git not installed, daemon checks skipped");
    process.exit(0);
  }
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
  const makeRepo = async (name) => {
    const dir = await tmp(`faro-harvest-${name}-`);
    git(dir, "init", "-q");
    await writeFile(join(dir, "README.md"), "# demo\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "first");
    return dir;
  };
  const project = await makeRepo("project");
  const base = git(project, "rev-parse", "HEAD");

  const calls = { created: [], workspaces: [], archived: [], metadata: [] };
  const fake = (usageRows, { known = true, failCreate = false } = {}) => ({
    providers: { snapshot: async () => ({ entries: snapshot }), listUsage: async () => ({ providers: usageRows }), waitForReady: async () => ({ entries: snapshot }) },
    agents: {
      list: async () => ({ entries: (calls.agents ?? []).map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
      ref: (id) => ({ setMetadata: async (m) => void calls.metadata.push({ id, m }), archive: async () => void calls.archived.push(`agent:${id}`) }),
    },
    workspaces: {
      list: async () => ({ entries: known ? [{ id: "ws-root", projectId: "p1", projectRootPath: project }] : [], pageInfo: { hasMore: false } }),
      create: async (o) => {
        calls.workspaces.push(o);
        const id = `ws-${calls.workspaces.length}`;
        return { id, agents: { create: async (a) => { if (failCreate) throw new Error("daemon busy"); calls.created.push({ ...a, workspaceId: id }); return { id: `agent-${calls.created.length}` }; } } };
      },
      archive: async (id) => void calls.archived.push(id),
    },
  });
  const settings = (over = {}) => ({ ...faroSettings.schema.parse({}), harvest: true, ...over });
  const claudeSoon = usage([five(62, 40), week(81, 3000)], [five(80, 200), week(90, 3000)]);
  const reset = () => {
    calls.created.length = 0;
    calls.workspaces.length = 0;
    calls.archived.length = 0;
    calls.metadata.length = 0;
    calls.agents = [];
  };

  // Off by default: nothing starts, nothing is read.
  {
    reset();
    const h = new S.Harvest();
    h.store.add({ text: "Tidy the README.", cwd: project });
    const paseo = fake(claudeSoon);
    assert.equal(await h.tick(paseo, settings({ harvest: false }), NOW), 0);
    assert.equal(await h.tick(paseo, null, NOW), 0);
    assert.equal(calls.workspaces.length, 0);
    assert.equal(faroSettings.schema.parse({}).harvest, false);
    assert.equal(faroSettings.schema.parse({}).harvestMinLeft, 30);
    assert.equal(faroSettings.schema.parse({}).harvestMinutes, 90);
    assert.equal(faroSettings.schema.parse({}).harvestDaily, 6);
  }

  // On: the oldest task starts on the plan about to reset, in its own worktree, with the brief and the metadata.
  const h = new S.Harvest();
  await h.store.enable(join(home, "faro-harvest-daemon.json"));
  {
    reset();
    h.store.add({ text: "Write the missing tests for the parser.", cwd: project }, NOW - 5000);
    h.store.add({ text: "Tidy the README.", cwd: project }, NOW - 1000);
    await F.readFleet(fake(claudeSoon), true);
    const paseo = fake(claudeSoon);
    assert.equal(await h.tick(paseo, settings(), NOW), 1);
    assert.equal(calls.workspaces.length, 1);
    assert.deepEqual(calls.workspaces[0].source, { kind: "worktree", cwd: project, projectId: "p1", action: "branch-off" });
    assert.match(calls.workspaces[0].title, /^Someday · Write the missing tests/);
    const created = calls.created[0];
    assert.ok(created.config.provider.startsWith("claude/"), created.config.provider);
    assert.ok(!/fable/.test(created.config.provider), "never a model that bills extra credits");
    assert.match(created.prompt, /Write the missing tests for the parser\./);
    assert.match(created.prompt, /Never push\./);
    const meta = created.metadata["faro.harvest"];
    assert.equal(meta.base, base);
    assert.equal(meta.workspaceId, "ws-1");
    assert.equal(meta.window, "5 h");
    assert.ok(meta.taskId);
    assert.equal(created.metadata["faro.route.kind"], "build");
    assert.ok(created.metadata["faro.route.lane"]);
    assert.ok(Object.values(created.metadata).every((v) => v !== undefined), "plain JSON");
    // It is in the done list with its run, and the second task stays.
    assert.equal(h.store.waiting().length, 1);
    assert.equal(h.store.done()[0].runs[0].agentId, "agent-1");
    assert.equal(h.store.done()[0].runs[0].plan, "claude");
    // One run per plan at a time: a minute later nothing more starts, however much is left.
    assert.equal(await h.tick(paseo, settings(), NOW + MIN), 0);
    assert.equal(calls.workspaces.length, 1);

    // Settled with no change: the workspace is archived and the list says so.
    calls.agents = [{ id: "agent-1", status: "running", cwd: project, metadata: created.metadata }];
    await h.settle(paseo, { id: "agent-1", cwd: project, metadata: created.metadata });
    assert.deepEqual(calls.archived, ["ws-1"]);
    assert.equal(calls.metadata.length, 0);
    assert.equal(h.store.done()[0].runs[0].verdict, "no change");
    // A second hook call for the same turn (or a restart) does nothing more.
    await h.settle(paseo, { id: "agent-1", cwd: project, metadata: { ...created.metadata, "faro.harvest.result": { at: "x" } } });
    assert.deepEqual(calls.archived, ["ws-1"]);

    // The plan is free again: the next task starts on the next tick.
    calls.agents = [];
    assert.equal(await h.tick(paseo, settings(), NOW + 2 * MIN), 1);
    assert.equal(h.store.waiting().length, 0);
    assert.match(calls.created[1].prompt, /Tidy the README\./);
    assert.equal(await h.tick(paseo, settings(), NOW + 3 * MIN), 0, "nothing waits");
  }

  // Settled with a change: the check runs, the verdict goes on the agent and the list; nothing is archived.
  {
    reset();
    const worktree = await makeRepo("worktree");
    const start = git(worktree, "rev-parse", "HEAD");
    await writeFile(join(worktree, "NOTES.md"), "notes\n");
    git(worktree, "add", "-A");
    git(worktree, "commit", "-q", "-m", "add notes");
    const t = h.store.add({ text: "Add notes.", cwd: project });
    h.store.started(t.id, { at: new Date(NOW).toISOString(), agentId: "agent-9", lane: "Claude · Sonnet 5.5", auto: true, window: "5 h", plan: "claude" });
    await h.settle(fake(claudeSoon), { id: "agent-9", cwd: worktree, metadata: { "faro.harvest": { taskId: t.id, base: start, workspaceId: "ws-9", window: "5 h" } } });
    assert.deepEqual(calls.archived, []);
    assert.equal(calls.metadata.length, 1);
    const result = calls.metadata[0].m["faro.harvest.result"];
    assert.equal(result.commits, 1);
    assert.equal(result.dirty, 0);
    assert.equal(result.verdict, "no check", "this repo has no check Faro may run");
    assert.ok(!Number.isNaN(Date.parse(result.at)));
    const run = h.store.done().find((x) => x.id === t.id).runs[0];
    assert.equal(run.verdict, "no check");
    assert.equal(run.commits, 1);
  }

  // The digest lists it like a scheduled run, and its finish is quiet.
  {
    const { digestOf } = await load("/server/digest.ts");
    const { quietFinish } = await load("/server/done.ts");
    const agent = { id: "agent-9", title: "Someday · Add notes.", cwd: "/w/project", status: "idle", requiresAttention: true, attentionReason: "finished", attentionTimestamp: new Date(NOW).toISOString(), metadata: { "faro.harvest": { taskId: "t" }, "faro.harvest.result": { commits: 1, dirty: 0, verdict: "check passes" } } };
    const digest = digestOf([agent], NOW);
    assert.match(digest.body, /Someday · Add notes\.[^\n]*1 commit on its branch, check passes/);
    assert.equal(digest.pending, 1);
    assert.equal(quietFinish({ parentAgentId: null, background: false, metadata: { "faro.harvest": { taskId: "t" } } }), true);
  }

  // Caps and failures through the tick.
  {
    reset();
    const caps = new S.Harvest();
    caps.store.add({ text: "First job.", cwd: project }, NOW - 3000);
    caps.store.add({ text: "Second job.", cwd: project }, NOW - 2000);
    caps.store.add({ text: "Third job.", cwd: project }, NOW - 1000);
    const both = usage([five(62, 40), week(81, 3000)], [five(60, 20), week(90, 3000)]);
    await F.readFleet(fake(both), true);
    // Two plans, both worth it: two runs, one on each, at the same tick.
    assert.equal(await caps.tick(fake(both), settings(), NOW), 2);
    const providersUsed = calls.created.map((c) => c.config.provider.split("/")[0]).sort();
    assert.deepEqual(providersUsed, ["claude", "codex"]);
    assert.equal(caps.store.startsToday(NOW), 2);
    // A daily cap of 2 holds the third even once both are settled.
    for (const i of calls.created.keys()) caps.store.verdict(`agent-${i + 1}`, { verdict: "no change" });
    assert.equal(await caps.tick(fake(both), settings({ harvestDaily: 2 }), NOW + 5 * MIN), 0);
    assert.equal(await caps.tick(fake(both), settings({ harvestDaily: 3 }), NOW + 5 * MIN), 1, "one more, then the cap");

    // A plan the week can't spare is left alone.
    reset();
    const tight = new S.Harvest();
    tight.store.add({ text: "Only job.", cwd: project });
    const thin = usage([five(62, 40), week(40, 3000)], [five(80, 200), week(90, 3000)]);
    await F.readFleet(fake(thin), true);
    assert.equal(await tight.tick(fake(thin), settings(), NOW), 0);
    assert.equal(calls.workspaces.length, 0);
    const status = await tight.status(fake(thin), settings(), NOW);
    assert.equal(status.on, true);
    assert.equal(status.waiting, 1);
    assert.equal(status.sources.length, 1);
    assert.equal(status.sources[0].ok, false);
    assert.match(status.sources[0].reason, /the week would drop to 30 %/);

    // A folder that isn't a Paseo project: the task is marked and waits two hours; the tick moves on.
    reset();
    const lost = new S.Harvest();
    const t = lost.store.add({ text: "Lost job.", cwd: project });
    const soon = usage([five(62, 40), week(81, 3000)], [five(80, 200), week(90, 3000)]);
    await F.readFleet(fake(soon), true);
    assert.equal(await lost.tick(fake(soon, { known: false }), settings(), NOW), 0);
    assert.match(lost.store.find(t.id).error, /isn't a Paseo project yet/);
    assert.ok(lost.store.find(t.id).triedAt);
    assert.equal(calls.workspaces.length, 0);
    assert.equal(await lost.tick(fake(soon), settings(), NOW + 30 * MIN), 0, "30 min later it still waits");
    const later = usage([five(62, 125 + 40), week(81, 3000)], [five(80, 400), week(90, 3000)]);
    await F.readFleet(fake(later), true);
    assert.equal(await lost.tick(fake(later), settings(), NOW + 125 * MIN), 1, "after two hours it is tried again");

    // The agent can't start: the worktree made for it is archived, and the task waits.
    reset();
    const busy = new S.Harvest();
    const t2 = busy.store.add({ text: "Busy job.", cwd: project });
    await F.readFleet(fake(soon), true);
    assert.equal(await busy.tick(fake(soon, { failCreate: true }), settings(), NOW), 0);
    assert.deepEqual(calls.archived, ["ws-1"]);
    assert.match(busy.store.find(t2.id).error, /daemon busy/);
    assert.equal(busy.store.waiting().length, 1);
  }

  // Run now: from a tap, whatever the quota says, on a model the plan includes.
  {
    reset();
    const tap = new S.Harvest();
    const t = tap.store.add({ text: "Quick tidy.", cwd: project });
    const flat = usage([five(10, 200), week(50, 3000)], [five(10, 200), week(50, 3000)]);
    await F.readFleet(fake(flat), true);
    const run = await tap.run(fake(flat), settings({ harvest: false }), t.id);
    assert.equal(run.agentId, "agent-1");
    assert.ok(!/fable|opencode\/opencode\//.test(calls.created[0].config.provider), calls.created[0].config.provider);
    assert.match(calls.created[0].prompt, /started from the Someday list/);
    assert.equal(tap.store.done()[0].runs[0].auto, false);
    assert.equal(tap.store.startsToday(NOW), 0);
    await assert.rejects(() => tap.run(fake(flat), settings(), t.id), /isn't waiting any more/);
    // A start that fails says why on the task and tells the tap; the next automatic try isn't delayed by it.
    reset();
    const t3 = tap.store.add({ text: "Another tidy.", cwd: project });
    await assert.rejects(() => tap.run(fake(flat, { known: false }), settings(), t3.id), /isn't a Paseo project yet/);
    assert.match(tap.store.find(t3.id).error, /isn't a Paseo project yet/);
    assert.equal(tap.store.find(t3.id).triedAt, undefined);
    assert.equal(calls.workspaces.length, 0);
  }

  // A run that can't settle by itself is closed: a failed agent, a vanished one.
  {
    reset();
    const rec = new S.Harvest();
    const a1 = rec.store.add({ text: "Errors.", cwd: project });
    const a2 = rec.store.add({ text: "Vanishes.", cwd: project });
    const a3 = rec.store.add({ text: "Working.", cwd: project });
    const a4 = rec.store.add({ text: "Idle and unsettled.", cwd: project });
    rec.store.started(a1.id, { at: at(-30), agentId: "err", lane: "L", auto: true, window: "5 h", plan: "claude" });
    rec.store.started(a2.id, { at: at(-30), agentId: "gone", lane: "L", auto: true, window: "5 h", plan: "codex" });
    rec.store.started(a3.id, { at: at(-30), agentId: "busy", lane: "L", auto: true, window: "5 h", plan: "claude" });
    rec.store.started(a4.id, { at: at(-30), agentId: "idle", lane: "L", auto: true, window: "5 h", plan: "codex" });
    calls.agents = [
      { id: "err", status: "error", metadata: {} },
      { id: "busy", status: "running", metadata: {} },
      { id: "idle", status: "idle", cwd: project, metadata: { "faro.harvest": { taskId: a4.id, base, workspaceId: "ws-idle" } } },
    ];
    const flat = usage([five(10, 200), week(50, 3000)], [five(10, 200), week(50, 3000)]);
    await rec.tick(fake(flat), settings(), NOW);
    // The idle one is settled in the background (the turn hook never reached it): nothing changed, so it is archived.
    const idle = () => rec.store.done().find((x) => x.runs[0].agentId === "idle").runs[0];
    for (let i = 0; i < 60 && !idle().verdict; i++) await new Promise((r) => setTimeout(r, 50));
    const verdicts = Object.fromEntries(rec.store.done().map((x) => [x.runs[0].agentId, x.runs[0].verdict ?? null]));
    assert.deepEqual(verdicts, { err: "failed", gone: "stopped", busy: null, idle: "no change" });
    assert.deepEqual(calls.archived, ["ws-idle"]);
  }
  console.log("ok: daemon");
} finally {
  for (const dir of made) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}
console.log("harvest: all passed");
