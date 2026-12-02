import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const S = await load("/shared/steer.ts");
const N = await load("/shared/notes.ts");
const B = await load("/shared/blocks.ts");
const C = await load("/shared/capsule.ts");
const W = await load("/shared/btw.ts");
const X = await load("/shared/nextprompt.ts");

// 1. A held steer is read back from metadata, tolerating a missing or foreign shape.
{
  assert.equal(S.readSteer(null), null);
  assert.equal(S.readSteer({}), null);
  assert.equal(S.readSteer({ "faro.steer": "nope" }), null);
  assert.equal(S.readSteer({ "faro.steer": { id: "a", text: "  " } }), null, "an empty text is no hold");
  const h = S.readSteer({ "faro.steer": { id: "a", text: "use the shared clock", mode: "weird", at: "2026-01-01T00:00:00Z", until: 1000 } });
  assert.equal(h.mode, "steer", "an unknown mode is a steer, the gentler one");
  assert.equal(S.readSteer({ "faro.steer": { id: "a", text: "x", mode: "interrupt", until: 5 } }).mode, "interrupt");
  assert.equal(S.readSteer({ "faro.steer": { id: "a", text: "x", until: "soon" } }).until, 0);
}

// 2. The window counts down, stops at 0, and a failed hold waits for you instead of counting.
{
  const hold = { id: "a", text: "x", mode: "steer", at: "", until: 10_000 };
  assert.equal(S.holdLeft(hold, 7_000), 3_000);
  assert.equal(S.holdLeft(hold, 12_000), 0);
  assert.equal(S.holdWaits(hold), false);
  assert.equal(S.holdWaits({ ...hold, error: "offline" }), true);
  assert.equal(S.holdWaits({ ...hold, until: 0 }), true);
  assert.equal(S.holdMs(undefined), 3_000, "the default is three seconds");
  assert.equal(S.holdMs(0), 0, "zero sends at once");
  assert.equal(S.holdMs(99), 10_000, "the window has a ceiling");
  assert.equal(S.holdMs(-4), 0);
}

// 3. The pill's words: the text trimmed, the seconds rounded up and never 0, an error says it wasn't sent.
{
  const hold = { id: "a", text: "Use the shared clock\nfor this one", mode: "steer", at: "", until: 10_000 };
  const l = S.holdLabel(hold, 2_900);
  assert.equal(l.title, "Steers in {s} s: {text}");
  assert.equal(l.vars.s, 3, "2.9 s shows as 3");
  assert.equal(l.vars.text, "Use the shared clock for this one", "line breaks fold to spaces");
  assert.equal(S.holdLabel(hold, 0).vars.s, 1, "never 0 s");
  assert.equal(S.holdLabel({ ...hold, mode: "interrupt" }, 2_900).title, "Interrupts in {s} s: {text}");
  assert.equal(S.holdLabel({ ...hold, error: "offline" }, 2_900).title, "Not sent: {text}");
  const long = S.holdLabel({ ...hold, text: "x".repeat(200) }, 0).vars.text;
  assert.ok(long.length <= 44 && long.endsWith("…"));
  // The window is the hold's own two stamps, so a daemon whose clock is off doesn't change it.
  assert.equal(S.holdWindow({ at: "2026-01-01T00:00:00.000Z", until: Date.parse("2026-01-01T00:00:03.000Z") }), 3_000);
  assert.equal(S.holdWindow({ at: "garbage", until: 5 }), 0);
}

// 4. A second message inside the window joins the first; an interrupt wins.
{
  const old = { id: "a", text: "First.", mode: "steer", at: "", until: 1 };
  assert.deepEqual(S.mergeHold(null, "Hello", "steer"), { text: "Hello", mode: "steer" });
  assert.deepEqual(S.mergeHold(old, "Second.", "steer"), { text: "First.\n\nSecond.", mode: "steer" });
  assert.equal(S.mergeHold(old, "Second.", "interrupt").mode, "interrupt");
  assert.equal(S.mergeHold({ ...old, mode: "interrupt" }, "Second.", "steer").mode, "interrupt");
}

// 5. The mark's data is validated; ids differ.
{
  assert.deepEqual(S.markData.parse({ mode: "steer" }), { mode: "steer" });
  assert.throws(() => S.markData.parse({ mode: "queue" }));
  assert.notEqual(S.newSteerId(), S.newSteerId());
  assert.equal(S.MARK_TEXT.interrupt.title, "Interrupted");
  assert.equal(S.MARK_TEXT.steer.title, "Steered");
}

