/**
 * Property tests for the fixed/bug items in CHANGELOG 1.0.0–1.11.3.
 *
 * Each property states the general law behind one changelog fix (for every bold option…, for any
 * multi-line command…, parse(print(x)) == x) instead of pinning the single example the old
 * regression test used. Inputs come from tests/_prop.mjs with a fixed seed per property.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { forAll, exhaustive, product, g } from "./_prop.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const I = await load("/shared/interrupt.ts");
const Recap = await load("/shared/recap.ts");
const Done = await load("/server/done.ts");
const NextWait = await load("/shared/nextwait.ts");
const Waiting = await load("/shared/waiting.ts");
const Digest = await load("/server/digest.ts");
const Router = await load("/shared/router.ts");
const Contracts = await load("/shared/contracts.ts");
const Arena = await load("/server/arena.ts");
const Limits = await load("/server/limits.ts");
const Git = await load("/server/git.ts");
const LastTurn = await load("/server/lastturn.ts");
const Worker = await load("/shared/worker.ts");
const Clean = await load("/shared/clean.ts");
const Actions = await load("/server/actions.ts");
const Slug = await load("/shared/slug.ts");
const Council = await load("/shared/council.ts");
const Logic = await load("/client/logic.ts");
const Check = await load("/server/check.ts");
const Plan = await load("/shared/plan.ts");
const RepoFiles = await load("/server/repofiles.ts");
const Queue = await load("/shared/queue.ts");
const AutoRun = await load("/server/autorun.ts");
const Bridge = await load("/client/bridge.ts");
const Trust = await load("/server/trust.ts");
const Pr = await load("/server/pr.ts");
const Handback = await load("/server/handback.ts");
const Bootstrap = await load("/server/bootstrap.ts");
const Push = await load("/shared/push-i18n.ts");
const Tokens = await load("/client/tokens.ts");
const Schedules = await load("/server/schedules.ts");
const Events = await load("/server/events.ts");
const Project = await load("/server/project.ts");
const Restart = await load("/server/restart.ts");
const Redact = await load("/shared/redact.ts");

/** A stable, distinct seed per property: the same run everywhere, no Date.now(). */
const seedOf = (name) => {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
};
const run = (name, generator, prop, runs = 80) => forAll(name, generator, prop, { runs, seed: seedOf(name) });

/** A generator's value, or null. */
const maybe = (gen, empty = null) => g.map(g.tuple(g.bool(), gen), ([skip, v]) => (skip ? empty : v));

// ── 1.0.0 ─────────────────────────────────────────────────────────────────────────────────────

// 1.0.0 "The finish push keeps the whole Next: line and shortens the summary."
test("P01 doneNote: Next keeps its room, the gist is what gets shortened", () => {
  const recap = g.record({
    gist: maybe(g.string("abc XYZ 019.,", 80)),
    next: maybe(g.string("abc XYZ 019.,", 90)),
    unverified: g.bool(),
    question: maybe(g.string("abc XYZ?", 40)),
    choices: maybe(g.array(g.record({ letter: g.oneOf("A", "B", "C"), text: g.string("abc XYZ", 18), recommended: g.bool() }), 3)),
  });
  run("doneNote", recap, (r) => {
    const note = Done.doneNote("Fix login", "/work/repo", { ...r, at: "2026-12-01T00:00:00.000Z", agentId: "a1", context: null });
    assert.ok(note.title.length > 0);
    assert.ok(note.body.length <= 220, note.body);
    if (!r.question && r.next && r.next.length <= 100) assert.ok(note.body.includes(`Next: ${r.next}`), note.body);
    if (!r.question && r.unverified) assert.ok(note.body.endsWith("\nNot verified."), note.body);
    if (r.question && r.question.length <= 60) assert.ok(note.body.includes(r.question), note.body);
  });
});

// 1.0.0 "Bold option text (`A) **Name**`) no longer leaves stray `**` on the buttons."
test("P02 plain and parseChoices: bold option labels come out as text", () => {
  const plainText = g.array(g.record({ w: g.oneOf("Fix", "Ship", "parser", "login"), kind: g.int(0, 3) }), 6);
  run("plain", plainText, (parts) => {
    const text = parts.map(({ w, kind }) => ["**" + w + "**", "__" + w + "__", "`" + w + "`", "[" + w + "](https://example.test)"][kind]).join(" ");
    const out = Recap.plain(text);
    assert.ok(!out.includes("**") && !out.includes("__") && !out.includes("`") && !out.includes("]("), out);
    for (const p of parts) assert.ok(out.includes(p.w), out);
  });

  const choices = g.record({
    count: g.int(2, 4),
    texts: g.array(g.map(g.string("abc XYZ019.,", 24), (s) => s.trim() || "choice"), 4),
  });
  run("parseChoices bold", choices, ({ count, texts }) => {
    const picked = Array.from({ length: count }, (_, i) => texts[i] || `choice ${i}`);
    const lines = picked.map((t, i) => `${String.fromCharCode(65 + i)}) **${t}**`);
    const parsed = Recap.parseChoices(`${lines.join("\n")}\nWhich one?`);
    assert.ok(parsed, lines.join("\n"));
    assert.equal(parsed.choices.length, lines.length);
    assert.deepEqual(parsed.choices.map((c) => c.letter), lines.map((_, i) => String.fromCharCode(65 + i)));
    for (const c of parsed.choices) assert.ok(!c.text.includes("**") && !c.text.includes("__"), c.text);
  });
});

// 1.0.0 "One push when a group of threads or an arena ends; threads, council seats and restarts stay quiet."
test("P03 quietFinish: every grouped or helper finish stays quiet", () => {
  const marker = g.oneOf(
    "none",
    "background",
    "parent",
    "delegated",
    "council",
    "swarm",
    "restart",
    "autorun",
    "schedule",
    "harvest",
    "hive",
    "role-council",
    "role-chair",
    "role-swarm",
  );
  run("quietFinish", marker, (m) => {
    const metadata = {};
    if (m === "delegated") metadata[Contracts.DELEGATED_BY] = "parent";
    if (m === "council") metadata[Contracts.COUNCIL_META.id] = "c1";
    if (m === "swarm") metadata[Contracts.SWARM_META.id] = "s1";
    if (m === "restart") metadata[Contracts.RESTART_META] = { from: "a" };
    if (m === "autorun") metadata["faro.autorun"] = "/repo";
    if (m === "schedule") metadata["faro.schedule"] = "s1";
    if (m === "harvest") metadata["faro.harvest"] = "h1";
    if (m === "hive") metadata["faro.hive"] = "h1";
    if (m === "role-council") metadata["faro.role"] = Contracts.ROLE_COUNCIL;
    if (m === "role-chair") metadata["faro.role"] = Contracts.ROLE_COUNCIL_CHAIR;
    if (m === "role-swarm") metadata["faro.role"] = Contracts.ROLE_SWARM;
    const agent = { background: m === "background", parentAgentId: m === "parent" ? "p" : null, metadata };
    assert.equal(Done.quietFinish(agent), m !== "none", m);
  });
});

// 1.0.0 "Next agent waiting: Ctrl+Shift+. or /next."
test("P04 nextAfter: the next waiting agent skips answered and hidden ones", () => {
  const state = g.record({
    n: g.int(0, 6),
    answeredAt: g.int(-1, 5),
    hiddenMask: g.int(0, 63),
  });
  run("nextAfter", state, ({ n, answeredAt, hiddenMask }) => {
    const queue = Array.from({ length: n }, (_, i) => ({ id: `a${i}` }));
    const answered = answeredAt >= 0 && answeredAt < n ? `a${answeredAt}` : "";
    const hidden = new Set(queue.filter((_, i) => i < 6 && (hiddenMask & (1 << i)) !== 0).map((a) => a.id));
    const expected = queue.find((a) => a.id !== answered && !hidden.has(a.id)) ?? null;
    assert.deepEqual(NextWait.nextAfter(queue, answered, hidden), expected);
  });
});

// ── 1.0.2 ─────────────────────────────────────────────────────────────────────────────────────

// 1.0.2 "Needs you cards say what the agent waits on (Plan approval, Question, Permission)."
test("P05 pickWaiting: a plan beats a question beats a tool, and titles stay short", () => {
  const request = g.record({ kind: g.oneOf("plan", "question", "permission", "tool", undefined), title: maybe(g.string("abc XYZ  \t", 40)) });
  run("pickWaiting", g.array(request, 8), (requests) => {
    const rank = { plan: 0, question: 1, permission: 2 };
    const rankOf = (k) => (k === "plan" ? 0 : k === "question" ? 1 : 2);
    const best = [...requests].sort((a, b) => rankOf(a.kind) - rankOf(b.kind))[0] ?? null;
    const got = Waiting.pickWaiting(requests);
    if (!best) return assert.equal(got, null);
    assert.ok(got);
    assert.equal(got.kind, rank[best.kind] !== undefined ? best.kind : "permission");
    const title = best.title?.trim().replace(/\s+/g, " ") ?? "";
    if (!title) assert.equal(got.title, undefined);
    else assert.equal(got.title, title.length > 120 ? `${title.slice(0, 119)}…` : title);  });
});

// 1.0.2 "Faro mirrors waits into faro.waiting and clears it when answered."
test("P06 readWaiting: valid marks read back, oversized details are cut, junk is dropped", () => {
  const mark = g.record({
    kind: g.oneOf("plan", "question", "permission"),
    title: maybe(g.string("abc XYZ", 30), undefined),
    at: g.oneOf(undefined, "2026-12-01T00:00:00.000Z"),
    command: maybe(g.string("abc xyz", 900), undefined),
    file: maybe(g.string("abc/xyz.ts", 500), undefined),
    tool: maybe(g.string("Bash", 100), undefined),
  });
  run("readWaiting", mark, (m) => {
    const got = Waiting.readWaiting({ [Waiting.WAITING_META]: m });
    assert.ok(got);
    assert.equal(got.kind, m.kind);
    if (m.title) assert.equal(got.title, m.title);
    else assert.equal(got.title, undefined);
    if (m.command) assert.equal(got.command, m.command.slice(0, 600));
    else assert.equal(got.command, undefined);
    if (m.file) assert.equal(got.file, m.file.slice(0, 400));
    else assert.equal(got.file, undefined);
    if (m.tool) assert.equal(got.tool, m.tool.slice(0, 80));
    else assert.equal(got.tool, undefined);
    assert.equal(Waiting.readWaiting({ [Waiting.WAITING_META]: { kind: "tool" } }), null);
    assert.equal(Waiting.readWaiting(null), null);
  });
});

// ── 1.1.0 ─────────────────────────────────────────────────────────────────────────────────────

// 1.1.0 "Quiet at night now holds finishes… from 22:00 to 08:00. Questions, permissions and failures still push."
test("P07 isNight: exactly 22:00 to 08:00, in the zone it is asked for", () => {
  exhaustive("isNight local", Array.from({ length: 24 }, (_, h) => h), (h) => {
    const at = new Date(2026, 11, 4, h, 30, 0, 0).getTime();
    assert.equal(Digest.isNight(at, ""), h >= 22 || h < 8, `local ${h}:30`);
    const utc = Date.parse(`2026-12-04T${String(h).padStart(2, "0")}:30:00Z`);
    assert.equal(Digest.isNight(utc, "UTC"), h >= 22 || h < 8, `UTC ${h}:30`);
  });
});

// 1.1.0 "A top-level turn that fails pushes X failed with the error's first line."
test("P08 failNote: the push carries the error's first non-empty line, never more", () => {
  const message = g.array(g.string("abc XYZ019 \t", 30), 6);
  run("failNote", message, (lines) => {
    const note = Done.failNote("Fix login", "/work/repo", lines.join("\n"));
    assert.ok(note.body.length <= 220);
    assert.ok(note.title.endsWith(" failed"), note.title);
    const first = lines.map((l) => l.trim()).find(Boolean) ?? "";
    if (!first) assert.equal(note.body, "The turn ended with an error.");
    else assert.equal(note.body, first.length > 220 ? `${first.slice(0, 219).trimEnd()}…` : first);
  });
});

