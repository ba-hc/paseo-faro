import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { Councils } = await import(pathToFileURL(root + "/server/council.ts").href);
const { stanceOf, shifted, readCouncil, voteOf, unanimous } = await import(pathToFileURL(root + "/shared/council.ts").href);

const lane = (vendor, provider, model) => ({
  lane: { key: `${provider}/${model}`, provider, providerLabel: provider, vendor, model, modelLabel: model, tier: "top", thinkingOptions: [], defaultThinking: null, isDefault: false },
  thinking: null,
  score: 10,
  reasons: [],
  quota: null,
});
const PICKS = [lane("anthropic", "claude", "opus"), lane("openai", "codex", "gpt-5"), lane("opencode", "opencode", "deepseek")];

function fake(picks = PICKS) {
  let n = 0;
  const meta = {};
  const answers = {};
  const log = { created: [], sends: [], appended: [], notes: [] };
  const paseo = {
    workspaces: {
      ref: (ws) => ({
        agents: {
          create: async (opts) => {
            const id = opts.labels["faro/role"] === "council-chair" ? "chair" : `m${++n}`;
            meta[id] = { ...(opts.metadata ?? {}) };
            log.created.push({ id, ws, ...opts });
            return { id };
          },
        },
      }),
    },
    agents: {
      ref: (id) => ({
        refresh: async () => ({ agent: { id, metadata: meta[id] } }),
        setMetadata: async (patch) => Object.assign((meta[id] ??= {}), patch),
        send: async (text) => {
          if (id === "broken") throw new Error("closed");
          log.sends.push({ id, text });
        },
        timeline: {
          append: async (item) => log.appended.push({ id, item }),
          refetch: async () => ({ entries: answers[id] ? [{ turnId: answers[id].turn, item: { type: "assistant_message", text: answers[id].text } }] : [] }),
        },
      }),
    },
  };
  const councils = new Councils(async (note) => void log.notes.push(note), async (_p, _v, req) => ({ picks: picks.slice(0, req.count ?? 1), blocked: [] }));
  const finish = async (id, turn, text, kind = "completed") => {
    if (text) answers[id] = { turn, text };
    councils.onTurn(paseo, { id, metadata: meta[id] }, turn, { kind }, null);
    await councils.settled();
  };
  return { paseo, councils, meta, log, finish };
}

// 0. Parsing.
assert.deepEqual(stanceOf("**Postura:** Usar Postgres\n- **Confianza**: 80 %", "Stance|Postura"), { stance: "Usar Postgres", confidence: 80 });
assert.deepEqual(stanceOf("nada aquí", "Stance|Postura"), { stance: null, confidence: null });
assert.equal(shifted({ rounds: [{ stance: "Postgres." }, { stance: "postgres" }] }), false);
assert.equal(shifted({ rounds: [{ stance: "Postgres" }, { stance: "SQLite" }] }), true);
assert.equal(voteOf("**Voto:** B) la segunda"), "B");
assert.equal(voteOf("Voto: otra: esperar un mes"), "otra: esperar un mes");
assert.equal(voteOf("Postura: x"), null);
const r = (vote, confidence, failed = false) => ({ rounds: [{ vote, confidence, failed, stance: "x" }] });
assert.equal(unanimous([r("A", 85), r("A", 90)]), true);
assert.equal(unanimous([r("A", 85), r("A", 70)]), false, "low confidence keeps the rebuttal");
assert.equal(unanimous([r("A", 85), r("B", 90)]), false);
assert.equal(unanimous([r("otra: x", 90), r("otra: x", 90)]), false, "free-text votes never skip");
assert.equal(unanimous([r("A", 85), r("A", 90, true)]), false);
console.log("ok: stance, vote and unanimity parsing");

