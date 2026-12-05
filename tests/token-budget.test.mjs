// 1.25 Turn-1 budget: what a project code lead pays before it reads a word of the task (DISCIPLINE +
// mainNote + the routing and claim tool schemas), the fastlane brief, and the contracts the compressed
// notes and schemas must keep. Measured the way scripts/bench-micro.mjs does: JS estimateTokens,
// prose for notes, json for `name + title + description + z.toJSONSchema(input)`.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (...p) => import(pathToFileURL(join(root, ...p)).href);

const { estimateTokens, setTokenWasm } = await load("shared", "token-pack.ts");
setTokenWasm(null);
const { z } = await import("zod");
const { DISCIPLINE, FASTLANE_NOTE } = await load("server", "roles.ts");
const { mainNote, ORCHESTRATOR_NOTE } = await load("server", "plugin", "notes.ts");
const { routingTools, TOOL_WAIT_MAX_S, CHECKS_ALIAS } = await load("server", "fleet.ts");
const { claimTools, Claims } = await load("server", "claims.ts");

const prose = (text) => estimateTokens(text, "prose").tokens;
const schemaText = (tools) => tools.map((t) => [t.name, t.title ?? "", t.description, JSON.stringify(z.toJSONSchema(t.input))].filter(Boolean).join("\n")).join("\n\n");
const CLAUDE = ["claude/claude-sonnet-*", "opencode/deepseek-v4-flash"];
const longest = () => mainNote(CLAUDE, [], true, true);
const routing = () => routingTools(async () => null);
const claims = () => claimTools(new Claims());

test("Turn-1 lead overhead is under 1350 tokens", () => {
  const tools = estimateTokens(schemaText(routing()), "json").tokens + estimateTokens(schemaText(claims()), "json").tokens;
  const notes = prose(DISCIPLINE) + prose(longest());
  console.log(`token-budget: ${JSON.stringify({ discipline: prose(DISCIPLINE), mainNote: prose(longest()), tools, total: notes + tools })}`);
  assert.ok(tools <= 620, `tool schemas ${tools}`);
  assert.ok(notes + tools < 1350, `Turn-1 overhead ${notes + tools}`);
  // Every mainNote variant stays at or under the longest one's budget.
  for (const horses of [CLAUDE, ["codex*/gpt-6.1-sol"], []])
    for (const auto of [false, true]) for (const inspect of [false, true]) assert.ok(prose(mainNote(horses, [], auto, inspect)) <= 485, `${horses} ${auto} ${inspect}`);
  assert.ok(prose(DISCIPLINE) <= 225);
  assert.ok(prose(ORCHESTRATOR_NOTE) <= 235);
});

test("the fastlane brief is under 60 tokens", () => {
  assert.ok(prose(FASTLANE_NOTE) < 60, `fastlane ${prose(FASTLANE_NOTE)}`);
});

test("DISCIPLINE keeps every rule and output marker", () => {
  for (const needle of [
    "one line",
    "smallest change",
    "touch nothing else",
    "`/tmp`",
    "stop",
    "Prototype",
    "taste",
    "push, delete, publish, migrate or pay",
    "root causes",
    "two failed fixes",
    "(measured)",
    "(inferred)",
    "(guess)",
    "diff",
    "wrong",
    "type, test, lint or script",
    "search first",
    "«A) …»",
    "«B) …»",
    "(recommended)",
    "«Assumes: …»",
    "«Not covered: …»",
    "«Sure: …»",
    "«Unsure: … To be sure I'd need: …»",
    "«Guessing: …»",
    "user's language",
    "«Next: …»",
  ])
    assert.ok(DISCIPLINE.includes(needle), needle);
});

