import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { doneNote, quietFinish } = await import(pathToFileURL(root + "/server/done.ts").href);
const { recapOf } = await import(pathToFileURL(root + "/shared/recap.ts").href);

const recap = (text) => recapOf(text, "a1", null, "2026-11-28T00:00:00Z");

// Gist and Next line, with the project after the title.
{
  const n = doneNote("Fix login", "/home/dev/acme-web", recap("Fixed the redirect loop. 12 tests passed.\n\nNext: deploy to staging."));
  assert.equal(n.title, "Fix login · acme-web");
  assert.equal(n.body, "Fixed the redirect loop. 12 tests passed.\nNext: deploy to staging.");
}
// The project is not repeated when the title already names it.
assert.equal(doneNote("acme-web: tidy", "/w/acme-web", null).title, "acme-web: tidy");
// A lettered question: "asks", with the options.
{
  const n = doneNote("Plan DB", "/w/app", recap("Two ways to go.\n\nWhich one?\n\nA) Postgres\nB) SQLite (recommended)"));
  assert.equal(n.title, "Plan DB · app asks");
  assert.match(n.body, /Which one\?/);
  assert.match(n.body, /A\) Postgres\nB\) SQLite/);
}
// A claim with no check is flagged.
{
  const n = doneNote(null, "/w/app", recap("Done, it works now."));
  assert.equal(n.title, "Agent · app");
  assert.match(n.body, /Not verified\.$/);
}
// Spanish answers parse too.
assert.equal(doneNote("X", "/w/x2", recap("Hecho el cambio (medido).\n\nSiguiente: revisar CI.")).body, "Hecho el cambio (medido).\nNext: revisar CI.");
// No recap at all.
assert.equal(doneNote("X", "/", null).body, "Finished.");
// Long answers are clipped.
assert.ok(doneNote("X", "/w/a", recap("word ".repeat(200))).body.length <= 220);
// A long gist never pushes the Next line out.
{
  const n = doneNote("X", "/w/a", recap(`${"The suite passes on a fresh run with every case covered. ".repeat(6)}\n\nNext: commit the change.`));
  assert.ok(n.body.length <= 220, n.body);
  assert.match(n.body, /…\nNext: commit the change\.$/);
}

// Who stays quiet.
const top = { parentAgentId: null, background: false, metadata: {} };
assert.equal(quietFinish(top), false);
assert.equal(quietFinish({ ...top, metadata: { "faro.role": "captain" } }), false);
assert.equal(quietFinish({ ...top, metadata: { "faro.role": "judge", "faro.arena": "s1" } }), false, "the judge's verdict is news");
assert.equal(quietFinish({ ...top, background: true }), true);
assert.equal(quietFinish({ ...top, parentAgentId: "p" }), true);
assert.equal(quietFinish({ ...top, metadata: { "faro.delegatedBy": "p" } }), true);
assert.equal(quietFinish({ ...top, metadata: { "faro.council.id": "c" } }), true);
assert.equal(quietFinish({ ...top, metadata: { "faro.role": "council-chair" } }), true);
assert.equal(quietFinish({ ...top, metadata: { "faro.swarm.id": "s" } }), true);
assert.equal(quietFinish({ ...top, metadata: { "faro.restart": { at: "x" } } }), true);
console.log("done: all passed");
