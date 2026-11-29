import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { parseChoices, closingQuestion, unverifiedClaim, recommendedLetter } = await import(pathToFileURL(root + "/shared/recap.ts").href);
const { stanceOf, voteOf } = await import(pathToFileURL(root + "/shared/council.ts").href);

// Golden answers: the shapes agents actually write, in English and Spanish. Each fixture names only
// the fields it pins down, so a new fixture can test one parser without restating the others.
const fixtures = JSON.parse(readFileSync(root + "/tests/fixtures/answers.json", "utf8"));
assert.ok(fixtures.length >= 20, "keep at least 20 golden answers");

for (const f of fixtures) {
  const at = (field) => `${f.name}: ${field}`;
  if ("choices" in f || "recommended" in f || "question" in f) {
    const parsed = parseChoices(f.text);
    if ("choices" in f) assert.equal(parsed ? parsed.choices.map((c) => c.letter).join("") : null, f.choices, at("choices"));
    if ("recommended" in f) assert.equal(parsed?.choices.find((c) => c.recommended)?.letter ?? null, f.recommended, at("recommended"));
    if ("question" in f) assert.equal(parsed?.question ?? null, f.question, at("question"));
  }
  if ("letter" in f) assert.equal(recommendedLetter(f.text), f.letter, at("letter"));
  if ("closing" in f) assert.equal(closingQuestion(f.text), f.closing, at("closing"));
  if ("unverified" in f) assert.equal(unverifiedClaim(f.text), f.unverified, at("unverified"));
  if ("stance" in f || "confidence" in f) {
    const s = stanceOf(f.text, "Stance|Postura");
    if ("stance" in f) assert.equal(s.stance, f.stance, at("stance"));
    if ("confidence" in f) assert.equal(s.confidence, f.confidence, at("confidence"));
  }
  if ("vote" in f) assert.equal(voteOf(f.text), f.vote, at("vote"));
}

console.log(`golden: ${fixtures.length} answers ok`);
