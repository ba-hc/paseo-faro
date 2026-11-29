import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
process.env.OPENCODE_API_KEY = "sk-test-secreta";
const { decideKind } = await import(pathToFileURL(root + "/server/decider.ts").href);

const calls = [];
let reply = null;
globalThis.fetch = async (url, init) => {
  calls.push({ url, init, body: JSON.parse(init.body) });
  return reply();
};
const ok = (choice, confidence) => () => new Response(JSON.stringify({ answers: { kind: { type: "choice", choice, confidence, probabilities: { [choice]: confidence } } } }), { status: 200 });
const errors = [];
console.error = (...a) => errors.push(a.join(" "));
const values = (routeDecider) => ({ routeDecider });

// Off and sure prompts never call out.
let d = await decideKind("Arregla el layout del botón de guardar", values("off"));
assert.deepEqual([d.by, d.kind, calls.length], ["rules", "debug", 0]);
d = await decideKind("Revisa el PR #12 antes de mergear", values("go"));
assert.deepEqual([d.by, d.kind, calls.length], ["rules", "review", 0]);
d = await decideKind("hola", values("go"));
assert.equal(calls.length, 0, "too short to ask");
console.log("ok: no call when the rules settle it");

// A tie goes to Go, with only the text, the Bearer key and the seven kinds.
reply = ok("ui", 0.82);
d = await decideKind("Arregla el layout del botón de guardar", values("go"));
assert.deepEqual([d.by, d.kind], ["go", "ui"]);
assert.equal(calls[0].url, "https://opencode.ai/inference/go/systemone/v1/systemone");
assert.equal(calls[0].init.headers.authorization, "Bearer sk-test-secreta");
assert.equal(calls[0].body.state, "Arregla el layout del botón de guardar");
assert.deepEqual(Object.keys(calls[0].body.questions.kind.criteria).sort(), ["build", "debug", "explore", "plan", "quick", "review", "ui"]);
d = await decideKind("Arregla el layout del botón de guardar", values("go"));
assert.equal(calls.length, 1, "cached");
console.log("ok: tie settled by Gemini Decision 1 via Go, cached");

// A weak answer outside the rules' hits is ignored; inside them it breaks the tie.
reply = ok("plan", 0.41);
d = await decideKind("Añade paginación al listado de citas con su test de integración", values("go"));
assert.deepEqual([d.by, d.kind], ["rules", "build"], "short with no keyword: the rules say build, not quick");
reply = ok("ui", 0.45);
d = await decideKind("El tema oscuro falla en la pantalla de ajustes", values("go"));
assert.deepEqual([d.by, d.kind], ["go", "ui"]);
console.log("ok: confidence threshold");

// Gemini directly uses x-goog-api-key and input.
process.env.GEMINI_API_KEY = "g-test";
reply = ok("explore", 0.9);
d = await decideKind("Necesito que el servicio de facturación valide el NIF del cliente antes de emitir", values("gemini"));
const last = calls.at(-1);
assert.equal(last.url, "https://generativelanguage.googleapis.com/v1beta/decisions");
assert.equal(last.init.headers["x-goog-api-key"], "g-test");
assert.equal(last.body.input.startsWith("Necesito"), true);
assert.deepEqual([d.by, d.kind], ["gemini", "explore"]);
console.log("ok: Gemini API variant");

// A bad key falls back, never logs the key, and backs off.
reply = () => new Response("invalid key sk-test-secreta", { status: 401 });
d = await decideKind("Migra la tabla de clientes a la nueva columna de consentimiento", values("go"));
assert.equal(d.by, "rules");
assert.ok(errors.some((e) => e.includes("HTTP 401")), errors.join("\n"));
assert.ok(!errors.some((e) => e.includes("sk-test-secreta")), "key redacted");
const before = calls.length;
d = await decideKind("Otra tarea distinta sin palabras clave conocidas por las reglas", values("go"));
assert.deepEqual([d.by, calls.length], ["rules", before], "backs off after a failure");
console.log("ok: failures fall back, redact the key and back off");

// A backoff on one mode leaves the other free, and answers are cached per mode.
reply = ok("debug", 0.9);
d = await decideKind("Otra tarea distinta sin palabras clave conocidas por las reglas", values("gemini"));
assert.deepEqual([d.by, d.kind], ["gemini", "debug"], "Go's backoff doesn't block Gemini");
console.log("ok: backoff and cache per mode");
