import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const M = await load("/shared/memory.ts");
const S = await load("/server/memory.ts");
const W = await load("/server/memory-wire.ts");
const C = await load("/shared/memory-contracts.ts");

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-01T12:00:00Z");
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();
let n = 0;
/** A record with every field filled in the way the daemon would. */
const rec = (o = {}) =>
  M.cleanRecord({ kind: "turn", id: `r${++n}`, project: "p", root: "/work/p", cwd: "/work/p", agentId: `agent-${n}`, title: "Work", ask: "", said: "", next: "", files: [], at: iso(1), ...o });
const tmp = (name) => mkdtemp(join(tmpdir(), `faro-memory-${name}-`));
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// ── Words ──
test("the tokenizer splits names, strips accents and drops stopwords", () => {
  assert.deepEqual(M.tokenize("fixAuthRedirect"), ["fix", "auth", "redirect"]);
  assert.deepEqual(M.tokenize("src/auth/fixRedirect.ts"), ["src", "auth", "fix", "redirect", "ts"]);
  assert.deepEqual(M.tokenize("auth_redirect-handler"), ["auth", "redirect", "handler"]);
  assert.deepEqual(M.tokenize("HTMLParser"), ["html", "parser"]);
  assert.deepEqual(M.tokenize("C:\\work\\app\\Login.tsx"), ["work", "app", "login", "tsx"]);
  // Accents come off, and the word is one.
  assert.deepEqual(M.tokenize("Diseño del menú móvil"), ["diseno", "menu", "movil"]);
  assert.deepEqual(M.tokenize("qué más"), []);
  // English and Spanish stopwords, and letters on their own.
  assert.deepEqual(M.tokenize("the fix is in a file"), ["fix", "file"]);
  assert.deepEqual(M.tokenize("para que no se rompa la sesión"), ["rompa", "sesion"]);
  assert.deepEqual(M.tokenize("x y 7 v2"), ["v2"]);
  // Numbers of two digits stay: an error code is a word.
  assert.deepEqual(M.tokenize("HTTP 401 on /login"), ["http", "401", "login"]);
  assert.deepEqual(M.tokenize(""), []);
});

// ── Search ──
const CORPUS = () => [
  rec({ id: "a", title: "Fix the auth redirect loop", ask: "Login redirects forever after signing in", said: "The loop came from the session cookie being set after the redirect; the write now comes first.", next: "Add a test for expired sessions.", files: ["src/auth/redirect.ts"] }),
  rec({ id: "b", title: "Add a dark mode toggle", ask: "Can we have dark mode?", said: "Added a theme toggle to settings.", files: ["client/theme.tsx"] }),
  rec({ id: "c", title: "Upgrade eslint", ask: "eslint is out of date", said: "Bumped eslint to v9 and migrated the flat config.", files: ["eslint.config.js"] }),
  rec({ id: "d", title: "Rate limit the API", ask: "Protect the public endpoints", said: "Added a token bucket limiter in the middleware.", files: ["server/middleware/limit.ts"] }),
  rec({ id: "e", title: "Arreglar el diseño del menú", ask: "El menú se rompe en móvil", said: "Se ajustó el diseño responsive del menú.", files: ["client/Menu.tsx"] }),
];

test("BM25 ranks the record that is about the words first", () => {
  const list = CORPUS();
  const top = (q) => M.searchMemory(list, q, { now: NOW })[0]?.record.id;
  assert.equal(top("redirect loop"), "a");
  assert.equal(top("eslint config"), "c");
  assert.equal(top("limiter middleware"), "d");
  assert.equal(top("dark theme"), "b");
  // A file name finds the turn that touched it, by its parts.
  assert.equal(top("redirect.ts"), "a");
  assert.equal(top("middleware/limit"), "d");
  // Accents don't matter on either side, and Spanish stopwords are ignored.
  assert.equal(top("menu diseno movil"), "e");
  assert.equal(top("el diseño del menú"), "e");
  // What no record has is not a result.
  assert.deepEqual(M.searchMemory(list, "kubernetes", { now: NOW }), []);
  assert.deepEqual(M.searchMemory(list, "", { now: NOW }), []);
  assert.deepEqual(M.searchMemory([], "redirect", { now: NOW }), []);
  // The results are in score order, each with the words it matched in the query's order.
  const many = M.searchMemory(list, "added redirect settings", { now: NOW });
  assert.ok(many.length >= 2);
  for (let i = 1; i < many.length; i++) assert.ok(many[i - 1].score >= many[i].score);
  assert.deepEqual(many.find((h) => h.record.id === "a").terms, ["redirect"]);
  assert.deepEqual(M.searchMemory(list, "settings toggle added", { now: NOW }).find((h) => h.record.id === "b").terms, ["settings", "toggle", "added"]);
  // limit
  assert.equal(M.searchMemory(list, "added redirect settings", { now: NOW, limit: 1 }).length, 1);
  // A question of only stopwords has no words to look for.
  assert.deepEqual(M.searchMemory(list, "what was it", { now: NOW }), []);
});

test("a file counts more than a word, a note more than a turn, a newer record a little more", () => {
  const said = rec({ id: "s", title: "Task", said: "alpha beta gamma" });
  const filed = rec({ id: "f", title: "Task", said: "alpha beta", files: ["gamma"] });
  assert.equal(M.searchMemory([said, filed], "gamma", { now: NOW })[0].record.id, "f");

  const turn = rec({ id: "t", title: "Same", said: "Pinned the node version to 22 in CI" });
  const note = rec({ id: "n", kind: "note", title: "Same", said: "Pinned the node version to 22 in CI" });
  const hits = M.searchMemory([turn, note], "node version", { now: NOW });
  assert.equal(hits[0].record.id, "n");
  assert.ok(Math.abs(hits[0].score / hits[1].score - 1.3) < 1e-9);
  const decision = rec({ id: "d", kind: "decision", title: "Same", said: "Pinned the node version to 22 in CI" });
  assert.ok(M.searchMemory([turn, decision], "node version", { now: NOW })[0].record.id === "d");

  const fresh = rec({ id: "new", title: "Same", said: "Pinned the node version", at: iso(0) });
  const month = rec({ id: "month", title: "Same", said: "Pinned the node version", at: iso(30) });
  const old = rec({ id: "old", title: "Same", said: "Pinned the node version", at: iso(400) });
  const r = M.searchMemory([old, month, fresh], "node version", { now: NOW });
  assert.deepEqual(r.map((h) => h.record.id), ["new", "month", "old"]);
  // Mild: a year old record still scores within a fifth of a fresh one, and is found.
  assert.ok(r[2].score > r[0].score / 1.25);
  // The half-life is 30 days: the extra a month old record gets is half of a fresh one's.
  const base = r[2].score / (1 + 0.2 * Math.pow(0.5, 400 / 30));
  assert.ok(Math.abs(r[1].score / base - (1 + 0.1)) < 1e-9);
});

test("search looks in one project unless told to look everywhere, and leaves corrections out", () => {
  const list = [
    rec({ id: "p1", project: "p1", said: "The redirect was fixed" }),
    rec({ id: "p2", project: "p2", said: "The redirect was moved" }),
    rec({ id: "rule", project: "p1", kind: "rule", ask: "Never redirect to http" }),
  ];
  assert.deepEqual(M.searchMemory(list, "redirect", { project: "p1", now: NOW }).map((h) => h.record.id), ["p1"]);
  assert.deepEqual(M.searchMemory(list, "redirect", { project: "p2", now: NOW }).map((h) => h.record.id), ["p2"]);
  assert.deepEqual(M.searchMemory(list, "redirect", { project: null, now: NOW }).map((h) => h.record.id).sort(), ["p1", "p2"]);
  assert.deepEqual(M.searchMemory(list, "redirect", { project: "p1", kinds: ["rule"], now: NOW }).map((h) => h.record.id), ["rule"]);
  // The newest first when there is nothing to search for.
  const recent = M.recentRecords([rec({ id: "x", at: iso(5) }), rec({ id: "y", at: iso(1) }), rec({ id: "z", kind: "rule", at: iso(0) })], { limit: 5 });
  assert.deepEqual(recent.map((r) => r.id), ["y", "x"]);
});