test("mainNote keeps its contracts in every variant", () => {
  for (const auto of [false, true])
    for (const inspect of [false, true]) {
      const note = mainNote(CLAUDE, [], auto, inspect);
      assert.ok(note.includes('`model: "haiku"`'), "the Haiku hint with a Claude workhorse");
      assert.doesNotMatch(mainNote(CLAUDE, ["*haiku*"], auto, inspect), /haiku/, "never when Haiku is blocked");
      assert.doesNotMatch(mainNote(["codex*/gpt-6.1-sol"], [], auto, inspect), /haiku/, "never without a Claude workhorse");
      assert.match(note, /`kind: plan`, `debug` or `review`/);
      if (auto) {
        assert.match(note, /Faro starts the checks track for you/);
        assert.match(note, /`agent: "checks"`/);
      } else assert.doesNotMatch(note, /agent: "checks"/);
      if (inspect) assert.match(note, /faro_inspect.*\{ ops: \[\.\.\.\] \}/);
      else assert.doesNotMatch(note, /faro_inspect/);
      for (const needle of ["faro_delegate", "faro_result", `${TOOL_WAIT_MAX_S} s`, "`kind: review`", "ten findings", "~3 min", "can't see this chat", "standard algorithm", "placeholder", "design skill", "faro_council", "faro_claim", "faro_board"])
        assert.ok(note.includes(needle), `${needle} (auto=${auto}, inspect=${inspect})`);
    }
});

test("ORCHESTRATOR_NOTE keeps its three loops, ideas and cross-lab review", () => {
  for (const needle of ["Gate (loop 1)", "`retry_of`", "Strikes (loop 2)", "escalates at two", "Rules (loop 3)", "`faro_note`", "`kind: explore`", "free model", "`kind: review`", "`avoid`"])
    assert.ok(ORCHESTRATOR_NOTE.includes(needle), needle);
});

test("the compressed tool schemas keep names, fields and bounds", () => {
  const council = routingTools(async () => null, async () => ({ chairId: "c", members: [] }));
  const all = Object.fromEntries([...council, ...claims()].map((t) => [t.name, z.toJSONSchema(t.input)]));
  assert.deepEqual(Object.keys(all).sort(), ["faro_board", "faro_claim", "faro_council", "faro_delegate", "faro_result", "faro_route"]);
  const props = (name) => all[name].properties;
  assert.deepEqual(Object.keys(props("faro_route")), ["task", "kind", "avoid", "attempt", "escalate"]);
  assert.deepEqual(Object.keys(props("faro_delegate")), ["task", "title", "kind", "model", "avoid", "attempt", "escalate", "wait", "wait_seconds"]);
  assert.deepEqual(Object.keys(props("faro_result")), ["agent", "wait_seconds"]);
  assert.deepEqual(Object.keys(props("faro_council")), ["question", "members", "wait", "wait_seconds"]);
  assert.deepEqual(Object.keys(props("faro_claim")), ["files", "release"]);
  assert.deepEqual(Object.keys(props("faro_board")), []);
  for (const tool of ["faro_route", "faro_delegate"]) {
    assert.equal(props(tool).task.maxLength, 32_000);
    assert.equal(props(tool).avoid.maxItems, 16);
    assert.equal(props(tool).avoid.items.maxLength, 80);
    assert.deepEqual([props(tool).attempt.minimum, props(tool).attempt.maximum], [1, 10]);
    assert.deepEqual(props(tool).kind.enum, ["plan", "build", "debug", "review", "ui", "explore", "quick"]);
  }
  assert.equal(props("faro_delegate").title.maxLength, 70);
  assert.equal(props("faro_delegate").model.maxLength, 40);
  assert.deepEqual([props("faro_delegate").wait_seconds.minimum, props("faro_delegate").wait_seconds.maximum], [10, 1500]);
  assert.deepEqual([props("faro_result").wait_seconds.minimum, props("faro_result").wait_seconds.maximum], [0, 1500]);
  assert.ok(props("faro_result").agent.description.includes(`"${CHECKS_ALIAS}"`), "the checks alias is in the tool's own description");
  assert.deepEqual([props("faro_council").question.minLength, props("faro_council").question.maxLength], [3, 8000]);
  assert.deepEqual([props("faro_council").members.minimum, props("faro_council").members.maximum], [2, 4]);
  assert.deepEqual([props("faro_council").wait_seconds.minimum, props("faro_council").wait_seconds.maximum], [30, 1800]);
  assert.deepEqual([props("faro_claim").files.minItems, props("faro_claim").files.maxItems, props("faro_claim").files.items.maxLength], [1, 50, 300]);
  const result = council.find((t) => t.name === "faro_result");
  assert.ok(result.description.includes(`${TOOL_WAIT_MAX_S} s`));
  assert.match(council.find((t) => t.name === "faro_delegate").description, /wait=true/);
});
