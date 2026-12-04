// Formal invariants of shared/* (Faro 1.25, B2): bounded exhaustive proofs, seeded properties and
// adversarial fuzzing. docs/INVARIANTS.md is the table of what is proved here and how; every row
// there names the test below that proves it.
//
// Families: F1 totality & crash-freedom · F2 idempotence · F3 monotonicity & bounds · F4 DAG
// soundness · F5 security non-bypass · F6 symmetry & conservation · F7 linear time on giant inputs.
//
// Every counterexample found while writing this file is pinned at the end ("Regressions: …") with
// the exact input that broke the law before its fix in shared/*. Seeds are fixed: CI is deterministic.
//
// Run: node --no-warnings --import ./tests/register.mjs --test tests/invariants-formal.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exhaustive, forAll, g, product } from "./_prop.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const Plan = await load("/shared/plan.ts");
const Dag = await load("/shared/dag.ts");
const Router = await load("/shared/router.ts");
const Prices = await load("/shared/prices.ts");
const Hive = await load("/shared/hive.ts");
const Track = await load("/shared/track.ts");
const Taint = await load("/shared/taint.ts");
const Conflicts = await load("/shared/conflicts.ts");
const Hunks = await load("/shared/hunks.ts");
const Queue = await load("/shared/queue.ts");
const Memory = await load("/shared/memory.ts");
const MemGuard = await load("/shared/memguard.ts");
const Redact = await load("/shared/redact.ts");
const Util = await load("/shared/util.ts");
const PathMod = await load("/shared/path.ts");
const Token = await load("/shared/token-pack.ts");
const Interrupt = await load("/shared/interrupt.ts");
const House = await load("/shared/house.ts");
const Recap = await load("/shared/recap.ts");
const Compress = await load("/shared/compress.ts");
const Problems = await load("/shared/problems.ts");
const Affected = await load("/shared/affected.ts");
const Twice = await load("/shared/twice.ts");
const Mutate = await load("/shared/mutate.ts");
const Safety = await load("/shared/safety.ts");
const Approve = await load("/shared/approve.ts");
const Contracts = await load("/shared/contracts.ts");
// Read-only: server modules whose laws the brief names (SwarmBudget, realUnder). Never modified here.
const Budget = await load("/server/swarm/budget.ts");
const Trust = await load("/server/trust.ts");

const NOW = Date.parse("2026-12-04T12:00:00Z");
const J = JSON.stringify;
const same = (a, b) => J(a) === J(b);
const TASK_KINDS = Router.TASK_KINDS;

// ── Adversarial domains ────────────────────────────────────────────────────────────────────────

/** Strings that break naive code: empties, control and format characters, lone surrogates, prototype keys. */
const NASTY = [
  "",
  " ",
  "\t\n\r",
  "\u0000",
  "\ud800",
  "\udc00",
  "\udc00\ud800",
  "a\ud83d",
  "\u202e\u2066evil\u2069",
  "\u200f\u200e",
  "\u200b\u200c\u200d\ufeff",
  "\u2028\u2029",
  "e\u0301\u0301\u0301",
  "👨‍👩‍👧‍👦",
  "İı",
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "NaN",
  "Infinity",
  "-0",
  "../../etc/passwd",
  "C:\\Windows\\System32",
  "\\\\?\\C:\\x",
  "./././",
  "//",
  "- [ ] x",
  "- [x] [ ] y",
  "<<<<<<< a\nx\n=======\ny\n>>>>>>> b",
  "```",
  "${IFS}$(rm -rf /)`id`",
  "TOKEN=abc sk-ant-0123456789abcdef0123",
  "{\"__proto__\":{\"x\":1}}",
  "[[[[[[[[[[",
  "a".repeat(5000),
  " \t".repeat(2000) + "!",
  "\n".repeat(3000),
];

/** Fuzz alphabet: the characters and fragments the nasty list is made of, shuffled together. */
const FUZZ = g.map(
  g.array(
    g.oneOf("a", "Z", "0", " ", "\t", "\n", "\r", "/", "\\", ".", "..", "-", "=", ":", "\"", "'", "@", "é", "\u200b", "\u202e", "\ud800", "\udc00", "😀", "[", "]", "{", "}", "*", "?", "&", ";", "|", "`", "$(", "<", ">", "#", "__proto__", "sk-", "eyJ", "TOKEN=", "aws ", "- [ ] ", "<<<<<<< ", "=======", "```"),
    24,
  ),
  (parts) => parts.join(""),
);

/** Numbers that break naive arithmetic. */
const NUMS = [NaN, Infinity, -Infinity, -0, 0, 1, -1, 0.5, 1.5, 2 ** 53, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE];

/** Every string-taking function in shared/* that must be total: never throws, whatever the text. */
const TOTAL = {
  "plan.planTasks": (s) => Plan.planTasks(s),
  "plan.planSteps": (s) => Plan.planSteps(s),
  "plan.parseCritic": (s) => Plan.parseCritic(s),
  "plan.planPath": (s) => Plan.planPath(s),
  "plan.tickTask": (s) => Plan.tickTask(s, 0),
  "plan.applyFix": (s) => Plan.applyFix(s, { k: "gap", text: "t", fix: s || "x", add: true }),
  "router.classifyDetail": (s) => Router.classifyDetail(s),
  "router.tierOf": (s) => Router.tierOf(s, s),
  "router.vendorOf": (s) => Router.vendorOf(s, s),
  "router.cleanGlobs": (s) => Router.cleanGlobs([s, s.trim()]),
  "router.matchesGlob": (s) => Router.matchesGlob(s.slice(0, 300), s.slice(0, 40)),
  "router.splitHorse": (s) => Router.splitHorse(s),
  "router.providersFromSnapshot": (s) => Router.providersFromSnapshot(tryJson(s)),
  "router.quotasFromUsage": (s) => Router.quotasFromUsage(tryJson(s)),
  "prices.costClass": (s) => Prices.costClass(s, s),
  "prices.freeTwins": (s) => Prices.freeTwins(s),
  "redact.redactSecrets": (s) => Redact.redactSecrets(s),
  "redact.classifierText": (s) => Redact.classifierText(s),
  "redact.firstErrorLine": (s) => Redact.firstErrorLine(s),
  "util.squash": (s) => Util.squash(s),
  "util.stripAccents": (s) => Util.stripAccents(s),
  "util.programName": (s) => Util.programName(s),
  "path.normPath": (s) => PathMod.normPath(s),
  "token.estimateTokens": (s) => Token.estimateTokens(s),
  "interrupt.commandParts": (s) => Interrupt.commandParts(s),
  "interrupt.classifyCommand": (s) => Interrupt.classifyCommand(s, "/repo"),
  "interrupt.rulePattern": (s) => Interrupt.rulePattern(s, true),
  "interrupt.broadPattern": (s) => Interrupt.broadPattern(s),
  "interrupt.ruleCovers": (s) => Interrupt.ruleCovers("npm run *", s),
  "interrupt.parseWake": (s) => Interrupt.parseWake(s, new Date(NOW)),
  "taint.legsOfCommand": (s) => Taint.legsOfCommand(s),
  "taint.splitCommands": (s) => Taint.splitCommands(s),
  "taint.hostOf": (s) => Taint.hostOf(s),
  "taint.secretPath": (s) => Taint.secretPath(s),
  "house.tokenize": (s) => House.tokenize(s),
  "house.sentenceOf": (s) => House.sentenceOf(s),
  "house.parseStore": (s) => House.parseStore(s),
  "house.cleanNote": (s) => House.cleanNote({ path: s, line: 1, note: s || "n", excerpt: s }),
  "house.checkPattern": (s) => House.checkPattern(s.slice(0, 300)),
  "house.compileGlob": (s) => House.compileGlob(s.slice(0, 300)),
  "recap.parseChoices": (s) => Recap.parseChoices(s),
  "recap.recapOf": (s) => Recap.recapOf(s, "agent", null, "2026-12-04T12:00:00Z"),
  "recap.gistOf": (s) => Recap.gistOf(s),
  "recap.closingQuestion": (s) => Recap.closingQuestion(s),
  "compress.compressCheckOutput": (s) => Compress.compressCheckOutput(s),
  "problems.parseAny": (s) => Problems.parseAny(s),
  "problems.parseHunks": (s) => Problems.parseHunks(s),
  "problems.parseMoves": (s) => Problems.parseMoves(s),
  "affected.extractImports": (s) => Affected.extractImports("a.ts", s),
  "affected.pyImports": (s) => Affected.pyImports(s),
  "affected.parseJsonc": (s) => Affected.parseJsonc(s),
  "twice.streamOf": (s) => Twice.streamOf(s, Twice.guessDialect(s)),
  "mutate.mutantsIn": (s) => Mutate.mutantsIn("a.ts", s, [1, 2, 3]),
  "safety.hiddenIn": (s) => Safety.hiddenIn(s),
  "safety.entropy": (s) => Safety.entropy(s),
  "safety.scanAgentText": (s) => Safety.scanAgentText("AGENTS.md", s),
  "conflicts.parseConflicts": (s) => Conflicts.parseConflicts(s),
  "memory.clipText": (s) => Memory.clipText(s, 40),
};

function tryJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

// ── F1 Totality & crash-freedom ────────────────────────────────────────────────────────────────

test("F1.1 every string function in shared/* is total on the nasty list (exhaustive) and on fuzz (property)", () => {
  const cases = Object.entries(TOTAL).flatMap(([name, f]) => NASTY.map((s) => [name, f, s]));
  exhaustive("total on nasty strings", cases, ([, f, s]) => {
    f(s);
  });
  for (const [name, f] of Object.entries(TOTAL)) forAll(`total: ${name}`, FUZZ, (s) => void f(s), { runs: 150, seed: 0xf1 + name.length });
});

test("F1.2 number-taking functions are total on NaN, ±Infinity, -0 and extremes, and schedulers terminate", () => {
  const steps = [
    { needs: [], files: ["a"] },
    { needs: [0], files: ["b"] },
    { needs: [0, 1], files: ["a"] },
  ];
  exhaustive("numbers", NUMS, (n) => {
    const e = Hive.escalationsAllowed(n);
    assert.ok(Number.isInteger(e) && e >= 0);
    assert.ok(["small", "medium", "large"].includes(Track.sizeBucketOf(n, n)));
    assert.ok(Number.isFinite(Hive.stepBudgetMs([n, 1, 2])));
    // NaN once made every batch empty and looped forever; any cap must partition the steps.
    const batches = Plan.planBatches(steps, n);
    assert.deepEqual(batches.flat().sort(), [0, 1, 2]);
    assert.ok(Hive.widestRun(steps, n) >= 1);
    const ready = Dag.nextReady({ steps, done: new Set() }, n);
    assert.ok(ready.length <= 1 + (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0));
    // A NaN duration never equalled the clock, so the simulation never ended.
    const sched = Plan.rollingSchedule(steps, 2, [n, n, n]);
    assert.ok(sched.start.every((s) => s !== null));
    Plan.barrierSchedule(steps, 2, [n, 1, n]);
    assert.deepEqual(Queue.moveItem(["a", "b", "c"], n, 2).sort(), ["a", "b", "c"]);
    assert.equal(Util.plural(n, "x").length > 0, true);
  });
});