// 1.1.0 "Models that bill extra credits are never picked on their own… Pin the exact lane in settings."
test("P09 route: an ultra lane is never chosen without an exact pin", () => {
  const state = g.record({ kind: g.oneOf(...Router.TASK_KINDS), strategy: g.oneOf("balanced", "quality", "saver"), flip: g.bool() });
  run("route ultra", state, ({ kind, strategy, flip }) => {
    const models = [
      { id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["high"], defaultThinking: "high" },
      { id: "claude-fable-5-2", label: "Fable 5.2", thinking: ["high"], defaultThinking: "high" },
    ];
    if (flip) models.reverse();
    const provider = { provider: "claude", label: "Claude", status: "ready", enabled: true, models };
    const prefs = { strategy, reservePct: 10, overrides: {} };
    const auto = Router.route([provider], [], prefs, { kind });
    assert.equal(auto.picks[0].lane.tier, "max", `${kind}/${strategy}`);
    const pinned = Router.route([provider], [], { ...prefs, overrides: { [kind]: "claude/claude-fable-5-2" } }, { kind });
    assert.equal(pinned.picks[0].lane.key, "claude/claude-fable-5-2", "a pin is the only way to reach it");
  });
});

// 1.1.0 "Plans, council seats, the chair and the Captain run at high instead of xhigh."
test("P10 route: plans ask for high effort when the model offers it", () => {
  const state = g.record({ strategy: g.oneOf("balanced", "quality", "saver"), escalate: g.bool(), order: g.bool() });
  run("route plan effort", state, ({ strategy, escalate, order }) => {
    const options = order ? ["low", "medium", "high", "xhigh", "max"] : ["max", "xhigh", "high", "medium", "low"];
    const provider = { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: options, defaultThinking: "max" }] };
    const result = Router.route([provider], [], { strategy, reservePct: 10, overrides: {} }, { kind: "plan", escalate });
    assert.equal(result.picks[0].thinking, "high", `${strategy}/${escalate}`);
  });
});

// 1.1.0 "New defaults: the decision model is off, Codex joins the workhorses… Saved settings keep their values."
test("P11 faroSettings: safe defaults are off, and every saved value is kept", () => {
  const flags = g.record({ bypassByDefault: g.bool(), autoArchive: g.bool(), autoResume: g.bool() });
  run("faroSettings saved", flags, (f) => {
    const parsed = Contracts.faroSettings.schema.parse({ ...f, routeDecider: "gemini", notifyDone: false });
    assert.equal(parsed.bypassByDefault, f.bypassByDefault);
    assert.equal(parsed.autoArchive, f.autoArchive);
    assert.equal(parsed.autoResume, f.autoResume);
    assert.equal(parsed.routeDecider, "gemini");
    assert.equal(parsed.notifyDone, false);
  });
  const defaults = Contracts.faroSettings.schema.parse({});
  assert.equal(defaults.bypassByDefault, false);
  assert.equal(defaults.autoArchive, false);
  assert.equal(defaults.autoResume, false);
  assert.equal(defaults.autoHandoff, "off");
  assert.equal(defaults.routeDecider, "off");
  assert.equal(defaults.notifyDone, true);
  assert.equal(defaults.notifyNeedsYou, true);
  assert.equal(defaults.digestQuiet, true);
  assert.ok(defaults.routeWorkhorses.some((w) => /deepseek-.*flash@max$/.test(w)), defaults.routeWorkhorses.join());
  assert.ok(!defaults.routeWorkhorses.some((w) => /codex/i.test(w)), "Codex is not a default workhorse");
});

// 1.1.1 "A workhorse can keep a fixed effort: deepseek-*-flash@max runs DeepSeek Flash at max for every job it takes."
test("P12 splitHorse and horseEffort: a fixed effort is parsed and applied only where offered", () => {
  const entry = g.record({
    glob: g.oneOf("claude/claude-sonnet-*", "opencode/opencode-go/deepseek-*-flash", "p/model-a", "a"),
    effort: g.oneOf("max", "high", "low", "medium"),
    offered: g.array(g.oneOf("low", "medium", "high", "max"), 5),
  });
  run("horseEffort", entry, ({ glob, effort, offered }) => {
    const parsed = Router.splitHorse(`${glob}@${effort}`);
    assert.equal(parsed.glob, glob);
    assert.equal(parsed.effort, effort);
    const lane = { key: glob.replace("*", "model"), provider: "p", providerLabel: "P", vendor: "p", model: "model", modelLabel: "Model", tier: "std", thinkingOptions: [...new Set(offered)], defaultThinking: null, isDefault: false };
    const got = Router.horseEffort(lane, [`${glob}@${effort}`]);
    assert.equal(got, lane.thinkingOptions.includes(effort) ? effort : null);
    assert.deepEqual(Router.splitHorse(glob), { glob, effort: null });
  });
});

// ── 1.2.0 / 1.4.0 ─────────────────────────────────────────────────────────────────────────────

// 1.2.0 "Auto arenas stored their size as 0, so the judge could start once two of three models had finished."
// 1.4.0 "The judge only starts with two finished candidates."
test("P13 Arenas.finish: a judge starts only when the arena's own size has finished", () => {
  const size = g.oneOf(...Array.from({ length: 26 }, (_, i) => i - 5), "not a number", undefined);
  run("arena size", size, (raw) => {
    const arenas = new Arena.Arenas();
    const expected = typeof Number(raw) === "number" && Number.isFinite(Number(raw)) ? Math.min(16, Math.max(2, Math.floor(Number(raw)))) : 2;
    let fired = false;
    for (let k = 1; k <= 6; k++) {
      const agent = {
        id: `c${k}`,
        workspaceId: "w",
        cwd: "/repo",
        provider: "p",
        metadata: { [Contracts.SWARM_META.id]: "s1", [Contracts.SWARM_META.root]: "/repo", [Contracts.SWARM_META.size]: raw },
      };
      const arena = arenas.finish(agent, false);
      if (k === expected) {
        assert.ok(arena, `size ${String(raw)} should settle at ${expected}, not ${k}`);
        assert.equal(arena.candidates.size, expected);
        fired = true;
      } else {
        assert.equal(arena, null, `size ${String(raw)} fired at ${k}`);
      }
    }
    assert.ok(fired || expected > 6);
  });
});

