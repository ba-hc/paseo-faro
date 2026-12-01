import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const R = await load("/shared/recap.ts");
const A = await load("/shared/contract-ask.ts");

// ── 8.3a Your call first: a taste call has no default and the agent's lean stays apart ──
{
  const text = `I looked at three icon sets for the dashboard.

Which icon set should the dashboard use? (your call)

A) Phosphor Light — closest to the thin hero type.
   But it's one more set to keep in step with the dashboard.
B) Lucide — already in the app. But its strokes sit a touch heavier than the hero type.
C) Heroicons — tidy and small. But the page keeps mixing three sets.

My pick: A, because the hero type is thin and round.`;
  const p = R.parseChoices(text);
  assert.equal(p.taste, true);
  assert.equal(p.question, "Which icon set should the dashboard use?");
  assert.deepEqual(p.choices.map((c) => c.letter), ["A", "B", "C"]);
  assert.equal(p.choices.some((c) => c.recommended), false, "a taste call recommends nothing");
  assert.equal(p.choices[0].text, "Phosphor Light — closest to the thin hero type.");
  assert.equal(p.choices[0].case, "But it's one more set to keep in step with the dashboard.");
  assert.equal(p.choices[1].case, "But its strokes sit a touch heavier than the hero type.");
  assert.equal(p.choices[2].case, "But the page keeps mixing three sets.");
  assert.equal(p.pick, "A");
  assert.equal(p.why, "the hero type is thin and round.");
  const recap = R.recapOf(text, "a1", null, "2026-12-01T00:00:00Z");
  assert.equal(recap.taste, true);
  assert.equal(recap.pick, "A");
  assert.equal(R.isTaste(recap), true);
  assert.equal(R.defaultChoice(recap), null, "nothing is chosen for you on a taste call");
  // It survives the metadata round trip.
  const back = R.readRecap({ "faro.recap": JSON.parse(JSON.stringify(recap)) });
  assert.equal(back.taste, true);
  assert.equal(back.choices[1].case, "But its strokes sit a touch heavier than the hero type.");
  // The agent tagged one anyway: that is its lean, not a recommendation.
  const sloppy = R.parseChoices("Tone for the hero? (your call)\n\nA) Warm and plain (recommended). But it may read soft.\nB) Clinical and exact. But it reads like the forms.");
  assert.equal(sloppy.taste, true);
  assert.equal(sloppy.pick, "A");
  assert.equal(sloppy.choices.every((c) => !c.recommended), true);
  // Spanish.
  const es = R.parseChoices("¿Qué tono para el hero? (tu criterio)\n\nA) Cálido y sencillo. Pero puede sonar blando.\nB) Clínico y exacto. Pero suena a formulario.\n\nMi elección: B, porque coincide con el resto.");
  assert.equal(es.taste, true);
  assert.equal(es.choices[0].case, "Pero puede sonar blando.");
  assert.equal(es.pick, "B");
  assert.equal(es.question, "¿Qué tono para el hero?");
  // A plain question keeps its recommended option and gains nothing.
  const plain = R.parseChoices("Which database?\n\nA) Postgres (recommended)\nB) SQLite");
  assert.equal(plain.taste, undefined);
  assert.equal(plain.choices[0].recommended, true);
  assert.equal(plain.choices[0].case, undefined);
  assert.equal(R.recapOf("Which database?\n\nA) Postgres (recommended)\nB) SQLite", "a", null).taste, undefined);
  // "your call" in running prose is not the mark.
  assert.equal(R.parseChoices("Which one? It's your call, honestly.\n\nA) Red\nB) Blue\n\nI recommend B.").taste, undefined);
  // "But" in a normal answer's option is left in the option.
  assert.equal(R.parseChoices("Which?\n\nA) Keep it. But slowly\nB) Drop it").choices[0].text, "Keep it. But slowly");
}

