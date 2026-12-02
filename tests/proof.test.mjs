import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const P = await load("/shared/proof.ts");
const E = await load("/shared/evidence.ts");
const S = await load("/server/evidence.ts");

// ── How sure, in words ──
{
  const a = P.sureOf("Done.\nUnsure: I only ran the tests in Chromium. To be sure I'd need to run them in WebKit.");
  assert.deepEqual(a, { level: "unsure", text: "I only ran the tests in Chromium", need: "to run them in WebKit" });
  assert.deepEqual(P.sureOf("**Sure:** 118 tests passed on the new version."), { level: "sure", text: "118 tests passed on the new version", need: null });
  assert.deepEqual(P.sureOf("- Guessing: the hero fades in.\n  To be sure I'd need a browser recording."), { level: "guess", text: "the hero fades in", need: "a browser recording" });
  // Spanish forms.
  assert.deepEqual(P.sureOf("Seguro: pasaron los 12 tests."), { level: "sure", text: "pasaron los 12 tests", need: null });
  assert.equal(P.sureOf("Con dudas: solo probé en Chromium. Para estar seguro necesitaría correrlos en WebKit.").need, "correrlos en WebKit");
  assert.equal(P.sureOf("Adivinando: la animación dura 400 ms.").level, "guess");
  // The last such line wins; other labels and plain prose are nothing.
  assert.equal(P.sureOf("Sure: a\nUnsure: b").level, "unsure");
  assert.equal(P.sureOf("Note: all good.\nStatus: DONE"), null);
  assert.equal(P.sureOf("I am sure this works."), null);
  assert.equal(P.sureOf(null), null);
}

// ── Claims against the diff ──
{
  const changed = ["src/schemas/patient.ts", "src/lib/a.ts", "tests/patient.test.ts"];
  const c = P.claimsOf("Updated the six schemas that used the old error map.", changed);
  assert.equal(c.length, 1);
  assert.equal(c[0].bad, true);
  assert.equal(c[0].why, "The diff touches 1 schema file, not 6.");
  assert.ok(c[0].ask.includes("You said 6 schemas, but the diff touches 1."));
  // Digits, and a count the paths agree with, or can't judge, are left alone.
  assert.equal(P.claimsOf("Changed 3 files.", changed).length, 0, "3 files changed is true");
  assert.equal(P.claimsOf("Changed 5 files.", changed)[0].why, "The diff touches 3 files, not 5.");
  assert.equal(P.claimsOf("Fixed 4 components.", changed).length, 0, "no component changed: the paths can't judge it");
  assert.equal(P.claimsOf("Added 2 tests.", changed).length, 0, "two tests can sit in one file: never flagged");
  // Tagged sentences are claims to ask about, never "doesn't match".
  const tagged = P.claimsOf("The page fades up on load (inferred).\nEverything else is fine.", changed);
  assert.deepEqual(tagged.map((x) => [x.text, x.bad, x.why]), [["The page fades up on load", false, null]]);
  assert.ok(tagged[0].ask.startsWith('Prove it: "The page fades up on load"'));
  // Code blocks aren't prose; a claim isn't reported twice; at most three.
  assert.deepEqual(P.claimsOf("```\nsix schemas\n```", changed), []);
  assert.deepEqual(P.claimsOf(null, changed), []);
  const many = P.claimsOf(Array.from({ length: 6 }, (_, i) => `Claim number ${i} is true (guess).`).join("\n"), changed);
  assert.equal(many.length, 3);
  // Spanish.
  assert.equal(P.claimsOf("Actualicé los seis esquemas del formulario.", changed)[0].bad, true);
}

// ── The plan's assumptions ──
{
  assert.deepEqual(P.assumptionsOf("## Plan\n1. Do it\n\nAssumes: answers can sit in localStorage between steps.\nAssumes: nobody edits PatientForm.tsx on another branch."), ["answers can sit in localStorage between steps.", "nobody edits PatientForm.tsx on another branch."]);
  assert.deepEqual(P.assumptionsOf("**Assumptions**\n- consent stays the last step\n- the API returns 200\n\nSteps:\n- build it"), ["consent stays the last step", "the API returns 200"]);
  assert.deepEqual(P.assumptionsOf("Supone: el formulario ya existe."), ["el formulario ya existe."]);
  assert.deepEqual(P.assumptionsOf("No assumptions here, just steps.\n- one\n- two"), []);
  assert.deepEqual(P.assumptionsOf(null), []);
  assert.equal(P.assumptionsOf(Array.from({ length: 12 }, (_, i) => `Assumes: thing ${i} holds`).join("\n")).length, 6);
  assert.equal(P.notTrue("it exists"), "Not true: «it exists». Replan around it.");
}

// ── How closely the plan was followed ──
{
  const todos = [{ text: "a", status: "completed" }, { text: "b", completed: true }, { text: "c", status: "pending" }, { text: "d", status: "in_progress" }];
  assert.deepEqual(P.planFollow(todos, ["src/forms/draft.ts"]), { followed: 2, total: 4, outside: ["src/forms/draft.ts"] });
  assert.equal(P.planFollow([{ text: "only one" }], []), null, "one step is not a plan");
  assert.equal(P.planFollow(null, []), null);
}

// ── All of it from a real turn, and through the metadata ──
{
  const edit = (p) => ({ item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: p } } });
  const shell = (c) => ({ item: { type: "tool_call", status: "completed", detail: { type: "shell", command: c, exitCode: 0, output: "9 passed" } } });
  const todo = { item: { type: "todo", items: [{ text: "write it", status: "completed" }, { text: "test it", status: "completed" }, { text: "ship it", status: "pending" }] } };
  const say = (t) => ({ item: { type: "assistant_message", text: t } });
  const plan = "Plan: change `src/lib/draft.ts` and `src/forms/Form.tsx`.\nAssumes: the form exists.";
  const ev = S.evidenceOf(
    [todo, edit("/work/app/src/forms/draft.ts"), edit("/work/app/src/schemas/a.ts"), shell("npm test"), say("Updated the six schemas.\nUnsure: only ran Chromium. To be sure I'd need WebKit.")],
    "T",
    { cwd: "/work/app", plan },
  );
  assert.deepEqual(ev.sure, { level: "unsure", text: "only ran Chromium", need: "WebKit" });
  assert.equal(ev.claims[0].bad, true);
  assert.deepEqual(ev.plan, { followed: 2, total: 3, outside: ["src/forms/draft.ts", "src/schemas/a.ts"] });
  // Back from metadata, and junk in those fields is dropped.
  const back = E.readEvidence({ [E.EVIDENCE_META]: JSON.parse(JSON.stringify(ev)) });
  assert.deepEqual(back.sure, ev.sure);
  assert.deepEqual(back.plan, ev.plan);
  assert.equal(back.claims.length, 1);
  const junk = E.readEvidence({ [E.EVIDENCE_META]: { at: "T", proofs: [], sure: { level: "weird", text: "x" }, claims: [7, { text: "t", ask: "a" }], plan: { total: "x" } } });
  assert.equal(junk.sure, undefined);
  assert.equal(junk.claims.length, 1);
  assert.equal(junk.plan, undefined);
  // Nothing extra when the turn has none: the plain record keeps its old shape.
  const plain = S.evidenceOf([edit("a.ts"), shell("npm test")], "T");
  assert.equal("sure" in plain || "claims" in plain || "plan" in plain, false);
}
console.log("proof: all passed");