test("F1.3 metadata readers ignore prototype keys and never pollute Object.prototype", () => {
  const evil = [
    '{"__proto__":{"items":["x"],"paused":"p","polluted":1}}',
    '{"constructor":{"prototype":{"polluted":1}}}',
    '{"items":{"__proto__":["x"]},"paused":{"toString":1}}',
    '{"__proto__":null}',
    '[1,2,3]',
    '"text"',
    "null",
  ];
  const keys = [Contracts.QUEUE_META, Approve.APPROVALS_META, Recap.RECAP_META, Taint.TAINT_META, "__proto__", "constructor"];
  exhaustive("readers on evil metadata", product(evil, keys), ([raw, key]) => {
    const meta = JSON.parse(`{${J(key)}: ${raw}}`);
    const q = Queue.readQueue(meta);
    assert.ok(Array.isArray(q.items) && q.items.length <= Queue.QUEUE_MAX && q.items.every((x) => typeof x === "string"));
    assert.ok(q.paused === null || typeof q.paused === "string");
    Approve.readApprovals(meta);
    Recap.readRecap(meta);
    Taint.readTaint(meta);
    Track.readOutcome(JSON.parse(raw));
    MemGuard.cleanHashes(JSON.parse(raw));
    assert.equal({}.polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
  });
  // A key that a plain object can't hold is not counted: either a real hash map or undefined.
  const h = MemGuard.cleanHashes(JSON.parse('{"__proto__":"abcdef12","constructor":"abcdef12"}'));
  assert.deepEqual(Object.keys(h ?? {}), ["constructor"]);
  assert.equal(MemGuard.cleanHashes(JSON.parse('{"__proto__":"abcdef12"}')), undefined);
});

// ── F2 Idempotence: f(f(x)) = f(x) ─────────────────────────────────────────────────────────────

test("F2.1 normalizers are idempotent: planPath, normPath, toSlash, squash, redactSecrets, cleanGlobs, rulePattern", () => {
  const laws = {
    planPath: Plan.planPath,
    normPath: PathMod.normPath,
    toSlash: Util.toSlash,
    squash: Util.squash,
    redactSecrets: Redact.redactSecrets,
    rulePattern: (s) => Interrupt.rulePattern(s),
    clipText40: (s) => Memory.clipText(s, 40),
    clipText120: (s) => Memory.clipText(s, 120),
  };
  for (const [name, f] of Object.entries(laws)) {
    exhaustive(`${name} idempotent (nasty)`, NASTY, (s) => assert.equal(f(f(s)), f(s)));
    forAll(`${name} idempotent`, FUZZ, (s) => assert.equal(f(f(s)), f(s)), { runs: 800, seed: 0xf2 + name.length });
  }
  forAll(
    "cleanGlobs idempotent",
    g.array(FUZZ, 20),
    (list) => {
      const once = Router.cleanGlobs(list);
      assert.deepEqual(Router.cleanGlobs(once), once);
      assert.ok(once.length <= 16 && once.every((x) => x === x.trim() && x.length > 0 && x.length <= 200));
    },
    { runs: 500, seed: 0xf21 },
  );
});

test("F2.2 tickTask is idempotent and touches only its line, byte for byte", () => {
  const lineGen = g.oneOf("- [ ] a", "- [x] b", "* [ ] c [ ] d", "  - [ ] e", "text", "", "- [X] f", "- [ ]", "- [ ]  ");
  const eolGen = g.oneOf("\n", "\r\n");
  forAll(
    "tickTask",
    g.tuple(g.array(g.tuple(lineGen, eolGen), 8), g.int(-2, 10)),
    ([rows, line]) => {
      const plan = rows.map(([l, e]) => l + e).join("");
      const once = Plan.tickTask(plan, line);
      assert.equal(Plan.tickTask(once, line), once);
      assert.equal(once.length, plan.length);
      const a = plan.split(/(\r?\n)/);
      const b = once.split(/(\r?\n)/);
      a.forEach((part, i) => {
        if (i !== line * 2) assert.equal(b[i], part);
      });
    },
    { runs: 800, seed: 0xf22 },
  );
});

test("F2.3 cleanRecord (memory) is idempotent: a record read back is the record written", () => {
  const text = g.map(g.tuple(FUZZ, g.nat(30)), ([s, n]) => s.repeat(n));
  forAll(
    "cleanRecord",
    g.record({ title: text, ask: text, said: text, next: text, files: g.array(text, 14), kind: g.oneOf("said", "note", "rule"), id: g.oneOf("", "abc", "x".repeat(100)), hashFile: text }),
    (r) => {
      const input = { kind: r.kind, project: "p", agentId: "a", title: r.title, ask: r.ask, said: r.said, next: r.next, files: [...r.files, r.hashFile], id: r.id, at: "2026-12-04T12:00:00.000Z", hashes: { [r.hashFile.trim()]: "abcdef12" } };
      const once = Memory.cleanRecord(input);
      assert.deepEqual(Memory.cleanRecord(once), once);
      assert.ok(once.title.length <= Memory.CAPS.title && once.files.length <= Memory.CAPS.files);
      assert.ok(once.files.every((f) => f === f.trim() && f.length <= Memory.CAPS.file));
    },
    { runs: 600, seed: 0xf23 },
  );
});

test("F2.4 house notes round-trip: cleanNote → noteLine → parseStore gives the same path, note and excerpt", () => {
  const seg = g.oneOf("a", "src", "..", ".", "", "b.ts", "x".repeat(97), "dir\\sub");
  forAll(
    "note round trip",
    g.tuple(g.array(seg, 12), g.nat(4), FUZZ),
    ([parts, rep, note]) => {
      const raw = Array.from({ length: rep + 1 }, () => parts.join("/")).join("/");
      const n = House.cleanNote({ path: raw, line: 3, note: note || "n", excerpt: note });
      if (!n) return;
      const stored = { repo: "r", thread: "t", day: "2026-12-04", at: "2026-12-04T12:00:00Z", ...n };
      const back = House.parseStore(House.noteLine(stored)).notes[0];
      assert.equal(back.path, n.path);
      assert.equal(back.note, n.note);
      assert.equal(back.excerpt, n.excerpt);
      // The path cleaner itself is idempotent through the note: cleaning a clean note changes nothing.
      assert.equal(House.cleanNote({ path: n.path, note: "n" }).path, n.path);
    },
    { runs: 600, seed: 0xf24 },
  );
});

// ── F3 Monotonicity & bounds ───────────────────────────────────────────────────────────────────

test("F3.1 estimateTokens: non-negative integer, monotone in uniform repeats and in appended well-formed text (fixed kind)", () => {
  // Well-formed UTF-16 here; ill-formed text (lone surrogates) has its own test, "Regression (O2)", at the end.
  const WF = g.map(FUZZ, (s) => s.replace(/[\ud800-\udfff]/g, "x"));
  for (const kind of ["prose", "code", "json"]) {
    forAll(
      `repeat-monotone ${kind}`,
      WF,
      (s) => {
        let prev = 0;
        for (let n = 1; n <= 8; n++) {
          const t = Token.estimateTokens(s.repeat(n), kind).tokens;
          assert.ok(Number.isInteger(t) && t >= prev, `${n}: ${t} < ${prev}`);
          prev = t;
        }
      },
      { runs: 300, seed: 0xf31 + kind.length },
    );
    forAll(
      `append-monotone ${kind}`,
      g.tuple(WF, g.map(g.tuple(WF, g.oneOf("", "😀", "é", "👨‍👩‍👧")), ([x, e]) => x + e)),
      ([a, b]) => assert.ok(Token.estimateTokens(a + b, kind).tokens >= Token.estimateTokens(a, kind).tokens),
      { runs: 600, seed: 0xf32 + kind.length },
    );
  }
  // The Spanish bonus straddling 200 characters (a counterexample of 1.23, fixed since): still monotone.
  const es = "el ".repeat(66) + "x";
  assert.ok(Token.estimateTokens(es + "x", "prose").tokens >= Token.estimateTokens(es, "prose").tokens);
  assert.deepEqual(Token.estimateTokens("", "prose"), { tokens: 0, exact: false });
});

test("F3.2 escalationsAllowed: 0 <= x <= total, monotone, >= 1 from one step (exhaustive 0..2000; reals >= 1)", () => {
  let prev = 0;
  for (let total = 0; total <= 2000; total++) {
    const x = Hive.escalationsAllowed(total);
    assert.ok(x >= 0 && x <= total && x >= prev && (total === 0 || x >= 1));
    assert.ok(x <= Math.ceil(total * Hive.HIVE_ESCALATE_SHARE) || x === 1);
    prev = x;
  }
  forAll("reals >= 1", g.map(g.nat(100000), (n) => 1 + n / 997), (t) => Hive.escalationsAllowed(t) <= t, { runs: 500, seed: 0xf33 });
  // O3 FIXED (1.25): a swarm of less than one whole step escalates nothing, so 0 <= x <= total for every real >= 0.
  forAll("reals >= 0", g.map(g.nat(100000), (n) => n / 997), (t) => {
    const x = Hive.escalationsAllowed(t);
    return Number.isInteger(x) && x >= 0 && x <= t;
  }, { runs: 500, seed: 0xf34 });
  assert.equal(Hive.escalationsAllowed(0.5), 0);
  assert.equal(Hive.escalationsAllowed(0.999), 0);
  assert.equal(Hive.escalationsAllowed(1), 1);
});

test("Regression (O4): matchesGlob is linear on a 60 KB key and keeps its glob semantics", () => {
  const key = "a".repeat(60_000) + "!";
  Router.matchesGlob(key, "*a*a*a*b"); // warm-up
  const t0 = performance.now();
  assert.equal(Router.matchesGlob(key, "*a*a*a*b"), false);
  const ms = performance.now() - t0;
  assert.ok(ms < 25, `took ${ms.toFixed(2)} ms`);
  // That glob has four stars and is refused outright; three-star globs really scan the 60 KB key.
  for (const glob of ["*a*a*b", "*a*a*ab", "a*a*a?b"]) {
    Router.matchesGlob(key, glob);
    const t1 = performance.now();
    assert.equal(Router.matchesGlob(key, glob), false, glob);
    const scan = performance.now() - t1;
    assert.ok(scan < 25, `${glob} took ${scan.toFixed(2)} ms`);
  }
  assert.equal(Router.matchesGlob(key, "*a*a*a!"), true);
  assert.equal(Router.matchesGlob(key, "*a*a*a*!"), false, "four stars match nothing");
  // `?` is exactly one character.
  assert.equal(Router.matchesGlob("abc", "a?c"), true);
  assert.equal(Router.matchesGlob("ac", "a?c"), false);
  assert.equal(Router.matchesGlob("abbc", "a?c"), false);
  // `*` is any run, the empty one included; anchored to the whole key.
  assert.equal(Router.matchesGlob("claude/claude-sonnet-5-5", "claude/*"), true);
  assert.equal(Router.matchesGlob("claude/", "claude/*"), true);
  assert.equal(Router.matchesGlob("xclaude/a", "claude/*"), false);
  assert.equal(Router.matchesGlob("claude/a", "*sonnet*"), false);
  assert.equal(Router.matchesGlob("opencode/opencode-go/deepseek-v4.1-flash", "*deepseek-*-flash"), true);
  assert.equal(Router.matchesGlob("abcx", "abc"), false);
  // Case-insensitive both ways, glob trimmed.
  assert.equal(Router.matchesGlob("Claude/Opus", "  CLAUDE/op*  "), true);
  // Regex metacharacters are literal.
  assert.equal(Router.matchesGlob("a.b", "a.b"), true);
  assert.equal(Router.matchesGlob("axb", "a.b"), false);
  assert.equal(Router.matchesGlob("a+b(c)", "a+b(c)"), true);
  // More than 3 stars, more than 200 characters, or blank: nothing.
  assert.equal(Router.matchesGlob("abcd", "*a*b*c*"), false);
  assert.equal(Router.matchesGlob("abcd", "*b*c*d"), true);
  assert.equal(Router.matchesGlob("abcd", "*a*b*c"), false, "anchored at the end");
  assert.equal(Router.matchesGlob("a".repeat(201), "a".repeat(201)), false);
  assert.equal(Router.matchesGlob("x", "   "), false);
  assert.equal(Router.matchesGlob("x", null), false);
  assert.equal(Router.matchesGlob("", "*"), true);
  assert.equal(Router.matchesGlob("", "?"), false);
});

test("F3.3 SwarmBudget: spend never decreases, a stop never lifts, remaining >= 0, the ceiling stops new steps", () => {
  const limit = g.oneOf(null, undefined, 0, 1, 50, 1000, NaN, Infinity, -5);
  forAll(
    "swarm budget",
    g.tuple(limit, limit, g.array(g.oneOf("stop", "null", { tokens: 10, usd: 0.5 }, { tokens: 2000, usd: 3 }, { tokens: NaN, usd: Infinity }, { tokens: Number.MAX_VALUE, usd: null }, { tokens: -1, usd: NaN }, { tokens: Infinity, usd: 0 }), 14)),
    ([maxTokens, maxUsd, events]) => {
      const b = new Budget.SwarmBudget({ maxTokens, maxUsd });
      let last = b.snapshot();
      events.forEach((e) => {
        if (e === "stop") b.stop();
        else b.observe(e === "null" ? null : e);
        const s = b.snapshot();
        assert.ok(s.tokens >= last.tokens, "tokens never decrease");
        assert.ok((s.usd ?? 0) >= (last.usd ?? 0), "dollars never decrease");
        assert.ok(!last.stopped || s.stopped, "a stop never lifts");
        assert.equal(b.canStart(), !s.stopped);
        assert.ok(s.remainingTokens === null || s.remainingTokens >= 0);
        assert.ok(s.remainingUsd === null || s.remainingUsd >= 0);
        if (s.maxTokens !== null && s.tokens >= s.maxTokens) assert.ok(s.stopped);
        assert.ok(s.maxTokens === null || (Number.isFinite(s.maxTokens) && s.maxTokens >= 0));
        last = s;
      });
    },
    { runs: 600, seed: 0xf34 },
  );
  assert.equal(new Budget.SwarmBudget(NaN).canStart(), true, "a NaN ceiling is no ceiling");
});

test("F3.4 bandit nudges: every learned nudge is finite and in [-maxNudge, +maxNudge] ⊆ [-2, +2], whatever the outcomes", () => {
  const adversarial = g.oneOf(undefined, 0, -0, 1, 900, 120_000, 1e12, Number.MAX_VALUE, Infinity, NaN, -5);
  const outcome = g.record({
    lane: g.oneOf("a/x", "b/y", "c/z"),
    kind: g.oneOf("build", "debug", "review"),
    signal: g.oneOf("verified", "failed", "stale", "unverified", "restored", "rejected", "loop", "escalated"),
    ageDays: g.oneOf(0, 1, 30, 400, -3),
    sizeBucket: g.oneOf(undefined, "small", "medium", "large", "huge"),
    durationMs: adversarial,
    costUsd: adversarial,
    tokens: adversarial,
  });
  const opts = g.record({ maxNudge: g.oneOf(undefined, 0, 1, 2, 5, -1, NaN, Infinity), halfLifeDays: g.oneOf(undefined, 45, 0, -1, NaN, Infinity), explore: g.oneOf(undefined, 0, 1, 100), minSamples: g.oneOf(undefined, 0, 3, 6) });
  forAll(
    "nudge bounds",
    g.tuple(g.array(outcome, 40), opts),
    ([raw, o]) => {
      const outcomes = raw.map((r) => ({ ...r, at: new Date(NOW - r.ageDays * 86_400_000).toISOString() }));
      const options = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
      const table = Track.trackTable(outcomes, NOW, options);
      const cap = Math.min(Track.MAX_NUDGE, Math.max(0, Number.isNaN(options.maxNudge) ? Track.MAX_NUDGE : (options.maxNudge ?? Track.MAX_NUDGE)));
      for (const s of table.values()) {
        assert.ok(Number.isFinite(s.nudge), `nudge ${s.nudge}`);
        assert.ok(Math.abs(s.nudge) <= cap + 1e-9);
        assert.ok(Number.isFinite(s.rate) && s.rate >= 0 && s.rate <= 1);
        assert.ok(s.efficiency === undefined || Number.isFinite(s.efficiency));
      }
      for (const v of Track.nudgesOf(table).values()) assert.ok(Number.isFinite(v.nudge) && Math.abs(v.nudge) <= 2);
    },
    { runs: 500, seed: 0xf35 },
  );
});

test("F3.5 the router's track points stay in [-2, +2] and every score is finite, even with a NaN/Infinity nudge table", () => {
  const providers = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet", thinking: [], defaultThinking: null, isDefault: true, selectable: true }] },
    { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.2-sol", label: "Sol", thinking: [], defaultThinking: null, isDefault: true, selectable: true }] },
  ];
  const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [] };
  exhaustive("hand-edited nudges", product([NaN, Infinity, -Infinity, 1e9, -1e9, 2.5, -0], TASK_KINDS), ([nudge, kind]) => {
    const track = new Map([
      [`claude/claude-sonnet-5-5|${kind}`, { nudge, reason: "r" }],
      [`codex/gpt-6.2-sol|${kind}`, { nudge: -nudge, reason: "r" }],
    ]);
    const result = Router.route(providers, [], prefs, { kind, now: NOW, track });
    for (const p of result.ranked) {
      assert.ok(Number.isFinite(p.score));
      for (const part of p.scoreParts) if (part.key === "track") assert.ok(part.points >= -2 && part.points <= 2);
    }
    for (let i = 1; i < result.ranked.length; i++) assert.ok(result.ranked[i - 1].score >= result.ranked[i].score);
  });
});