// 6. A note becomes one attachment: where it is, what to do, a stable id so it can't double up.
{
  const line = { kind: "line", path: "client/panel.tsx", line: 204, side: "new", excerpt: "+ const a = 1;\n- const a = 2;", note: "Rename this to `flush`" };
  const item = N.noteItem(line);
  assert.equal(item.identifier, "panel.tsx:204");
  assert.equal(item.title, "Rename this to `flush`");
  assert.equal(item.resourceType, "note-line");
  assert.match(item.text, /Review note on client\/panel\.tsx:204/);
  assert.match(item.text, /```diff\n\+ const a = 1;/);
  assert.ok(item.text.endsWith("Rename this to `flush`"));
  assert.doesNotThrow(() => new URL(item.url), "Paseo wants a real link");
  assert.equal(N.noteItem(line).id, item.id, "the same note, the same id");
  assert.notEqual(N.noteItem({ ...line, note: "Another" }).id, item.id);
  assert.notEqual(N.noteItem({ ...line, line: 205 }).id, item.id);
  assert.match(N.noteItem({ ...line, side: "old" }).text, /a removed line/);
  assert.equal(N.noteWhere({ ...line, line: null }), "panel.tsx");
}

// 7. Plan, quote and side-chat notes read their own way; long text is cut.
{
  const plan = N.noteItem({ kind: "plan", step: "Move search to the top", note: "Keep the filter" });
  assert.equal(plan.identifier, "Plan · Move search to the top");
  assert.match(plan.text, /Note on this step of your plan: Move search to the top\nKeep the filter/);
  const quote = N.noteItem({ kind: "quote", quote: "It only read popover.tsx.\nNothing changed.", note: "Say which file" });
  assert.match(quote.text, /> It only read popover\.tsx\.\n> Nothing changed\./);
  assert.match(quote.identifier, /^“It only read/);
  const btw = N.noteItem({ kind: "btw", question: "What did it read?", answer: "Two files." });
  assert.equal(btw.title, "What did it read?");
  assert.match(btw.text, /Q: What did it read\?\nA: Two files\./);
  assert.ok(N.noteItem({ kind: "plan", step: "s", note: "x".repeat(20_000) }).text.length <= 6_000);
  assert.ok(N.noteItem({ kind: "plan", step: "s", note: "y ".repeat(200) }).title.length <= 64);
}

// 8. Adding a batch twice adds nothing the second time, and a batch doesn't repeat itself.
{
  const a = { kind: "plan", step: "one", note: "A" };
  const b = { kind: "plan", step: "two", note: "B" };
  const first = N.freshNotes([], [a, b, a]);
  assert.equal(first.length, 2, "a duplicate in the batch is one chip");
  assert.equal(N.freshNotes(first.map((item) => ({ item })), [a, b]).length, 0);
  assert.equal(N.freshNotes(first.slice(0, 1).map((item) => ({ item })), [a, b]).length, 1);
}

// 9. Shell blocks: fenced sh/bash/console blocks give commands; other languages and prose don't.
{
  const text = [
    "Run these:",
    "```bash",
    "# install first",
    "npm install",
    "npm test -- --watch=false",
    "```",
    "and this is code, not a command:",
    "```ts",
    "const a = 1;",
    "```",
    "~~~sh",
    "git status",
    "~~~",
  ].join("\n");
  assert.deepEqual(B.shellCommands(text).map((c) => c.command), ["npm install", "npm test -- --watch=false", "git status"]);
  assert.deepEqual(B.shellCommands("no code here"), []);
  assert.deepEqual(B.shellCommands("```\nnpm i\n```"), [], "an unlabelled fence is not assumed to be shell");
}

// 10. A console block counts only the lines after a prompt; output lines are not commands.
{
  const text = ["```console", "$ npm run build", "> app@1.0.0 build", "built in 3s", "$ ls dist", "index.js", "```"].join("\n");
  assert.deepEqual(B.shellCommands(text).map((c) => c.command), ["npm run build", "ls dist"]);
  assert.deepEqual(B.shellCommands("```sh\n$ git log -1\n```").map((c) => c.command), ["git log -1"], "a leading $ is dropped in sh too");
}

// 11. A backslash continuation and a heredoc stay whole; an unfinished one is dropped.
{
  const cont = B.shellCommands("```bash\ndocker run \\\n  -p 80:80 \\\n  nginx\necho done\n```").map((c) => c.command);
  assert.deepEqual(cont, ["docker run \\\n  -p 80:80 \\\n  nginx", "echo done"]);
  const doc = B.shellCommands("```bash\ncat <<EOF > a.txt\nhello\nEOF\nls\n```").map((c) => c.command);
  assert.deepEqual(doc, ["cat <<EOF > a.txt\nhello\nEOF", "ls"]);
  assert.deepEqual(B.shellCommands("```bash\nfoo \\\n```"), [], "a command that never ends isn't offered");
  assert.deepEqual(B.shellCommands("```bash\ncat <<EOF\nnever closed\n```"), []);
}