// 1.4.0 "An ordinary 429, a QuotaExceededError or a stack trace no longer passes for a usage limit."
test("P14 isLimitError: strong phrases alone, weak ones only in pairs, project errors never", () => {
  const parts = g.record({ strong: g.bool(), weak429: g.bool(), weakQuota: g.bool(), project: g.bool() });
  run("isLimitError", parts, ({ strong, weak429, weakQuota, project }) => {
    const message = [
      strong ? "usage limit reached" : "",
      weak429 ? "429" : "",
      weakQuota ? "quota" : "",
      project ? "QuotaExceededError: at src/app.ts:3:1" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const weak = Number(weak429) + Number(weakQuota);
    assert.equal(Limits.isLimitError(message), !project && (strong || weak >= 2), message);
  });
  for (const text of ["Error: 429", "AssertionError: expected 1", "DOMException: quota", "my quota is 3 at src/x.ts:1:2"]) {
    assert.equal(Limits.isLimitError(text), false, text);
  }
});

// 1.4.0 "Git: file names with spaces, accents or renames are read correctly."
test("P15 parseNameStatus: NUL-separated paths, renames and accents survive", () => {
  const path = g.map(g.string("abc XYZ019éñ/.-_\t", 18), (s) => s || "file.ts");
  const entry = g.record({ status: g.oneOf("M", "A", "D", "R", "C"), path, old: path });
  run("parseNameStatus", g.array(entry, 8), (entries) => {
    const fields = [];
    const expected = [];
    for (const e of entries) {
      if (e.status === "R" || e.status === "C") {
        fields.push(`${e.status}087`, e.old, e.path);
        expected.push({ status: e.status, path: e.path });
      } else {
        fields.push(e.status, e.path);
        expected.push({ status: e.status, path: e.path });
      }
    }
    assert.deepEqual(LastTurn.parseNameStatus(fields.join("\0") + "\0"), expected);
    assert.deepEqual(LastTurn.parseNameStatus(""), []);
  });
});

// 1.4.0 "Git: file names with spaces, accents or renames are read correctly" (status).
test("P16 parseStatus: every porcelain path and rename comes back byte for byte", () => {
  const path = g.map(g.string("abc XYZ019éñ/.-_\n", 16), (s) => s || "file.ts");
  const entry = g.record({ code: g.oneOf(" M", "M ", "MM", "R ", "C ", "A ", "D ", "??"), path, old: path });
  run("parseStatus", g.array(entry, 7), (entries) => {
    const fields = ["## main...origin/main [ahead 3, behind 2]"];
    const expected = [];
    for (const e of entries) {
      fields.push(`${e.code} ${e.path}`);
      expected.push({ path: e.path, code: e.code.trim() || "M" });
      if (e.code[0] === "R" || e.code[0] === "C") fields.push(e.old);
    }
    const got = Git.parseStatus(fields.join("\0") + "\0");
    assert.deepEqual(got.head, { branch: "main", upstream: "origin/main", ahead: 3, behind: 2 });
    assert.deepEqual(got.entries, expected);
  });
});

// 1.4.0 "Git: file names with spaces, accents or renames are read correctly" (numstat).
test("P17 parseNumstat: counts key the new path, tabs inside a path included", () => {
  const path = g.map(g.string("abc XYZ019éñ/.-_\t", 16), (s) => s || "file.ts");
  const entry = g.record({ add: g.oneOf("-", "0", "3", "42"), del: g.oneOf("-", "1", "9"), path, old: path, rename: g.bool() });
  run("parseNumstat", g.array(entry, 7), (entries) => {
    const fields = [];
    const expected = new Map();
    entries.forEach((e, i) => {
      const add = Number(e.add) || 0;
      const del = Number(e.del) || 0;
      if (e.rename) {
        const fresh = `${e.path}#${i}`;
        fields.push(`${e.add}\t${e.del}\t`, e.old, fresh);
        expected.set(fresh, { additions: add, deletions: del });
      } else {
        fields.push(`${e.add}\t${e.del}\t${e.path}`);
        expected.set(e.path, { additions: add, deletions: del });
      }
    });
    const got = Git.parseNumstat(fields.join("\0") + "\0");
    assert.deepEqual([...got], [...expected]);
  });
});

// 1.4.0 "A subagent that lists its files is judged on those, not on what a sibling changed in the same folder."
test("P18 verifyClaim: only the listed files decide DONE; a sibling's change is just a note", () => {
  const state = g.record({ n: g.int(1, 4), mask: g.int(0, 15), sibling: g.bool(), check: g.oneOf("none", "pass", "fail") });
  run("verifyClaim files", state, ({ n, mask, sibling, check }) => {
    const files = Array.from({ length: n }, (_, i) => `src/f${i}.ts`);
    const changed = files.filter((_, i) => (mask & (1 << i)) !== 0);
    if (sibling) changed.push("src/sibling.ts");
    const claim = { status: "DONE", files, check: "npm test", checkPassed: true, blockers: [] };
    const outcome = { ok: check !== "fail", excerpt: check === "fail" ? "1 failing" : "" };
    const got = Worker.verifyClaim(claim, "build", changed, check === "none" ? null : outcome);
    const own = files.some((f) => changed.includes(f));
    const expected = !own ? "UNVERIFIED" : check === "fail" ? "DONE_WITH_CONCERNS" : "DONE";
    assert.equal(got.status, expected, JSON.stringify({ files, changed, check }));
    if (sibling && own) assert.ok(got.notes.some((n) => /Also changed/.test(n)), got.notes.join(" | "));
    assert.equal(Worker.verifyClaim(null, "build", changed, null).status, "UNVERIFIED");
  });
});

// ── 1.5.0 ─────────────────────────────────────────────────────────────────────────────────────

// 1.5.0 "faro_result and check output drop ANSI codes, progress bars, repeated lines and long runs of passing tests."
test("P19 cleanOutput: ANSI, repeats and passing runs are folded once", () => {
  const word = g.oneOf("alpha", "beta", "gamma");
  run("cleanOutput repeats", word, (w) => {
    assert.equal(Clean.cleanOutput(`${w}\n${w}\n${w}`), `${w}  (×3)`);
    const noisy = `\u001b[31m${w}\u001b[0m\n${w}\n${w}`;
    const clean = Clean.cleanOutput(noisy);
    assert.equal(Clean.stripAnsi(clean), clean);
    assert.equal(Clean.cleanOutput(clean), clean);
  });
  run("cleanOutput passing", g.int(0, 8), (n) => {
    const text = Array.from({ length: n }, (_, i) => `✓ test ${i}`).join("\n");
    const out = Clean.cleanOutput(text);
    if (n > 2) assert.equal(out, `(${n} passing lines)`);
    else assert.equal(out, text);
  });
});

// 1.5.0 "A failure goes to the agent as the command and the lines that matter."
test("P20 failureExcerpt and failurePrompt: bounded, clean, and led by the command", () => {
  const state = g.record({ max: g.int(50, 3000), error: g.map(g.string("abc XYZ019", 40), (s) => s.trim() || "boom"), lines: g.int(0, 200) });
  run("failureExcerpt", state, ({ max, error, lines }) => {
    const output = `error: ${error}\n${"ok\n".repeat(lines)}`;
    const excerpt = Clean.failureExcerpt(output, max);
    assert.ok(excerpt.length <= max, `${excerpt.length} > ${max}`);
    assert.equal(Clean.stripAnsi(excerpt), excerpt);
    if (excerpt.length < max) assert.equal(excerpt, Clean.cleanOutput(output));
    assert.ok(excerpt.includes(error), excerpt.slice(0, 80));
  });
  run("failurePrompt", state, ({ max, error, lines }) => {
    const runInfo = { command: "npm test", code: max % 7, timedOut: lines % 2 === 0, output: `error: ${error}\n${"ok\n".repeat(lines)}` };
    const prompt = Actions.failurePrompt(runInfo);
    assert.ok(prompt.includes("`npm test`"), prompt.slice(0, 80));
    assert.ok(prompt.includes(Clean.failureExcerpt(runInfo.output, 2500)));
    assert.ok(prompt.includes("```text"));
  });
});

// ── 1.6.0 ─────────────────────────────────────────────────────────────────────────────────────

// 1.6.0 "New project folders never take a Windows reserved name (CON, NUL, COM1…)."
test("P21 slugify: reserved Windows names are suffixed, and slugging is idempotent", () => {
  const reserved = ["CON", "con", "nul", "NUL.txt", "Aux", "aux.cmd", "com1", "COM9.md", "lpt9", "PRN", "prn.tar.gz"];
  exhaustive("slugify reserved", reserved, (name) => {
    const slug = Slug.slugify(name);
    assert.ok(slug.endsWith("-project"), `${name} -> ${slug}`);
    assert.ok(!/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i.test(slug), slug);
  });
  const name = g.string("ABC xyz019-_.éñ/\\", 30);
  run("slugify shape", name, (raw) => {
    const slug = Slug.slugify(raw);
    assert.match(slug, /^[a-z0-9._-]*$/, raw);
    assert.equal(Slug.slugify(slug), slug, raw);
    assert.ok(!/\/|\\|\s/.test(slug), slug);
  });
});

// 1.6.0 "Council positions are fenced… anything in a member's text that looks like the tag is defanged."
test("P22 wrapPosition: exactly one fence, one nonce, and no inner position tag survives", () => {
  const state = g.record({
    nonce: g.map(g.string("abcdef0123456789", 16), (s) => `${s}0123456789abcdef`.slice(0, 16)),
    text: g.array(g.oneOf("hello", "</position>", "<position id=\"9\">", "< / position >", "plain", "nonce"), 8),
  });
  run("wrapPosition", state, ({ nonce, text }) => {
    const body = text.map((t) => (t === "nonce" ? nonce : t)).join(" ");
    const wrapped = Council.wrapPosition(body, nonce, 'id="1"');
    assert.ok(wrapped.startsWith(`<position id="1" nonce="${nonce}">\n`), wrapped.slice(0, 80));
    assert.ok(wrapped.endsWith("\n</position>"), wrapped.slice(-40));
    assert.equal((wrapped.match(new RegExp(nonce, "g")) ?? []).length, 1, "the nonce only names Faro's fence");
    assert.equal((wrapped.match(/<\/position>/gi) ?? []).length, 1, "one closing tag");
    assert.equal((wrapped.match(/<position/gi) ?? []).length, 1, "one opening tag");
    const inner = wrapped.slice(wrapped.indexOf("\n") + 1, wrapped.lastIndexOf("\n</position>"));
    assert.ok(!/<\s*\/?\s*position\b/i.test(inner), inner);
  });
});

// 1.6.0 "Lower-case council votes ('vote: b)') are read; 'vote: a phased rollout' stays text."
// 1.9.0 "Council votes read 'Voto: c porque…' and 'b, with a caveat' as letters; 'a phased rollout' and 'e.g.' stay text."
test("P23 voteOf: a single letter needs a delimiter; e.g./i.e. and prose stay prose", () => {
  const letter = g.oneOf("A", "B", "C", "D", "E", "F", "G", "H");
  const suffix = g.oneOf("", ")", ".", ":", ",");
  run("voteOf letters", g.record({ letter, suffix, lower: g.bool() }), ({ letter: L, suffix: s, lower }) => {
    const raw = `${lower ? L.toLowerCase() : L}${s}`;
    // "a," is prose: lower-case A is never a letter without "option" naming it.
    const expected = lower && L === "A" && s === "," ? raw : L;
    assert.equal(Council.voteOf(`Vote: ${raw}`), expected, raw);
  });
  for (const text of ["Vote: a phased rollout", "Voto: a phased rollout", "Vote: e.g. keep it", "Voto: i.e. no cambiar", "Vote: a", "Vote:"]) {
    const got = Council.voteOf(text);
    assert.ok(got === null || got.length > 1 || /^[A-H]$/.test(got), `${text} -> ${got}`);
    if (text === "Vote: a phased rollout" || text === "Voto: a phased rollout") assert.equal(got, text.slice(6).trim());
    if (text.includes("e.g.") || text.includes("i.e.")) assert.ok(got && got.length > 1, `${text} -> ${got}`);
    if (text === "Vote:") assert.equal(got, null);
  }
  const free = g.string("abc XYZ019.,", 80);
  run("voteOf bound", free, (t) => {
    const got = Council.voteOf(`Vote: ${t}`);
    if (got !== null && got.length > 1) assert.ok(got.length <= 60, got);
  });
});

// 1.6.0 "'I recommend a phased rollout' no longer marks option A."
test("P24 recommendedLetter: a bare lower-case letter is never a pick", () => {
  const letter = g.oneOf("A", "B", "C", "D");
  const word = g.oneOf("phased rollout", "fresh migration", "clean rewrite", "small change");
  run("recommendedLetter", g.record({ letter, word, named: g.bool(), upper: g.bool() }), ({ letter: L, word: w, named, upper }) => {
    const raw = upper ? L : L.toLowerCase();
    if (named) {
      const text = `I recommend option ${raw} because it is simpler`;
      assert.equal(Recap.recommendedLetter(text), L, text);
    } else if (upper) {
      assert.equal(Recap.recommendedLetter(`I recommend ${raw}`), L);
      assert.equal(Recap.recommendedLetter(`I recommend ${raw} ${w}`), null, "a bare letter must stand alone");
    } else {
      assert.equal(Recap.recommendedLetter(`I recommend ${raw} ${w}`), null, "lower case is prose");
    }
  });
  assert.equal(Recap.recommendedLetter("I recommend a phased rollout"), null);
  assert.equal(Recap.recommendedLetter("My recommendation: A fresh migration"), null);
  assert.equal(Recap.recommendedLetter("Mi voto: **C**"), "C");
});

// 1.6.0 "The project check never starts a watcher: vitest gets --run, jest --watch scripts are skipped in favour of test:ci."
test("P25 watches and needsRunFlag: watchers are spotted, bare vitest gets --run", () => {
  const base = g.oneOf("npm test", "npx jest", "node x.js", "npm run build");
  run("watches", g.record({ base, flag: g.oneOf("--watch", "--watchAll") }), ({ base: b, flag }) => {
    assert.equal(Check.watches(`${b} ${flag}`), true, `${b} ${flag}`);
    assert.equal(Check.watches(`${b} --watch=false`), false, `${b} --watch=false`);
  });
  assert.equal(Check.watches("tsc -w"), true);
  assert.equal(Check.watches("tsc --watch"), true);
  assert.equal(Check.watches("nodemon app.js"), true);
  const prefix = g.oneOf("", "npm test && ", "cd web && ");
  run("needsRunFlag", prefix, (p) => {
    assert.equal(Check.needsRunFlag(`${p}npx vitest`), true);
    assert.equal(Check.needsRunFlag(`${p}npx vitest --run`), false);
    assert.equal(Check.needsRunFlag(`${p}npx vitest run`), false);
    assert.equal(Check.needsRunFlag(`${p}npx vitest --watch`), false);
    assert.equal(Check.needsRunFlag(`${p}node x.js`), false);
  });
});

// LIVE BUG (kept as todo): `watches` treats `tsc --watch=false` as a watcher although its first
// branch and the third branch both honour the explicit "off". Counterexample: "tsc --watch=false".
test("P25b watches: --watch=false is never a watcher", () => {
  for (const script of ["tsc --watch=false", "tsc --watchAll=false", "tsc --watch=false --noEmit"]) {
    assert.equal(Check.watches(script), false, script);
  }
});

// 1.6.1 "Council seats in Home are filled exactly as the daemon fills them, models repeating when vendors run out."
test("P26 seatsFor and seatPool: same picks, same repeats, user choices only while live", () => {
  const state = g.record({
    n: g.int(0, 6),
    size: g.int(0, 6),
    tiers: g.array(g.oneOf("strong", "fast"), 6),
    scores: g.array(g.int(-10, 10), 6),
    chosenAt: g.int(-1, 5),
    chosenLive: g.bool(),
  });
  run("seatsFor", state, ({ n, size, tiers, scores, chosenAt, chosenLive }) => {
    const picks = Array.from({ length: n }, (_, i) => ({ key: `k${i}`, tier: tiers[i] ?? "strong", score: scores[i] ?? 0 }));
    const known = [...picks, { key: "extra", tier: "strong", score: chosenLive ? 1 : -9 }];
    const chosen = Array.from({ length: size }, () => undefined);
    if (chosenAt >= 0 && chosenAt < size) chosen[chosenAt] = "extra";
    const pool = Council.seatPool(picks);
    const seats = Council.seatsFor(picks, known, size, chosen);
    assert.equal(Council.seatPool(picks).length > 0, picks.some((p) => p.score > -5));
    if (!pool.length) return assert.deepEqual(seats, []);
    assert.equal(seats.length, size);
    for (const s of seats) assert.ok(pool.some((p) => p.key === s.key) || known.some((p) => p.key === s.key && p.score > -5));
    if (chosenAt >= 0 && chosenAt < size && chosenLive) assert.equal(seats[chosenAt].key, "extra");
    for (let i = 0; i < size; i++) if (!chosen[i] || !chosenLive) assert.equal(seats[i].key, pool[i % pool.length].key);
  });
});

// 1.6.1 "Presets keep the council's lens pack and quick round."
test("P27 presetName and samePreset: pack and quick round are part of the identity", () => {
  const state = g.record({
    mode: g.oneOf("chat", "project", "swarm", "council"),
    size: g.int(2, 4),
    pack: g.oneOf("general", "security", "architecture", "product"),
    quick: g.bool(),
    debate: g.bool(),
    ids: g.array(g.oneOf("a", "b", "c"), 4),
  });
  run("preset", state, ({ mode, size, pack, quick, debate, ids }) => {
    const base = { mode, choice: null, arenaIds: ids, councilSize: size, debate, isolate: false, planFirst: false, councilPack: pack, quickCouncil: quick };
    const name = Logic.presetName(base, () => "Profile");
    assert.ok(name.length <= 60);
    if (mode === "council") {
      assert.ok(name.includes(String(size)));
      if (quick) assert.ok(name.includes("quick"));
      assert.equal(Logic.samePreset(base, { ...base, councilPack: pack === "general" ? undefined : pack }), true);
      if (!quick) assert.equal(Logic.samePreset(base, { ...base, quickCouncil: true }), false);
      if (pack !== "general") assert.equal(Logic.samePreset(base, { ...base, councilPack: "general" }), false);
    }
    assert.equal(Logic.samePreset(base, base), true);
  });
  assert.equal(Logic.samePreset(
    { mode: "council", choice: null, arenaIds: [], councilSize: 3, debate: false, isolate: false, planFirst: false },
    { mode: "council", choice: null, arenaIds: [], councilSize: 3, debate: false, isolate: false, planFirst: false, councilPack: "general", quickCouncil: false },
  ), true, "presets saved before 1.6.1 have no pack");
});

// 1.6.0 "Lens packs: General, Security, Architecture, Product. Lenses rotate across seats per council."
test("P28 seatLenses: deterministic rotation, always from the chosen pack", () => {
  const state = g.record({ pack: g.oneOf(...Council.COUNCIL_PACK_KEYS), size: g.int(0, 8), seed: g.string("abc019", 12) });
  run("seatLenses", state, ({ pack, size, seed }) => {
    const lenses = Council.seatLenses(pack, size, seed);
    assert.equal(lenses.length, size);
    const pool = Council.COUNCIL_PACKS[pack].lenses;
    for (const lens of lenses) assert.ok(pool.includes(lens), lens);
    assert.deepEqual(Council.seatLenses(pack, size, seed), lenses);
    const offset = len => len; // the exact offset is private; rotation is checked by position.
    if (size > 0) {
      const again = Council.seatLenses(pack, size + 1, seed);
      assert.deepEqual(again.slice(0, size), lenses);
      assert.ok(pool.includes(again[size]));
      void offset;
    }
  });
});

// ── 1.7.0 / 1.8.0 ────────────────────────────────────────────────────────────────────────────

// 1.7.0 "Auto-Run of .faro/plan.md… tick on a pass."
// 1.8.1 "Auto-Run commits the whole repository's changes… a task that changed nothing makes no empty commit."
test("P29 planTasks and tickTask: every checklist line, ticked in place, line endings kept", () => {
  const state = g.record({
    lines: g.array(g.record({ kind: g.oneOf("open", "done", "human", "plain"), text: g.string("abc XYZ019", 20) }), 8),
    eol: g.oneOf("\n", "\r\n"),
  });
  run("planTasks", state, ({ lines, eol }) => {
    const raw = lines.map(({ kind, text }) => {
      const body = text.trim() || "task";
      if (kind === "plain") return `# ${body}`;
      if (kind === "done") return `- [x] ${body}`;
      if (kind === "human") return `  - [ ] [HUMAN] ${body}`;
      return `- [ ] ${body}`;
    });
    const plan = raw.join(eol) + eol;
    const tasks = Plan.planTasks(plan);
    const expected = raw
      .map((line, index) => {
        const m = /^\s*[-*]\s+\[( |x|X)\]\s+(.+?)\s*$/.exec(line);
        if (!m) return null;
        return { line: index, done: m[1] !== " ", human: /^\[HUMAN\]|^HUMAN:/i.test(m[2]), text: m[2].replace(/^\[HUMAN\]\s*|^HUMAN:\s*/i, "").trim() || m[2] };
      })
      .filter(Boolean);
    assert.deepEqual(tasks, expected);
    assert.deepEqual(Plan.planProgress(plan), { done: expected.filter((t) => t.done).length, total: expected.length });
    assert.equal(Plan.nextTask(plan)?.line, expected.find((t) => !t.done)?.line);
    for (const task of tasks) {
      const ticked = Plan.tickTask(plan, task.line);
      const want = raw.map((line, i) => (i === task.line && !task.done ? line.replace("[ ]", "[x]") : line)).join(eol) + eol;
      assert.equal(ticked, want, JSON.stringify({ task, eol }));
      assert.equal(Plan.tickTask(plan, -1), plan);
      assert.equal(Plan.tickTask(plan, raw.length + 10), plan);
    }
    assert.equal(Plan.tickTask(plan, raw.findIndex((l) => l.startsWith("#"))), plan);
  });
});

// 1.8.0 "Configure repo writes a starting .faro/config.json with the check Faro found and trusts it."
// 1.9.0 "Setting up a repo with an oversized .faro/check is refused before .faro/config.json is written."
test("P30 configTemplate: whatever check it is given comes back whole and unrefused", () => {
  const check = maybe(g.string("abc XYZ019-_.", 20));
  run("configTemplate", check, (c) => {
    const parsed = Project.parseProjectConfig(RepoFiles.configTemplate(c));
    assert.ok(parsed);
    assert.equal(parsed.check, c === null || !c.trim() ? null : c.trim());
    assert.deepEqual(parsed.refused, []);
  });
});

// 1.8.1 "A message queued while the agent sits idle goes now…; read the queue as it is now."
test("P31 readQueue and afterTurn: three strings at most, one sent per good turn", () => {
  const state = g.record({
    items: g.array(g.oneOf("one", "two", 3, null, "four"), 6),
    paused: g.oneOf(null, "", "It asked you something."),
    outcome: g.oneOf("completed", "failed", "canceled"),
    asks: g.bool(),
  });
  run("queue", state, ({ items, paused, outcome, asks }) => {
    const queue = Queue.readQueue({ [Contracts.QUEUE_META]: { items, paused } });
    assert.ok(queue.items.length <= 3);
    assert.ok(queue.items.every((x) => typeof x === "string"));
    assert.equal(queue.paused, typeof paused === "string" ? paused : null);

    const before = { items: queue.items, paused: queue.paused };
    const after = Queue.afterTurn(before, outcome, asks);
    if (!before.items.length || before.paused) return assert.equal(after.send, null);
    if (outcome === "failed") {
      assert.equal(after.send, null);
      assert.equal(after.next.paused, "The last turn failed.");
      assert.deepEqual(after.next.items, before.items);
      return;
    }
    if (outcome === "canceled") {
      assert.equal(after.send, null);
      assert.equal(after.next.paused, "The last turn was stopped.");
      assert.deepEqual(after.next.items, before.items);
      return;
    }
    if (asks) {
      assert.equal(after.send, null);
      assert.equal(after.next.paused, "It asked you something.");
      assert.deepEqual(after.next.items, before.items);
      return;
    }
    assert.equal(after.send, before.items[0]);
    assert.deepEqual(after.next, { items: before.items.slice(1), paused: null });
  });
});

// 1.8.1 "Each row… moves up and down."
test("P32 moveItem: a move is a permutation and puts the item where asked", () => {
  const state = g.record({ n: g.int(0, 6), from: g.int(-2, 8), to: g.int(-2, 8) });
  run("moveItem", state, ({ n, from, to }) => {
    const items = Array.from({ length: n }, (_, i) => i);
    const moved = Queue.moveItem(items, from, to);
    assert.equal(moved.length, items.length);
    assert.deepEqual([...moved].sort((a, b) => a - b), [...items].sort((a, b) => a - b));
    if (from < 0 || from >= n || to < 0 || to >= n || from === to) return assert.deepEqual(moved, items);
    const expected = [...items];
    const [it] = expected.splice(from, 1);
    expected.splice(to, 0, it);
    assert.deepEqual(moved, expected);
  });
});

// 1.8.1 "Auto-Run commits the whole repository's changes… env files, private keys and credential files stay out."
test("P33 isCommitSecret: data files stay out, code named after secrets goes in", () => {
  const dir = g.oneOf("", "web/", "src/lib/", "config/");
  const file = g.oneOf(".env", ".env.local", ".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults", "id_rsa", "id_ed25519.pub", "server.pem", "private-server.key", "server.key", "secrets.json", "secrets.ts", "credentials.yaml", "credentials.py", "Secret.java", "notes.txt");
  run("isCommitSecret", g.record({ dir, file }), ({ dir, file }) => {
    const path = `${dir}${file}`;
    const secret = /(?:^|\/)\.env(?:\.(?!example$|sample$|template$|dist$|defaults$)[\w.-]+)?$|(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)(?:\.[\w]+)?$|\.(?:pem|p12|pfx)$|(?:^|\/)[^/]*private[^/]*\.key$|(?:^|\/)(?:credentials|secrets?)(?:\.(?:json|ya?ml|toml|ini|txt|env))?$/i;
    assert.equal(AutoRun.isCommitSecret(path), secret.test(path), path);
  });
});

// 1.8.1 "A sentence that describes the bug ('No spinner shows') stays in the goal; only rules go under Limits."
test("P34 isLimit and structureDictation: bug reports stay goals, rules go to Limits", () => {
  const bug = g.record({ thing: g.oneOf("spinner", "files", "errors", "data", "toast"), verb: g.oneOf("shows", "changed", "appears", "happens") });
  run("isLimit bug", bug, ({ thing, verb }) => {
    assert.equal(Bridge.isLimit(`No ${thing} ${verb}`), false);
    assert.equal(Bridge.isLimit(`No ${thing} ${verb} after saving`), false);
  });
  for (const rule of ["Don't touch the API", "Do not add deps", "Never use any", "Avoid new files", "Without breaking the tests", "No new dependencies", "No toques el API", "No cambies los tests", "Sin romper nada"]) {
    assert.equal(Bridge.isLimit(rule), true, rule);
  }
  run("structureDictation", bug, ({ thing, verb }) => {
    const shaped = Bridge.structureDictation(`no ${thing} ${verb}. don't touch the API`);
    assert.ok(shaped.startsWith("## Goal"), shaped);
    assert.match(shaped, new RegExp(`No ${thing} ${verb}\\.`));
    assert.ok(shaped.includes("## Limits"));
    assert.ok(shaped.includes("- Don't touch the API"));
  });
});

// ── 1.9.0 / 1.9.1 ───────────────────────────────────────────────────────────────────────────

// 1.9.0 "Trust is decided on the bytes that are then used: one read, hashed and parsed."
test("P35 hashCommandFiles: content decides, order and CRLF do not", () => {
  const state = g.record({ check: g.string("abc XYZ019\n.,", 40), config: g.string("abc XYZ019\n.,", 40), order: g.bool() });
  const body = (s, eol) => Buffer.from(eol === "\r\n" ? s.replace(/\n/g, "\r\n") : s, "utf8");
  run("hashCommandFiles", state, ({ check, config, order }) => {
    const a = { name: ".faro/check", body: body(check, "\n") };
    const b = { name: ".faro/config.json", body: body(config, "\n") };
    const h = Trust.hashCommandFiles(order ? [a, b] : [b, a]);
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.equal(h, Trust.hashCommandFiles([a, b]));
    assert.equal(h, Trust.hashCommandFiles([{ ...a, body: body(check, "\r\n") }, b]), "CRLF and LF are the same file");
    const changed = Trust.hashCommandFiles([{ ...a, body: body(`${check}x`, "\n") }, b]);
    assert.notEqual(changed, h);
  });
});

// 1.9.1 "The Unverified badge ignores negated claims ('not done yet') and decorative ticks ('✓ Done'),
// and reads '42 tests pass' and 'passed: 42' as evidence."
test("P36 unverifiedClaim: evidence verifies a claim; a negation or a bare tick does not", () => {
  const claim = g.oneOf("Done", "Fixed it", "It works", "The login is fixed");
  run("unverifiedClaim", claim, (c) => {
    assert.equal(Recap.unverifiedClaim(`${c}.`), true, c);
    assert.equal(Recap.unverifiedClaim(`${c}. 42 tests pass.`), false, c);
    assert.equal(Recap.unverifiedClaim(`${c}. passed: 42`), false, c);
    assert.equal(Recap.unverifiedClaim(`${c}. ✓ Done`), true, c);
    assert.equal(Recap.unverifiedClaim(`Not done yet.`), false);
    assert.equal(Recap.unverifiedClaim(`It isn't fixed.`), false);
  });
});

// 1.9.1 "A question just above a Next: line, or a closing 'waiting for your answer', counts as a question;
// rhetorical ones ('who knew?') don't."
test("P37 closingQuestion: above Next and waiting lines ask; rhetoric does not", () => {
  const q = g.record({ subject: g.oneOf("the migration", "the build", "the parser", "the release"), verb: g.oneOf("run", "ship", "push", "merge") });
  run("closingQuestion", q, ({ subject, verb }) => {
    const question = `Shall I ${verb} ${subject}?`;
    assert.equal(Recap.closingQuestion(question), question);
    assert.equal(Recap.closingQuestion(`${question}\nNext: run the migration once you say so.`), question);
    assert.ok(Recap.closingQuestion(`Next: ${question}`)?.endsWith("?"), "a Next line that asks");
    assert.equal(Recap.closingQuestion(`All good, who knew?`), null);
    assert.equal(Recap.closingQuestion(`Why not?`), null);
    assert.equal(Recap.closingQuestion(`I am waiting for your answer.`), "I am waiting for your answer.");
  });
});

// 1.5.0 "Council round two is skipped when every seat agrees: same vote with high confidence, or same free-text stance."
test("P38 unanimous: agreement needs two seats, no failure, and the same vote or stance", () => {
  const state = g.record({ n: g.int(0, 4), same: g.bool(), conf: g.int(0, 100), failed: g.bool() });
  run("unanimous", state, ({ n, same, conf, failed }) => {
    const members = Array.from({ length: n }, (_, i) => ({
      id: `m${i}`,
      lens: "l",
      lane: "l",
      vendor: "v",
      rounds: [{ stance: "Use Postgres", confidence: conf, failed, vote: same ? "B" : ["B", "C"][i % 2] }],
    }));
    const got = Council.unanimous(members);
    if (n < 2 || failed) return assert.equal(got, false);
    if (same && conf >= 80) assert.equal(got, true);
    if (!same) assert.equal(got, false);
  });
});

// 1.4.0 "The changed-mind badge and the tally sent to the chair now use the same rule."
test("P39 changedMind and shifted: symmetric, failed rounds never count, votes then stances", () => {
  const round = g.record({ vote: g.oneOf(null, "A", "B", " C", "c"), stance: g.oneOf(null, "Ship it", "ship it.", "Wait"), failed: g.bool() });
  run("changedMind", g.tuple(round, round), ([a, b]) => {
    const got = Council.changedMind(a, b);
    assert.equal(got, Council.changedMind(b, a), "symmetric");
    if (a.failed || b.failed) assert.equal(got, false);
    const norm = (s) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!a.failed && !b.failed) {
      if (a.vote && b.vote) assert.equal(got, norm(a.vote) !== norm(b.vote));
      else if (a.stance && b.stance) assert.equal(got, norm(a.stance) !== norm(b.stance));
      else assert.equal(got, false);
    }
    assert.equal(Council.shifted({ id: "m", lens: "l", lane: "l", vendor: "v", rounds: [a, b] }), got);
  });
});