test("a snippet is the sentence that matches, and the matched words can be marked", () => {
  const r = rec({ said: "Chose SQLite over Postgres for the cache. The migration runs at startup. Tests use an in-memory database." });
  const [hit] = M.searchMemory([r], "migration startup", { now: NOW });
  assert.equal(hit.snippet, "The migration runs at startup.");
  assert.deepEqual(hit.terms, ["migration", "startup"]);
  // When it is the ask that matches, that is where the snippet comes from.
  const asked = rec({ ask: "Why does the cache evict early?", said: "Looked into it. Nothing found." });
  assert.equal(M.searchMemory([asked], "evict", { now: NOW })[0].snippet, "Why does the cache evict early?");

  const pieces = M.highlight("Fixed authRedirect in src/auth/redirect.ts", ["redirect"]);
  assert.deepEqual(pieces.filter((p) => p.hit).map((p) => p.text), ["authRedirect", "redirect"]);
  assert.equal(pieces.map((p) => p.text).join(""), "Fixed authRedirect in src/auth/redirect.ts");
  assert.deepEqual(M.highlight("El diseño responsive", ["diseno"]).filter((p) => p.hit).map((p) => p.text), ["diseño"]);
  assert.deepEqual(M.highlight("nothing here", ["redirect"]), [{ text: "nothing here", hit: false }]);
  assert.deepEqual(M.highlight("", ["x"]), []);

  // A long sentence is cut around the match, with an ellipsis where it was cut.
  const long = `${"filler ".repeat(60)}the redirect bug is here${" tail".repeat(60)}`;
  const cut = M.bestSentence(long, ["redirect"], 120);
  assert.ok(cut.length <= 125, String(cut.length));
  assert.ok(cut.includes("redirect"));
  assert.ok(cut.startsWith("…") && cut.endsWith("…"));
  assert.equal(M.bestSentence("", ["x"]), "");
});

test("what an agent reads back is one line per result, within 2,500 characters", () => {
  const a = rec({ id: "a", agentId: "4f2a1c99", title: "Fix the auth redirect", ask: "Login loops forever", said: "The session cookie was written after the redirect.", next: "Add a test.", files: ["src/auth/redirect.ts"], at: "2026-11-30T09:00:00Z" });
  const hits = M.searchMemory([a], "redirect cookie", { now: NOW });
  assert.equal(
    M.recallText(hits),
    "1. 2026-11-30 · «Fix the auth redirect» (thread 4f2a1c) — asked: Login loops forever — found: The session cookie was written after the redirect. — next: Add a test. — files: src/auth/redirect.ts",
  );
  assert.equal(M.recallText([]), "Nothing in this project's memory matches.");
  assert.equal(M.recallText([], { everywhere: true }), "Nothing in memory matches.");
  const note = rec({ kind: "note", agentId: "abcdef1234", said: "Redirects must stay relative.", files: [] });
  assert.match(M.recallText(M.searchMemory([note], "redirects", { now: NOW })), /^1\. \d{4}-\d\d-\d\d · note \(thread abcdef\) — found: Redirects must stay relative\.$/);
  const decision = rec({ kind: "decision", agentId: "ffeedd0011", title: "Use SQLite", ask: "Which database?", said: "SQLite, for one writer." });
  assert.match(M.recallText(M.searchMemory([decision], "database sqlite", { now: NOW })), /decision «Use SQLite» \(thread ffeedd\) — asked: Which database\? — decided: SQLite, for one writer\./);
  const where = M.recallText(M.searchMemory([a], "redirect", { now: NOW }), { everywhere: true });
  assert.match(where, /\[p\]/);
  // Many long results still fit.
  const big = Array.from({ length: 8 }, (_, i) => rec({ id: `big${i}`, title: `Redirect work ${i}`, ask: "redirect ".repeat(60), said: "redirect ".repeat(100), next: "redirect ".repeat(30), files: Array.from({ length: 12 }, (__, j) => `src/redirect/part${j}.ts`) }));
  const text = M.recallText(M.searchMemory(big, "redirect", { now: NOW, limit: 8 }));
  assert.ok(text.length <= 2500, String(text.length));
  assert.ok(text.split("\n").length >= 2);
});