test("F3.6 spendAllows is a lattice: free ⊆ cheap ⊆ any, and plan/free lanes pass every policy (exhaustive)", () => {
  const classes = ["free", "cheap", "paid", "plan"];
  const policies = ["free", "cheap", "any"];
  exhaustive("spend lattice", classes, (cls) => {
    const allowed = policies.map((p) => Prices.spendAllows(cls, p));
    assert.ok(!allowed[0] || allowed[1], "free ⊆ cheap");
    assert.ok(!allowed[1] || allowed[2], "cheap ⊆ any");
    assert.equal(allowed[2], true);
    if (cls === "plan" || cls === "free") assert.deepEqual(allowed, [true, true, true]);
    if (cls === "paid") assert.deepEqual(allowed, [false, false, true]);
    assert.equal(Prices.spendAllows(cls), Prices.spendAllows(cls, "cheap"), "cheap is the default");
  });
  // costClass lands in the four classes for every price-table model and nasty id.
  for (const id of [...Object.keys(Prices.OPENCODE_PRICES), ...NASTY]) assert.ok(classes.includes(Prices.costClass("opencode", id)));
});

test("F3.7 Rule of Two: the taint lattice only grows; once a leg is held it is never dropped (exhaustive 2^3 × 2^3 × 3!)", () => {
  const legs = Taint.LEGS;
  const subsets = Array.from({ length: 8 }, (_, m) => legs.filter((_, i) => (m >> i) & 1));
  const hit = (leg, tag) => ({ leg, did: `did ${leg} ${tag}`, will: `will ${leg} ${tag}` });
  exhaustive("addLegs monotone", product(subsets, subsets), ([haveLegs, addLegs]) => {
    const have = Object.fromEntries(haveLegs.map((l) => [l, { at: "t0", what: `old ${l}` }]));
    const { legs: next, changed } = Taint.addLegs(have, addLegs.map((l) => hit(l, "x")), "t1");
    for (const l of haveLegs) assert.deepEqual(next[l], have[l], "a held leg keeps its first reason");
    for (const l of legs) assert.equal(!!next[l], haveLegs.includes(l) || addLegs.includes(l));
    assert.equal(changed, addLegs.some((l) => !haveLegs.includes(l)));
    assert.equal(Taint.addLegs(next, addLegs.map((l) => hit(l, "y")), "t2").changed, false, "re-adding is a no-op");
    if (Taint.fullOf(have)) assert.ok(Taint.fullOf(next), "full stays full");
    const v = Taint.third(have, addLegs.map((l) => hit(l, "z")));
    if (v) {
      assert.ok(legs.every((l) => haveLegs.includes(l) || addLegs.includes(l)), "a verdict needs all three legs");
      assert.equal(v.legs.length, 2);
      assert.ok(!v.legs.includes(v.third) && addLegs.includes(v.third));
    } else if (!Taint.fullOf(have)) assert.ok(!legs.every((l) => haveLegs.includes(l) || addLegs.includes(l)) || addLegs.length === 0);
  });
  // Any order of any actions: legs never shrink along the way.
  forAll(
    "taint sequence",
    g.array(g.array(g.oneOf(...legs), 3), 12),
    (steps) => {
      let have = {};
      for (const [i, step] of steps.entries()) {
        const before = legs.filter((l) => have[l]);
        have = Taint.addLegs(have, step.map((l) => hit(l, i)), `t${i}`).legs;
        assert.ok(before.every((l) => have[l]));
      }
    },
    { runs: 400, seed: 0xf37 },
  );
});

// ── F4 DAG soundness (shared/dag.ts, plan.wavesOf, plan.needsCycle) ────────────────────────────

/** Brute-force reachability over `needs` (i → d means i waits for d), ignoring invalid needs; self-loops optional. */
function closure(steps, withSelf) {
  const n = steps.length;
  const reach = Array.from({ length: n }, () => new Array(n).fill(false));
  for (let i = 0; i < n; i++) {
    const stack = steps[i].needs.filter((d) => Number.isInteger(d) && d >= 0 && d < n && (withSelf || d !== i));
    while (stack.length) {
      const d = stack.pop();
      if (reach[i][d]) continue;
      reach[i][d] = true;
      for (const e of steps[d].needs) if (Number.isInteger(e) && e >= 0 && e < n && (withSelf || e !== d)) stack.push(e);
    }
  }
  return reach;
}