// ── 2.14 Question kinds ──
{
  const many = R.parseChoices("Which sections can it rewrite? (pick any)\n\nA) Hero\nB) Features\nC) Pricing\nD) FAQ");
  assert.equal(many.kind, "many");
  assert.equal(many.question, "Which sections can it rewrite?");
  const rank = R.parseChoices("Put the feature grid in order (order them)?\n\nA) Online booking\nB) Reminders\nC) Clinical notes");
  assert.equal(rank.kind, "rank");
  assert.equal(R.parseChoices("Which one?\n\nA) Red\nB) Blue").kind, undefined);
  assert.equal(R.recapOf("Which sections? (elige varias)\n\nA) Hero\nB) Precios", "a", null).kind, "many");
  const choices = many.choices;
  assert.equal(R.answerForMany(choices, ["C", "A"]), "Chosen: A) Hero · C) Pricing");
  assert.equal(R.answerForMany(choices, []), "Chosen: none of them");
  assert.equal(R.answerForRank(choices.slice(0, 3), ["C", "A"]), "Order: C) Pricing > A) Hero > B) Features", "a partial order is completed in listed order");
  assert.equal(R.answerForRank(choices.slice(0, 3), ["C", "C", "Z", "B", "A"]), "Order: C) Pricing > B) Features > A) Hero");
  assert.equal(R.askKind(R.recapOf("Which sections? (pick any)\n\nA) Hero\nB) Precios", "a", null)), "many");
  assert.equal(R.askKind(null), "one");
  // A draft to edit in place.
  const draft = R.parseDraft("Here is the hero subline. Want to change it?\n\nDraft: «Paperwork done before the patient sits down.»\n");
  assert.equal(draft.draft, "Paperwork done before the patient sits down.");
  assert.equal(draft.question, "Here is the hero subline. Want to change it?");
  const rd = R.recapOf("Is this subline right?\n\nDraft: Paperwork done before the patient sits down.", "a", null);
  assert.equal(rd.kind, "draft");
  assert.equal(rd.draft, "Paperwork done before the patient sits down.");
  assert.equal(rd.question, "Is this subline right?");
  assert.equal(R.asksUser(rd), true);
  assert.equal(R.parseDraft("Nothing to edit here."), null);
  assert.equal(R.answerForDraft("Same text.", "  Same text. "), "Keep the draft as it is.");
  assert.equal(R.answerForDraft("Same text.", "Better text."), "Use this instead: Better text.");
  assert.equal(R.answerForDraft("Same text.", ""), "Keep the draft as it is.");
  // Answering clears every part of it.
  const closed = R.answered(R.recapOf("Which? (your call)\n\nA) Red. But loud\nB) Blue. But cold\n\nMy pick: A", "a", null));
  assert.equal(closed.choices, null);
  assert.equal(closed.taste, undefined);
  assert.equal(closed.pick, undefined);
}

// ── 2.13 Defaults: never on a taste call, an order, a draft, or something irreversible ──
{
  const q = (t) => R.recapOf(t, "a", null);
  assert.equal(R.defaultChoice(q("Which database?\n\nA) Postgres\nB) SQLite (recommended)")).letter, "B");
  assert.equal(R.defaultChoice(q("Which database?\n\nA) Postgres\nB) SQLite")).letter, "A", "no recommendation: the first");
  assert.equal(R.defaultChoice(q("Which sections? (pick any)\n\nA) Hero\nB) FAQ")), null);
  assert.equal(R.defaultChoice(q("Shall I push to main?\n\nA) Yes, push now\nB) No, wait (recommended)")), null, "push always waits");
  assert.equal(R.defaultChoice(q("How do we handle old rows?\n\nA) Delete them (recommended)\nB) Keep them")), null);
  assert.equal(R.defaultChoice(q("Run the migration now?\n\nA) Yes\nB) Later")), null);
  assert.equal(R.defaultChoice(q("Which plan for the paid API?\n\nA) Free tier\nB) Pro")), null);
  assert.equal(R.defaultChoice(null), null);
  assert.equal(R.stopsBefore("Should I deploy to production?"), true);
  assert.equal(R.stopsBefore("¿Borro los archivos temporales?"), true);
  assert.equal(R.stopsBefore("Which colour for the button?"), false);
}