// ── Records ──
test("a record has every text masked and capped", () => {
  const r = M.cleanRecord({
    kind: "turn",
    id: "x",
    project: "p",
    cwd: "/w",
    agentId: "a",
    title: "T".repeat(300),
    ask: "word ".repeat(200),
    said: "said ".repeat(300),
    next: "next ".repeat(100),
    files: Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`),
    at: iso(0),
  });
  assert.ok(r.title.length <= 120 && r.ask.length <= 400 && r.said.length <= 600 && r.next.length <= 160);
  assert.ok(r.ask.endsWith("…") && r.said.endsWith("…"));
  assert.equal(r.files.length, 12);
  // A key in anything that is kept is masked, and an env file's name is not kept.
  const k = M.cleanRecord({ kind: "turn", id: "k", project: "p", ask: "use sk-" + "ant-api03-abcdefghijklmnopqrstuvwxyz012345 please", said: "DATABASE_PASSWORD=hunter2 set", files: [".env", "src/a.ts", "keys/id_rsa", "a.pem"], at: iso(0) });
  assert.ok(!k.ask.includes("sk-ant") && k.ask.includes("[key]"));
  assert.ok(!k.said.includes("hunter2"));
  assert.deepEqual(k.files, ["src/a.ts"]);
  // Newlines become spaces: one line each.
  assert.equal(M.cleanRecord({ kind: "turn", id: "n", project: "p", ask: "a\n\n  b\tc", at: iso(0) }).ask, "a b c");
  // A bad date or no id is made up, not thrown on.
  const odd = M.cleanRecord({ kind: "note", project: "p", at: "yesterday", said: "hi there" });
  assert.ok(odd.id && Number.isFinite(Date.parse(odd.at)));
  // A note may be longer than a turn's gist; a correction is cut at 200.
  const longNote = M.cleanRecord({ kind: "note", id: "n2", project: "p", said: "word ".repeat(110), at: iso(0) }).said;
  assert.ok(longNote.length > 400 && longNote.length <= 500, String(longNote.length));
  assert.ok(M.cleanRecord({ kind: "turn", id: "n3", project: "p", said: "word ".repeat(110), at: iso(0) }).said.length <= 600);
  assert.ok(M.cleanRecord({ kind: "rule", id: "r", project: "p", ask: "never ".repeat(80), at: iso(0) }).ask.length <= 200);
  assert.equal(M.hashId("a", "b"), M.hashId("a", "b"));
  assert.notEqual(M.hashId("a", "b"), M.hashId("ab", ""));
});

test("a stored line comes back as a record, or as nothing", () => {
  const r = rec({ id: "k1", said: "kept", files: ["a.ts"] });
  assert.deepEqual(M.parseRecord(M.toLine(r)), r);
  for (const bad of ["", "not json", "[]", "null", '{"v":2,"id":"x","kind":"turn","project":"p"}', '{"v":1,"id":"x","kind":"other","project":"p"}', '{"v":1,"id":"","kind":"turn","project":"p"}', '{"v":1,"id":"x","kind":"turn"}']) assert.equal(M.parseRecord(bad), null, bad);
  const text = [M.toLine(rec({ id: "one", said: "first" })), "garbage", "", M.toLine(rec({ id: "two" })), M.toLine(rec({ id: "one", said: "second" }))].join("\r\n");
  const list = M.parseRecords(text);
  // The last copy of an id wins and counts as the newest.
  assert.deepEqual(list.map((x) => [x.id, x.said]), [["two", ""], ["one", "second"]]);
});

test("compaction keeps the newest within the count and the size", () => {
  const list = Array.from({ length: 10 }, (_, i) => rec({ id: `c${i}`, said: "x".repeat(50) }));
  const byCount = M.compactRecords(list, 4, 1_000_000);
  assert.deepEqual(byCount.keep.map((r) => r.id), ["c6", "c7", "c8", "c9"]);
  assert.equal(byCount.dropped, 6);
  const size = M.lineBytes(list[0]);
  const bySize = M.compactRecords(list, 100, size * 3 + 5);
  assert.deepEqual(bySize.keep.map((r) => r.id), ["c7", "c8", "c9"]);
  assert.ok(bySize.bytes <= size * 3 + 5);
  assert.equal(M.compactRecords(list).dropped, 0);
  assert.deepEqual(M.compactRecords([], 5, 5).keep, []);
});

// ── From a turn ──
const entriesOf = (cwd) => [
  { item: { type: "user_message", text: "Fix the auth redirect, it loops on /login" }, turnId: "t1" },
  { item: { type: "tool_call", status: "completed", detail: { type: "read", filePath: `${cwd}/src/auth.ts` } }, turnId: "t1" },
  { item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: `${cwd}/src/auth/redirect.ts` } }, turnId: "t1" },
  { item: { type: "tool_call", status: "failed", detail: { type: "edit", filePath: `${cwd}/src/broken.ts` } }, turnId: "t1" },
  { item: { type: "tool_call", status: "completed", detail: { type: "write", filePath: `${cwd}/tests/redirect.test.ts` } }, turnId: "t1" },
  { item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: `${cwd}/src/auth/redirect.ts` } }, turnId: "t1" },
  { item: { type: "tool_call", status: "completed", detail: { type: "write", filePath: "/elsewhere/.env" } }, turnId: "t1" },
  { item: { type: "tool_call", status: "completed", detail: { type: "shell", command: "npm test" } }, turnId: "t1" },
  { item: { type: "assistant_message", text: "Fixed it." }, turnId: "t1" },
];

test("a turn becomes a record from its messages and the files it edited", () => {
  for (const cwd of ["C:\\work\\app", "/work/app"]) {
    const sep = cwd.includes("\\") ? "\\" : "/";
    const entries = entriesOf(cwd).map((e) => (e.item.detail?.filePath?.startsWith(cwd) ? { ...e, item: { ...e.item, detail: { ...e.item.detail, filePath: e.item.detail.filePath.replace(/\//g, sep) } } } : e));
    assert.equal(M.askOf(entries), "Fix the auth redirect, it loops on /login");
    assert.deepEqual(M.userMessages(entries), ["Fix the auth redirect, it loops on /login"]);
    // Only what it edited or wrote, repo-relative, once each, and nothing a failed edit touched.
    assert.deepEqual(M.editedFiles(entries, cwd), ["src/auth/redirect.ts", "tests/redirect.test.ts", "/elsewhere/.env"]);
    const r = M.turnRecord({
      entries,
      recap: { gist: "The session cookie was written after the redirect.", next: "Add a test for expired sessions.", at: "2026-11-30T09:00:00.000Z" },
      agent: { id: "agent-1", title: "Auth redirect", cwd },
      project: { project: "c:/work/app", root: cwd },
      turnId: "t1",
    });
    assert.equal(r.kind, "turn");
    assert.equal(r.title, "Auth redirect");
    assert.equal(r.ask, "Fix the auth redirect, it loops on /login");
    assert.equal(r.said, "The session cookie was written after the redirect.");
    assert.equal(r.next, "Add a test for expired sessions.");
    // An env file's name is not kept.
    assert.deepEqual(r.files, ["src/auth/redirect.ts", "tests/redirect.test.ts"]);
    assert.equal(r.at, "2026-11-30T09:00:00.000Z");
    assert.equal(r.project, "c:/work/app");
    assert.equal(r.root, cwd);
    // The same turn always has the same id, so a hook that runs twice writes one record.
    const again = M.turnRecord({ entries, recap: { gist: "x", next: null, at: "2026-11-30T09:00:01.000Z" }, agent: { id: "agent-1", title: "Auth redirect", cwd }, project: { project: "c:/work/app", root: cwd }, turnId: "t1" });
    assert.equal(again.id, r.id);
  }
  const recap = { gist: "Done.", next: null, at: iso(0) };
  const base = { entries: entriesOf("/work/app"), agent: { id: "a", title: null, cwd: "/work/app" }, project: { project: "/work/app", root: "/work/app" } };
  // No gist: nothing to remember. No title: the first line of the ask.
  assert.equal(M.turnRecord({ ...base, recap: { gist: null, next: null, at: iso(0) } }), null);
  assert.equal(M.turnRecord({ ...base, recap: null }), null);
  assert.equal(M.turnRecord({ ...base, recap: { gist: "  ", next: null, at: iso(0) } }), null);
  assert.equal(M.turnRecord({ ...base, recap }).title, "Fix the auth redirect, it loops on /login");
  // A turn started with no message of its own has an empty ask.
  assert.equal(M.turnRecord({ ...base, entries: [], recap }).ask, "");
  // Secrets in what you typed do not get kept.
  const secret = M.turnRecord({ ...base, entries: [{ item: { type: "user_message", text: "deploy with token ghp" + "_abcdefghijklmnopqrstuvwxyz0123456789" } }], recap });
  assert.ok(!secret.ask.includes("ghp_"));
});

test("notes and decisions have their own kinds", () => {
  const agent = { id: "agent-9", title: "Refactor", cwd: "/work/app" };
  const project = { project: "/work/app", root: "/work/app" };
  const note = M.noteRecord({ text: "  The   cache key must include the locale. ", files: ["/work/app/src/cache.ts", "src/a.ts"], agent, project, at: iso(0) });
  assert.equal(note.kind, "note");
  assert.equal(note.said, "The cache key must include the locale.");
  assert.deepEqual(note.files, ["src/cache.ts", "src/a.ts"]);
  assert.equal(M.noteRecord({ text: "ok", agent, project }), null);
  assert.equal(M.noteRecord({ text: "same words", agent, project }).id, M.noteRecord({ text: "same words", agent, project }).id);
  const d = M.decisionRecord({ question: "Which database?", decision: "SQLite, for one writer.", title: "Use SQLite", agent: { id: "chair", cwd: "/work/app" }, project, at: iso(0) });
  assert.equal(d.kind, "decision");
  assert.equal(d.ask, "Which database?");
  const adr = M.decisionRecord({ question: "Which database?", decision: "SQLite, for one writer.", title: "Use SQLite", files: ["docs/adr/0001-use-sqlite.md"], agent: { id: "chair", cwd: "/work/app" }, project });
  // The ADR saved later is the same decision, with its file.
  assert.equal(adr.id, d.id);
  assert.deepEqual(adr.files, ["docs/adr/0001-use-sqlite.md"]);
  assert.equal(M.decisionRecord({ question: " ", decision: "", title: "x", agent: { id: "c", cwd: "/w" }, project }), null);
});

// ── Which project ──
test("the project is the repository's folder, whichever worktree you are in", async () => {
  assert.equal(M.projectFromCommonDir("C:/Users/ben/repo/.git"), "C:/Users/ben/repo");
  assert.equal(M.projectFromCommonDir("C:\\Users\\ben\\repo\\.git"), "C:/Users/ben/repo");
  assert.equal(M.projectFromCommonDir("/home/u/repo/.git/"), "/home/u/repo");
  assert.equal(M.projectFromCommonDir("/home/u/repo.git"), null);
  assert.equal(M.projectFromCommonDir("/home/u/repo/.git/modules/sub"), null);
  assert.equal(M.projectFromCommonDir(""), null);
  assert.equal(M.projectFromCommonDir("/.git"), "/");
  assert.equal(M.projectName("C:\\Users\\ben\\My App\\"), "My App");
  assert.equal(M.projectName("/work/app"), "app");

  const dir = await tmp("git");
  try {
    const repo = join(dir, "My Repo");
    await mkdir(repo);
    git(repo, "init", "-q");
    await writeFile(join(repo, "a.txt"), "a");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "one");
    const tree = join(dir, "worktree-b");
    git(repo, "worktree", "add", "-q", "-b", "feature", tree);
    await mkdir(join(repo, "src", "deep"), { recursive: true });
    S.resetProjects();
    const main = await S.projectOf(repo);
    const wt = await S.projectOf(tree);
    const deep = await S.projectOf(join(repo, "src", "deep"));
    assert.equal(wt.project, main.project);
    assert.equal(deep.project, main.project);
    assert.equal(wt.root, main.root);
    assert.ok(main.project.endsWith("/my repo") || main.project.endsWith("/My Repo"), main.project);
    assert.equal(M.projectName(main.root), "My Repo");
    // Outside git a folder is its own project.
    const plain = join(dir, "plain");
    await mkdir(plain);
    S.resetProjects();
    const solo = await S.projectOf(plain);
    assert.equal(solo.project, M.projectKey(plain));
    assert.equal(solo.root, plain);
    assert.notEqual(solo.project, main.project);
    // A folder that does not exist is itself too, and does not throw.
    const gone = await S.projectOf(join(dir, "nowhere"));
    assert.equal(gone.project, M.projectKey(join(dir, "nowhere")));
  } finally {
    S.resetProjects();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// ── Said more than once ──
test("a standing correction is told from a remark, in English and Spanish", () => {
  const yes = {
    "Don't use emojis in commit messages.": "Don't use emojis in commit messages",
    "Never push to main.": "Never push to main",
    "do not commit .env files": "Do not commit .env files",
    "Please always run the tests before committing.": "Always run the tests before committing",
    "Stop adding comments to every function.": "Stop adding comments to every function",
    "stop using any in TypeScript": "Stop using any in TypeScript",
    "From now on, use pnpm instead of npm.": "From now on, use pnpm instead of npm",
    "Use pnpm from now on": "Use pnpm from now on",
    "Going forward, name branches after the ticket": "Going forward, name branches after the ticket",
    "Fix the login bug but don't touch the tests.": "Don't touch the tests",
    "yarn add foo and don't commit the lockfile": "Don't commit the lockfile",
    "No, don't do that; revert it.": "Don't do that",
    "You should never edit generated files.": "You should never edit generated files",
    "I told you not to touch the config.": "I told you not to touch the config",
    "Dont change the public API": "Dont change the public API",
    "Don’t rename the exports": "Don't rename the exports",
    "No hagas push a main.": "No hagas push a main",
    "Nunca borres archivos sin preguntar.": "Nunca borres archivos sin preguntar",
    "Siempre corre los tests antes de hacer commit.": "Siempre corre los tests antes de hacer commit",
    "Deja de agregar comentarios innecesarios.": "Deja de agregar comentarios innecesarios",
    "Por favor deja de usar emojis": "Deja de usar emojis",
    "A partir de ahora usa pnpm.": "A partir de ahora usa pnpm",
    "Arregla el login pero no toques los tests.": "No toques los tests",
    "No uses any en TypeScript.": "No uses any en TypeScript",
    "No vuelvas a cambiar la configuración": "No vuelvas a cambiar la configuración",
    "Ya te dije que no toques el CI": "Ya te dije que no toques el CI",
    "Tienes que siempre pedir permiso antes de borrar": "Tienes que siempre pedir permiso antes de borrar",
    "Make sure to never commit secrets": "Make sure to never commit secrets",
    "Remember: don't touch the migrations folder": "Remember: don't touch the migrations folder",
    "Never use `any` in TypeScript": "Never use any in TypeScript",
  };
  for (const [text, want] of Object.entries(yes)) assert.deepEqual(M.standingRules(text), [want], text);
  const no = [
    "I don't know why the build fails.",
    "The tests don't pass on CI and never will.",
    "It never worked on Windows.",
    "Why don't we use a queue?",
    "Don't you think we should use a queue?",
    "Don't worry about the lint errors.",
    "Never mind, I fixed it myself.",
    "Can you stop the dev server?",
    "Stop.",
    "Stop it",
    "We always deploy on Fridays.",
    "Run it again, always fails",
    "It doesn't work",
    "What does the always-on mode do?",
    "Add a stop-loss to the trading bot",
    "Let's talk about the plan",
    "No funciona el login.",
    "No sé por qué falla.",
    "No tienes que preocuparte.",
    "No hay tests para esto.",
    "Nunca he visto este error.",
    "Siempre falla en Windows.",
    "Nunca funcionó en Windows",
    "Nunca falla en CI",
    "Siempre quise preguntar",
    "Going forward we will migrate to Postgres",
    "Make sure the build passes",
    "Remember the milk",
    "¿Por qué no hagas el commit?",
    "Siempre es lo mismo",
    "Ya te lo pasé",
    "",
    "   ",
  ];
  for (const text of no) assert.deepEqual(M.standingRules(text), [], text);
  // Code, quotes and inline code are not what you said.
  assert.deepEqual(M.standingRules("Here is the log:\n```\nnever push to main\n```\nWhat happened?"), []);
  assert.deepEqual(M.standingRules("> never push to main\nthanks"), []);
  assert.deepEqual(M.standingRules("the string `don't use emojis` is in the file"), []);
  // One instruction per sentence, at most three a message.
  assert.deepEqual(M.standingRules("Never push to main. Always run the linter first. Don't add emojis."), ["Never push to main", "Always run the linter first", "Don't add emojis"]);
  assert.equal(M.standingRules("Never a. Never b c. Never d e. Never f g. Never h i.").length <= 3, true);
  assert.deepEqual(M.standingRules("never push to main\nnever push to main"), ["Never push to main"]);
});

test("what Faro sent itself is never something you said", () => {
  const faro = [
    "Commit the current changes in this repo. Don't push and don't edit any file.",
    "I edited the code by hand since your last turn. These are my changes:\n\nKeep my edits: build on them, don't revert or reformat them. If one conflicts, say so.",
    "Stop patching. The last three turns changed the same files and the same check is still red. Don't edit anything yet.",
    "Pause here and don't edit anything yet. Write down what you have tried.",
    "Budget reached: stop at the next safe point. Don't start anything new.",
    "Run the tests, typecheck and lint, fix what fails, and quote the output.",
    "CI failed on PR #12 (build): https://example.com/pull/12\n\nThe failing part of the log:\nDon't skip or weaken the failing test.",
    "Faro: say where milestone 2 stands. Don't call it done without evidence.",
    "A reviewer from another vendor found a problem in your changes. Never edit tests to pass.",
    "Another agent in this folder edited the same files. Don't edit them again.",
    "Do only this task. Don't edit the checklist, don't commit, don't push.",
    "## Plan\n\nNever push to main",
    `Please read this. ${"filler ".repeat(200)} Never push to main.`,
  ];
  for (const text of faro) assert.deepEqual(M.standingRules(text), [], text.slice(0, 40));
  assert.equal(M.machineMade("Never push to main."), false);
  assert.equal(M.machineMade("`npm test` is failing. Never push to main."), false);
});

test("a correction said alike in two threads of one project becomes a suggestion", () => {
  const rule = (agentId, ask, o = {}) => M.ruleRecord({ sentence: ask, agent: { id: agentId, title: `Thread ${agentId}`, cwd: "/work/p" }, project: { project: "p", root: "/work/p" }, at: iso(1), ...o });
  assert.equal(rule("a1", "Never push to main").kind, "rule");
  assert.equal(rule("a1", "Never push to main").ask, "Never push to main");
  assert.equal(rule("a1", "Never push to main").id, rule("a1", "never push to main").id);

  // The same words, or nearly, a few ways round.
  assert.ok(M.likeness("Never push to main", "Don't push to main, ever") >= M.SAME_RULE);
  assert.ok(M.likeness("Stop adding emojis", "Don't add emojis") >= M.SAME_RULE);
  assert.ok(M.likeness("Always run the tests before committing", "always run tests before you commit") >= M.SAME_RULE);
  assert.ok(M.likeness("Nunca hagas push a main", "No hagas push a main nunca") >= M.SAME_RULE);
  // Different ones, and a single shared word, are not alike.
  assert.ok(M.likeness("Never push to main", "Never merge without review") < M.SAME_RULE);
  assert.ok(M.likeness("Always run the linter", "Always use pnpm") < M.SAME_RULE);
  assert.equal(M.likeness("Never push", "Always lint"), 0);
  assert.equal(M.fold("adding"), M.fold("add"));
  assert.equal(M.fold("stopping"), M.fold("stop"));
  assert.equal(M.fold("uses"), M.fold("using"));
  assert.equal(M.fold("tests"), M.fold("test"));

  const rules = [
    rule("a1", "Never push to main", { at: iso(5) }),
    rule("a2", "Don't push to main, ever", { at: iso(2) }),
    // The same thread saying it again is still one thread.
    rule("a1", "Never push to main!!", { at: iso(3) }),
    // Said in one thread only.
    rule("a1", "Always run the linter before committing", { at: iso(4) }),
    // The same words in another project, with only one thread there.
    M.ruleRecord({ sentence: "Never push to main", agent: { id: "z1", title: "Other", cwd: "/work/q" }, project: { project: "q", root: "/work/q" }, at: iso(1) }),
    // Spanish, in two threads.
    rule("a3", "Nunca hagas push a main directo", { at: iso(6) }),
    rule("a4", "No hagas push a main nunca", { at: iso(0) }),
    // Not a correction record at all.
    rec({ id: "turn", project: "p", ask: "Never push to main" }),
  ];
  const all = M.suggestRules(rules);
  assert.equal(all.length, 2);
  const en = all.find((s) => s.text.toLowerCase().includes("main") && !/hagas/i.test(s.text));
  assert.equal(en.project, "p");
  assert.equal(en.threads, 2);
  assert.equal(en.root, "/work/p");
  assert.match(en.text, /push to main/i);
  assert.deepEqual(en.titles.sort(), ["Thread a1", "Thread a2"]);
  const es = all.find((s) => /hagas/i.test(s.text));
  assert.equal(es.threads, 2);
  // Newest first.
  assert.equal(all[0], es);
  // Three threads, one group.
  assert.equal(M.suggestRules([...rules, rule("a5", "Never push to main branch")]).find((s) => s.project === "p" && !/hagas/i.test(s.text)).threads, 3);
  // The threshold can be raised, and one that was dismissed or is already in CREW.md stays away.
  assert.equal(M.suggestRules(rules, { minThreads: 3 }).length, 0);
  assert.equal(M.suggestRules(rules, { dismissed: [{ project: "p", text: "never push to main" }] }).length, 1);
  assert.equal(M.suggestRules(rules, { covered: [{ project: "p", text: "Never push directly to main" }] }).length, 1);
  // A dismissal in another project does not count.
  assert.equal(M.suggestRules(rules, { dismissed: [{ project: "q", text: "never push to main" }] }).length, 2);
  // The key is the same for the same words.
  assert.equal(M.suggestRules(rules).map((s) => s.key).join(), M.suggestRules(rules).map((s) => s.key).join());
});

// ── The store ──
test("the store keeps the newest records, survives a restart and rewrites itself when over", async () => {
  const dir = await tmp("store");
  const file = join(dir, "faro-memory.jsonl");
  try {
    const a = new S.MemoryStore({ maxRecords: 5 });
    a.enable(file);
    // Nothing yet: a missing file is an empty store.
    assert.deepEqual(await a.records(), []);
    for (let i = 0; i < 4; i++) assert.equal(await a.add(rec({ id: `s${i}`, said: `record ${i}` })), true);
    await a.flush();
    assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 4);
    // The same id is left alone, and a replaced one moves to the end.
    assert.equal(await a.add(rec({ id: "s0", said: "changed" })), false);
    assert.equal((await a.records()).find((r) => r.id === "s0").said, "record 0");
    assert.equal(await a.add(rec({ id: "s0", said: "changed" }), { replace: true }), true);
    await a.flush();
    assert.deepEqual((await a.records()).map((r) => r.id), ["s1", "s2", "s3", "s0"]);
    assert.deepEqual((await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l).id), ["s1", "s2", "s3", "s0"]);

    // A new daemon reads the same file.
    const b = new S.MemoryStore({ maxRecords: 5 });
    b.enable(file);
    assert.deepEqual((await b.records()).map((r) => [r.id, r.said]), [["s1", "record 1"], ["s2", "record 2"], ["s3", "record 3"], ["s0", "changed"]]);

    // Past the limit only the newest are searched; the file is rewritten once it runs a tenth over.
    for (let i = 4; i < 9; i++) await b.add(rec({ id: `s${i}`, said: `record ${i}` }));
    await b.flush();
    assert.deepEqual((await b.records()).map((r) => r.id), ["s4", "s5", "s6", "s7", "s8"]);
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    // Never more than a tenth over (5.5, so six lines), and always ending with the newest five.
    assert.ok(lines.length <= 6, String(lines.length));
    assert.deepEqual(lines.slice(-5).map((l) => JSON.parse(l).id), ["s4", "s5", "s6", "s7", "s8"]);
    // Nothing is left behind by the atomic writes.
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);

    // Loading a file that holds more than the limit keeps the newest and rewrites it.
    const c = new S.MemoryStore({ maxRecords: 3 });
    c.enable(file);
    assert.equal((await c.records()).length, 3);
    await c.flush();
    assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 3);
    assert.deepEqual((await c.records()).map((r) => r.id), lines.slice(-3).map((l) => JSON.parse(l).id));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the store is kept to its size, and a damaged file is read around", async () => {
  const dir = await tmp("size");
  const file = join(dir, "m.jsonl");
  try {
    const one = rec({ id: "w0", said: "x".repeat(300) });
    const size = M.lineBytes(one);
    const store = new S.MemoryStore({ maxBytes: size * 3 + 10 });
    store.enable(file);
    for (let i = 0; i < 6; i++) await store.add(rec({ id: `w${i}`, said: "x".repeat(300) }));
    await store.flush();
    const kept = await store.records();
    assert.ok(kept.length <= 3 && kept.length >= 2, String(kept.length));
    assert.equal(kept[kept.length - 1].id, "w5");

    // Garbage, a record of a later version, a half-written last line and a repeated id.
    await writeFile(file, [M.toLine(rec({ id: "g1", said: "one" })), "not json at all", '{"v":9,"id":"x"}', M.toLine(rec({ id: "g2", said: "two" })), M.toLine(rec({ id: "g1", said: "one again" })), '{"v":1,"id":"half'].join("\n"));
    const damaged = new S.MemoryStore();
    damaged.enable(file);
    assert.deepEqual((await damaged.records()).map((r) => [r.id, r.said]), [["g2", "two"], ["g1", "one again"]]);
    await damaged.flush();
    // The file is clean again.
    assert.deepEqual((await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l).id), ["g2", "g1"]);
    // A record written after the rewrite is on disk once, never twice.
    await damaged.add(rec({ id: "g3" }));
    await damaged.flush();
    assert.deepEqual((await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l).id), ["g2", "g1", "g3"]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("forgetting one record, or a whole project, is written to the file", async () => {
  const dir = await tmp("forget");
  const file = join(dir, "m.jsonl");
  try {
    const store = new S.MemoryStore();
    store.enable(file);
    for (const [id, project, kind] of [["a1", "pa", "turn"], ["a2", "pa", "note"], ["a3", "pa", "rule"], ["b1", "pb", "turn"], ["b2", "pb", "decision"]]) await store.add(rec({ id, project, kind, said: id, root: `/work/${project}` }));
    const stats = await store.stats();
    assert.equal(stats.total, 5);
    assert.deepEqual(stats.kinds, { turn: 2, note: 1, decision: 1, rule: 1 });
    assert.deepEqual(stats.projects.map((p) => [p.project, p.count, p.notes, p.name]).sort(), [["pa", 3, 1, "pa"], ["pb", 2, 1, "pb"]]);
    assert.ok(stats.bytes > 0);

    assert.equal(await store.forget("nothing"), false);
    assert.equal(await store.forget("a1"), true);
    await store.flush();
    assert.deepEqual((await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l).id), ["a2", "a3", "b1", "b2"]);
    assert.equal(await store.forgetProject("pa"), 2);
    assert.equal(await store.forgetProject("pa"), 0);
    await store.flush();
    assert.deepEqual((await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l).id), ["b1", "b2"]);
    const again = new S.MemoryStore();
    again.enable(file);
    assert.deepEqual((await again.records()).map((r) => r.id), ["b1", "b2"]);
    await store.forgetProject("pb");
    await store.flush();
    assert.equal(await readFile(file, "utf8"), "");
    assert.equal((await store.stats()).total, 0);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the file lives in the Paseo home and is never written before something is kept", async () => {
  const dir = await tmp("home");
  const before = process.env.PASEO_HOME;
  try {
    process.env.PASEO_HOME = dir;
    const store = new S.MemoryStore();
    store.enable(join(process.env.PASEO_HOME, "faro-memory.jsonl"));
    assert.deepEqual(await store.records(), []);
    assert.deepEqual(await readdir(dir), []);
    await store.add(rec({ id: "h1" }));
    await store.flush();
    assert.deepEqual(await readdir(dir), ["faro-memory.jsonl"]);
    // A folder that doesn't exist yet is made.
    const deep = new S.MemoryStore();
    deep.enable(join(dir, "a", "b", "m.jsonl"));
    await deep.add(rec({ id: "h2" }));
    await deep.flush();
    assert.equal((await readFile(join(dir, "a", "b", "m.jsonl"), "utf8")).trim().split("\n").length, 1);
  } finally {
    if (before === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = before;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// ── The agent's tools ──
const toolsOf = (store, o = {}) => Object.fromEntries(S.memoryTools({ store, enabled: async () => o.enabled ?? true, project: async (cwd) => ({ project: cwd === "/other" ? "q" : "p", root: cwd }) }).map((t) => [t.name, t]));
const ctx = (id = "abcdef1234", cwd = "/work/p") => ({ agent: { id, cwd, title: "Thread" }, paseo: {}, signal: new AbortController().signal });

test("faro_recall searches this project, or all of them, and faro_note leaves a note", async () => {
  const store = new S.MemoryStore();
  await store.add(rec({ id: "a", title: "Fix the auth redirect", ask: "Login loops", said: "The session cookie was written after the redirect.", next: "Add a test.", files: ["src/auth/redirect.ts"], agentId: "4f2a1c99aa", at: "2026-11-30T09:00:00Z" }));
  await store.add(rec({ id: "b", project: "q", title: "Other project", said: "A redirect in another project", agentId: "bbbbbbbbbb" }));
  const tools = toolsOf(store);
  assert.deepEqual(Object.keys(tools), ["faro_recall", "faro_note"]);
  const mine = await tools.faro_recall.execute({ query: "redirect cookie" }, ctx());
  assert.match(mine.text, /^1\. 2026-11-30 · «Fix the auth redirect» \(thread 4f2a1c\) — asked: Login loops — found: The session cookie was written after the redirect\. — next: Add a test\. — files: src\/auth\/redirect\.ts$/);
  assert.ok(!mine.text.includes("Other project"));
  assert.equal((await tools.faro_recall.execute({ query: "kubernetes" }, ctx())).text, "Nothing in this project's memory matches.");
  const all = await tools.faro_recall.execute({ query: "redirect", everywhere: true }, ctx());
  assert.equal(all.text.split("\n").length, 2);
  assert.ok(all.text.includes("Other project"));
  assert.equal((await tools.faro_recall.execute({ query: "redirect", limit: 1, everywhere: true }, ctx())).text.split("\n").length, 1);
  // The other project's agent sees only its own.
  assert.match((await tools.faro_recall.execute({ query: "redirect" }, ctx("zzzzzz", "/other"))).text, /Other project/);

  // A note is found by the next agent, with its file.
  const said = await tools.faro_note.execute({ text: "The CSRF token must be read before the redirect.", files: ["src/auth/csrf.ts"] }, ctx("noter12345"));
  assert.match(said.text, /Noted/);
  const found = await tools.faro_recall.execute({ query: "csrf" }, ctx());
  assert.match(found.text, /note \(thread noter1\) — found: The CSRF token must be read before the redirect\. — files: src\/auth\/csrf\.ts/);
  // Saying it twice is one note, and a thread may leave only so many.
  await tools.faro_note.execute({ text: "The CSRF token must be read before the redirect." }, ctx("noter12345"));
  assert.equal((await store.records()).filter((r) => r.kind === "note").length, 1);
  for (let i = 0; i < 12; i++) await tools.faro_note.execute({ text: `A different finding number ${i}` }, ctx("chatty"));
  assert.equal((await store.records()).filter((r) => r.agentId === "chatty").length, S.NOTES_PER_THREAD);
  const over = await tools.faro_note.execute({ text: "One more finding to leave" }, ctx("chatty"));
  assert.equal(over.isError, true);
  // A secret in a note is masked before it is kept.
  await tools.faro_note.execute({ text: "Deploy with ghp" + "_abcdefghijklmnopqrstuvwxyz0123456789 from CI" }, ctx("secretive"));
  assert.ok(!(await store.records()).some((r) => r.said.includes("ghp_")));
  // The inputs are checked.
  const shape = S.memoryTools({ store, enabled: async () => true });
  assert.equal(shape[0].input.safeParse({ query: "x", limit: 9 }).success, false);
  assert.equal(shape[0].input.safeParse({ query: "x", limit: 8, everywhere: true }).success, true);
  assert.equal(shape[0].input.safeParse({ query: "" }).success, false);
  assert.equal(shape[1].input.safeParse({ text: "x".repeat(501) }).success, false);
  assert.equal(shape[1].input.safeParse({ text: "fine note", files: ["a.ts"] }).success, true);
  // Turned off since the agent opened: they say so and do nothing.
  const off = toolsOf(store, { enabled: false });
  assert.match((await off.faro_recall.execute({ query: "redirect" }, ctx())).text, /turned off/);
  const before = (await store.records()).length;
  assert.match((await off.faro_note.execute({ text: "should not be kept" }, ctx("late"))).text, /turned off/);
  assert.equal((await store.records()).length, before);
  assert.match(S.MEMORY_NOTE, /faro_recall/);
  assert.match(S.MEMORY_NOTE, /faro_note/);
});

// ── The wire ──
function fakeServer() {
  const handlers = new Map();
  return { handlers, handle: (rpc, fn) => void handlers.set(rpc.name, fn), call: (rpc, input) => handlers.get(rpc.name)(rpc.input.parse(input), {}) };
}
const hookAgent = (o = {}) => ({ id: "a1", title: "Auth", cwd: "/nowhere/p", background: false, parentAgentId: null, metadata: {}, ...o });
const recapOf = (gist, next = null) => ({ gist, next, at: iso(0) });
const entries = (ask) => [{ item: { type: "user_message", text: ask } }];

test("a finished turn is remembered unless memory is off, it is a helper, or it is a plain chat", async () => {
  const dir = await tmp("wire");
  try {
    const store = new S.MemoryStore();
    const server = fakeServer();
    let values = { memory: true };
    const wire = W.registerMemory(server, { store, values: async () => values, plainChat: (cwd) => cwd.includes("chats") });
    const a = hookAgent({ cwd: dir });
    await wire.afterTurn(a, "t1", entries("Fix the redirect"), recapOf("Fixed the redirect."), values);
    assert.equal((await store.records()).length, 1);
    assert.equal((await store.records())[0].kind, "turn");
    // The same turn again is the same record.
    await wire.afterTurn(a, "t1", entries("Fix the redirect"), recapOf("Fixed the redirect."), values);
    assert.equal((await store.records()).length, 1);
    await wire.afterTurn(a, "t2", entries("Next thing"), recapOf("Did the next thing."), values);
    assert.equal((await store.records()).length, 2);
    // Nothing for: a setting that is off, a helper, no gist, a quick chat.
    await wire.afterTurn(a, "t3", entries("x"), recapOf("Off."), { memory: false });
    await wire.afterTurn(hookAgent({ id: "bg", cwd: dir, background: true }), "t", entries("x"), recapOf("Background."), values);
    await wire.afterTurn(a, "t4", entries("x"), recapOf(null), values);
    await wire.afterTurn(a, "t4", entries("x"), null, values);
    await wire.afterTurn(hookAgent({ id: "chat", cwd: join(dir, "chats") }), "t", entries("x"), recapOf("A chat."), values);
    await wire.afterTurn(hookAgent({ id: "nocwd", cwd: "" }), "t", entries("x"), recapOf("Nowhere."), values);
    assert.equal((await store.records()).length, 2);
    // A delegated thread's findings are kept: what subagents found is the valuable part.
    await wire.afterTurn(hookAgent({ id: "sub", cwd: dir, parentAgentId: "a1", metadata: { "faro.delegatedBy": "a1" } }), "t", entries("Find where X lives"), recapOf("X lives in src/x.ts."), values);
    assert.equal((await store.records()).length, 3);
    // A council's seat or chair is not a turn of work: its decision is kept on its own.
    await wire.afterTurn(hookAgent({ id: "seat", cwd: dir, metadata: { "faro.council.id": "c1" } }), "t", entries("Debate this"), recapOf("My position is SQLite."), values);
    await wire.afterTurn(hookAgent({ id: "chair", cwd: dir, metadata: { "faro.council": { stage: "done" } } }), "t", entries("Decide"), recapOf("Decision: SQLite."), values);
    assert.equal((await store.records()).length, 3);
    assert.equal(W.councilThread({ metadata: { "faro.role": "council" } }), true);
    assert.equal(W.councilThread({ metadata: {} }), false);
    // It never throws, whatever it is given.
    await wire.afterTurn(hookAgent({ cwd: dir }), "t9", [{ item: null }], recapOf("Odd."), values);
    wire.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("corrections are mined from your own threads only, and offered when said in two", async () => {
  const dir = await tmp("rules");
  try {
    await mkdir(join(dir, ".faro"), { recursive: true });
    const store = new S.MemoryStore();
    const server = fakeServer();
    const values = { memory: true };
    const wire = W.registerMemory(server, { store, values: async () => values, plainChat: () => false });
    await wire.afterTurn(hookAgent({ id: "t1", title: "One", cwd: dir }), "x", entries("Fix the build. Never push to main."), recapOf("Fixed."), values);
    assert.deepEqual((await store.records()).filter((r) => r.kind === "rule").map((r) => r.ask), ["Never push to main"]);
    // What you add while a turn runs counts too, and Faro's own steer in the same turn does not.
    await wire.afterTurn(hookAgent({ id: "steer", title: "Steered", cwd: dir }), "x", [{ item: { type: "user_message", text: "Fix the build" } }, { item: { type: "user_message", text: "Also, don't use emojis in the logs" } }, { item: { type: "user_message", text: "Stop patching. Don't edit anything yet." } }], recapOf("Fixed."), values);
    assert.deepEqual((await store.records()).filter((r) => r.kind === "rule" && r.agentId === "steer").map((r) => r.ask), ["Don't use emojis in the logs"]);
    await store.forgetProject((await S.projectOf(dir)).project);
    await wire.afterTurn(hookAgent({ id: "t1", title: "One", cwd: dir }), "x", entries("Fix the build. Never push to main."), recapOf("Fixed."), values);
    // One thread is not enough.
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    // Another thread of the same project says it again; a helper and a council seat saying it do not count.
    await wire.afterTurn(hookAgent({ id: "sub", cwd: dir, parentAgentId: "t1", metadata: { "faro.delegatedBy": "t1" } }), "x", entries("Never push to main."), recapOf("Done."), values);
    await wire.afterTurn(hookAgent({ id: "seat", cwd: dir, metadata: { "faro.council.id": "c1" } }), "x", entries("Never push to main."), recapOf("Done."), values);
    await wire.afterTurn(hookAgent({ id: "role", cwd: dir, metadata: { "faro.role": "critic" } }), "x", entries("Never push to main."), recapOf("Done."), values);
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    // Faro's own prompt, in a thread of yours, does not count either.
    await wire.afterTurn(hookAgent({ id: "t0", cwd: dir }), "x", entries("Commit the current changes in this repo. Don't push and don't edit any file."), recapOf("Committed."), values);
    assert.equal((await store.records()).filter((r) => r.kind === "rule").length, 1);
    await wire.afterTurn(hookAgent({ id: "t2", title: "Two", cwd: dir }), "x", entries("Please don't push to main, ever."), recapOf("Done."), values);
    const { items } = await server.call(C.memorySuggestions, { cwd: dir });
    assert.equal(items.length, 1);
    assert.equal(items[0].threads, 2);
    assert.equal(items[0].root, dir);
    assert.ok(/push to main/i.test(items[0].text));
    // Everywhere, without a folder, finds it too.
    assert.equal((await server.call(C.memorySuggestions, {})).items.length >= 1, true);
    // CREW.md already holding it hides it.
    await writeFile(join(dir, ".faro", "CREW.md"), "# CREW.md\n\n- Never push directly to main\n");
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    await rm(join(dir, ".faro", "CREW.md"));
    assert.equal((await server.call(C.memorySuggestions, { cwd: dir })).items.length, 1);
    // "Not a rule": gone for good, and a third thread saying it does not bring it back.
    assert.deepEqual(await server.call(C.memoryDismissSuggestion, { project: items[0].project, text: items[0].text }), { ok: true });
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    await wire.afterTurn(hookAgent({ id: "t3", title: "Three", cwd: dir }), "x", entries("Never push to main"), recapOf("Done."), values);
    assert.deepEqual((await server.call(C.memorySuggestions, { cwd: dir })).items, []);
    // Forgetting the project forgets the dismissal too.
    await server.call(C.memoryForgetProject, { cwd: dir });
    for (const id of ["u1", "u2"]) await wire.afterTurn(hookAgent({ id, cwd: dir }), "x", entries("Never push to main"), recapOf("Done."), values);
    assert.equal((await server.call(C.memorySuggestions, { cwd: dir })).items.length, 1);
    wire.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the calls Recall makes", async () => {
  const dirA = await tmp("rpc-a");
  const dirB = await tmp("rpc-b");
  try {
    const store = new S.MemoryStore();
    const server = fakeServer();
    const values = { memory: true };
    const wire = W.registerMemory(server, { store, values: async () => values, plainChat: () => false });
    assert.deepEqual([...server.handlers.keys()].sort(), ["faro.memory.accept-rule", "faro.memory.dismiss-suggestion", "faro.memory.forget", "faro.memory.forget-project", "faro.memory.note", "faro.memory.search", "faro.memory.stats", "faro.memory.suggestions"]);
    await wire.afterTurn(hookAgent({ id: "a1", title: "Auth redirect", cwd: dirA }), "t1", [{ item: { type: "user_message", text: "Fix the auth redirect. It loops." } }, { item: { type: "tool_call", status: "completed", detail: { type: "edit", filePath: join(dirA, "src", "redirect.ts") } } }], recapOf("The cookie was set after the redirect. Moved it first.", "Add a test."), values);
    await wire.afterTurn(hookAgent({ id: "b1", title: "Billing", cwd: dirB }), "t1", entries("Add the invoice export"), recapOf("Exports invoices as CSV."), values);

    const mine = await server.call(C.memorySearch, { query: "redirect cookie", cwd: dirA });
    assert.equal(mine.scope, "project");
    assert.equal(mine.hits.length, 1);
    assert.equal(mine.hits[0].title, "Auth redirect");
    assert.deepEqual(mine.hits[0].files, ["src/redirect.ts"]);
    assert.deepEqual(mine.hits[0].terms, ["redirect", "cookie"]);
    assert.equal(mine.hits[0].found, "The cookie was set after the redirect.");
    assert.equal(mine.hits[0].ask, "Fix the auth redirect.");
    assert.equal(mine.hits[0].next, "Add a test.");
    assert.equal(mine.hits[0].agentId, "a1");
    assert.equal(mine.total, 1);
    assert.equal(mine.name, M.projectName(dirA));
    // The other project does not see it, unless it looks everywhere.
    assert.equal((await server.call(C.memorySearch, { query: "redirect", cwd: dirB })).hits.length, 0);
    const everywhere = await server.call(C.memorySearch, { query: "redirect invoice", cwd: dirB, everywhere: true });
    assert.equal(everywhere.scope, "everywhere");
    assert.equal(everywhere.name, null);
    assert.equal(everywhere.hits.length, 2);
    assert.equal((await server.call(C.memorySearch, { query: "redirect" })).scope, "everywhere");
    // An empty field lists the newest; limit and kinds apply.
    const recent = await server.call(C.memorySearch, { query: "", cwd: dirA });
    assert.deepEqual(recent.hits.map((h) => h.title), ["Auth redirect"]);
    assert.deepEqual(recent.hits[0].terms, []);

    // Your own note, found by the same search and listed among the notes.
    const made = await server.call(C.memoryNote, { cwd: dirA, text: "Redirects must stay relative", files: ["src/redirect.ts"] });
    assert.equal(made.ok, true);
    const notes = await server.call(C.memorySearch, { query: "", cwd: dirA, kinds: ["note", "decision"] });
    assert.deepEqual(notes.hits.map((h) => [h.kind, h.found, h.agentId]), [["note", "Redirects must stay relative", "you"]]);
    assert.equal((await server.call(C.memorySearch, { query: "relative", cwd: dirA })).hits[0].id, made.id);
    assert.equal((await server.call(C.memoryNote, { cwd: dirA, text: "  " })).ok, false);

    // Counts, and forgetting.
    const stats = await server.call(C.memoryStats, {});
    assert.equal(stats.total, 3);
    assert.deepEqual(stats.kinds, { turn: 2, note: 1, decision: 0, rule: 0 });
    assert.equal(stats.projects.length, 2);
    assert.ok(stats.projects.every((p) => p.name && p.root && p.count >= 1));
    assert.deepEqual(await server.call(C.memoryForget, { id: made.id }), { ok: true });
    assert.deepEqual(await server.call(C.memoryForget, { id: made.id }), { ok: false });
    assert.deepEqual(await server.call(C.memoryForgetProject, { cwd: dirB }), { removed: 1 });
    assert.equal((await server.call(C.memoryStats, {})).total, 1);
    assert.equal((await server.call(C.memorySearch, { query: "invoice", cwd: dirB, everywhere: true })).hits.length, 0);
    // The inputs are checked at the edge.
    assert.throws(() => C.memorySearch.input.parse({ query: "x", limit: 100 }));
    assert.throws(() => C.memoryForget.input.parse({ id: "" }));
    wire.dispose();
  } finally {
    await rm(dirA, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await rm(dirB, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a council's decision and an ADR are remembered as decisions", async () => {
  const dir = await tmp("council");
  try {
    const store = new S.MemoryStore();
    const server = fakeServer();
    const wire = W.registerMemory(server, { store, values: async () => ({ memory: true }), plainChat: () => false });
    const seen = [];
    const councils = {
      onSettled: (e) => void seen.push(e),
      decision: async () => ({ state: { question: "Which database should the cache use?" }, text: "**Decision:** SQLite, for one writer.\n\nPostgres is more than this needs." }),
    };
    const paseo = { agents: { ref: () => ({ refresh: async () => null, current: () => ({ cwd: dir }) }) } };
    wire.watchCouncils(councils, () => paseo);
    // What was there before still hears it.
    councils.onSettled({ chairId: "chair1", question: "Which database should the cache use?", decided: false });
    assert.equal(seen.length, 1);
    assert.equal((await store.records()).length, 0);
    councils.onSettled({ chairId: "chair1", question: "Which database should the cache use?", decided: true });
    assert.equal(seen.length, 2);
    for (let i = 0; i < 200 && !(await store.records()).length; i++) await new Promise((r) => setTimeout(r, 15));
    const [d] = await store.records();
    assert.equal(d.kind, "decision");
    assert.equal(d.ask, "Which database should the cache use?");
    assert.equal(d.said, "SQLite, for one writer.");
    assert.equal(d.title, "SQLite, for one writer.");
    assert.equal(d.agentId, "chair1");
    assert.deepEqual(d.files, []);
    // Found by its words, ahead of a turn that says the same.
    assert.equal(M.searchMemory(await store.records(), "database cache sqlite", { now: Date.now() })[0].record.id, d.id);
    // The ADR saved later is the same decision with its file.
    await wire.adrSaved({ id: "chair1", cwd: dir }, "Which database should the cache use?", "**Decision:** SQLite, for one writer.\n\nPostgres is more than this needs.", join(dir, "docs", "adr", "0001-sqlite.md"));
    const after = await store.records();
    assert.equal(after.length, 1);
    assert.deepEqual(after[0].files, ["docs/adr/0001-sqlite.md"]);
    // Off: nothing is kept.
    const off = new S.MemoryStore();
    const quiet = W.registerMemory(fakeServer(), { store: off, values: async () => ({ memory: false }), plainChat: () => false });
    const c2 = { onSettled: null, decision: councils.decision };
    quiet.watchCouncils(c2, () => paseo);
    c2.onSettled({ chairId: "chair2", question: "q", decided: true });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await off.records()).length, 0);
    // Disposing gives back what was there.
    const prior = () => undefined;
    const c3 = { onSettled: prior, decision: councils.decision };
    const w3 = W.registerMemory(fakeServer(), { store: off, values: async () => ({ memory: true }), plainChat: () => false });
    w3.watchCouncils(c3, () => paseo);
    assert.notEqual(c3.onSettled, prior);
    w3.dispose();
    assert.equal(c3.onSettled, prior);
    wire.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("threads of your own are told from the ones Faro or an agent started", () => {
  assert.equal(W.yourThread({ parentAgentId: null, metadata: {} }), true);
  assert.equal(W.yourThread({ parentAgentId: null, metadata: { "faro.recap": { gist: "x" }, "faro.route.kind": "build" } }), true);
  assert.equal(W.yourThread({ parentAgentId: null }), true);
  assert.equal(W.yourThread({ parentAgentId: "p", metadata: {} }), false);
  for (const key of ["faro.role", "faro.autorun", "faro.schedule", "faro.council.id", "faro.swarm.id", "faro.delegatedBy", "faro.restart.from", "faro.handoff.from", "faro.hive"]) assert.equal(W.yourThread({ parentAgentId: null, metadata: { [key]: "x" } }), false, key);
});

test("the setting is on by default and nothing in the contracts is missing", async () => {
  const contracts = await load("/shared/contracts.ts");
  const values = contracts.faroSettings.schema.parse({});
  assert.equal(values.memory, true);
  assert.equal(contracts.faroSettings.schema.parse({ memory: false }).memory, false);
  for (const rpc of [C.memorySearch, C.memoryForget, C.memoryForgetProject, C.memoryStats, C.memorySuggestions, C.memoryDismissSuggestion, C.memoryNote]) assert.match(rpc.name, /^faro\.memory\.[a-z-]+$/);
});