/** Checks every DAG law on one graph; returns true when it was acyclic (self-loops ignored, as buildDag does). */
function checkGraph(steps) {
  const n = steps.length;
  const reach = closure(steps, false);
  const onCycle = (i) => reach[i][i];
  const cyclic = steps.some((_, i) => onCycle(i));
  const dag = Dag.buildDag(steps);
  const waves = Plan.wavesOf(steps);
  assert.equal(waves.length, n);
  assert.ok(waves.every((w) => Number.isInteger(w) && w >= 1 && w <= n));
  // needsCycle counts a self-wait as a circle (a step that waits for itself never starts).
  const selfReach = closure(steps, true);
  assert.deepEqual(Plan.needsCycle(steps), [...Array(n).keys()].filter((i) => selfReach[i][i]));
  const edges = steps.flatMap((s, v) => [...new Set(s.needs)].filter((u) => Number.isInteger(u) && u >= 0 && u < n && u !== v).map((u) => [u, v]));
  if (!cyclic) {
    assert.equal(dag.cycle, null);
    assert.deepEqual([...dag.order].sort((a, b) => a - b), [...Array(n).keys()], "order is a permutation");
    const pos = new Map(dag.order.map((x, i) => [x, i]));
    for (const [u, v] of edges) {
      assert.ok(pos.get(u) < pos.get(v), `topo ${u}->${v}`);
      assert.ok(waves[u] < waves[v], `waves ${u}->${v}`);
    }
    assert.deepEqual(Dag.topoOrder(steps), dag.order);
  } else {
    assert.ok(dag.cycle && dag.cycle.length >= 1, "a cyclic graph names a cycle");
    // The cycle is genuine: each node waits for the next one, and the last for the first.
    dag.cycle.forEach((x, i) => {
      const next = dag.cycle[(i + 1) % dag.cycle.length];
      assert.ok(dag.nodes[x].needs.includes(next), `cycle edge ${x}->${next}`);
      assert.ok(onCycle(x));
    });
    assert.throws(() => Dag.topoOrder(steps), Dag.DagCycleError);
    // Kahn's order holds exactly the nodes that reach no cycle.
    const inOrder = new Set(dag.order);
    for (let i = 0; i < n; i++) {
      const blocked = onCycle(i) || [...Array(n).keys()].some((d) => reach[i][d] && onCycle(d));
      assert.equal(inOrder.has(i), !blocked, `order membership ${i}`);
    }
  }
  assert.ok(Dag.criticalWeights(steps).every((w) => Number.isFinite(w) && w >= 1));
  return !cyclic;
}

test("F4.1 DAG soundness, exhaustive: every digraph on n <= 4 nodes, self-loops included (2^16 + 2^9 + 2^4 + 2 graphs)", () => {
  let graphs = 0;
  let acyclic = 0;
  for (let n = 0; n <= 4; n++) {
    const bits = n * n;
    for (let mask = 0; mask < 2 ** bits; mask++) {
      const steps = Array.from({ length: n }, (_, i) => ({ needs: [...Array(n).keys()].filter((j) => (mask >> (i * n + j)) & 1), files: [] }));
      if (checkGraph(steps)) acyclic++;
      graphs++;
    }
  }
  assert.equal(graphs, 1 + 2 + 16 + 512 + 65536);
  // Self-loops don't make a graph cyclic for buildDag; acyclic labelled digraphs on 4 nodes: 543 × 2^4 self-loop masks.
  assert.equal(acyclic, 1 + 1 * 2 + 3 * 4 + 25 * 8 + 543 * 16);
});

test("F4.2 DAG soundness, property: graphs up to 12 nodes with self-loops, duplicates, junk needs, diamonds and cycles", () => {
  const junk = g.oneOf(-1, 12, 99, 0.5, NaN, Infinity, -0);
  const graphGen = g.map(g.tuple(g.nat(11), g.array(g.array(g.nat(11), 6), 12), g.array(g.array(junk, 2), 12), g.bool()), ([n0, raw, junks, dense]) =>
    Array.from({ length: n0 + 1 }, (_, i) => ({
      needs: [...(raw[i] ?? []).map((d) => (dense ? d : d % (n0 + 1))), ...(junks[i] ?? [])],
      files: [`f${i % 3}`],
      minutes: (i % 4) + 1,
    })),
  );
  forAll("dag soundness", graphGen, (steps) => void checkGraph(steps), { runs: 1500, seed: 0xf42 });
  // Named shapes on 12 nodes: a chain, a diamond lattice, the complete DAG, a full ring, a ring with a tail.
  const n = 12;
  const shapes = {
    chain: Array.from({ length: n }, (_, i) => ({ needs: i ? [i - 1] : [] })),
    diamond: Array.from({ length: n }, (_, i) => ({ needs: i === 0 ? [] : i === n - 1 ? [...Array(n - 2).keys()].map((k) => k + 1) : [0] })),
    complete: Array.from({ length: n }, (_, i) => ({ needs: [...Array(i).keys()] })),
    ring: Array.from({ length: n }, (_, i) => ({ needs: [(i + 1) % n] })),
    tail: Array.from({ length: n }, (_, i) => ({ needs: i < 4 ? [(i + 1) % 4] : [i - 1] })),
    selfOnly: Array.from({ length: n }, (_, i) => ({ needs: [i, i, i] })),
  };
  for (const [name, steps] of Object.entries(shapes)) {
    const acyclic = checkGraph(steps.map((s) => ({ ...s, files: [] })));
    assert.equal(acyclic, !["ring", "tail"].includes(name), name);
  }
  assert.deepEqual(Plan.wavesOf(shapes.chain), [...Array(n).keys()].map((i) => i + 1));
  assert.equal(Math.max(...Plan.wavesOf(shapes.complete)), n);
});

test("F4.3 schedulers terminate and respect the graph: planBatches partitions, rollingSchedule ends every started step", () => {
  const graphGen = g.map(g.tuple(g.nat(9), g.array(g.array(g.nat(9), 3), 10), g.array(g.oneOf(0, 1, 2.5, 7, NaN, Infinity, -3), 10), g.oneOf(1, 2, 3, NaN, Infinity, 0, -1)), ([n0, raw, dur, cap]) => ({
    steps: Array.from({ length: n0 + 1 }, (_, i) => ({ needs: (raw[i] ?? []).map((d) => d % (n0 + 1)), files: [`f${i % 4}`] })),
    dur,
    cap,
  }));
  forAll(
    "schedulers",
    graphGen,
    ({ steps, dur, cap }) => {
      const batches = Plan.planBatches(steps, cap);
      assert.deepEqual(batches.flat().sort((a, b) => a - b), [...steps.keys()]);
      assert.ok(batches.every((b) => b.length >= 1));
      const s = Plan.rollingSchedule(steps, cap, dur);
      for (let i = 0; i < steps.length; i++) assert.equal(s.start[i] === null, s.end[i] === null);
      assert.ok(!Number.isNaN(s.makespan));
    },
    { runs: 500, seed: 0xf43 },
  );
});

// ── F5 Security non-bypass ─────────────────────────────────────────────────────────────────────

const cheapId = Object.entries(Prices.OPENCODE_PRICES).find(([, [i, o]]) => (i > 0 || o > 0) && i <= Prices.CHEAP_MAX[0] && o <= Prices.CHEAP_MAX[1])?.[0];
const paidId = Object.entries(Prices.OPENCODE_PRICES).find(([, [i, o]]) => i > Prices.CHEAP_MAX[0] || o > Prices.CHEAP_MAX[1])?.[0] ?? "opencode-go/unknown-big";
const ocModel = g.record({
  id: g.oneOf(paidId, cheapId ?? paidId, "opencode/deepseek-v4.1-flash-free", "opencode-go/deepseek-v4.1-flash", "opencode/mystery-model", "claude-sonnet-5-5", "gpt-6.2-sol"),
  label: g.oneOf("", "Big", "Flash"),
  thinking: g.array(g.oneOf("low", "medium", "high", "max"), 3),
  defaultThinking: g.oneOf(null, "medium"),
  isDefault: g.bool(),
  selectable: g.constant(true),
});
const ocProvider = g.record({ provider: g.oneOf("opencode", "claude", "codex"), label: g.oneOf("OpenCode", "Claude", "Codex"), status: g.constant("ready"), enabled: g.constant(true), models: g.array(ocModel, 4) });
const fresh = (providers) => providers.map((p, pi) => ({ ...p, models: p.models.map((m, mi) => ({ ...m, id: mi === 0 ? m.id : `${m.id}-${pi}${mi}` })) }));