// 1.9.1 "File diffs show exactly what git prints: repeated or passing-looking lines were folded into one."
test("P40 diffLines: every line kept verbatim, numbered per side, hunk after hunk", () => {
  const line = g.record({ prefix: g.oneOf(" ", "+", "-"), text: g.string("abc XYZ019 .", 20) });
  const hunk = g.record({ old: g.int(1, 60), new: g.int(1, 60), body: g.array(line, 10) });
  run("diffLines", hunk, ({ old, new: fresh, body }) => {
    const diff = ["diff --git a/x b/x", "--- a/x", "+++ b/x", `@@ -${old} +${fresh} @@`, ...body.map((l) => l.prefix + l.text)].join("\n");
    const got = Logic.diffLines(diff);
    assert.equal(got.length, 4 + body.length);
    assert.deepEqual(got.map((l) => l.text), diff.split("\n"));
    let o = old;
    let n = fresh;
    body.forEach((l, i) => {
      const parsed = got[4 + i];
      assert.equal(parsed.hunk, 0);
      if (l.prefix === " ") {
        assert.deepEqual([parsed.kind, parsed.oldNo, parsed.newNo], ["ctx", o, n]);
        o++;
        n++;
      } else if (l.prefix === "+") {
        assert.deepEqual([parsed.kind, parsed.oldNo, parsed.newNo], ["add", null, n]);
        n++;
      } else {
        assert.deepEqual([parsed.kind, parsed.oldNo, parsed.newNo], ["del", o, null]);
        o++;
      }
    });
    for (const l of got.slice(0, 4)) assert.equal(l.kind, l.text.startsWith("@@") ? "hunk" : "meta");
  });
});

