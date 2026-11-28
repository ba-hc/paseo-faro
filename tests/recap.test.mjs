import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { parseChoices, nextLine, gistOf, recapOf, readRecap, answerFor, RECAP_META } = await import(pathToFileURL(root + "/shared/recap.ts").href);

// 1. A Spanish question with lettered options and a recommendation line.
let t = `He revisado el módulo de pagos. Hay dos formas de seguir.

¿Cómo quieres manejar los reintentos?

**A)** Reintentar en el cliente con backoff exponencial
**B)** Mover los reintentos a una cola en el servidor (recomendado)
**C)** Dejarlo como está

Recomiendo la B porque sobrevive a recargas.`;
let p = parseChoices(t);
assert.equal(p.choices.length, 3);
assert.deepEqual(p.choices.map((c) => c.letter), ["A", "B", "C"]);
assert.equal(p.choices[1].text, "Mover los reintentos a una cola en el servidor");
assert.equal(p.choices[1].recommended, true);
assert.equal(p.choices[0].recommended, false);
assert.equal(p.question, "¿Cómo quieres manejar los reintentos?");
assert.equal(answerFor(p.choices[1]), "B) Mover los reintentos a una cola en el servidor");

// 2. Bulleted "Opción X —" form, English recommendation.
t = `Which approach?\n\n- Opción A — Keep SQLite\n- Opción B — Move to Postgres\n\nRecommended: A`;
p = parseChoices(t);
assert.deepEqual(p.choices.map((c) => [c.letter, c.text, c.recommended]), [["A", "Keep SQLite", true], ["B", "Move to Postgres", false]]);

// 3. Lettered steps mid-message followed by lots of prose: not a question.
t = `Plan:\nA. Leer\nB. Escribir\n\nDespués hice esto.\nY esto.\nY lo otro.\nY más.\nY al final verifiqué todo con los tests.`;
assert.equal(parseChoices(t), null);

// 4. Options without any question or recommendation: no chips.
t = `Resultados:\nA) 12 ms\nB) 15 ms`;
assert.equal(parseChoices(t), null);

// 5. Options inside a code fence are ignored.
t = "¿Cuál?\n```\nA) uno\nB) dos\n```\nListo.";
assert.equal(parseChoices(t), null);

// 6. Must start at A and be consecutive.
assert.equal(parseChoices("¿Cuál prefieres?\nB) uno\nC) dos"), null);
assert.equal(parseChoices("¿Cuál prefieres?\nA) uno\nC) dos"), null);

// 7. Multi-line option with an indented continuation.
p = parseChoices("¿Qué hago?\nA) Rehacer el layout\n   con grid en vez de flex\nB) Parchear el margen");
assert.equal(p.choices[0].text, "Rehacer el layout con grid en vez de flex");

// 8. Siguiente line and gist.
t = `## Hecho\n\nArreglé el fallo del login: el token caducaba antes de tiempo porque el reloj del servidor iba 3 minutos adelantado.\n\n| a | b |\n|---|---|\n\n**Siguiente:** desplegar en staging y probar con tu cuenta.`;
assert.equal(nextLine(t), "desplegar en staging y probar con tu cuenta.");
assert.match(gistOf(t), /^Arreglé el fallo del login: el token caducaba/);
assert.equal(nextLine("nada"), null);

// 9. Long gist is clipped on a word.
const long = "palabra ".repeat(80);
const g = gistOf(long);
assert.ok(g.length <= 221 && g.endsWith("…"), g);

// 10. recapOf + readRecap round trip; foreign shapes are rejected.
const r = recapOf("¿Seguimos?\nA) Sí\nB) No", "agent-1", 0.42, "2026-11-28T00:00:00.000Z");
assert.equal(r.choices.length, 2);
assert.deepEqual(readRecap({ [RECAP_META]: JSON.parse(JSON.stringify(r)) }), r);
assert.equal(readRecap({ [RECAP_META]: { at: 1 } }), null);
assert.equal(readRecap(null), null);

// 11. A plain ordinary answer has no choices.
assert.equal(recapOf("Listo. He cambiado 3 archivos y los tests pasan.", "x", null).choices, null);

// 12. Bold option text keeps no stray markers; a bold letter still parses.
const bold = parseChoices("Which would you like?\nA) **I do it myself** (recommended). A few calls.\nB) **Retry later**, once providers load.");
assert.deepEqual(bold.choices.map((c) => c.text), ["I do it myself. A few calls.", "Retry later, once providers load."]);
assert.equal(bold.choices[0].recommended, true);
const boldLetter = parseChoices("Which one?\n**A.** Keep it\n**B.** Drop it");
assert.deepEqual(boldLetter.choices.map((c) => c.text), ["Keep it", "Drop it"]);

console.log("recap: ok");