// ── 2.13 A mission that drifted waits on you like a question ──
{
  const idle = { status: "idle", metadata: { "faro.drift": { at: "t", state: "open" } } };
  assert.equal(R.waitsOnAnswer(idle), true);
  assert.equal(R.waitsOnAnswer({ ...idle, status: "running" }), false);
  assert.equal(R.waitsOnAnswer({ status: "idle", metadata: { "faro.drift": { at: "t", state: "back" } } }), false);
  assert.equal(R.waitsOnAnswer({ ...idle, parentAgentId: "x" }), false, "a thread answers to its parent");
  assert.equal(R.waitsOnAnswer({ status: "idle", metadata: {} }), false);
}

// ── Soft question sets ──
{
  const qs = A.readQuestions([
    { k: "one", h: "Tone for the hero", why: "Your brief says warmer.", opts: [{ name: "Warm and plain", detail: "Short sentences" }, { name: "Clinical and exact" }, { name: "Playful" }], def: 0 },
    { k: "many", h: "Which sections can it rewrite?", opts: ["Hero", "Features", "Pricing", "FAQ", "Footer"], def: [0, 1, 2] },
    { k: "rank", h: "Order of the grid", opts: ["Booking", "Reminders", "Notes", "Billing"], def: [0, 1, 2, 3] },
    { k: "draft", h: "Hero subline", def: "Paperwork done before the patient sits down." },
    { k: "one", h: "Which icons? ", opts: [{ name: "A", but: "But heavier" }, { name: "B", but: "But one more set" }], taste: true, lean: { index: 1, why: "It matches." } },
    { k: "one", h: "only one option", opts: ["x"] },
    { k: "one", h: "", opts: ["x", "y"] },
    { k: "weird", h: "falls back to one", opts: ["x", "y"], def: 9 },
  ]);
  assert.equal(qs.length, 5, "a question with one option, or no header, is dropped; at most five are kept");
  assert.equal(A.readQuestions([{ k: "weird", h: "falls back to one", opts: ["x", "y"], def: 9 }])[0].k, "one");
  assert.equal(A.readQuestions(Array.from({ length: 9 }, (_, i) => ({ k: "one", h: `q${i}`, opts: ["a", "b"] }))).length, A.ASK_MAX);
  assert.equal(qs[1].opts[0].name, "Hero", "plain strings are options too");
  assert.equal(qs[4].taste, true);
  assert.equal(qs[4].def, undefined, "a taste call has no default");
  assert.equal(qs[4].lean.index, 1);
  assert.equal(A.readQuestions([{ k: "one", h: "x", opts: ["a", "b"], def: 7 }])[0].def, 0, "an impossible default becomes the first option");
  const set = A.newSet(qs.slice(0, 4), { waits: false, afterMin: 5, now: Date.parse("2026-12-01T10:00:00Z") });
  assert.equal(set.until, "2026-12-01T10:05:00.000Z");
  assert.equal(set.st, "open");
  assert.equal(A.newSet(qs, { waits: true, afterMin: 5 }).until, null, "when it waits, no clock runs");
  assert.equal(A.newSet(qs, { waits: false, afterMin: 0 }).until, null, "never means never");
  // Nothing touched: the defaults stand and nothing counts as changed.
  assert.deepEqual([0, 1, 2, 3].map((i) => A.valueOf(set, i)), [0, [0, 1, 2], [0, 1, 2, 3], "Paperwork done before the patient sits down."]);
  assert.equal(A.changedCount(set), 0);
  // Answering one, putting one back, editing a draft.
  const set2 = { ...set, vals: [1, [0, 1, 2], [2, 0, 1, 3], "Your clinic's paperwork, done first."] };
  assert.deepEqual([0, 1, 2, 3].map((i) => A.changed(set2, i)), [true, false, true, true]);
  assert.equal(A.changedCount(set2), 3);
  const lines = A.closingMessage(set2, "ans").split("\n");
  assert.equal(lines[0], "The user answered your questions:");
  assert.equal(lines[1], "1. Tone for the hero: Clinical and exact");
  assert.equal(lines[2], "2. Which sections can it rewrite?: Hero, Features, Pricing");
  assert.equal(lines[3], "3. Order of the grid: Notes > Booking > Reminders > Billing");
  assert.equal(lines[4], "4. Hero subline: use this: Your clinic's paperwork, done first.");
  assert.match(A.closingMessage(set, "def"), /^The user didn't answer in time, so your defaults stand:/);
  // A taste call is never defaulted: it is named, and the agent is told to work around it.
  const withTaste = A.newSet([qs[0], qs[4]], { waits: false, afterMin: 2 });
  assert.deepEqual(A.tasteOpen(withTaste), [1]);
  assert.equal(A.valueOf(withTaste, 1), null);
  assert.equal(A.mayDefault(withTaste), false);
  assert.match(A.closingMessage(withTaste, "def"), /Still the user's call, don't decide: Which icons\?/);
  const decided = { ...withTaste, vals: [null, 0] };
  assert.deepEqual(A.tasteOpen(decided), []);
  assert.equal(A.mayDefault(decided), true);
  assert.equal(A.changed(decided, 1), true);
  // Never before something irreversible.
  const risky = A.newSet(A.readQuestions([{ k: "one", h: "Run the migration now?", opts: ["Yes", "Later"], def: 1 }]), { waits: false, afterMin: 2 });
  assert.equal(A.mayDefault(risky), false);
  assert.equal(A.mayDefault({ ...set, st: "ans" }), false);
  assert.equal(A.mayDefault(set), true);
  // Metadata round trip, tolerant of junk.
  const read = A.readSet({ "faro.ask": JSON.parse(JSON.stringify(set2)) });
  assert.deepEqual(read.vals, set2.vals);
  assert.equal(read.waits, false);
  assert.equal(A.readSet({}), null);
  assert.equal(A.readSet({ "faro.ask": { at: "t", qs: "no" } }), null);
  const junk = A.readSet({ "faro.ask": { at: "t", st: "weird", qs: [{ k: "one", h: "x", opts: ["a", "b"] }], vals: [99] } });
  assert.equal(junk.vals[0], null);
  assert.equal(junk.st, "open");
}

// ── Clock and settings ──
{
  assert.equal(A.clock(252), "4:12");
  assert.equal(A.clock(5), "0:05");
  assert.equal(A.clock(-3), "0:00");
  assert.equal(A.secondsLeft("2026-12-01T10:05:00Z", Date.parse("2026-12-01T10:00:00Z")), 300);
  assert.equal(A.secondsLeft("2026-12-01T10:05:00Z", Date.parse("2026-12-01T10:06:00Z")), 0);
  assert.equal(A.secondsLeft(null, 0), null);
  assert.equal(A.secondsLeft("not a date", 0), null);
  assert.deepEqual(A.readTimer({ "faro.ask.timer": { at: "a", until: "2026-12-01T10:05:00Z", letter: "B" } }), { at: "a", until: "2026-12-01T10:05:00Z", letter: "B" });
  assert.equal(A.readTimer({ "faro.ask.timer": { at: "a", until: "soon" } }), null);
  assert.deepEqual([0, 2, 3, 5, 9, 30, -1, NaN].map(A.afterMinutes), [0, 2, 2, 5, 5, 5, 0, 0]);
  assert.deepEqual(A.toggle([0, 2], 1), [0, 1, 2]);
  assert.deepEqual(A.toggle([0, 1, 2], 1), [0, 2]);
  assert.deepEqual(A.reorder([0, 1, 2, 3], 3, 0), [3, 0, 1, 2]);
  assert.deepEqual(A.reorder([0, 1, 2], 0, 9), [0, 1, 2]);
  assert.deepEqual(A.reorder([0, 1, 2], 1, 1), [0, 1, 2]);
}

console.log("ask: ok");