test("F5.1 route: a blocked lane is never ranked or picked; spend policy holds against pins, prefer, workhorses and arenas", () => {
  forAll(
    "route non-bypass",
    g.tuple(
      g.array(ocProvider, 4),
      g.record({
        spend: g.oneOf("free", "cheap", "any", undefined),
        opencode: g.oneOf("deepseek-go", "go", "all"),
        blocked: g.array(g.oneOf("claude*", "CLAUDE/*", " codex/* ", "*free*", "opencode/opencode-go/*", "*", "", "****", "nothing"), 3),
        workhorses: g.array(g.oneOf("*", "opencode/*@max", "claude/*"), 2),
        pinFirst: g.bool(),
        prefer: g.oneOf(undefined, "big", "opencode", "mystery", paidId.split("/").pop()),
        kind: g.oneOf(...TASK_KINDS),
        count: g.oneOf(1, 2, 3, NaN),
        cheap: g.bool(),
      }),
    ),
    ([raw, o]) => {
      const providers = fresh(raw);
      const all = Router.lanesOf(providers);
      const overrides = o.pinFirst && all[0] ? { [o.kind]: all[0].key } : {};
      const prefs = { strategy: "balanced", reservePct: 10, overrides, workhorses: o.workhorses, opencode: o.opencode, spend: o.spend, blocked: o.blocked };
      const r = Router.route(providers, [], prefs, { kind: o.kind, now: NOW, prefer: o.prefer, count: o.count, cheap: o.cheap });
      for (const p of [...r.ranked, ...r.picks]) {
        assert.ok(!o.blocked.some((glob) => Router.matchesGlob(p.lane.key, glob)), `blocked ${p.lane.key}`);
        assert.ok(Prices.spendAllows(Prices.costClass(p.lane.provider, p.lane.model), o.spend), `spend ${p.lane.key} under ${o.spend}`);
        assert.ok(Router.laneAllowed(p.lane, o.opencode), `scope ${p.lane.key}`);
        assert.ok(Number.isFinite(p.score));
      }
      assert.ok(r.picks.length <= Math.max(1, Number.isNaN(o.count) ? 1 : o.count), "a NaN count is one pick");
    },
    { runs: 700, seed: 0xf51 },
  );
});

test("F5.2 Always rules: a broad rule never covers a control operator, a substitution, a redirect or a second line", () => {
  const tail = g.array(g.oneOf(" build", " test", " --watch", " -- x", " ", "\t", "&", "&&", ";", "|", "||", "|&", "\n", "\r", "`id`", "$(id)", "$((1+1))", "${IFS}", ">", ">>", "<", "2>&1", "&>", "'a;b'", "\"a|b\"", "#", "x"), 6);
  const OPERATOR = /[;&|`<>\r\n]|\$\(/;
  for (const pattern of ["npm run *", "git status *", "cargo test *", "pnpm *"]) {
    forAll(
      `broad rule ${pattern}`,
      tail,
      (parts) => {
        const cmd = pattern.slice(0, -2) + parts.join("");
        if (Interrupt.ruleCovers(pattern, cmd)) assert.ok(!OPERATOR.test(cmd.trim()), `covered: ${J(cmd)}`);
      },
      { runs: 1500, seed: 0xf52 + pattern.length },
    );
  }
  // An exact rule covers exactly its own (normalized) command, and nothing destructive at all.
  forAll(
    "exact rule",
    g.tuple(FUZZ, FUZZ),
    ([a, b]) => {
      const p = Interrupt.rulePattern(a);
      if (p.endsWith(" *")) return;
      if (Interrupt.ruleCovers(p, b)) assert.equal(Interrupt.rulePattern(b), p);
    },
    { runs: 800, seed: 0xf53 },
  );
  for (const cmd of ["rm -rf dist", "git reset --hard", "git push --force", "npm run x\nrm -rf /"]) assert.equal(Interrupt.ruleCovers(Interrupt.rulePattern(cmd), cmd), false, cmd);
  // A broad pattern Faro offers never carries an operator itself.
  forAll("broadPattern clean", FUZZ, (c) => {
    const p = Interrupt.broadPattern(`npm run ${c}`);
    if (p) assert.ok(!OPERATOR.test(p.slice(0, -2)) && !/[$`(]/.test(p));
  }, { runs: 800, seed: 0xf54 });
});

test("F5.3 containment: realUnder refuses `..`, sibling prefixes, other roots and symlinks out; ownFilesOnly refuses siblings", async () => {
  const base = await mkdtemp(join(tmpdir(), "faro-inv-"));
  after(() => rm(base, { recursive: true, force: true }));
  const rootDir = join(base, "root");
  await mkdir(join(rootDir, "sub"), { recursive: true });
  await mkdir(join(base, "root-evil"), { recursive: true });
  await writeFile(join(rootDir, "sub", "a.txt"), "x");
  const outside = ["../x", "../root-evil/a", "sub/../../x", "..", join(base, "root-evil", "a"), process.platform === "win32" ? "D:\\x" : "/etc/passwd", "sub/../../root-evil"];
  for (const p of outside) assert.equal(await Trust.realUnder(rootDir, p), null, p);
  for (const p of ["", ".", "sub", "sub/a.txt", "sub/../sub/a.txt", "new/file.txt", "sub/./a.txt"]) assert.notEqual(await Trust.realUnder(rootDir, p), null, p);
  // A symlinked folder inside the root that points out of it is outside (skipped where links need privileges).
  let linked = false;
  try {
    await symlink(join(base, "root-evil"), join(rootDir, "link"), "junction");
    linked = true;
  } catch {
    // no symlink privilege on this runner
  }
  if (linked) {
    assert.equal(await Trust.realUnder(rootDir, "link/a"), null);
    assert.equal(await Trust.realUnder(rootDir, "link"), null);
  }
  // Prefix containment needs a separator: "/repo/out-evil" is not inside "/repo/out".
  forAll(
    "ownFilesOnly prefix",
    g.tuple(g.oneOf("/repo/out", "C:\\repo\\out", "/repo/out/"), g.oneOf("-evil", "x", ".bak", "/a", "\\a", "", "/a/b")),
    ([made, rest]) => {
      const path = made.replace(/[\\/]+$/, "") + rest;
      const inside = rest === "" || rest.startsWith("/") || rest.startsWith("\\");
      assert.equal(Interrupt.ownFilesOnly([path], new Set([made])), inside, path);
    },
    { runs: 200, seed: 0xf55 },
  );
});

test("F5.4 redaction: a secret of every known shape, anywhere in random text, never survives redactSecrets or clipText", () => {
  const secrets = g.oneOf(
    "sk-ant-api03-AbCdEf0123456789xyzXYZ",
    "ghp_0123456789abcdefghijABCDEFGHIJ",
    "AKIAABCDEFGHIJKLMNOP",
    "AIzaSyA0123456789abcdefghijklmnopqrstu",
    "xoxb-0123456789-abcdefghij",
    "glpat-abcdefghij0123456789",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  );
  forAll(
    "no secret survives",
    g.tuple(FUZZ, secrets, FUZZ),
    ([a, secret, b]) => {
      const text = `${a} ${secret} ${b}`;
      assert.ok(!Redact.redactSecrets(text).includes(secret));
      assert.ok(!Memory.clipText(text, 400).includes(secret));
    },
    { runs: 600, seed: 0xf56 },
  );
});

// ── F6 Symmetry & conservation ─────────────────────────────────────────────────────────────────

const lcs = (a, b) => {
  const t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  return t[0][0];
};

test("F6.1 conflicts: markDiff is symmetric and irreflexive, and its matches are a longest common subsequence (exhaustive)", () => {
  const alphabet = ["x", "y", "z", ""];
  const seqs = [[]];
  for (let len = 1; len <= 4; len++) for (let m = 0; m < alphabet.length ** len; m++) seqs.push(Array.from({ length: len }, (_, k) => alphabet[Math.floor(m / alphabet.length ** k) % alphabet.length]));
  const count = exhaustive("markDiff symmetric", product(seqs, seqs), ([a, b]) => {
    const [da, db] = Conflicts.markDiff(a, b);
    const [eb, ea] = Conflicts.markDiff(b, a);
    assert.deepEqual(ea, da, "a's marks don't depend on which side came first");
    assert.deepEqual(eb, db);
    const kept = (xs, ds) => xs.filter((l, i) => l.trim() && !ds[i]);
    assert.deepEqual(kept(a, da), kept(b, db), "the unmarked lines are a common subsequence");
    const nb = (xs) => xs.filter((l) => l.trim());
    assert.ok(kept(a, da).length >= lcs(a, b) - (a.length - nb(a).length) && kept(a, da).length <= lcs(nb(a), nb(b)));
    a.forEach((l, i) => !l.trim() && assert.equal(da[i], false, "blank lines are never marked"));
  });
  assert.equal(count, 341 * 341);
  exhaustive("markDiff irreflexive", seqs, (a) => assert.ok(Conflicts.markDiff(a, a).every((side) => side.every((x) => x === false))));
});