// 12. At most six, no repeats, nothing long enough to hide a surprise.
{
  const many = "```sh\n" + Array.from({ length: 12 }, (_, i) => `echo ${i}`).join("\n") + "\n```";
  assert.equal(B.shellCommands(many).length, B.MAX_COMMANDS);
  assert.equal(B.shellCommands("```sh\nls\nls\n```").length, 1);
  assert.deepEqual(B.shellCommands("```sh\n" + "x".repeat(700) + "\n```"), []);
  assert.equal(B.runnable("npm test"), true);
  assert.equal(B.runnable("a\nb"), true, "a whole multi-line command is shown in full, so it may run");
  assert.equal(B.runnable("echo hi\u0000; rm x"), false, "a NUL can hide text");
  assert.equal(B.runnable("echo \u001b[2Jhi"), false, "so can an escape");
  assert.equal(B.runnable("  "), false);
}

// 13. The exit code comes from our own mark, never from the echoed command line.
{
  const win = B.withExit("npm test", true);
  const unix = B.withExit("npm test", false);
  assert.match(unix, /^npm test\n__faro=\$\?; echo "\[faro-exit \$__faro\]"$/);
  assert.match(win, /^npm test\r\necho \[faro-exit %ERRORLEVEL%\]$/);
  // The shell echoes what we typed: no digits yet, so no result.
  assert.equal(B.exitCodeOf(`$ npm test\n$ __faro=$?; echo "[faro-exit $__faro]"\n`), null);
  assert.equal(B.exitCodeOf("ok\n[faro-exit 0]\n$ "), 0);
  assert.equal(B.exitCodeOf("fail\n[faro-exit 2]\n"), 2);
  assert.equal(B.exitCodeOf("a\n[faro-exit 0]\nb\n[faro-exit 130]\n"), 130, "the last one counts");
  const screen = `$ npm test\n$ __faro=$?; echo "[faro-exit $__faro]"\nPASS a\nPASS b\n[faro-exit 0]\n$ `;
  assert.equal(B.outputOf(screen, "npm test"), "PASS a\nPASS b", "our lines and the typed command are left out");
}

// 14. Capsule words: only what is there, with the counts apart from the nouns.
{
  assert.deepEqual(C.capsuleParts({ helpers: 0, terminals: 0, background: 0 }), []);
  const p = C.capsuleParts({ helpers: 2, terminals: 1, background: 0 });
  assert.deepEqual(p.map((x) => x.n), [2, 1]);
  assert.equal(p[0].many, "{n} helpers");
  assert.equal(p[1].one, "{n} terminal");
  assert.equal(C.capsuleTotal({ helpers: 2, terminals: 1, background: 3 }), 6);
}

// 15. Elapsed time, the last lines, a port, a name.
{
  assert.equal(C.elapsedText(0, 65_000), "1:05");
  assert.equal(C.elapsedText(0, 3_725_000), "1:02:05");
  assert.equal(C.elapsedText(10_000, 5_000), "0:00", "never negative");
  assert.deepEqual(C.lastLines(["a", "", "b  ", "c", "d"], 3), ["b", "c", "d"]);
  assert.deepEqual(C.lastLines(["x".repeat(300)], 3, 10), ["xxxxxxxxx…"]);
  assert.equal(C.portOf("  ➜  Local:   http://localhost:5173/"), 5173);
  assert.equal(C.portOf("listening on port 8080"), 8080);
  assert.equal(C.portOf("Server at 127.0.0.1:3000"), 3000);
  assert.equal(C.portOf("took 12:34 minutes"), null);
  assert.equal(C.portOf("localhost:99999"), null);
  assert.equal(C.terminalName("  npm   run dev  "), "npm run dev");
  assert.equal(C.terminalName(""), "Terminal");
  assert.ok(C.terminalName("y".repeat(100)).length <= 48);
}

// 16. The thread excerpt names what happened and cuts from the old end.
{
  const items = [
    { type: "user_message", text: "Move search to the top" },
    { type: "tool_call", detail: { type: "read", filePath: "client/popover.tsx" } },
    { type: "tool_call", detail: { type: "edit", filePath: "client/picker.tsx" } },
    { type: "tool_call", detail: { type: "shell", command: "npm test", exitCode: 1 } },
    { type: "reasoning", text: "thinking out loud" },
    { type: "assistant_message", text: "Moved it.\n\nNext: check dark." },
  ];
  const lines = W.threadLines(items);
  assert.deepEqual(lines, [
    "You: Move search to the top",
    "Agent read client/popover.tsx",
    "Agent edited client/picker.tsx",
    "Agent ran `npm test` (exit 1)",
    "Agent: Moved it. Next: check dark.",
  ]);
  const cut = W.threadExcerpt(items, 70);
  assert.ok(cut.endsWith("Agent: Moved it. Next: check dark."), "the end is kept");
  assert.ok(!cut.includes("Move search"), "the beginning goes first");
  assert.equal(W.threadExcerpt([], 100), "");
  assert.ok(W.threadExcerpt([{ type: "user_message", text: "z".repeat(5000) }], 100).length > 0, "one long line still gives something");
}