// 1.9.1 "Merge refuses drafts, conflicts and checks still running, and pins the head commit it showed."
test("P41 summarizeChecks and failedChecks: counts partition the rollup and names match the failures", () => {
  const verdicts = ["SUCCESS", "NEUTRAL", "SKIPPED", "FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR", "QUEUED", "IN_PROGRESS", ""];
  exhaustive("summarizeChecks one", product(verdicts, [undefined, "COMPLETED", "IN_PROGRESS"]), ([verdict, status]) => {
    const got = Pr.summarizeChecks([{ name: "x", conclusion: verdict, status }]);
    assert.equal(got.passing + got.failing + got.pending, 1, `${verdict}/${status}`);
    assert.equal(got.failed.length, got.failing ? 1 : 0);
  });
  const entry = g.record({ conclusion: g.oneOf(...verdicts), status: g.oneOf(undefined, "COMPLETED", "IN_PROGRESS"), name: g.string("abc", 10) });
  run("summarizeChecks many", g.array(entry, 14), (entries) => {
    const got = Pr.summarizeChecks(entries);
    assert.equal(got.passing + got.failing + got.pending, entries.length);
    const fails = entries.filter((e) => ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"].includes(String(e.conclusion).toUpperCase()));
    assert.equal(got.failing, fails.length);
    assert.equal(got.failed.length, Math.min(8, fails.length));
    const failed = Pr.failedChecks(entries);
    assert.equal(failed.length, Math.min(8, fails.length));
    assert.deepEqual(failed.map((f) => f.name), fails.slice(0, 8).map((e) => e.name ?? "check"));
  });
});

// 1.9.1 "A checkpoint that took longer than 3 s could land after the turn had started…"
// 1.9.1 "Rewind refuses when another branch is checked out… only hashes reach git."
test("P42 isSha and checkpointBase: only a commit id is accepted, and only for its own folder", () => {
  const value = g.oneOf("abcdef1", "0123456789abcdef0123456789abcdef01234567", "HEAD", "--output=/tmp/x", "HEAD~1", "ABCDEF1", "abc", "", "0123abcd");
  run("isSha", value, (v) => {
    assert.equal(Handback.isSha(v), typeof v === "string" && /^[0-9a-f]{7,64}$/.test(v));
    const snap = Handback.readSnapshot({ sha: v, untracked: { a: "x" } });
    if (Handback.isSha(v)) assert.equal(snap.sha, v);
    else assert.equal(snap, null);
  });
  const cp = g.record({ head: g.oneOf("a".repeat(40), "b".repeat(40), "HEAD", "--output=x"), stash: g.oneOf(null, "b".repeat(40), "c".repeat(40), "-x"), same: g.bool() });
  run("checkpointBase", cp, ({ head, stash, same }) => {
    const cwd = "/work/repo";
    const metadata = { [Contracts.CHECKPOINT_META]: { at: "2026-12-01T00:00:00.000Z", head, stash, cwd: same ? "/work/repo/" : "/work/other" } };
    const got = LastTurn.checkpointBase(metadata, cwd);
    const base = stash ?? head;
    const valid = Handback.isSha(head) && (stash === null || Handback.isSha(stash)) && same;
    if (!valid) assert.equal(got, null);
    else assert.equal(got.base, base.toLowerCase());
  });
});

// 1.9.1 "Worktree ports skip blocks holding well-known ports and ports already in use, and two worktrees made at once no longer get the same block."
test("P43 portFor: a block start, never taken, never a well-known block", () => {
  const state = g.record({ taken: g.array(g.int(4100, 9099), 12), skip: g.array(g.int(4100, 9099), 6), path: g.string("abc/ XYZ019", 30) });
  run("portFor", state, ({ taken, skip, path }) => {
    const takenSet = new Set(taken.filter((p) => (p - 4100) % 10 === 0));
    const skipSet = new Set(skip.filter((p) => (p - 4100) % 10 === 0));
    const got = Bootstrap.portFor(path, takenSet, skipSet);
    if (got === null) return;
    assert.ok(got >= 4100 && got < 9100, String(got));
    assert.equal((got - 4100) % 10, 0, String(got));
    assert.ok(!takenSet.has(got) && !skipSet.has(got));
    const known = [4200, 4321, 4443, 5000, 5001, 5173, 5432, 5500, 5672, 5900, 6006, 6379, 6443, 7000, 8000, 8008, 8080, 8081, 8443, 8888, 9000, 9001, 9090];
    assert.ok(!known.some((p) => p >= got && p < got + 10), `${got} holds a known port`);
    assert.equal(Bootstrap.portFor(path, takenSet, skipSet), got, "stable for the same inputs");
  });
  const all = new Set(Array.from({ length: 500 }, (_, i) => 4100 + i * 10));
  assert.equal(Bootstrap.portFor("/work/repo", all), null);
});

// 1.9.1 "Judges, council seats and critics start in a mode that asks before edits and commands… even when a handoff carried full access over."
test("P44 startMode: a read-only helper never starts in full access", () => {
  const providers = Object.keys(Contracts.BYPASS_MODES).concat(["claude/work", "copilot", "pi", "unknown"]);
  const roles = [undefined, null, "", "captain", "critic", "judge", "council", "council-chair", "btw", "swarm", "hive"];
  const currents = [undefined, null, "", "default", "bypassPermissions", "full-access", "build", "plan", "auto"];
  exhaustive("startMode", product(providers, roles, currents, [false, true]), ([provider, role, current, bypass]) => {
    const base = provider.split("/")[0];
    const bypassMode = Contracts.BYPASS_MODES[base];
    const readOnly = typeof role === "string" && Contracts.READ_ONLY_ROLES.has(role);
    let expected;
    if (readOnly) {
      const ask = Contracts.ASK_MODES[base];
      expected = ask && (!current || current === bypassMode) ? ask : undefined;
    } else if (!bypass || !bypassMode) expected = undefined;
    else expected = !current || (base === "claude" && current === "default") ? bypassMode : undefined;
    assert.equal(Contracts.startMode(provider, current, role, bypass), expected, `${provider}/${role}/${current}/${bypass}`);
  });
});

// 1.9.1 "Routing: 'tema' alone is a topic, not a theme; 'resume' alone is not 'summarize'; a short task with no keyword is build work, not quick."
test("P45 classify: topic words, resume, and short build verbs stay out of ui/explore/quick", () => {
  run("classify tema", g.oneOf("pagos", "the parser", "billing", "the release"), (topic) => {
    assert.notEqual(Router.classify(`el tema de ${topic}`), "ui");
    assert.equal(Router.classifyDetail(`el tema de ${topic}`).sure, false);
    assert.notEqual(Router.classify(`resume ${topic}`), "explore");
  });
  const short = g.array(g.oneOf("hola", "gracias", "hello", "there", "csv", "export"), 3);
  run("classify short", short, (parts) => {
    const text = parts.join(" ");
    assert.equal(Router.classify(text), "quick", text);
    assert.equal(Router.classify(`add ${text}`), "build", text);
    const detail = Router.classifyDetail(text);
    assert.equal(detail.sure, detail.hits.length === 1);
  });
});

// 1.9.1 "Pushes follow the interface language: pick Español and Faro's own pushes are in Spanish too."
test("P46 pushBody and pushTitle: English is identity, Spanish keeps lines and segments", () => {
  const text = g.array(g.oneOf("2 agents finished", "Fix login: Done.", "Next: push", "All clear", "Arena \"x\" finished", "unknown"), 4);
  run("push i18n", text, (parts) => {
    const body = parts.join("\n");
    assert.equal(Push.pushBody("en", body), body);
    const es = Push.pushBody("es", body);
    assert.equal(es.split("\n").length, body.split("\n").length);
    const title = parts.join(" · ");
    assert.equal(Push.pushTitle("en", title), title);
    assert.equal(Push.pushTitle("es", title).split(" · ").length, title.split(" · ").length);
  });
  assert.equal(Push.pushBody("es", "Next: push"), "Siguiente: push");
  assert.equal(Push.pushTitle("es", "2 agents finished"), "2 agentes terminaron");
});

// 1.3.1 "Colours in rgb() or short hex work in tints, tiles and chips, for themes that aren't Faro's."
test("P47 channels, alpha and isLight: 3/4/6/8-digit hex and rgb()/rgba() all resolve", () => {
  const color = g.record({ r: g.int(0, 255), g: g.int(0, 255), b: g.int(0, 255) });
  run("channels hex", color, ({ r, g: gg, b }) => {
    const hex = (n) => n.toString(16).padStart(2, "0");
    const full = `#${hex(r)}${hex(gg)}${hex(b)}`;
    assert.deepEqual(Tokens.channels(full), [r, gg, b]);
    assert.deepEqual(Tokens.channels(full.toUpperCase()), [r, gg, b]);
    assert.deepEqual(Tokens.channels(`${full}80`), [r, gg, b], "an alpha pair is ignored");
    assert.deepEqual(Tokens.channels(`rgb(${r}, ${gg}, ${b})`), [r, gg, b]);
    assert.deepEqual(Tokens.channels(`rgba(${r} ${gg} ${b} / 0.4)`), [r, gg, b]);
    assert.equal(Tokens.alpha(full, 0.5), `rgba(${r}, ${gg}, ${b}, 0.5)`);
    const luminance = (0.2126 * r + 0.7152 * gg + 0.0722 * b) / 255;
    assert.equal(Tokens.isLight(full), luminance > 0.5);
  });
  assert.equal(Tokens.channels("not a colour"), null);
  assert.equal(Tokens.alpha("not a colour", 0.2), "not a colour");
  assert.equal(Tokens.isLight("#fff"), true);
  assert.equal(Tokens.isLight("#000"), false);
});

// ── 1.9.2 / 1.10.0 ───────────────────────────────────────────────────────────────────────────

// 1.9.2 "The effort on a slider… snaps and commits when you let go."
test("P48 snapStop: clamped, rounded to the nearest stop, never off the track", () => {
  const state = g.record({ fraction: g.int(-200, 200), stops: g.int(-2, 10) });
  run("snapStop", state, ({ fraction, stops }) => {
    const f = fraction / 100;
    const got = Logic.snapStop(f, stops);
    const expected = stops < 2 || !Number.isFinite(f) ? 0 : Math.round(Math.min(1, Math.max(0, f)) * (stops - 1));
    assert.equal(got, expected);
    if (stops >= 2) assert.ok(got >= 0 && got <= stops - 1);
  });
});

// 1.9.2 "The effort as four rising bars."
test("P49 effortBars: the lowest lights one, the highest lights all, a single option none", () => {
  const state = g.record({ n: g.int(0, 6), index: g.int(-1, 6), bars: g.int(0, 6) });
  run("effortBars", state, ({ n, index, bars }) => {
    const options = Array.from({ length: n }, (_, i) => `e${i}`);
    const value = index >= 0 && index < n ? `e${index}` : "none";
    const got = Logic.effortBars(options, value, bars);
    if (n < 2 || bars < 1 || !(index >= 0 && index < n)) return assert.equal(got, 0);
    assert.equal(got, 1 + Math.round((index / (n - 1)) * (bars - 1)));
  });
});

// 1.9.2 "The sidebar's guard… only drops the press that came with the same click now."
test("P50 bubbledPress: only a press within the same click is ignored", () => {
  const state = g.record({ now: g.int(0, 100000), at: g.int(-10, 100000) });
  run("bubbledPress", state, ({ now, at }) => {
    assert.equal(Logic.bubbledPress(now, at), at > 0 && now - at >= 0 && now - at < 120);
  });
});

// 1.10.0 "Dated build numbers are dropped from model names ('Sonnet 4.5 20250929' is 'Sonnet 4.5')."
test("P51 tidyName: a trailing date or build stamp goes, a name that is only a stamp stays", () => {
  const state = g.record({ base: g.string("abc XYZ.", 24), stamp: g.oneOf("20250929", "2026-08-01", "1017", "0905"), sep: g.oneOf(" ", "-") });
  run("tidyName", state, ({ base, stamp, sep }) => {
    const trimmed = base.trim();
    if (!trimmed) return assert.equal(Logic.tidyName(stamp), stamp);
    assert.equal(Logic.tidyName(`${trimmed}${sep}${stamp}`), trimmed, `${trimmed}${sep}${stamp}`);
  });
  assert.equal(Logic.tidyName("20250929"), "20250929");
  assert.equal(Logic.tidyName("  "), "");
  assert.equal(Logic.tidyName("GPT-4o"), "GPT-4o");
});

// 1.9.0 "The model pill matches dated and build-suffixed ids (deepseek-v4.1-flash-1017)."
test("P52 modelStem: a build or date suffix is not part of the model's identity", () => {
  const state = g.record({ base: g.string("abc.xyz", 20), stamp: g.oneOf("20250929", "2026-08-01", "1017", "0905"), kind: g.oneOf("-", ":") });
  run("modelStem", state, ({ base, stamp, kind }) => {
    const trimmed = base.trim();
    if (!trimmed || /\d$/.test(trimmed)) return;
    assert.equal(Logic.modelStem(`${trimmed}${kind}${stamp}`), Logic.modelStem(trimmed), `${trimmed}${kind}${stamp}`);
  });
  assert.equal(Logic.modelStem("deepseek-v4.1-flash-1017"), "deepseek-v4.1-flash");
  assert.equal(Logic.modelStem("claude-3-5-sonnet-20241022"), "claude-3-5-sonnet");
  assert.equal(Logic.modelStem("claude-opus-5-5"), "claude-opus-5-5", "a short version stays");
  assert.equal(Logic.modelStem("openai/gpt-5:latest"), "gpt-5");
});

// ── 1.11.0 ───────────────────────────────────────────────────────────────────────────────────

// 1.11.0 "Four levels… a destructive command is always critical. Change any of them in Settings."
test("P53 levelFor and setLevelRule: a rule wins, a destructive command never moves, one rule per type/project", () => {
  const types = I.ALERT_TYPES;
  const levels = I.LEVELS;
  exhaustive("levelFor", product(types, levels, levels, levels), ([type, ruleLevel, defaultValue, baseHint]) => {
    const project = "p1";
    const rules = ruleLevel ? [{ type, project, level: ruleLevel, at: "t" }] : [];
    const defaults = defaultValue ? { [type]: defaultValue } : {};
    const got = I.levelFor(type, project, rules, defaults);
    const base = I.BASE_LEVEL[type];
    void baseHint;
    if (type === "destructive") {
      assert.equal(got.level, "critical");
      assert.equal(got.mine, false);
      return;
    }
    if (ruleLevel && ruleLevel !== "critical") {
      assert.equal(got.level, ruleLevel);
      assert.equal(got.mine, true);
    } else if (defaultValue && defaultValue !== "critical" && defaultValue !== base.level) {
      assert.equal(got.level, defaultValue);
      assert.equal(got.mine, true);
    } else {
      assert.equal(got.level, base.level);
      assert.equal(got.mine, false);
    }
  });
  const state = g.record({ type: g.oneOf(...types), level: g.oneOf(...levels), project: g.oneOf("p1", "p2"), existing: g.bool() });
  run("setLevelRule", state, ({ type, level, project, existing }) => {
    const before = existing ? [{ type, project, level: "passive", at: "old" }] : [];
    const after = I.setLevelRule(before, type, project, level, "new");
    const rest = before.filter((r) => !(r.type === type && r.project === project));
    if (type === "destructive" || level === "critical" || level === I.BASE_LEVEL[type].level) assert.deepEqual(after, rest);
    else {
      assert.equal(after.length, rest.length + 1);
      assert.equal(after.filter((r) => r.type === type && r.project === project).length, 1);
    }
  });
});

// 1.11.0 "Passive shows up but never pings. Active pings at your next pause. Urgent breaks through Quiet. Critical always breaks through."
test("P54 deliver: passive never pings, Quiet only passes urgent, busy waits unless critical", () => {
  const levels = I.LEVELS;
  const presence = product([false, true], [false, true], [false, true]).map(([quiet, busy, away]) => ({ quiet, busy, away }));
  exhaustive("deliver", product(levels, presence, ["away", "always", "never"]), ([level, p, phone]) => {
    const rank = I.levelRank(level);
    const expected =
      rank === 0
        ? { ping: "inbox", phone: false }
        : p.quiet && rank < 2
          ? { ping: "inbox", phone: false }
          : (() => {
              const toPhone = phone === "never" ? false : phone === "always" ? true : p.away;
              if (rank === 3) return { ping: "now", phone: toPhone };
              if (p.busy && !p.away) return { ping: "pause", phone: false };
              return { ping: "now", phone: toPhone };
            })();
    assert.deepEqual(I.deliver(level, p, phone), expected, `${level}/${JSON.stringify(p)}/${phone}`);
  });
});

// 1.11.0 "Snooze… 'in 45 min', 'tomorrow 9:00', 'after CI', 'when #212 merges', in English or Spanish."
test("P55 parseWake: minutes, tomorrow, merge, checks, back and next turn", () => {
  const now = new Date(2026, 10, 30, 14, 0, 0, 0);
  run("parseWake minutes", g.int(1, 20160), (minutes) => {
    const wake = I.parseWake(`in ${minutes} min`, now);
    assert.ok(wake && wake.kind === "time");
    assert.equal(Date.parse(wake.at) - now.getTime(), minutes * 60_000);
  });
  run("parseWake too long", g.int(20161, 40000), (minutes) => assert.equal(I.parseWake(`in ${minutes} min`, now), null));
  run("parseWake merge", g.int(1, 99999), (pr) => {
    assert.deepEqual(I.parseWake(`when #${pr} merges`, now), { kind: "merge", pr });
    assert.deepEqual(I.parseWake(`cuando se fusione #${pr}`, now), { kind: "merge", pr });
  });
  run("parseWake checks/back/turn", g.oneOf(null, 7), (pr) => {
    assert.deepEqual(I.parseWake("after CI", now, pr), { kind: "checks", pr });
    assert.deepEqual(I.parseWake("when I'm back", now), { kind: "back" });
    assert.deepEqual(I.parseWake("cuando vuelva", now), { kind: "back" });
    assert.deepEqual(I.parseWake("next turn", now), { kind: "turn" });
    assert.equal(I.parseWake("someday", now), null);
  });
  run("parseWake tomorrow", g.record({ hour: g.int(0, 23), minute: g.int(0, 59) }), ({ hour, minute }) => {
    const wake = I.parseWake(`tomorrow ${hour}:${String(minute).padStart(2, "0")}`, now);
    assert.ok(wake && wake.kind === "time");
    const at = new Date(wake.at);
    const expected = new Date(now);
    expected.setDate(expected.getDate() + 1);
    expected.setHours(hour, minute, 0, 0);
    assert.equal(at.getTime(), expected.getTime());
  });
});

// 1.11.0 "Snoozed cards wait under Coming up" — the wake round-trips through metadata.
test("P56 readWake and wakeLabel: every wake survives a JSON round trip and names itself", () => {
  const wake = g.oneOf(
    { kind: "time", at: "2026-12-01T09:30:00.000Z" },
    { kind: "turn" },
    { kind: "back" },
    { kind: "merge" },
    { kind: "checks", pr: null },
    { kind: "checks" },
  );
  run("readWake", g.tuple(wake, g.int(1, 9999)), ([w, pr]) => {
    const value = w.kind === "merge" ? { kind: "merge", pr } : w.kind === "checks" ? { kind: "checks", pr: w.pr === null ? null : pr } : w;
    assert.deepEqual(Waiting.readWake(JSON.parse(JSON.stringify(value))), value);
    const label = I.wakeLabel(value, new Date("2026-11-30T10:00:00Z"));
    assert.ok(label.text.length > 0);
    if (value.kind === "merge" || (value.kind === "checks" && value.pr)) assert.equal(label.vars.pr, value.kind === "merge" ? value.pr : value.pr);
  });
  assert.equal(Waiting.readWake({ kind: "time", at: "not a date" }), null);
  assert.equal(Waiting.readWake({ kind: "merge", pr: 0 }), null);
});

// 1.11.0 "Always… shows the rule before it saves it, exact or broad… A rule never holds a secret, and a destructive command never gets one."
// 1.11.2 "A new line and a background & now split a command… no rule covers a command on several lines."
test("P57 rulePattern, broadPattern and ruleCovers: secrets out, chains never broad, exact rules stay exact", () => {
  const command = g.array(g.oneOf("npm", "run", "build", "ls", "rm", "-rf", "dist", "&&", "|", "&", "\n", "2>&1", "cat", "a.txt", "git", "push", "--force", "origin", "main"), 8);
  run("ruleCovers exact", command, (parts) => {
    const cmd = parts.join(" ");
    assert.equal(I.ruleCovers(I.rulePattern(cmd), cmd), I.classifyCommand(cmd).risk !== "destructive" && !I.spansLines(cmd), JSON.stringify(cmd));
    const broad = I.broadPattern(cmd);
    if (broad !== null) {
      assert.ok(broad.endsWith(" *"), broad);
      assert.equal(I.commandParts(cmd).length, 1, JSON.stringify(cmd));
      assert.notEqual(I.classifyCommand(cmd).risk, "destructive");
      assert.notEqual(broad, I.rulePattern(cmd));
    }
  });
  const secret = g.map(g.string("abcdef0123456789XYZ", 24), (s) => `${s}supersecretvalue0123`.slice(0, 20));
  run("rulePattern secret", secret, (s) => {
    const cmd = `DATABASE_PASSWORD=${s} npm run migrate`;
    const pattern = I.rulePattern(cmd);
    assert.ok(!pattern.includes(`=${s}`), pattern);
    assert.ok(!pattern.includes(s), pattern);
    assert.ok(pattern.includes("[redacted]"), pattern);
  });
});

// 1.11.0 "Files the thread made itself are allowed without asking when it changes or removes them… A recursive delete still asks."
test("P58 ownFilesOnly: every path must be under one the thread created", () => {
  const state = g.record({ created: g.array(g.oneOf("/repo/out", "/repo/tmp/a"), 3), paths: g.array(g.string("abc/ .", 20), 4), outside: g.bool() });
  run("ownFilesOnly", state, ({ created, paths, outside }) => {
    const made = new Set(created);
    const home = created[0] ?? "/repo/out";
    const mine = paths.map((p) => `${home}/${p.replace(/^\//, "")}`);
    // `.` and `..` are folded before comparing: "/repo/out/.." is /repo, the folder above, not inside /repo/out.
    const fold = (p) => {
      const parts = [];
      for (const s of p.split("/").slice(1)) {
        if (!s || s === ".") continue;
        if (s !== "..") parts.push(s);
        else if (!parts.length) return null;
        else parts.pop();
      }
      return `/${parts.join("/")}`;
    };
    const expected = made.size > 0 && mine.length > 0 && mine.every((p) => { const f = fold(p); return f !== null && [...made].some((c) => f === c || f.startsWith(`${c}/`)); });
    assert.equal(I.ownFilesOnly(mine, made), expected, JSON.stringify({ created, mine }));
    const spoiled = outside ? [...mine, "/repo/src/app.ts"] : mine;
    assert.equal(I.ownFilesOnly(spoiled, made), expected && !outside);
    assert.equal(I.ownFilesOnly([], made), false);
  });
});

// 1.11.2 "A broad rule no longer covers a chain joined by a new line or a lone &; what it runs reads every line."
test("P59 commandParts and classifyCommand: every separator splits, the worst part decides", () => {
  const parts = ["ls", "cat a.txt", "git status", "npm test", "rm -rf build", "git push --force origin main"];
  const separators = [" && ", " || ", ";\n", " | ", " & ", "\n", "\r\n"];
  exhaustive("commandParts pairs", product(parts, parts, separators), ([a, b, sep]) => {
    assert.deepEqual(I.commandParts(`${a}${sep}${b}`), [a, b]);
    const rank = { read: 0, write: 1, destructive: 2 };
    const expected = [I.classifyCommand(a).risk, I.classifyCommand(b).risk].sort((x, y) => rank[y] - rank[x])[0];
    assert.equal(I.classifyCommand(`${a}${sep}${b}`).risk, expected, JSON.stringify(`${a}${sep}${b}`));
  });
  assert.deepEqual(I.commandParts("npm test 2>&1"), ["npm test 2>&1"]);
  assert.deepEqual(I.commandParts("npm test &> out.log"), ["npm test &> out.log"]);
  assert.equal(I.spansLines("npm run build\n"), false);
  assert.equal(I.spansLines("npm run build\nnpm publish"), true);
});

// 1.11.0 "What needs you grouped into Approvals, Questions and Failures, most urgent first, then oldest first."
test("P60 inboxGroup and inboxOrder: fixed groups, loudest then oldest", () => {
  exhaustive("inboxGroup", I.ALERT_TYPES, (type) => {
    const expected = type === "permission" || type === "plan" || type === "destructive" ? "approvals" : type === "question" ? "questions" : "failures";
    assert.equal(I.inboxGroup(type), expected, type);
  });
  const item = g.record({ id: g.string("abc", 8), level: g.oneOf(...I.LEVELS), since: g.oneOf("2026-11-30T09:00:00Z", "2026-11-30T10:00:00Z", "2026-11-30T08:00:00Z") });
  run("inboxOrder", g.array(item, 10), (items) => {
    const got = I.inboxOrder(items);
    assert.deepEqual(new Set(got.map((x) => x.id)), new Set(items.map((x) => x.id)));
    for (let i = 1; i < got.length; i++) {
      const before = got[i - 1];
      const after = got[i];
      assert.ok(I.levelRank(before.level) > I.levelRank(after.level) || (I.levelRank(before.level) === I.levelRank(after.level) && (before.since ?? "").localeCompare(after.since ?? "") <= 0));
    }
  });
});

// ── 1.11.3 ───────────────────────────────────────────────────────────────────────────────────

// 1.11.3 "'Auto-Run is stuck' says whether the check failed or the agent errored, and so does the next attempt's brief."
test("P61 stuckNote and autorunPrompt: the note and the next brief name the real cause", () => {
  const state = g.record({ task: g.string("abc XYZ", 24), tries: g.int(1, 6), error: g.bool() });
  run("stuckNote", state, ({ task, tries, error }) => {
    const failure = error ? "The agent stopped with an error before finishing: 429" : "1 failing\nexpected 2 got 3";
    const note = AutoRun.stuckNote(task, failure, tries);
    const times = `${tries} time${tries === 1 ? "" : "s"}`;
    if (error) {
      assert.equal(note.body, `${task}: the agent stopped with an error.`);
      assert.equal(note.message, `"${task}" didn't finish ${times}. It needs you.`);
    } else {
      assert.equal(note.body, `${task}: the check still fails.`);
      assert.equal(note.message, `"${task}" failed the check ${times}. It needs you.`);
    }
    const brief = AutoRun.autorunPrompt("- [ ] task", { line: 0, text: task, done: false, human: false }, "npm test", failure);
    assert.ok(brief.includes(task) && brief.includes("`npm test`"));
    if (error) {
      assert.ok(brief.includes("## The last attempt didn't finish"));
      assert.ok(!brief.includes("failed the check"));
    } else assert.ok(brief.includes("## The last attempt failed the check"));
  });
});

// 1.11.3 "A turn that ends on a question follows Notify when needed… Plain finishes still follow Notify when an agent finishes."
test("P62 finishPushOn: questions follow Notify when needed, finishes follow Notify when done", () => {
  exhaustive("finishPushOn", product([true, false, undefined], [true, false, undefined], [true, false]), ([done, needs, asks]) => {
    const values = done === undefined && needs === undefined ? null : { notifyDone: done, notifyNeedsYou: needs };
    assert.equal(Done.finishPushOn(values, asks), !!(asks ? needs : done), `${done}/${needs}/${asks}`);
  });
});

// 1.11.3 "Long config commands are refused, not cut… A command that isn't one line of at most 400 characters without backticks is left out whole."
test("P63 safeCommand: one trimmed line, at most 400 characters, no backtick or control character", () => {
  const value = g.record({ kind: g.int(0, 3), text: g.string("abc XYZ019`\n\t\r\u0001\u007f.-_/", 420) });
  run("safeCommand", value, ({ kind, text }) => {
    const raw = [text, "x".repeat(401), "   ", ""][kind] ?? "";
    const line = raw.trim();
    const invalid = !line || line.length > 400 || /[`\u0000-\u001f\u007f]/.test(line);
    assert.equal(Trust.safeCommand(raw), invalid ? null : line, JSON.stringify(raw).slice(0, 80));
  });
});

// 1.11.3 "worktree.setup, worktree.teardown, hooks.* and preview.capture… any over-long command is left out whole, and Doctor names it."
test("P64 parseProjectConfig: every command is kept whole or refused whole and named", () => {
  const value = g.record({ kind: g.int(0, 3), text: g.string("abc XYZ019`\n\t\r\u0001.-_/", 420) });
  run("parseProjectConfig", value, ({ kind, text }) => {
    const raw = [text, "y".repeat(401), "ok command", "   "][kind] ?? "";
    const cfg = Project.parseProjectConfig(
      JSON.stringify({
        check: raw,
        fullCheck: raw,
        worktree: { setup: raw, teardown: raw, copyFiles: [".env", "../outside"] },
        hooks: { onTurnAfter: raw, onLimit: "echo limit" },
        preview: { url: "http://localhost:3000", capture: raw },
      }),
    );
    assert.ok(cfg);
    const safe = Trust.safeCommand(raw);
    const expect = (field, got) => {
      if (safe) {
        assert.equal(got, safe, field);
        assert.ok(!cfg.refused.includes(field), field);
      } else {
        assert.equal(got, null, field);
        assert.equal(cfg.refused.includes(field), raw.trim().length > 0, field);
      }
    };
    expect("check", cfg.check);
    expect("fullCheck", cfg.fullCheck);
    expect("worktree.setup", cfg.worktree?.setup ?? null);
    expect("worktree.teardown", cfg.worktree?.teardown ?? null);
    expect("hooks.onTurnAfter", cfg.hooks.onTurnAfter ?? null);
    expect("preview.capture", cfg.preview?.capture ?? null);
    assert.equal(cfg.preview?.url ?? null, safe ? "http://localhost:3000" : null);
    assert.deepEqual(cfg.worktree.copyFiles, [".env"], "copyFiles never leaves the repo");
    assert.equal(cfg.hooks.onLimit, "echo limit");
  });
});

// 1.7.0 "Scheduled agents… days, time in your zone"; 1.8.1 "the day counts only once an agent started."
test("P65 localClock and isDue: the local day and two-hour catch-up decide a run", () => {
  run("localClock UTC", g.int(0, 5000), (minutes) => {
    const at = Date.parse("2026-11-30T08:05:00Z") + minutes * 60_000;
    const clock = Schedules.localClock(at, "UTC");
    assert.equal(clock.date, new Date(at).toISOString().slice(0, 10));
    assert.equal(clock.time, new Date(at).toISOString().slice(11, 16));
    assert.equal(clock.day, new Date(at).getUTCDay());
  });
  const state = g.record({ offset: g.int(-180, 300), time: g.oneOf("08:00", "08:30", "09:00"), enabled: g.bool(), cwd: g.bool(), prompt: g.bool(), days: g.bool(), last: g.oneOf("none", "today", "other") });
  run("isDue", state, ({ offset, time, enabled, cwd, prompt, days, last }) => {
    const at = Date.parse("2026-11-30T08:05:00Z") + offset * 60_000;
    const clock = Schedules.localClock(at, "UTC");
    const schedule = { id: "s", name: "n", cwd: cwd ? "/repo" : "", prompt: prompt ? "Tidy" : "", days: days ? [clock.day] : [(clock.day + 1) % 7], time, kind: "build", enabled };
    const lastRun = last === "none" ? undefined : last === "today" ? clock.date : "2026-01-01";
    const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const late = mins(clock.time) - mins(time);
    const expected = enabled && !!schedule.cwd && !!schedule.prompt.trim() && schedule.days.includes(clock.day) && lastRun !== clock.date && late >= 0 && late < 120;
    assert.equal(Schedules.isDue(schedule, at, "UTC", lastRun), expected, JSON.stringify({ offset, time, enabled, cwd, prompt, days, last }));
  });
});

// 1.4.0/1.7.0 "The Overview panel reads the branch's PR with the GitHub CLI."
test("P66 parsePrUrl: owner, repo and number from a PR URL, and nothing from another path", () => {
  const state = g.record({ owner: g.oneOf("acme", "ba-hc", "a1"), repo: g.oneOf("app", "paseo-faro", "r2"), number: g.int(1, 99999), query: g.bool() });
  run("parsePrUrl", state, ({ owner, repo, number, query }) => {
    const url = `https://github.com/${owner}/${repo}/pull/${number}${query ? "?diff=split" : ""}`;
    assert.deepEqual(Pr.parsePrUrl(url), { owner, repo, number });
    assert.deepEqual(Pr.parsePrUrl(`https://ghe.example.com/${owner}/${repo}/pull/${number}/`), { owner, repo, number });
    assert.equal(Pr.parsePrUrl(`https://github.com/${owner}/${repo}/issues/${number}`), null);
  });
});

// 1.9.1 "The webhook's title and detail are redacted before they leave."
test("P67 webhookBody: a secret in the title or detail never reaches the payload", () => {
  const secret = g.map(g.string("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 24), (s) => `${s}abcdefghijklmnopqrstuvwxyz`.slice(0, 24));
  run("webhookBody", g.record({ secret, discord: g.bool(), detail: g.bool() }), ({ secret: s, discord, detail }) => {
    const token = `sk-ant-api03-${s}`;
    const url = discord ? "https://discord.com/api/webhooks/1/x" : "https://n8n.example.com/hook";
    const body = Events.webhookBody(url, { event: "onLimit", cwd: "/repo", title: `Key ${token}`, detail: detail ? `Also ${token}` : undefined });
    const text = JSON.stringify(body);
    assert.ok(!text.includes(token), text.slice(0, 120));
    assert.ok(text.includes("[key]"));
    if (discord) assert.ok("content" in body);
    else assert.ok("text" in body);
  });
});

// ── More pure functions behind the same fixes ────────────────────────────────────────────────

// 1.0.0 "Providers still loading their models no longer produce a lane Paseo can't launch (provider/model)."
test("P68 lanesOf: every lane is a provider/model pair the host can launch", () => {
  const state = g.record({
    provider: g.oneOf("claude", "codex", "opencode", "p"),
    status: g.oneOf("ready", "loading", "error", "unavailable"),
    enabled: g.bool(),
    ids: g.array(g.map(g.string("abc019-._", 16), (s) => s.replace(/^\W+|\W+$/g, "") || "model-1"), 4),
  });
  run("lanesOf", state, ({ provider, status, enabled, ids }) => {
    const models = ids.map((id, i) => ({ id, label: id, thinking: [], defaultThinking: null, ...(i === 0 ? { selectable: false } : {}) }));
    const lanes = Router.lanesOf([{ provider, label: "P", status, enabled, models }]);
    if (!enabled || (status !== "ready" && status !== "loading")) return assert.deepEqual(lanes, []);
    assert.equal(lanes.length, Math.max(0, models.length - 1), "unselectable models are left out");
    for (const lane of lanes) {
      assert.equal(lane.key, `${provider}/${lane.model}`);
      assert.ok(lane.model && lane.model.length > 0);
      assert.equal(lane.provider, provider);
      assert.ok(["ultra", "max", "std", "fast"].includes(lane.tier));
    }
  });
});

// 1.6.0 "Redaction before the decision model: keys, tokens, JWTs, PEM blocks, URL credentials and SECRET= pairs are masked,
// code blocks are dropped, and only the first ~800 characters of prose go out."
// 1.9.0 "Redaction catches a bare 40-character AWS secret key when 'secret' or 'aws' is nearby."
test("P69 redactSecrets and classifierText: secrets never leave, code goes, prose is bounded", () => {
  const value = g.map(g.string("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 30), (s) => `${s}abcdefghijklmnopqrstuvwxyz0123456789`.slice(0, 30));
  run("redactSecrets", value, (s) => {
    const cases = [
      `Deploy with sk-ant-api03-${s}`,
      `token ghp_${s}`,
      `postgres://admin:${s}@db.internal:5432/app`,
      `Authorization: Bearer ${s}`,
      `DATABASE_PASSWORD=${s}`,
      `AWS secret is ${s.slice(0, 40).padEnd(40, "x")}`,
      `-----BEGIN RSA PRIVATE KEY-----\n${s}\n-----END RSA PRIVATE KEY-----`,
    ];
    for (const text of cases) {
      const out = Redact.redactSecrets(text);
      assert.ok(!out.includes(s) || s.length < 12, out);
      assert.match(out, /\[(?:key|private key|credentials|redacted|jwt)\]/, out);
    }
    const aws = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    assert.ok(!Redact.redactSecrets(`my aws secret is ${aws} ok`).includes(aws));
    assert.ok(!Redact.redactSecrets('aws_secret_access_key="' + aws + '"').includes(aws));
  });
  const prose = g.record({ words: g.int(0, 300), secret: value });
  run("classifierText", prose, ({ words, secret: s }) => {
    const text = `Fix the parser. ${"word ".repeat(words)}\n\`\`\`ts\nconst key = "sk-live-${s}";\n\`\`\`\nMore prose.`;
    const out = Redact.classifierText(text);
    assert.ok(out.length <= 800);
    assert.ok(!out.includes(s));
    assert.ok(!out.includes("```"));
    assert.ok(out.startsWith("Fix the parser."));
  });
});

// 1.4.0 "Restart fresh: each agent writes its own .faro/progress-<id>.md, so two restarts in one folder no longer overwrite each other."
test("P70 progressFile: one safe file per agent, an inherited one only when it is a real progress file", () => {
  const id = g.string("abc XYZ019_-éñ/\\", 20);
  run("progressFile", id, (raw) => {
    const file = Restart.progressFile(raw, null);
    assert.match(file, /^\.faro\/progress(?:-[A-Za-z0-9_-]{1,40})?\.md$/);
    const clean = raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8);
    assert.equal(file, clean ? `.faro/progress-${clean}.md` : ".faro/progress.md");
    assert.equal(Restart.progressFile("agent-1", { [Contracts.RESTART_FILE_META]: ".faro/progress-other.md" }), ".faro/progress-other.md");
    assert.equal(Restart.progressFile("agent-1", { [Contracts.RESTART_FILE_META]: "../outside.md" }), ".faro/progress-agent-1.md");
  });
  assert.notEqual(Restart.progressFile("agent-one", null), Restart.progressFile("agent-two", null));
});

// 1.6.1 "The panel's critic avoids the lead's real vendor (DeepSeek through OpenCode counts as DeepSeek)."
test("P71 route: a review steered away from the author's vendor picks another one", () => {
  const state = g.record({ kind: g.oneOf(...Router.TASK_KINDS), strategy: g.oneOf("balanced", "quality", "saver"), flip: g.bool() });
  run("route avoid vendor", state, ({ kind, strategy, flip }) => {
    const claude = { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["high"], defaultThinking: "high" }] };
    const codex = { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1-sol", label: "GPT 6.1 Sol", thinking: ["high"], defaultThinking: "high" }] };
    const providers = flip ? [codex, claude] : [claude, codex];
    const result = Router.route(providers, [], { strategy, reservePct: 10, overrides: {} }, { kind, avoidVendors: ["anthropic"] });
    assert.ok(result.picks.length > 0);
    assert.equal(result.picks[0].lane.vendor, "openai", `${kind}/${strategy}`);
  });
});

// 1.6.1 "A council reloaded from metadata keeps its quick mode, lens pack and nonce."
test("P72 readCouncil: mode, pack, nonce and follow-ups survive; junk is dropped", () => {
  const state = g.record({
    quick: g.bool(),
    pack: g.oneOf(...Council.COUNCIL_PACK_KEYS),
    nonce: g.map(g.string("abcdef0123456789", 20), (s) => `${s}abcd`.slice(0, 8)),
    captain: g.bool(),
    built: g.oneOf(undefined, "agent-9"),
  });
  run("readCouncil", state, ({ quick, pack, nonce, captain, built }) => {
    const raw = {
      id: "c1",
      chairId: "chair",
      question: "Postgres or SQLite?",
      stage: "done",
      members: [{ id: "m1", lens: "Risk", lane: "claude", vendor: "anthropic", rounds: [] }],
      quick,
      pack,
      nonce,
      v: 1,
      followUps: { ...(built ? { built } : {}), ...(captain ? { captain: true } : {}) },
    };
    const back = Council.readCouncil({ [Council.COUNCIL_STATE_KEY]: raw });
    assert.ok(back);
    assert.equal(back.quick, quick || undefined);
    assert.equal(back.pack, pack);
    assert.equal(back.nonce, nonce);
    assert.equal(back.followUps?.captain, captain || undefined);
    if (built) assert.equal(back.followUps.built, built);
    const junk = Council.readCouncil({ [Council.COUNCIL_STATE_KEY]: { ...raw, pack: "evil", nonce: "<x>", followUps: { built: 5, captain: true } } });
    assert.equal(junk.pack, undefined);
    assert.equal(junk.nonce, undefined);
    assert.deepEqual(junk.followUps, { captain: true });
    assert.equal(Council.readCouncil({ [Council.COUNCIL_STATE_KEY]: { id: 1 } }), null);
  });
});

// 1.7.0 "Open in editor (VS Code, Cursor, Windsurf, Zed)."
test("P73 editorUrl: a scheme, an absolute path with its spaces escaped, and the line", () => {
  const state = g.record({ scheme: g.oneOf("vscode", "cursor", "windsurf", "zed"), dir: g.oneOf("C:\\work\\app", "/home/me/app"), file: g.string("abc XYZ019.ts", 20), line: g.int(0, 5000) });
  run("editorUrl", state, ({ scheme, dir, file, line }) => {
    const path = `${dir}/${file}`;
    const url = Logic.editorUrl(scheme, path, line || null);
    assert.ok(url.startsWith(`${scheme}://file`));
    assert.ok(!url.includes("\\") && !url.includes(" "), url);
    if (line) assert.ok(url.endsWith(`:${line}`), url);
    assert.equal(Logic.editorUrl("none", path, 1), null);
    assert.equal(Logic.editorUrl(scheme, "", 1), null);
  });
});

// 1.9.0 "faro_route and faro_delegate accept escalate: true… it routes to a stronger lane on the first try
// instead of only from the third attempt."
test("P74 route: escalate moves a read or quick job up a tier at once", () => {
  const provider = {
    provider: "claude",
    label: "Claude",
    status: "ready",
    enabled: true,
    models: [
      { id: "claude-haiku-5", label: "Haiku 5", thinking: ["low"], defaultThinking: "low" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["high"], defaultThinking: "high" },
      { id: "claude-opus-5-5", label: "Opus 5.5", thinking: ["high"], defaultThinking: "high" },
    ],
  };
  const state = g.record({ kind: g.oneOf("explore", "quick"), strategy: g.oneOf("balanced", "quality") });
  run("route escalate", state, ({ kind, strategy }) => {
    const prefs = { strategy, reservePct: 10, overrides: {} };
    const plain = Router.route([provider], [], prefs, { kind });
    const escalated = Router.route([provider], [], prefs, { kind, escalate: true });
    const order = ["fast", "std", "max", "ultra"];
    assert.ok(order.indexOf(escalated.picks[0].lane.tier) >= order.indexOf(plain.picks[0].lane.tier), `${kind}/${strategy}`);
    if (strategy === "balanced") assert.equal(escalated.picks[0].lane.tier, "std");
  });
});

// 1.9.1 "The trust card lists every command a config would run (hooks, worktree setup and teardown, preview capture, the webhook)."
test("P75 configCommands: the card names every command the parsed config kept, and nothing refused", () => {
  const command = g.map(g.string("abc XYZ019./-_", 30), (s) => s.trim() || "echo ok");
  run("configCommands", g.record({ command, hook: g.oneOf("onTurnAfter", "onVerifyFail", "onLimit") }), ({ command: c, hook }) => {
    const cfg = Project.parseProjectConfig(
      JSON.stringify({
        worktree: { setup: c, teardown: c, copyFiles: [".env"] },
        hooks: { [hook]: c, webhook: "https://example.test/hook" },
        preview: { url: "http://localhost:3000", capture: c },
        coverage: { command: c, report: "coverage/lcov.info" },
        problems: [c],
        boot: { url: "http://localhost:3000" },
      }),
    );
    const lines = Check.configCommands(cfg);
    for (const [field, value] of [
      [`hooks.${hook}`, cfg.hooks[hook]],
      ["worktree.setup", cfg.worktree?.setup],
      ["worktree.teardown", cfg.worktree?.teardown],
      ["preview.capture", cfg.preview?.capture],
      ["coverage", cfg.coverage?.command],
    ]) {
      if (!value) continue;
      assert.ok(lines.some((l) => l.startsWith(`${field}:`) && l.includes(value)), `${field}: ${value}`);
    }
    assert.ok(lines.some((l) => l === "hooks.webhook: https://example.test/hook"));
    assert.ok(lines.some((l) => l.includes("worktree.copyFiles: .env")));
    assert.ok(lines.some((l) => l.startsWith("problems:")));
    for (const refused of cfg.refused) assert.ok(!lines.some((l) => l.startsWith(`${refused}:`)), refused);
  });
});

// 1.9.0 "A plain folder or branch-named workspace (five 'reports' in a row) shows its lead agent's title instead."
test("P76 rowTitle: a generic folder or branch name yields to the lead's title; a real title stays", () => {
  const state = g.record({
    kind: g.oneOf("directory", "worktree"),
    name: g.oneOf("reports", "faro/pdf-export", "My project"),
    branch: g.oneOf(null, "reports", "faro/pdf-export"),
    title: g.oneOf(null, "reports", "Quarterly cleanup"),
    lead: g.oneOf(null, "Fix the PDF export"),
  });
  run("rowTitle", state, ({ kind, name, branch, title, lead }) => {
    const ws = { kind, name, projectDisplayName: "reports", directory: `C:\\code\\${name}`, branch, title };
    const got = Logic.rowTitle(ws, lead);
    const generic = kind === "directory" || name === branch || name.toLowerCase() === "reports" || /^reports$/i.test(name);
    if (title && title !== name && title.toLowerCase() !== "reports") assert.equal(got, title);
    else if (lead && generic) assert.equal(got, lead);
    else if (!lead) assert.ok(got.length > 0);
  });
});