// 1. Convening: chair first without a prompt, members under it with a lens each.
let f = fake();
const out = await f.councils.start(f.paseo, null, { question: "¿Postgres o SQLite para la agenda?", workspaceId: "ws1", size: 3 });
assert.equal(out.chairId, "chair");
assert.deepEqual(out.members, ["m1", "m2", "m3"]);
assert.equal(f.log.created[0].id, "chair");
assert.equal(f.log.created[0].prompt, undefined);
for (const m of f.log.created.slice(1)) {
  assert.equal(m.parent, "chair");
  assert.equal(m.metadata["faro.council.chair"], "chair");
  assert.match(m.prompt, /Your lens: /);
  assert.match(m.prompt, /Stance:/);
}
assert.notEqual(f.log.created[1].prompt, f.log.created[2].prompt, "each seat gets its own lens");
assert.equal(f.log.appended[0].item.kind, "faro-council");
let state = readCouncil(f.meta.chair);
assert.equal(state.stage, "positions");
assert.equal(state.members.length, 3);
console.log("ok: convenes chair and members");

// 2. Round one: nothing moves until every member has spoken.
await f.finish("m1", "t1", "Postura: Postgres\nConfianza: 80 %\nArgumentos: escala");
await f.finish("m2", "t1", "Postura: SQLite\nConfianza: 60 %\nArgumentos: simple");
assert.equal(f.log.sends.length, 0);
assert.equal(readCouncil(f.meta.chair).members[0].rounds[0].stance, "Postgres");
await f.finish("m3", "t1", "Postura: Postgres gestionado\nConfianza: 70 %");
state = readCouncil(f.meta.chair);
assert.equal(state.stage, "rebuttals");
assert.deepEqual(f.log.sends.map((s) => s.id), ["m1", "m2", "m3"]);
const toM1 = f.log.sends[0].text;
assert.match(toM1, /### Position 1/);
assert.match(toM1, /### Position 2/);
assert.doesNotMatch(toM1, /### Position 3/);
assert.doesNotMatch(toM1, /Argumentos: escala/, "a member never reads its own position back");
assert.doesNotMatch(toM1, /codex|opencode|claude|gpt-5|deepseek/i, "positions are unsigned");
assert.doesNotMatch(toM1, /Member|Pragmatic|Skeptic|Long term/, "no seat or lens either");
assert.match(f.log.sends[1].text, /Flaws:/);
// Each reader gets its own order, and the same reader always gets the same one.
const orders = f.log.sends.map((x) => (x.text.match(/Argumentos: \w+|Postura: Postgres gestionado/g) ?? []).join("|"));
assert.ok(new Set(orders).size >= 2);
console.log("ok: rebuttals start once all spoke, unsigned");

// 3. A repeated turn hook for the same round is ignored.
await f.finish("m1", "t1", "Postura: Postgres\nConfianza: 80 %");
assert.equal(f.log.sends.length, 3);

// 4. Round two, one member changes its mind; then the chair gets the synthesis.
await f.finish("m1", "t2", "Postura: Postgres\nConfianza: 85 %\nCambios: ninguno");
await f.finish("m2", "t2", "Postura: Postgres\nConfianza: 65 %\nCambios: el argumento de concurrencia me convence");
assert.equal(f.log.sends.length, 3);
await f.finish("m3", "t2", "Postura: Postgres gestionado\nConfianza: 75 %");
state = readCouncil(f.meta.chair);
assert.equal(state.stage, "synthesis");
assert.equal(shifted(state.members[1]), true);
assert.equal(shifted(state.members[0]), false);
const toChair = f.log.sends.at(-1);
assert.equal(toChair.id, "chair");
assert.match(toChair.text, /Decision: one line/);
assert.match(toChair.text, /Weigh evidence, not votes/);
assert.match(toChair.text, /el argumento de concurrencia/);
assert.match(toChair.text, /## Faro's tally/);
assert.match(toChair.text, /Member 2 · Skeptic: SQLite \(60%\) → Postgres \(65%\), changed/);
assert.match(toChair.text, /Member 1 · Pragmatic: Postgres \(80%\) → Postgres \(85%\), held/);
console.log("ok: synthesis goes to the chair with final positions");

// 5. The chair's answer closes the council and notifies with the decision line.
await f.finish("chair", "c1", "Decisión: Postgres gestionado\nPor qué: …\nSiguiente: crear la instancia");
state = readCouncil(f.meta.chair);
assert.equal(state.stage, "done");
assert.equal(f.log.notes.length, 1);
assert.equal(f.log.notes[0].body, "Postgres gestionado");
assert.equal(f.log.notes[0].agentId, "chair");
await f.finish("chair", "c2", "Otra cosa");
assert.equal(f.log.notes.length, 1, "later chair turns do not re-notify");
console.log("ok: decision closes the council once");

// 6. A member that fails or is stopped counts as silent; one answer goes straight to synthesis.
f = fake();
await f.councils.start(f.paseo, null, { question: "¿Monorepo?", workspaceId: "ws2", size: 2 });
await f.finish("m1", "t1", null, "failed");
await f.finish("m2", "t1", "Postura: Sí\nConfianza: 55 %");
state = readCouncil(f.meta.chair);
assert.equal(state.stage, "synthesis");
assert.equal(state.members[0].rounds[0].failed, true);
assert.deepEqual(f.log.sends.map((s) => s.id), ["chair"]);
assert.match(f.log.sends[0].text, /One round only/);
console.log("ok: failures do not stall the council");

// 7. Everyone fails: the council is marked failed and the chair is not asked.
f = fake();
await f.councils.start(f.paseo, null, { question: "¿Algo?", workspaceId: "ws3", size: 2 });
await f.finish("m1", "t1", null, "canceled");
await f.finish("m2", "t1", null, "failed");
assert.equal(readCouncil(f.meta.chair).stage, "failed");
assert.equal(f.log.sends.length, 0);
console.log("ok: all silent marks it failed");

// 8. Only one vendor free: the council refuses; two vendors for three seats repeat a model.
f = fake(PICKS.slice(0, 1));
await assert.rejects(() => f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws4", size: 3 }), /at least two/);
f = fake(PICKS.slice(0, 2));
await f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws5", size: 3 });
assert.deepEqual(f.log.created.slice(1).map((m) => m.config.provider), ["claude/opus", "codex/gpt-5", "claude/opus"]);
console.log("ok: seats and vendors");

// 9. Unanimous with high confidence: no rebuttal, straight to the chair.
f = fake();
await f.councils.start(f.paseo, null, { question: "¿A) Postgres o B) SQLite?", workspaceId: "ws6", size: 3 });
await f.finish("m1", "t1", "Voto: A\nPostura: Postgres\nConfianza: 90 %");
await f.finish("m2", "t1", "**Voto:** A)\nPostura: Postgres, claro\nConfianza: 85 %");
await f.finish("m3", "t1", "Voto: A\nPostura: Postgres\nConfianza: 80 %");
state = readCouncil(f.meta.chair);
assert.equal(state.stage, "synthesis");
assert.equal(state.unanimous, true);
assert.deepEqual(f.log.sends.map((x) => x.id), ["chair"]);
assert.match(f.log.sends[0].text, /no rebuttal/);
assert.match(f.log.sends[0].text, /blind spot they share/);
console.log("ok: unanimity skips the rebuttal");

// 10. A weaker tier only gets a seat when the top tier has a single vendor.
const tiered = (vendor, provider, tier) => ({ ...lane(vendor, provider, "m"), lane: { ...lane(vendor, provider, "m").lane, tier } });
f = fake([tiered("anthropic", "claude", "ultra"), tiered("opencode", "opencode", "std"), tiered("openai", "codex", "ultra")]);
await f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws7", size: 3 });
assert.deepEqual(f.log.created.slice(1).map((m) => m.config.provider), ["claude/m", "codex/m", "claude/m"]);
f = fake([tiered("anthropic", "claude", "ultra"), tiered("opencode", "opencode", "std"), tiered("google", "gemini", "fast")]);
await f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws8", size: 3 });
assert.deepEqual(f.log.created.slice(1).map((m) => m.config.provider), ["claude/m", "opencode/m", "claude/m"]);
console.log("ok: members of similar strength");

// 11. Agents outside any council are ignored.
f = fake();
f.councils.onTurn(f.paseo, { id: "loose", metadata: {} }, "t", { kind: "completed" }, null);
await f.councils.settled();
assert.equal(f.log.sends.length, 0);
console.log("ok: ignores other agents");
console.log("council: all passed");