test("F6.2 conflicts: swapRegion is an involution and agrees with parsing the file with its sides exchanged", () => {
  const side = g.array(g.oneOf("x", "y", "z", "", "  w", "TOKEN=abc"), 8);
  forAll(
    "swap",
    g.tuple(g.array(g.oneOf("top", "", "mid"), 4), side, g.oneOf(null, ["base"], ["b1", "b2"]), side, g.array(g.oneOf("end", ""), 4)),
    ([before, a, base, b, afterLines]) => {
      const text = (x, y) => [...before, "<<<<<<< ours", ...x, ...(base ? ["||||||| base", ...base] : []), "=======", ...y, ">>>>>>> theirs", ...afterLines].join("\n");
      const one = Conflicts.parseConflicts(text(a, b));
      const two = Conflicts.parseConflicts(text(b, a));
      assert.ok(one.ok && two.ok);
      assert.deepEqual(Conflicts.swapRegion(Conflicts.swapRegion(one.regions[0])), one.regions[0]);
      assert.deepEqual(Conflicts.swapRegion(one.regions[0]), two.regions[0], "the answer is the same whichever way git was asked");
      const hunks = { status: "regions", regions: one.regions };
      assert.deepEqual(Conflicts.swapHunks(Conflicts.swapHunks(hunks)), hunks);
    },
    { runs: 600, seed: 0xf62 },
  );
  for (const by of ["a", "b"]) {
    const h = { status: "deleted", deletedBy: by };
    assert.deepEqual(Conflicts.swapHunks(Conflicts.swapHunks(h)), h);
    assert.notEqual(Conflicts.swapHunks(h).deletedBy, by);
  }
});

test("F6.3 symmetric relations: overlapPaths, stepsClash, pairKey, jaccard and closeness", () => {
  const paths = g.array(g.oneOf("src", "src/a.ts", "SRC/A.TS", "./src/", "lib", "lib/b.ts", "", "src//a.ts"), 3);
  forAll(
    "symmetry",
    g.tuple(paths, paths, g.string("abc ", 6), g.string("abc ", 6), g.bool()),
    ([a, b, x, y, strict]) => {
      assert.equal(Plan.overlapPaths(a, b), Plan.overlapPaths(b, a));
      assert.equal(Plan.stepsClash({ files: a }, { files: b }, strict), Plan.stepsClash({ files: b }, { files: a }, strict));
      assert.equal(Util.pairKey(x, y), Util.pairKey(y, x));
      const ta = House.tokenize(`${x} ${a.join(" ")}`);
      const tb = House.tokenize(`${y} ${b.join(" ")}`);
      assert.equal(House.closeness(ta, tb), House.closeness(tb, ta));
      const sa = new Set(a);
      const sb = new Set(b);
      const jab = House.jaccard(sa, sb);
      assert.equal(jab, House.jaccard(sb, sa));
      assert.ok(jab >= 0 && jab <= 1);
      if (sa.size) assert.equal(House.jaccard(sa, sa), 1);
    },
    { runs: 600, seed: 0xf63 },
  );
});

test("F6.4 queue: capacity is conserved; a finished turn sends exactly the head or pauses; moveItem is a permutation", () => {
  forAll(
    "queue conservation",
    g.tuple(g.array(g.string("abc", 4), 6), g.oneOf(null, "p"), g.oneOf("completed", "failed", "canceled"), g.bool()),
    ([items, paused, outcome, asks]) => {
      const q = Queue.readQueue({ [Contracts.QUEUE_META]: { items, paused } });
      assert.ok(q.items.length <= Queue.QUEUE_MAX);
      const { next, send } = Queue.afterTurn(q, outcome, asks);
      assert.equal(next.items.length + (send === null ? 0 : 1), q.items.length, "no item is lost or invented");
      if (send !== null) {
        assert.equal(send, q.items[0]);
        assert.deepEqual(next.items, q.items.slice(1));
        assert.equal(next.paused, null);
      }
      if (q.paused) assert.equal(send, null);
    },
    { runs: 600, seed: 0xf64 },
  );
  forAll(
    "moveItem permutation",
    g.tuple(g.array(g.nat(9), 8), g.oneOf(...NUMS, 2, 3, 7), g.oneOf(...NUMS, 2, 3, 7)),
    ([items, from, to]) => {
      const moved = Queue.moveItem(items, from, to);
      assert.deepEqual([...moved].sort(), [...items].sort());
      const valid = Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= 0 && from < items.length && to < items.length;
      if (!valid) assert.deepEqual(moved, items, "an index that isn't one leaves the list as it was");
      else assert.equal(moved[to], items[from]);
    },
    { runs: 600, seed: 0xf65 },
  );
});

test("F6.5 hunks: changeHunks are ordered, non-overlapping, separated and cover every changed line exactly once", () => {
  const kindGen = g.oneOf("add", "del", "ctx", "hunk", "meta");
  forAll(
    "hunks",
    g.tuple(g.array(kindGen, 30), g.oneOf("src/a.ts", ".\\src\\a.ts", "./src/a.ts", "")),
    ([kinds, path]) => {
      const lines = kinds.map((kind, i) => ({ text: `${kind === "add" ? "+" : kind === "del" ? "-" : " "}l${i}`, kind, oldNo: kind === "add" ? null : i + 1, newNo: kind === "del" ? null : i + 1 }));
      const hunks = Hunks.changeHunks(path, lines);
      const covered = new Array(lines.length).fill(0);
      hunks.forEach((h, k) => {
        assert.equal(h.n, k + 1);
        assert.ok(h.from <= h.to);
        assert.equal(h.plus + h.minus, h.to - h.from + 1);
        if (k > 0) assert.ok(hunks[k - 1].to + 1 < h.from, "two hunks never touch");
        for (let i = h.from; i <= h.to; i++) covered[i]++;
      });
      lines.forEach((l, i) => assert.equal(covered[i], l.kind === "add" || l.kind === "del" ? 1 : 0));
      assert.deepEqual(Hunks.changeHunks(path, lines), hunks, "deterministic keys");
      if (path) assert.ok(hunks.every((h) => h.key.startsWith("src/a.ts|")), "one key on every platform");
    },
    { runs: 800, seed: 0xf66 },
  );
  forAll(
    "afterSend bound",
    g.tuple(g.array(g.tuple(g.string("abcdef", 3), g.oneOf("keep", "sent", undefined)), 20), g.array(g.string("abcdef", 3), 10), g.nat(25)),
    ([pairs, queued, cap]) => {
      const out = Hunks.afterSend(Object.fromEntries(pairs), queued, cap);
      assert.ok(Object.keys(out).length <= cap);
      assert.ok(Object.values(out).every((v) => v === "keep" || v === "sent"));
    },
    { runs: 400, seed: 0xf67 },
  );
});

// ── F7 Linear time on giant inputs (ReDoS regressions) ─────────────────────────────────────────

/** Milliseconds for one call; generous bounds so a slow CI runner still passes, a quadratic regex never does. */
const ms = (f) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

test("F7.1 giant inputs stay linear: the five quadratic regexes found by fuzzing are gone", () => {
  const N = 120_000;
  const cases = {
    // Each took 6-15 s at this size before its fix (quadratic); each takes a few ms now.
    "commandParts on a run of spaces": () => Interrupt.commandParts(`a${" ".repeat(N)}b`),
    "broadPattern on a run of tabs": () => Interrupt.broadPattern(`npm run${"\t".repeat(N)}x`),
    "redactSecrets on a dotted run": () => Redact.redactSecrets(`eyJ${"a.".repeat(N / 2)}`),
    "compressCheckOutput on a whitespace line": () => Compress.compressCheckOutput(`${" \t".repeat(N / 2)}!`),
    "parseAny on blank lines": () => Problems.parseAny("\n".repeat(N)),
    "parseAny on carriage returns": () => Problems.parseAny("\r".repeat(N)),
    "guessDialect on blank lines": () => Twice.guessDialect("\n".repeat(N)),
  };
  for (const [name, f] of Object.entries(cases)) assert.ok(ms(f) < 1500, `${name} is superlinear again`);
  // And every total function survives 200 KB of each adversarial shape without throwing.
  for (const s of ["x".repeat(200_000), "\n".repeat(200_000), "😀".repeat(50_000), "\ud800".repeat(100_000)]) {
    for (const name of ["redact.redactSecrets", "token.estimateTokens", "plan.planTasks", "compress.compressCheckOutput", "problems.parseAny", "conflicts.parseConflicts", "util.squash", "plan.planPath"]) TOTAL[name](s);
  }
});

// ── Regressions: the exact counterexamples found here, fixed in shared/* ──────────────────────

test("Regression: planPath was not idempotent (trailing space left behind a stripped slash)", () => {
  for (const p of ["r /", ":\r\\", "./ a.ts", "a/ /", "src/a.ts /"]) assert.equal(Plan.planPath(Plan.planPath(p)), Plan.planPath(p), J(p));
  assert.equal(Plan.planPath("src/a.ts /"), Plan.planPath("src/a.ts"));
});

