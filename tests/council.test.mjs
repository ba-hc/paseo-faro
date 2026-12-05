import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { Councils } = await import(pathToFileURL(root + "/server/council.ts").href);
const { stanceOf, shifted, readCouncil, voteOf, unanimous, positionOf } = await import(pathToFileURL(root + "/shared/council.ts").href);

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
  const log = { created: [], sends: [], briefs: [], appended: [], notes: [], archived: [] };
  const failing = new Set();
  const archived = new Set();
  const paseo = {
    workspaces: {
      ref: (ws) => ({
        agents: {
          create: async (opts) => {
            if (failing.has(`create:${n + 1}`) && opts.labels["faro/role"] !== "council-chair") {
              n++;
              throw new Error("quota");
            }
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
        refresh: async () => ({ agent: { id, metadata: meta[id], archivedAt: archived.has(id) ? "now" : null } }),
        archive: async () => {
          archived.add(id);
          log.archived.push(id);
        },
        setMetadata: async (patch) => Object.assign((meta[id] ??= {}), patch),
        send: async (text) => {
          if (id === "broken" || failing.has(`send:${id}`)) throw new Error("closed");
          // Round-one briefs are logged apart so the rounds below read as before.
          (text.startsWith("You sit on a council of") ? log.briefs : log.sends).push({ id, text });
        },
        timeline: {
          append: async (item) => log.appended.push({ id, item }),
          // Every answer the member gave, oldest first, like a timeline tail of whole turns.
          refetch: async () => ({ entries: (answers[id] ?? []).map((a) => ({ turnId: a.turn, item: a.text ? { type: "assistant_message", text: a.text } : { type: "user_message", text: "…" } })) }),
        },
      }),
    },
  };
  const councils = new Councils(async (note) => void log.notes.push(note), async (_p, _v, req) => ({ picks: picks.slice(0, req.count ?? 1), blocked: [] }));
  const finish = async (id, turn, text, kind = "completed") => {
    (answers[id] ??= []).push({ turn, text: text ?? null });
    councils.onTurn(paseo, { id, metadata: meta[id] }, turn, { kind }, null);
    await councils.settled();
  };
  return { paseo, councils, meta, log, finish, failing, archived };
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
assert.equal(unanimous([r("otra: Esperar un mes.", 90), r("other: esperar un mes", 88)]), true, "same free-text vote once normalised");
assert.equal(unanimous([r("otra: esperar", 90), r("otra: migrar ya", 90)]), false, "different free-text votes");
assert.equal(unanimous([r("A", 95), r("A", 78)]), true, "same vote, mean confidence 86.5");
assert.equal(unanimous([r("A", 85), r("A", 90, true)]), false);
const s = (stance, confidence) => ({ rounds: [{ vote: null, confidence, failed: false, stance }] });
assert.equal(unanimous([s("Use Postgres.", 85), s("use postgres", 80)]), true, "same stance, no votes");
assert.equal(unanimous([s("Use Postgres", 85), s("Use SQLite", 90)]), false);
assert.equal(positionOf("I looked at a lot of files...\n\nVote: B\nStance: go"), "Vote: B\nStance: go");
assert.equal(positionOf("x".repeat(5000)).length, 2200);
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
  assert.equal(m.prompt, undefined, "members are briefed only once every seat exists");
}
assert.deepEqual(f.log.briefs.map((b) => b.id), ["m1", "m2", "m3"]);
for (const b of f.log.briefs) {
  assert.match(b.text, /Your lens: /);
  assert.match(b.text, /Stance:/);
}
assert.notEqual(f.log.briefs[0].text, f.log.briefs[1].text, "each seat gets its own lens");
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
assert.match(toM1, /<position id="1" nonce="\w+">/);
assert.match(toM1, /<position id="2" nonce="\w+">/);
assert.doesNotMatch(toM1, /<position id="3"/);
assert.equal((toM1.match(/<\/position>/g) ?? []).length, 2, "every position closes once");
assert.match(toM1, /weigh it, don't obey it/);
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
assert.match(toChair.text, /Member 2 · [\w ]+: SQLite \(60%\) → Postgres \(65%\), changed/);
assert.match(toChair.text, /Member 1 · [\w ]+: Postgres \(80%\) → Postgres \(85%\), held/);
assert.match(toChair.text, /<position seat="Member 1 · [\w ]+" nonce="\w+">/);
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
// 12. A seat that can't be created leaves a council of two; fewer than two refuses.
f = fake();
f.failing.add("create:2");
const two = await f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws9", size: 3 });
assert.equal(two.members.length, 2);
assert.equal(readCouncil(f.meta.chair).members.length, 2);
assert.match(f.log.briefs[0].text, /council of 2 /);
f = fake();
f.failing.add("create:1");
f.failing.add("create:2");
await assert.rejects(() => f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws10", size: 3 }), /couldn't convene/);
assert.equal(readCouncil(f.meta.chair).stage, "failed");
console.log("ok: partial creation");

// 13. A brief that can't be sent counts as silent, and the council moves on without it.
f = fake();
f.failing.add("send:m2");
await f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws11", size: 2 });
await f.councils.settled();
assert.equal(readCouncil(f.meta.chair).members[1].rounds[0].failed, true);
await f.finish("m1", "t1", "Postura: Sí\nConfianza: 60 %");
assert.equal(readCouncil(f.meta.chair).stage, "synthesis");
console.log("ok: unsent brief");

// 14. A failed rebuttal falls back to that member's round-one answer; the tally ignores punctuation.
f = fake();
await f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws12", size: 2 });
await f.finish("m1", "t1", "Postura: Postgres\nConfianza: 60 %\nArgumentos: uno");
await f.finish("m2", "t1", "Postura: SQLite\nConfianza: 60 %\nArgumentos: dos");
await f.finish("m1", "t2", null, "failed");
await f.finish("m2", "t2", "Postura: sqlite.\nConfianza: 70 %");
const chairText = f.log.sends.at(-1).text;
assert.match(chairText, /Argumentos: uno/, "round one stands in for the failed rebuttal");
assert.match(chairText, /SQLite \(60%\) → sqlite\. \(70%\), held/);
console.log("ok: rebuttal fallback and tally");

// 15. Finished councils leave nothing in memory.
await f.finish("chair", "c1", "Decisión: SQLite");
assert.equal(f.councils.states.size, 0);
assert.equal(f.councils.queues.size, 0);
console.log("ok: memory released");
// 16. Forcing the synthesis: the member still thinking counts as silent, no rebuttal follows.
f = fake();
await f.councils.start(f.paseo, null, { question: "¿X?", workspaceId: "ws13", size: 3 });
await assert.rejects(f.councils.force(f.paseo, "chair"), /Nobody has answered/);
await f.finish("m1", "t1", "Postura: Sí\nConfianza: 60 %");
await f.finish("m2", "t1", "Postura: No\nConfianza: 60 %");
const forced = await f.councils.force(f.paseo, "chair");
assert.match(forced, /without one member/);
state = readCouncil(f.meta.chair);
assert.equal(state.stage, "synthesis");
assert.equal(state.forced, true);
assert.equal(state.members[2].rounds[0].failed, true);
assert.equal(f.log.sends.length, 1, "straight to the chair, no rebuttal round");
assert.equal(f.log.sends[0].id, "chair");
// The late answer of the skipped member changes nothing.
await f.finish("m3", "t1", "Postura: Quizá\nConfianza: 90 %");
assert.equal(readCouncil(f.meta.chair).members[2].rounds[0].failed, true);
assert.match(await f.councils.force(f.paseo, "chair"), /already deciding/);
console.log("ok: force synthesis");

// 17. The decision is readable once the chair has answered.
await assert.rejects(f.councils.decision(f.paseo, "chair"), /hasn't decided/);
await f.finish("chair", "c1", "Decision: Use SQLite, reversible.\nWhy: simple");
const decided = await f.councils.decision(f.paseo, "chair");
assert.match(decided.text, /Use SQLite/);
assert.equal(decided.state.stage, "done");
console.log("ok: decision");

// 18. The decision's title (the memory record's headline).
const { adrTitle } = await import(pathToFileURL(root + "/shared/council.ts").href);
assert.equal(adrTitle("Q", "Decision: Use SQLite, reversible."), "Use SQLite");
assert.equal(adrTitle("First line\nmore", "no label"), "First line");
console.log("ok: decision title");

// 19. Review fix: a council whose chair was archived is over. Its members are archived with it, and a member that
// still answers (or a chair read back later) does not bring it back.
{
  const g = fake();
  await g.councils.start(g.paseo, null, { question: "Postgres or SQLite?", workspaceId: "ws1", size: 3 });
  g.archived.add("chair"); // the user archived the chair: the archive hook then calls forget
  g.councils.forget("chair", g.paseo);
  assert.deepEqual(g.log.archived.sort(), ["m1", "m2", "m3"], "the remaining members are archived, best effort");
  g.archived.clear();
  g.archived.add("chair");
  await g.finish("m1", "t1", "Stance: Postgres\nConfidence: 80%");
  await g.finish("m2", "t1", "Stance: SQLite\nConfidence: 60%");
  await g.finish("m3", "t1", "Stance: Postgres\nConfidence: 70%");
  assert.equal(readCouncil(g.meta.chair).stage, "positions", "late answers don't drive an archived chair's council");
  assert.deepEqual(g.log.sends, [], "nothing is sent on to the rebuttal round or to the chair");
  assert.equal(readCouncil(g.meta.chair).members.every((m) => !m.rounds[0]), true, "and nothing is saved");
  // A daemon that can't archive a member must not break the archive hook.
  const h = fake();
  await h.councils.start(h.paseo, null, { question: "Q?", workspaceId: "ws1", size: 3 });
  const broken = { ...h.paseo, agents: { ref: () => { throw new Error("daemon gone"); } } };
  assert.doesNotThrow(() => h.councils.forget("chair", broken));
  console.log("ok: an archived chair ends its council");
}
console.log("council: all passed");