// 17. The side-chat prompt forbids changes and carries the question; a follow-up repeats less.
{
  const first = W.btwPrompt("You: hi", "What did it read?", true);
  assert.match(first, /Change nothing/);
  assert.match(first, /## Question\nWhat did it read\?$/);
  const again = W.btwPrompt("You: hi", "And then?", false);
  assert.ok(!again.includes("side-chat helper"), "the rules are not repeated");
  assert.match(again, /Same rules/);
}

// 18. "Is this right?": the reply is read for its verdict and evidence; a broken form still shows.
{
  assert.deepEqual(W.parseVerdict("Verdict: Wrong\nEvidence: `client/a.ts` never calls it."), { verdict: "wrong", evidence: "`client/a.ts` never calls it." });
  assert.equal(W.parseVerdict("verdict: partly\nevidence: Two of three.").verdict, "partly");
  assert.equal(W.parseVerdict("**Verdict:** Right\nEvidence: Ran it.").verdict, "right");
  const loose = W.parseVerdict("It looks fine to me.");
  assert.equal(loose.verdict, null);
  assert.equal(loose.evidence, "It looks fine to me.");
  const fix = W.fixPrompt("All tests pass", "wrong", "Two fail.", "Codex");
  assert.match(fix, /A second reviewer \(Codex\)/);
  assert.match(fix, /found it wrong/);
  assert.match(fix, /> All tests pass/);
  assert.match(W.fixPrompt("x", "partly", "e", "Codex"), /only partly right/);
  assert.match(W.checkPrompt("", "The migration is safe"), /## The claim to check\nThe migration is safe$/);
}

// 19. Claims to pick from: sentences with substance, no code, no questions.
{
  const answer = "It adds a table.\n\nIt has two indexes on patient_id and starts_at. See below:\n```sql\nCREATE TABLE a (id int);\n```\n\nShould I run it on staging?\n- Rollback is a single DROP TABLE statement away.";
  const claims = W.claimsOf(answer);
  assert.ok(claims.includes("It has two indexes on patient_id and starts_at. See below:") || claims.some((c) => c.startsWith("It has two indexes")));
  assert.ok(claims.some((c) => c.startsWith("Rollback is a single DROP")), "a list item loses its bullet");
  assert.ok(!claims.some((c) => c.includes("CREATE TABLE")), "code is left out");
  assert.ok(!claims.some((c) => c.endsWith("?")), "a question isn't a claim");
  assert.ok(!claims.includes("It adds a table."), "too short to be worth checking");
  assert.ok(W.claimsOf("A sentence that is long enough to count. ".repeat(30)).length <= 12);
}

// 20. The Next line becomes a message in your voice; the chip is short; the offer hides when it should.
{
  assert.equal(X.nextPrompt("I'll run the migration on staging"), "Go ahead and run the migration on staging.");
  assert.equal(X.nextPrompt("Next I will check the dark theme."), "Go ahead and check the dark theme.");
  assert.equal(X.nextPrompt("Voy a ejecutar la migración"), "Adelante, ejecutar la migración.");
  assert.equal(X.nextPrompt("run the migration"), "Run the migration.");
  assert.equal(X.nextPrompt("  "), "");
  assert.equal(X.nextChip("x".repeat(100)).length, 54);
  const recap = { v: 1, at: "2026-01-01T00:00:00Z", agentId: "a", gist: null, next: "I'll run it", question: null, choices: null, context: null };
  const base = { metadata: { "faro.recap": recap }, status: "idle", typing: false, dismissed: null, held: false };
  assert.deepEqual(X.nextOffer(base), { next: "I'll run it", at: "2026-01-01T00:00:00Z" });
  assert.equal(X.nextOffer({ ...base, status: "running" }), null, "not while it works");
  assert.equal(X.nextOffer({ ...base, typing: true }), null, "not once you type");
  assert.equal(X.nextOffer({ ...base, held: true }), null, "not while a steer waits");
  assert.equal(X.nextOffer({ ...base, dismissed: recap.at }), null, "not after you set it aside");
  assert.equal(X.nextOffer({ ...base, dismissed: "an older one" })?.next, "I'll run it");
  assert.equal(X.nextOffer({ ...base, metadata: { "faro.recap": { ...recap, question: "Which one?" } } }), null, "not when it asks you something");
  assert.equal(X.nextOffer({ ...base, metadata: { "faro.recap": { ...recap, next: null } } }), null);
  assert.equal(X.nextOffer({ ...base, metadata: {} }), null);
}

console.log("composer port: ok");