test("Regression: clipText/cleanRecord were not idempotent (an eaten ellipsis, a 40-char cut, a trailing space)", () => {
  const a = "secret:\r".repeat(8);
  assert.equal(Memory.clipText(Memory.clipText(a, 40), 40), Memory.clipText(a, 40));
  const aws = `${"x".repeat(74)}-aws:${"Z".repeat(45)}!`;
  assert.equal(Memory.clipText(Memory.clipText(aws, 120), 120), Memory.clipText(aws, 120));
  const r = Memory.cleanRecord({ kind: "said", project: "p", files: [`${"a".repeat(199)} b`], at: "2026-01-01T00:00:00Z" });
  assert.equal(r.files[0], "a".repeat(199));
  assert.deepEqual(Memory.cleanRecord(r), r);
});

test("Regression: a 1e308 duration made every bandit nudge NaN, and NaN reached the router's score", () => {
  const outs = [];
  for (const lane of ["a/x", "b/y"]) for (let i = 0; i < 10; i++) outs.push({ at: new Date(NOW - 1000).toISOString(), lane, kind: "build", signal: "verified", durationMs: lane === "a/x" ? 1e308 : 1000 });
  for (const s of Track.trackTable(outs, NOW).values()) assert.ok(Number.isFinite(s.nudge));
  for (const s of Track.trackTable(outs, NOW, { maxNudge: NaN }).values()) assert.ok(Number.isFinite(s.nudge));
  for (const s of Track.trackTable(outs.map((o) => ({ ...o, at: new Date(NOW).toISOString() })), NOW, { halfLifeDays: 0 }).values()) assert.ok(Number.isFinite(s.rate));
});

test("Regression: a broad Always rule covered a trailing &, ;, | or && (background job, dangling pipe)", () => {
  for (const c of ["npm run build &", "npm run build ;", "npm run build |", "npm run build |&", "npm run build ;;", "npm run build && "]) assert.equal(Interrupt.ruleCovers("npm run *", c), false, c);
  assert.equal(Interrupt.ruleCovers("npm run *", "npm run build"), true);
  assert.equal(Interrupt.ruleCovers("npm run *", "npm run test -- --watch"), true);
  // The rule Faro offers never carries an operator glued to its words (it could never match).
  for (const c of ["npm run> x y", "npm run>out x", "npm run<in x"]) assert.equal(Interrupt.broadPattern(c), null, c);
  assert.equal(Interrupt.broadPattern("npm run build > out.log"), "npm run *");
});

test("Regression: wavesOf/needsCycle threw on a fractional or NaN need; planBatches(NaN) and rollingSchedule(NaN) never ended", () => {
  assert.deepEqual(Plan.wavesOf([{ needs: [0.5] }, { needs: [NaN, 0] }]), [1, 2]);
  assert.deepEqual(Plan.needsCycle([{ needs: [0.5, NaN, Infinity] }]), []);
  assert.deepEqual(Plan.planBatches([{ needs: [], files: [] }, { needs: [], files: [] }], NaN), [[0], [1]]);
  const s = Plan.rollingSchedule([{ needs: [], files: [] }, { needs: [0], files: [] }], 1, [NaN, 2]);
  assert.deepEqual(s.end, [0, 2]);
});

test("Regression: a route count of NaN returned every lane", () => {
  const providers = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet", thinking: [], defaultThinking: null, isDefault: true, selectable: true }, { id: "claude-haiku-5-5", label: "Haiku", thinking: [], defaultThinking: null, isDefault: false, selectable: true }] },
  ];
  const r = Router.route(providers, [], { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [] }, { kind: "build", now: NOW, count: NaN });
  assert.equal(r.picks.length, 1);
});

test("Regression: conflict highlights depended on which side git listed first", () => {
  assert.deepEqual(Conflicts.markDiff(["y", "x"], ["x", "y"]), Conflicts.markDiff(["x", "y"], ["y", "x"]).reverse());
});

test("Regression: moveItem moved on a NaN or fractional index; cleanHashes counted __proto__; a note's path changed on read-back", () => {
  assert.deepEqual(Queue.moveItem(["a", "b", "c"], NaN, 2), ["a", "b", "c"]);
  assert.deepEqual(Queue.moveItem(["a", "b", "c"], 1.5, 0), ["a", "b", "c"]);
  assert.equal(MemGuard.cleanHashes(JSON.parse('{"__proto__":"abcdef12"}')), undefined);
  const n = House.cleanNote({ path: `${"a".repeat(299)}/b`, note: "n" });
  assert.equal(House.parseStore(House.noteLine({ repo: "r", thread: "t", day: "2026-12-04", at: "x", ...n })).notes[0].path, n.path);
});

test("F3.1 / Regression (O2): completing a lone high surrogate never drops estimateTokens", () => {
  // The JS scanner: no native accelerator is registered here (setTokenWasm(null) makes sure).
  // server/faro-core.wasm carries the same change from native/faro-core/src/lib.rs; once it is
  // rebuilt, tests/wasm-parity.test.mjs checks both agree on lone surrogates too.
  Token.setTokenWasm(null);
  for (const kind of ["prose", "code", "json"]) {
    for (const [open, done] of [
      ["[\ud800", "[\ud800\udc00"],
      ["\ud83d", "\ud83d\ude00"],
      ["a\ud83d", "a\ud83d\ude00"],
      ["word \ud83d", "word \ud83d\ude00 more"],
    ]) {
      const before = Token.estimateTokens(open, kind).tokens;
      const after = Token.estimateTokens(done, kind).tokens;
      assert.ok(after >= before, `${kind} ${JSON.stringify(open)}: ${before} -> ${after}`);
    }
    // A lone surrogate, high or low, is one symbol like the pair it belongs to, never a word letter.
    assert.equal(Token.estimateTokens("\ud83d", kind).tokens, Token.estimateTokens("\ud83d\ude00", kind).tokens, kind);
    assert.equal(Token.estimateTokens("\ude00", kind).tokens, 1, kind);
    // F3.1's append fuzzer on raw, possibly ill-formed UTF-16: appending never lowers the count.
    forAll(
      `append-monotone raw ${kind}`,
      g.tuple(FUZZ, g.oneOf("", "\ud800", "\udc00", "\ud800\udc00", "x\udc00", "\ud83d\ude00!")),
      ([a, b]) => assert.ok(Token.estimateTokens(a + b, kind).tokens >= Token.estimateTokens(a, kind).tokens),
      { runs: 400, seed: 0xf02 + kind.length },
    );
  }
});

// ── Counterexamples fixed outside shared/* (docs/INVARIANTS.md, O1–O5) ────────────────────────────

test("Regression (O5): afterSend with a NaN, infinite or non-positive cap stays bounded", () => {
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, "keep"]));
  for (const cap of [NaN, Infinity, -Infinity]) {
    const out = Hunks.afterSend(many, ["new"], cap);
    assert.equal(Object.keys(out).length, 200, `cap ${cap} falls back to the default 200`);
    assert.equal(out.new, "sent", "the newest key survives");
  }
  for (const cap of [0, -1, -0.5]) assert.deepEqual(Hunks.afterSend(many, ["new"], cap), {}, `cap ${cap} keeps nothing`);
  assert.equal(Object.keys(Hunks.afterSend(many, ["new"], 2.9)).length, 2, "a fractional cap floors");
});

test("Regression (O1): ownFilesOnly took `<made>/../..` for the thread's own file; absolute paths were never resolved", () => {
  {
    assert.equal(Interrupt.ownFilesOnly(["/repo/tmp/x/../../src/a.ts"], new Set(["/repo/tmp/x"])), false);
    assert.equal(Interrupt.ownFilesOnly(["/repo/out/.."], new Set(["/repo/out"])), false);
    assert.equal(Interrupt.ownFilesOnly(["C:\\repo\\tmp\\x\\..\\..\\src\\a.ts"], new Set(["C:\\repo\\tmp\\x"])), false);
    assert.equal(Interrupt.ownFilesOnly(["/repo/tmp/x/./y/../z"], new Set(["/repo/tmp/x/"])), true, "`..` that stays inside is still inside");
    assert.equal(Interrupt.ownFilesOnly(["../escape"], new Set([""])), false, "a path that climbs above its start is never owned");
    // O5: an invalid clock gives no wake instead of a RangeError.
    assert.equal(Interrupt.parseWake("in 5 min", new Date(NaN)), null);
    assert.equal(Interrupt.parseWake("tomorrow 9:00", new Date(NaN)), null);
  }
});

