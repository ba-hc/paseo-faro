import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const S = await load("/shared/stack.ts");
const K = await load("/shared/stack-contracts.ts");
const { ES_STACK } = await load("/client/i18n/stack.ts");
const { faroSettings } = await load("/shared/contracts.ts");

const MINUS = "−";
const ch = (path, additions, deletions = 0, status = "A", was = null) => ({ path, was, status, additions, deletions });
const dep = (path, needs, kind = "import") => ({ path, needs, kind });
const pieceOf = (plan, path) => plan.pieces.find((p) => p.files.some((f) => f.path === path))?.n;
const paths = (piece) => piece.files.map((f) => f.path);
const isTestName = (p) => /\.test\./.test(p);

// ── The changes of a branch, read from git ──
{
  const ns = ["M", "src/a.ts", "A", "src/b.ts", "D", "old.ts", "R090", "src/x.ts", "src/y.ts", "T", "link", "C100", "a", "a2", "A", "pic.png", ""].join("\0");
  const num = ["10\t2\tsrc/a.ts", "5\t0\tsrc/b.ts", "0\t7\told.ts", "3\t1\t", "src/x.ts", "src/y.ts", "1\t1\tlink", "0\t0\ta2", "-\t-\tpic.png", ""].join("\0");
  assert.deepEqual(S.parseChanges(ns, num), [
    ch("a2", 0, 0, "A"),
    ch("link", 1, 1, "M"),
    ch("old.ts", 0, 7, "D"),
    ch("pic.png", 0, 0, "A"),
    ch("src/a.ts", 10, 2, "M"),
    ch("src/b.ts", 5, 0, "A"),
    ch("src/y.ts", 3, 1, "R", "src/x.ts"),
  ]);
  assert.deepEqual(S.parseChanges("", ""), []);
  // A tab in a path doesn't split it.
  assert.equal(S.parseChanges(["A", "we\tird.ts", ""].join("\0"), "2\t0\twe\tird.ts\0")[0].additions, 2);
}

// ── Small branches get no card ──
{
  const flat = (n, lines) => Array.from({ length: n }, (_, i) => ch(`src/f${String(i).padStart(2, "0")}.ts`, Math.floor(lines / n)));
  assert.equal(S.BIG_LINES, 600);
  assert.equal(S.BIG_FILES, 20);
  assert.equal(S.TARGET_LINES, 400);
  assert.equal(S.planStack({ changes: [] }).status, "small");
  assert.equal(S.planStack({ changes: [ch("a.ts", 600)] }).status, "small", "600 lines is not over 600");
  assert.equal(S.planStack({ changes: [ch("a.ts", 400), ch("b.ts", 201)] }).status !== "small", true, "601 lines is");
  assert.equal(S.planStack({ changes: flat(20, 40) }).status, "small", "20 files is not over 20");
  assert.notEqual(S.planStack({ changes: flat(21, 42) }).status, "small", "21 files is");
  const small = S.planStack({ changes: [ch("a.ts", 100), ch("b.ts", 20, 5)] });
  assert.deepEqual([small.status, small.pieces.length, small.why, small.files, small.lines, small.additions, small.deletions], ["small", 0, null, 2, 125, 120, 5]);
  // A lockfile that moved a great deal doesn't make a small branch big.
  assert.equal(S.planStack({ changes: [ch("package.json", 3, 1, "M"), ch("package-lock.json", 4000, 900, "M"), ch("src/a.ts", 30)] }).status, "small");
  // Lines in lockfiles, snapshots, minified and generated files, and vendored code are shown, not counted.
  for (const p of ["package-lock.json", "web/yarn.lock", "go.sum", "Cargo.lock", "pnpm-lock.yaml", "dist/app.min.js", "a.js.map", "src/__snapshots__/a.test.ts.snap", "api/x.pb.go", "x_pb2.py", "vendor/lib/a.js"]) assert.equal(S.isBulk(p), true, p);
  for (const p of ["package.json", "src/lock.ts", "src/a.test.ts", "docs/guide.md", "Makefile"]) assert.equal(S.isBulk(p), false, p);
}

// ── Units: files that travel together ──
{
  // A rename: one change with both paths; the piece lists the old path, and says so.
  const plan = S.planStack({ changes: [ch("src/lib/renamed.ts", 6, 4, "R", "src/rename-me.ts"), ch("src/user.ts", 400, 0, "M"), ch("src/other.ts", 300)], deps: [dep("src/user.ts", "src/lib/renamed.ts")] });
  assert.equal(plan.status, "stack");
  const p = plan.pieces[pieceOf(plan, "src/lib/renamed.ts") - 1];
  assert.deepEqual(p.files.find((f) => f.path === "src/lib/renamed.ts").was, "src/rename-me.ts");
  assert.ok(p.reasons.some((r) => S.reasonText(r) === "Renamed together: src/rename-me.ts → src/lib/renamed.ts"));
  assert.ok(pieceOf(plan, "src/user.ts") > pieceOf(plan, "src/lib/renamed.ts"), "whoever uses the new path comes after the rename");
}
{
  // A manifest and its lockfile are one unit, however big the lockfile; the lockfile's lines aren't counted.
  const plan = S.planStack({ changes: [ch("package.json", 4, 1, "M"), ch("package-lock.json", 5000, 300, "M"), ch("src/x.ts", 700)] });
  assert.equal(plan.status, "stack");
  assert.equal(pieceOf(plan, "package.json"), pieceOf(plan, "package-lock.json"));
  assert.equal(pieceOf(plan, "package.json"), 1, "configuration comes first");
  const first = plan.pieces[0];
  assert.deepEqual([first.additions, first.deletions, first.bulk, first.large], [4, 1, 5300, false], "the lockfile is shown but not counted");
  assert.ok(first.files.find((f) => f.path === "package-lock.json").bulk);
  assert.ok(first.reasons.some((r) => S.reasonText(r) === "Manifest and lockfile together: package.json + package-lock.json"));
  // Each family: Cargo, Go, Python, Pipfile, Composer.
  for (const [m, l] of [["Cargo.toml", "Cargo.lock"], ["go.mod", "go.sum"], ["pyproject.toml", "uv.lock"], ["Pipfile", "Pipfile.lock"], ["composer.json", "composer.lock"], ["app/yarn.lock", "app/package.json"]]) {
    const pl = S.planStack({ changes: [ch(m, 3, 0, "M"), ch(l, 90, 0, "M"), ch("src/big.rs", 800)] });
    if (m === "app/yarn.lock") continue;
    assert.equal(pieceOf(pl, m), pieceOf(pl, l), `${m} and ${l}`);
  }
  // A monorepo: the root lockfile goes with the only manifest that changed under it, and with none when two did.
  const one = S.planStack({ changes: [ch("package-lock.json", 900, 0, "M"), ch("packages/a/package.json", 3, 0, "M"), ch("src/x.ts", 700)] });
  assert.equal(pieceOf(one, "package-lock.json"), pieceOf(one, "packages/a/package.json"));
  const two = S.planStack({ changes: [ch("package-lock.json", 900, 0, "M"), ch("packages/a/package.json", 3, 0, "M"), ch("packages/b/package.json", 3, 0, "M"), ch("src/x.ts", 700)] });
  assert.ok(two.pieces.length >= 2);
  assert.equal(two.pieces.some((p) => p.reasons.some((r) => r.key === S.REASON.lock)), false, "two manifests: Faro can't tell which one it belongs to, so it joins none");
  assert.equal(one.pieces.some((p) => p.reasons.some((r) => r.key === S.REASON.lock)), true);
}
{
  // A generated file goes with its source.
  assert.deepEqual(S.generatedSources("dist/app.js.map"), ["dist/app.js", "dist/app.min.js"]);
  assert.deepEqual(S.generatedSources("api/user_pb2.py"), ["api/user.proto"]);
  assert.deepEqual(S.generatedSources("api/user.pb.go"), ["api/user.proto"]);
  assert.deepEqual(S.generatedSources("src/__snapshots__/a.test.ts.snap"), ["src/__snapshots__/a.test.ts", "src/a.test.ts"]);
  assert.deepEqual(S.generatedSources("src/a.min.css"), ["src/a.css"]);
  assert.deepEqual(S.generatedSources("src/a.ts"), []);
  const plan = S.planStack({ changes: [ch("api/user.proto", 300), ch("api/user.pb.go", 900), ch("src/z.ts", 400)] });
  assert.equal(pieceOf(plan, "api/user.proto"), pieceOf(plan, "api/user.pb.go"));
  assert.ok(plan.pieces[pieceOf(plan, "api/user.proto") - 1].reasons.some((r) => S.reasonText(r) === "Generated file with its source: api/user.proto + api/user.pb.go"));
}
{
  // A test goes with the source it tests, by its name or by what it imports.
  const changes = [ch("src/ledger.ts", 350), ch("tests/ledger.test.ts", 100), ch("src/other.ts", 300), ch("tests/both.test.ts", 50), ch("src/a.ts", 10), ch("src/b.ts", 10), ch("tests/imports-one.test.ts", 40), ch("src/lonely.ts", 10)];
  const deps = [dep("tests/ledger.test.ts", "src/ledger.ts"), dep("tests/both.test.ts", "src/a.ts"), dep("tests/both.test.ts", "src/b.ts"), dep("tests/imports-one.test.ts", "src/lonely.ts")];
  const pairs = S.pairTests(changes, deps, isTestName);
  assert.deepEqual(pairs.sort((x, y) => (x.test < y.test ? -1 : 1)), [
    { test: "tests/imports-one.test.ts", source: "src/lonely.ts" },
    { test: "tests/ledger.test.ts", source: "src/ledger.ts" },
  ], "a test that tests two sources is paired with neither; one that imports a single changed source with it");
  // The name decides between files of the same name: the one it imports, then the one beside it.
  const same = S.pairTests([ch("a/index.ts", 5), ch("b/index.ts", 5), ch("b/index.test.ts", 5)], [], isTestName);
  assert.deepEqual(same, [{ test: "b/index.test.ts", source: "b/index.ts" }]);
  const viaImport = S.pairTests([ch("a/index.ts", 5), ch("b/index.ts", 5), ch("t/index.test.ts", 5)], [dep("t/index.test.ts", "a/index.ts")], isTestName);
  assert.deepEqual(viaImport, [{ test: "t/index.test.ts", source: "a/index.ts" }]);
  // Python, Go and Java names.
  const names = S.pairTests([ch("pkg/store.py", 1), ch("tests/test_store.py", 1), ch("db/db.go", 1), ch("db/db_test.go", 1), ch("src/Foo.java", 1), ch("src/FooTest.java", 1)], [], (p) => /test_|_test\.|Test\.java/.test(p));
  assert.deepEqual(names.map((x) => `${x.test}>${x.source}`).sort(), ["db/db_test.go>db/db.go", "src/FooTest.java>src/Foo.java", "tests/test_store.py>pkg/store.py"]);
  // A deleted test has nothing to pair with.
  assert.deepEqual(S.pairTests([ch("a.ts", 1), ch("a.test.ts", 0, 5, "D")], [], isTestName), []);

  // In the plan: the pair is one unit, kept whole (450 lines is over the target), in the one piece.
  const plan = S.planStack({ changes, deps, tests: pairs });
  assert.equal(pieceOf(plan, "src/ledger.ts"), pieceOf(plan, "tests/ledger.test.ts"));
  const ledger = plan.pieces[pieceOf(plan, "src/ledger.ts") - 1];
  assert.equal(ledger.large, true);
  assert.ok(ledger.reasons.some((r) => S.reasonText(r) === "Test with its source: src/ledger.ts + tests/ledger.test.ts"));
  assert.ok(ledger.reasons.some((r) => S.reasonText(r) === "One group of files that depend on each other, 450 changed lines, kept whole"));
  assert.ok(pieceOf(plan, "tests/both.test.ts") >= Math.max(pieceOf(plan, "src/a.ts"), pieceOf(plan, "src/b.ts")), "a test of two sources comes after both");
}
{
  // Files that import each other are one unit: none can come first.
  const changes = [ch("src/a.ts", 150), ch("src/b.ts", 150), ch("src/x.ts", 150), ch("src/y.ts", 150), ch("src/z.ts", 150), ch("src/m.ts", 200)];
  const deps = [dep("src/a.ts", "src/b.ts"), dep("src/b.ts", "src/a.ts"), dep("src/x.ts", "src/y.ts"), dep("src/y.ts", "src/z.ts"), dep("src/z.ts", "src/x.ts"), dep("src/m.ts", "src/a.ts")];
  const plan = S.planStack({ changes, deps });
  assert.equal(pieceOf(plan, "src/a.ts"), pieceOf(plan, "src/b.ts"), "a two-file cycle");
  assert.equal(new Set(["src/x.ts", "src/y.ts", "src/z.ts"].map((p) => pieceOf(plan, p))).size, 1, "a three-file cycle");
  assert.ok(pieceOf(plan, "src/m.ts") >= pieceOf(plan, "src/a.ts"));
  const cyc = plan.pieces[pieceOf(plan, "src/x.ts") - 1];
  assert.equal(S.reasonText(cyc.reasons.find((r) => r.key === S.REASON.cycle)), "They import each other: src/x.ts, src/y.ts, src/z.ts");
  // A self import is no cycle.
  const self = S.planStack({ changes: [ch("a.ts", 400), ch("b.ts", 400)], deps: [dep("a.ts", "a.ts")] });
  assert.equal(self.status, "stack");
}
{
  // A file that became a folder (or the reverse) goes with what took its place.
  const plan = S.planStack({ changes: [ch("src/util", 0, 300, "D"), ch("src/util/index.ts", 300), ch("src/other.ts", 400)] });
  assert.equal(pieceOf(plan, "src/util"), pieceOf(plan, "src/util/index.ts"));
  assert.ok(plan.pieces[pieceOf(plan, "src/util") - 1].reasons.some((r) => r.key === S.REASON.folder));
  const back = S.planStack({ changes: [ch("lib", 300), ch("lib/old/a.ts", 0, 200, "D"), ch("lib/old/b.ts", 0, 200, "D")] });
  assert.equal(new Set(["lib", "lib/old/a.ts", "lib/old/b.ts"].map((p) => pieceOf(back, p))).size, 1);
}

// ── Order: what a piece uses comes before it ──
{
  // Reverse alphabetical on purpose: the order has to come from the imports, not the names.
  const changes = [ch("src/z1.ts", 250), ch("src/z2.ts", 250), ch("src/z3.ts", 250)];
  const plan = S.planStack({ changes, deps: [dep("src/z1.ts", "src/z2.ts"), dep("src/z2.ts", "src/z3.ts")] });
  assert.deepEqual(plan.pieces.map((p) => paths(p)[0]), ["src/z3.ts", "src/z2.ts", "src/z1.ts"]);
  assert.deepEqual(plan.pieces.map((p) => p.uses), [[], [1], [2]]);
  assert.deepEqual(plan.pieces[2].reasons.map(S.reasonText), ["Uses src/z2.ts from piece 2"]);
  assert.deepEqual(plan.pieces[1].reasons.map(S.reasonText), ["Uses src/z3.ts from piece 1"]);
}
{
  // Where nothing says which goes first: configuration and manifests, then by folder, then docs last.
  const changes = [
    ch("docs/guide.md", 250),
    ch("server/b.ts", 250),
    ch("client/a.ts", 250),
    ch("README.md", 250),
    ch(".github/workflows/ci.yml", 250),
    ch("tsconfig.json", 250),
  ];
  const plan = S.planStack({ changes });
  const order = plan.pieces.flatMap(paths);
  assert.deepEqual(order.slice(0, 2).sort(), [".github/workflows/ci.yml", "tsconfig.json"], "configuration first");
  assert.deepEqual(order.slice(2, 4), ["client/a.ts", "server/b.ts"], "then by folder");
  assert.deepEqual(order.slice(4).sort(), ["README.md", "docs/guide.md"], "docs last");
  assert.ok(plan.pieces[0].reasons.some((r) => r.key === S.REASON.configFirst));
  assert.ok(plan.pieces.at(-1).reasons.some((r) => r.key === S.REASON.docsLast));
  assert.equal(S.rankOf("package-lock.json"), 0);
  assert.equal(S.rankOf("src/a.ts"), 1);
  assert.equal(S.rankOf("requirements.txt"), 0);
  assert.equal(S.rankOf("notes.txt"), 2);
  // A doc that something imports (a README read by a script) still can't come before it is needed.
  const late = S.planStack({ changes: [ch("README.md", 400), ch("src/a.ts", 400)], deps: [dep("src/a.ts", "README.md")] });
  assert.deepEqual(late.pieces.flatMap(paths), ["README.md", "src/a.ts"]);
}
{
  // A removal: whoever used a deleted file stops before the file goes.
  const changes = [ch("src/old.ts", 0, 300, "D"), ch("src/app.ts", 200, 100, "M"), ch("src/new.ts", 300)];
  const plan = S.planStack({ changes, deps: [dep("src/app.ts", "src/new.ts"), dep("src/old.ts", "src/app.ts", "removal")] });
  assert.ok(pieceOf(plan, "src/old.ts") > pieceOf(plan, "src/app.ts"), "the deletion comes after the file that stopped using it");
  assert.ok(pieceOf(plan, "src/app.ts") > pieceOf(plan, "src/new.ts"));
  const last = plan.pieces[pieceOf(plan, "src/old.ts") - 1];
  assert.ok(last.reasons.some((r) => S.reasonText(r) === `Removes src/old.ts, which piece ${pieceOf(plan, "src/app.ts")} stopped using`));
}
{
  // Property: on any graph, nothing is used before it is there, every file is in exactly one piece, and no piece is over the target unless it is one unit.
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let round = 0; round < 60; round++) {
    const n = 8 + Math.floor(rnd() * 40);
    const changes = Array.from({ length: n }, (_, i) => ch(`d${i % 5}/f${i}.ts`, 10 + Math.floor(rnd() * 250), Math.floor(rnd() * 20), i % 11 === 0 ? "D" : "M"));
    const deps = [];
    for (let k = 0; k < n * 1.4; k++) {
      const a = Math.floor(rnd() * n);
      const b = Math.floor(rnd() * n);
      if (a !== b) deps.push(dep(changes[a].path, changes[b].path, changes[a].status === "D" ? "removal" : "import"));
    }
    const plan = S.planStack({ changes, deps });
    if (plan.status === "small") continue;
    const all = plan.pieces.flatMap(paths);
    assert.equal(new Set(all).size, n, "every file once");
    assert.equal(all.length, n);
    // Pieces in the order of the stack are the plan's only order: a use of a later piece is a cycle that was kept inside one piece, so it can't be.
    for (const d of deps) assert.ok(pieceOf(plan, d.path) >= pieceOf(plan, d.needs), `round ${round}: ${d.path} uses ${d.needs} from a later piece`);
    for (const p of plan.pieces) if (p.lines > plan.target) assert.equal(p.large, true, `round ${round}: a piece over the target is marked large`);
    assert.ok(plan.pieces.length <= S.MAX_PIECES || plan.pieces.filter((p) => p.large).length > 0);
    // The same input gives the same plan.
    assert.deepEqual(S.planStack({ changes, deps }), plan);
  }
}

// ── Packing, and what stays whole ──
{
  const six = S.planStack({ changes: Array.from({ length: 6 }, (_, i) => ch(`src/f${i}.ts`, 150)) });
  assert.deepEqual(six.pieces.map((p) => p.lines), [300, 300, 300], "up to 400 lines, in order");
  assert.equal(six.target, 400);
  const mid = S.planStack({ changes: [ch("src/a.ts", 100), ch("src/b.ts", 900), ch("src/c.ts", 100)] });
  assert.deepEqual(mid.pieces.map((p) => [p.lines, p.large]), [[100, false], [900, true], [100, false]], "a unit over the target stays whole and says so");
  assert.ok(mid.pieces[1].reasons.some((r) => S.reasonText(r) === "One file of 900 changed lines, kept whole"));
  // A piece is never over the target unless it is one unit: a small one waits for what fits with it, and a large one is never joined.
  const tiny = S.planStack({ changes: [ch("src/a.ts", 390), ch("src/b.ts", 20), ch("src/c.ts", 380), ch("src/d.ts", 10)] });
  assert.deepEqual(tiny.pieces.map((p) => p.lines), [390, 400, 10], "20 and 380 fit in one piece, and 10 more would not");
  const keep = S.planStack({ changes: [ch("src/a.ts", 900), ch("src/b.ts", 20), ch("src/c.ts", 900)] });
  assert.deepEqual(keep.pieces.map((p) => [p.lines, p.large]), [[900, true], [20, false], [900, true]]);
  // Too many pieces: the target grows so a stack stays something a person can follow.
  const many = S.planStack({ changes: Array.from({ length: 100 }, (_, i) => ch(`src/g${String(i).padStart(3, "0")}.ts`, 100)) });
  assert.ok(many.pieces.length <= S.MAX_PIECES, `${many.pieces.length} pieces`);
  assert.ok(many.target > 400);
  // A branch whose files all depend on each other can't be split; one with many tiny files needn't be.
  const knot = S.planStack({ changes: [ch("a.ts", 400), ch("b.ts", 400)], deps: [dep("a.ts", "b.ts"), dep("b.ts", "a.ts")] });
  assert.deepEqual([knot.status, knot.why], ["whole", S.stackWhy.tangled]);
  const fits = S.planStack({ changes: Array.from({ length: 25 }, (_, i) => ch(`src/t${i}.ts`, 2)) });
  assert.deepEqual([fits.status, fits.why], ["whole", S.stackWhy.fits]);
}

// ── Words: a name for each piece ──
{
  const file = (path, additions, deletions = 0, extra = {}) => ({ path, was: null, status: "M", additions, deletions, bulk: false, ...extra });
  assert.equal(S.titleOf([file("server/auth/token-refresh.ts", 150, 20), file("server/auth/session.ts", 30), file("tests/auth.test.ts", 120)]), "server/auth: token refresh", "the folder of the code, the biggest file's name");
  assert.equal(S.titleOf([file("src/db/pool.ts", 10), file("src/db/query/index.ts", 50)]), "src/db: index");
  assert.equal(S.titleOf([file("src/UserProfileCard.tsx", 10)]), "src: user profile card");
  assert.equal(S.titleOf([file("package.json", 3), file("package-lock.json", 3000, 0, { bulk: true })]), "package.json");
  assert.equal(S.titleOf([file("docs/guide.md", 10), file("docs/intro.md", 4)]), "docs: guide");
  assert.equal(S.titleOf([file("a/x.ts", 10), file("b/y.ts", 50)]), "b: y", "no folder in common: the biggest file's");
  assert.equal(S.titleOf([file("tests/a.test.ts", 10)]), "tests: a");
  assert.equal(S.titleOf([file("x".repeat(200) + ".ts", 1)]).length <= 80, true);
  const head = S.headline({ title: "server/auth: token refresh", files: [1, 2, 3], additions: 210, deletions: 40 });
  assert.equal(head, `server/auth: token refresh (3 files, +210 ${MINUS}40)`);
  assert.equal(S.headline({ title: "t", files: [1], additions: 1, deletions: 0 }), `t (1 file, +1 ${MINUS}0)`);

  // In a real plan, the title comes from the pieces' files.
  const plan = S.planStack({ changes: [ch("server/auth/token-refresh.ts", 210, 40, "M"), ch("client/home.tsx", 400)] });
  assert.deepEqual(plan.pieces.map((p) => p.title), ["client: home", "server/auth: token refresh"]);
  assert.equal(S.headline(plan.pieces[1]), `server/auth: token refresh (1 file, +210 ${MINUS}40)`);
}
{
  // Branch names: <branch>-<k>-<slug>, made of what git accepts.
  const pieces = [{ n: 1, title: "server/auth: token refresh" }, { n: 2, title: "Zürich — café: MÜNCHEN!! (v2)" }, { n: 3, title: "…" }, { n: 10, title: "docs: a..b.lock" }];
  assert.deepEqual(S.branchNames("feature/big", pieces), ["feature/big-1-server-auth-token-refresh", "feature/big-2-zurich-cafe-munchen-v2", "feature/big-3", "feature/big-10-docs-a-b-lock"]);
  assert.equal(S.refSlug("  --Hello, World!--  "), "hello-world");
  assert.equal(S.refSlug("x".repeat(100)).length, 40);
  assert.equal(S.refSlug("a".repeat(39) + " b"), "a".repeat(39), "no dash left at the end");
  // A very long branch name leaves less room for the words, and never makes one over 100.
  const long = "feature/" + "w".repeat(80);
  for (const name of S.branchNames(long, [{ n: 1, title: "a long title with many words in it" }, { n: 2, title: "x" }])) assert.ok(name.length <= 108 && name.startsWith(long + "-"), name);
  assert.deepEqual(S.branchNames("b".repeat(120), [{ n: 1, title: "words" }]), ["b".repeat(120) + "-1"], "no room: just the number");
  // Names are unique because the number is in them.
  const same = S.branchNames("m", [{ n: 1, title: "same" }, { n: 2, title: "same" }]);
  assert.equal(new Set(same).size, 2);
  // Every name passes git's own rules.
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    for (const name of [...S.branchNames("feature/big", pieces), ...S.branchNames("fix-1.2", [{ n: 1, title: "a.lock" }])]) execFileSync("git", ["check-ref-format", `refs/heads/${name}`], { stdio: "ignore" });
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  assert.equal(S.commitMessage("server/auth: token refresh", 2, 4, "feature/big"), "server/auth: token refresh\n\nPart 2 of 4 of feature/big, split by Faro.");
}

// ── Commits that already split it ──
{
  const changes = [ch("src/a.ts", 300), ch("src/b.ts", 300), ch("src/c.ts", 300)];
  const deps = [dep("src/b.ts", "src/a.ts"), dep("src/c.ts", "src/b.ts")];
  const commits = [
    { sha: "1".repeat(40), subject: "Add the a module", paths: ["src/a.ts"] },
    { sha: "2".repeat(40), subject: "b uses a", paths: ["src/b.ts"] },
    { sha: "3".repeat(40), subject: "c uses b", paths: ["src/c.ts"] },
  ];
  const plan = S.planStack({ changes, deps, commits });
  assert.equal(plan.fromCommits, true);
  assert.deepEqual(plan.pieces.map((p) => p.title), ["Add the a module", "b uses a", "c uses b"], "the commits are the pieces");
  assert.deepEqual(plan.pieces.map((p) => p.commit), commits.map((c) => c.sha));
  assert.equal(S.reasonText(plan.pieces[0].reasons[0]), "Your commit 1111111");
  assert.equal(S.reasonText(plan.pieces[2].reasons[1]), "Uses src/b.ts from piece 2");
  // The same files without the commits are packed by size.
  assert.equal(S.planStack({ changes, deps }).fromCommits, false);
  const bad = (over, expect = false) => assert.equal(S.planStack({ changes, deps, commits: over }).fromCommits, expect);
  // A file in two commits: the groups aren't disjoint.
  bad([commits[0], { ...commits[1], paths: ["src/b.ts", "src/a.ts"] }, commits[2]]);
  // A commit that uses a file of a later one.
  bad([commits[1], commits[0], commits[2]]);
  // A changed file no commit has (a merge's work): not clean.
  bad([commits[0], commits[1]]);
  // One commit is not a split; a merge-free history is needed (the daemon passes none otherwise).
  bad([{ sha: "4".repeat(40), subject: "all", paths: ["src/a.ts", "src/b.ts", "src/c.ts"] }]);
  bad(null);
  // A commit that is too big (over twice the target) isn't a reviewable piece.
  const huge = S.planStack({ changes: [ch("src/a.ts", 900), ch("src/b.ts", 100)], deps: [dep("src/b.ts", "src/a.ts")], commits: [{ sha: "5".repeat(40), subject: "big", paths: ["src/a.ts"] }, { sha: "6".repeat(40), subject: "small", paths: ["src/b.ts"] }] });
  assert.equal(huge.fromCommits, false);
  // Files that must travel together can't be split between commits (a rename's two paths are one file).
  const renamed = [ch("src/new.ts", 300, 0, "R", "src/old.ts"), ch("src/x.ts", 400)];
  assert.equal(S.planStack({ changes: renamed, commits: [{ sha: "7".repeat(40), subject: "move", paths: ["src/old.ts", "src/new.ts"] }, { sha: "8".repeat(40), subject: "x", paths: ["src/x.ts"] }] }).fromCommits, true);
  assert.equal(S.planStack({ changes: renamed, commits: [{ sha: "7".repeat(40), subject: "remove", paths: ["src/old.ts"] }, { sha: "8".repeat(40), subject: "add", paths: ["src/new.ts", "src/x.ts"] }] }).fromCommits, false, "the rename was done in two commits");
  const lock = [ch("package.json", 300, 0, "M"), ch("package-lock.json", 900, 0, "M"), ch("src/x.ts", 400)];
  assert.equal(S.planStack({ changes: lock, commits: [{ sha: "9".repeat(40), subject: "manifest", paths: ["package.json"] }, { sha: "a".repeat(40), subject: "lock", paths: ["package-lock.json", "src/x.ts"] }] }).fromCommits, false, "a manifest and its lockfile in different commits");
  // A short title is kept as written; a long one is clipped.
  assert.equal(S.planStack({ changes, deps, commits: [{ ...commits[0], subject: "s".repeat(200) }, commits[1], commits[2]] }).pieces[0].title.length <= 80, true);
}

// ── A stack of N is N pieces whose sizes are the plan's ──
{
  const plan = S.planStack({ changes: [ch("src/a.ts", 250), ch("src/b.ts", 250), ch("src/c.ts", 120)] });
  assert.equal(plan.pieces.reduce((n, p) => n + p.lines, 0), plan.lines);
  assert.deepEqual(plan.pieces.map((p) => p.n), [1, 2]);
  assert.deepEqual(plan.pieces.map((p) => p.lines), [250, 370]);
  assert.equal(S.share(plan.pieces[1], plan.pieces), 1, "the biggest fills its bar");
  assert.ok(Math.abs(S.share(plan.pieces[0], plan.pieces) - 250 / 370) < 1e-9);
  assert.ok(S.share({ lines: 0 }, plan.pieces) > 0, "a bar is always visible");
  const key = S.planKey(plan);
  assert.match(key, /^[0-9a-f]{8}$/);
  assert.equal(S.planKey(S.planStack({ changes: [ch("src/a.ts", 250), ch("src/b.ts", 250), ch("src/c.ts", 120)] })), key);
  assert.notEqual(S.planKey(S.planStack({ changes: [ch("src/a.ts", 250), ch("src/b.ts", 250), ch("src/d.ts", 120)] })), key);
}

// ── Checking: what each result says ──
{
  const r = (n, verdict) => ({ n, verdict });
  assert.deepEqual(S.mergeAdvice([r(1, "builds"), r(2, "fails"), r(3, "builds"), r(4, "builds")]), [{ from: 2, into: 3 }]);
  assert.deepEqual(S.mergeAdvice([r(1, "fails"), r(2, "fails"), r(3, "builds")]), [{ from: 2, into: 3 }], "only the one beside a piece that builds");
  assert.deepEqual(S.mergeAdvice([r(1, "builds"), r(2, "builds")]), []);
  assert.deepEqual(S.mergeAdvice([r(1, "fails"), r(2, "slow"), r(3, "builds")]), [], "a piece that ran out of time says nothing");
  assert.deepEqual(S.mergeAdvice([r(1, "fails"), r(2, "builds"), r(3, "fails"), r(4, "builds")]), [{ from: 1, into: 2 }, { from: 3, into: 4 }]);
  assert.equal(S.stackSummary({ results: [r(1, "builds"), r(2, "builds")] }), "Stack: 2 pieces, each builds");
  assert.equal(S.stackSummary({ results: [r(1, "builds"), r(2, "fails"), r(3, "builds")] }), "Stack: 1 of 3 pieces don't build on their own");
  assert.equal(S.stackSummary({ results: [r(1, "none")] }), null, "no check, nothing to say");
  assert.equal(S.stackSummary({ results: [] }), null);
  assert.deepEqual(Object.keys(S.verdictWords).sort(), ["builds", "fails", "none", "slow"]);
}

// ── The contracts and the setting ──
{
  assert.deepEqual([K.stackState.name, K.stackCheck.name, K.stackStop.name, K.stackMake.name], ["faro.stack.state", "faro.stack.check", "faro.stack.stop", "faro.stack.make"]);
  // A check or a stop is about a folder only: a client can't send a command, a branch or a path to run.
  assert.deepEqual(K.stackCheck.input.parse({ cwd: "/r", command: "rm -rf /", base: "x" }), { cwd: "/r" });
  assert.deepEqual(K.stackStop.input.parse({ cwd: "/r", command: "x" }), { cwd: "/r" });
  assert.equal(K.stackCheck.input.safeParse({}).success, false);
  const made = K.stackMake.input.parse({ cwd: "/r", head: "abcdef123456", names: ["a-1-x", "a-2-y"], force: true, branch: "main" });
  assert.deepEqual(Object.keys(made).sort(), ["cwd", "head", "names"], "no force, no other branch");
  assert.equal(K.stackMake.input.safeParse({ cwd: "/r", head: "abc", names: ["a", "b"] }).success, false, "a head that short is not one");
  assert.equal(K.stackMake.input.safeParse({ cwd: "/r", head: "abcdef123456", names: ["only-one"] }).success, false, "a stack is at least two");
  assert.equal(faroSettings.schema.parse({}).stackCard, true, "on by default");
  assert.equal(faroSettings.schema.parse({ stackCard: false }).stackCard, false);
  // Settings written by an older Faro have no field: they read as on.
  assert.equal(faroSettings.schema.parse({ houseChecks: false }).stackCard, true);
}

// ── Spanish for every sentence the card says without a literal ──
{
  const keys = [...Object.values(S.REASON), ...Object.values(S.stackWhy), ...Object.values(S.verdictWords), S.ADVICE];
  const missing = keys.filter((k) => !(k in ES_STACK));
  assert.deepEqual(missing, [], "every reason, refusal and verdict has its Spanish");
  for (const [en, es] of Object.entries(ES_STACK)) {
    assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), `placeholders of "${en}"`);
  }
}

// ── On a real repository ──
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("stack: git not installed, the planner was tested, the repository tests are skipped");
  process.exit(0);
}

const Srv = await load("/server/stack.ts");
const Tw = await load("/server/twice.ts");
const Prov = await load("/server/provenance.ts");
const Frag = await load("/shared/fragile.ts");
const Lab = await load("/server/lab.ts");
const { trustRepo } = await load("/server/trust.ts");
const { invalidateCheck } = await load("/server/check.ts");

const made = [];
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).replace(/\r?\n$/, "");
const put = async (repo, rel, body) => {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), body);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
/** A source file of `n` lines: the first line is `first`, the rest is filler a reviewer would have to read. */
const body = (first, n, tag = "x") => `${first}\n${Array.from({ length: n - 1 }, (_, i) => `// ${tag} line ${i}`).join("\n")}\n`;
const sha = (text) => createHash("sha1").update(text).digest("hex");
const names = (out) => out.split(/\r?\n/).filter(Boolean).sort();

async function newRepo(extra = {}) {
  const repo = await tmp("faro-stack-repo-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "commit.gpgsign", "false");
  for (const [rel, text] of Object.entries(extra)) await put(repo, rel, text);
  return repo;
}
const commitAll = (repo, message) => {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
};

/** Handlers as the daemon registers them. */
function wire(options = {}) {
  const handlers = new Map();
  const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
  const w = Srv.registerStack(server, options);
  const call = (name, input) => handlers.get(name)(input, {});
  return { call, wire: w, handlers };
}

const stackTemps = async () => (await readdir(tmpdir())).filter((n) => /^faro-stack-[0-9a-f]{12}(?:\.lock)?$/.test(n));

try {
  // ── The plan for a real branch: three groups that import each other, a rename and a delete ──
  const repo = await newRepo({
    "package.json": '{"name":"demo","version":"1.0.0"}\n',
    "package-lock.json": '{"lockfileVersion":3}\n',
    "src/old.js": body('module.exports = "old";', 300, "old"),
    "src/rename-me.js": body("module.exports = 1;", 20, "rename"),
    "src/app.js": 'const old = require("./old");\nmodule.exports = { old };\n',
    "docs/guide.md": "# Guide\n",
  });
  const base = commitAll(repo, "base");
  git(repo, "checkout", "-q", "-b", "feature/big");

  // Commit 1: data, with a dependency added to the manifest and the lockfile moving a great deal.
  await put(repo, "package.json", '{"name":"demo","version":"1.0.0","dependencies":{"pg":"1.0.0"}}\n');
  await put(repo, "package-lock.json", `{"lockfileVersion":3,\n${Array.from({ length: 1500 }, (_, i) => `"p${i}":1,`).join("\n")}\n"z":0}\n`);
  await put(repo, "src/db/pool.js", body("module.exports = {};", 250, "pool"));
  await put(repo, "src/db/query.js", body('const pool = require("./pool");', 250, "query"));
  commitAll(repo, "data layer");
  // Commit 2: auth and its test.
  await put(repo, "src/auth/token.js", body('const q = require("../db/query");', 200, "token"));
  await put(repo, "tests/token.test.js", body('require("../src/auth/token");', 30, "test"));
  commitAll(repo, "auth");
  // Commit 3: routes; app stops using old and uses the renamed file; old goes; one file moves.
  await put(repo, "src/api/routes.js", body('const t = require("../auth/token");', 200, "routes"));
  await put(repo, "src/app.js", 'const routes = require("./api/routes");\nconst r = require("./lib/renamed");\nmodule.exports = { routes, r };\n');
  await mkdir(join(repo, "src", "lib"), { recursive: true });
  git(repo, "mv", "src/rename-me.js", "src/lib/renamed.js");
  await rm(join(repo, "src", "old.js"));
  commitAll(repo, "api and cleanup");
  // Commit 4: docs, and the pool again (so the commits are not disjoint: this branch is not already split).
  await put(repo, "docs/guide.md", `# Guide\n${Array.from({ length: 40 }, (_, i) => `step ${i}`).join("\n")}\n`);
  await put(repo, "src/db/pool.js", body("module.exports = { size: 5 };", 251, "pool"));
  const head = commitAll(repo, "docs and a pool size");

  Srv.resetStack();
  const read = await Srv.readPlan(repo);
  assert.equal(read.kind, "plan");
  assert.equal(read.branch, "feature/big");
  assert.equal(read.base, base);
  assert.equal(read.head, head);
  const plan = read.plan;
  assert.equal(plan.status, "stack", JSON.stringify(plan.pieces.map((p) => [p.title, p.lines])));
  assert.equal(plan.fromCommits, false, "the commits touch the pool twice");
  assert.equal(read.note, null);
  const at = (p) => pieceOf(plan, p);
  // What the plan read from the imports, from git's copy of the files.
  assert.ok(at("src/db/query.js") > at("src/db/pool.js"), "query uses the pool");
  assert.ok(at("src/auth/token.js") > at("src/db/query.js"), "token uses query");
  assert.ok(at("src/api/routes.js") > at("src/auth/token.js"), "routes use token");
  assert.ok(at("src/app.js") >= at("src/api/routes.js") && at("src/app.js") >= at("src/lib/renamed.js"), "app uses the routes and the renamed file");
  assert.ok(at("src/old.js") >= at("src/app.js"), "the deleted file goes after the file that stopped using it");
  assert.equal(at("package.json"), at("package-lock.json"), "the manifest and its lockfile");
  assert.equal(at("src/auth/token.js"), at("tests/token.test.js"), "a test with its source");
  assert.equal(plan.pieces[at("src/lib/renamed.js") - 1].files.find((f) => f.path === "src/lib/renamed.js").was, "src/rename-me.js");
  assert.equal(at("docs/guide.md"), plan.pieces.length, "docs last");
  assert.equal(plan.pieces[at("package.json") - 1].bulk > 1000, true, "the lockfile's lines are shown, not counted");
  for (const p of plan.pieces) assert.ok(p.lines <= plan.target || p.large);

  // The state a card reads, with the working folder made dirty: a staged change, an edit and a new file.
  await put(repo, "src/app.js", "// staged\n");
  git(repo, "add", "src/app.js");
  await put(repo, "docs/guide.md", "edited, not committed\n");
  await put(repo, "scratch.txt", "untracked\n");
  // Git rewrites an index whose entries are as new as the index itself when it next reads it (`diff`
  // does, even with optional locks off; git on Linux counts whole seconds): wait that second out and
  // refresh once, so the index below only changes if Faro changes it.
  await new Promise((r) => setTimeout(r, 1100));
  try { git(repo, "update-index", "-q", "--refresh"); } catch {}
  const fp = async () => ({
    head: git(repo, "rev-parse", "HEAD"),
    headRef: git(repo, "symbolic-ref", "HEAD"),
    status: git(repo, "status", "--porcelain=v1", "-z", "-uall"),
    index: sha(await readFile(join(repo, ".git", "index"))),
    staged: git(repo, "ls-files", "-s"),
    diff: git(repo, "diff"),
    cached: git(repo, "diff", "--cached"),
    stash: git(repo, "stash", "list"),
    refs: git(repo, "for-each-ref", "--format=%(refname) %(objectname)"),
    files: Object.fromEntries(await Promise.all(["src/app.js", "docs/guide.md", "scratch.txt", "package.json"].map(async (f) => [f, await readFile(join(repo, f), "utf8")]))),
  });
  const before = await fp();

  const live = wire({ values: async () => ({ stackCard: true }) });
  let state = await live.call("faro.stack.state", { cwd: repo });
  assert.equal(state.enabled, true);
  assert.equal(state.status, "stack");
  assert.equal(state.branch, "feature/big");
  assert.equal(state.head, head.slice(0, 12));
  assert.equal(state.base, base.slice(0, 12));
  assert.equal(state.fromCommits, false);
  assert.equal(state.uncommitted, 3, "the folder is dirty: those files are left out, and the card says so");
  assert.equal(state.pieces.length, plan.pieces.length);
  assert.deepEqual(state.pieces.map((p) => p.name), S.branchNames("feature/big", plan.pieces));
  assert.equal(state.pieces.every((p) => p.exists === false), true);
  assert.equal(state.pieces.some((p) => p.files.some((f) => f.path === "scratch.txt")), false, "uncommitted files are not in the plan");
  assert.deepEqual(state.check, { command: null, source: null, why: S.stackWhy.noCheck }, "no check command: it says so");
  assert.equal(state.job, null);
  assert.equal(state.result, null);
  assert.equal(K.stackState.output.safeParse(state).success, true, "the state is what the contract says");
  assert.deepEqual(await live.call("faro.stack.check", { cwd: repo }), { ok: false, message: S.stackWhy.noCheck });

  // Making the branches: the daemon plans again and only makes what was confirmed.
  const wanted = state.pieces.map((p) => p.name);
  assert.deepEqual(await live.call("faro.stack.make", { cwd: repo, head: "0".repeat(12), names: wanted }), { ok: false, message: S.stackWhy.moved, vars: {}, branches: [] }, "another head: nothing");
  assert.deepEqual(await live.call("faro.stack.make", { cwd: repo, head: state.head, names: [...wanted.slice(0, -1), "feature/big-9-other"] }), { ok: false, message: S.stackWhy.moved, vars: {}, branches: [] }, "a name that wasn't shown: nothing");
  assert.deepEqual(await live.call("faro.stack.make", { cwd: repo, head: state.head, names: wanted.slice().reverse() }), { ok: false, message: S.stackWhy.moved, vars: {}, branches: [] });
  assert.deepEqual(await fp(), before, "refusals change nothing");

  const out = await live.call("faro.stack.make", { cwd: repo, head: state.head, names: wanted });
  assert.equal(out.ok, true, out.message);
  assert.deepEqual([out.message, out.vars], [S.stackWhy.made, { n: wanted.length }]);
  assert.equal(S.stackWhy.made.replace("{n}", "4"), "Made 4 branches. Your files, index and HEAD are as they were.");
  assert.deepEqual(out.branches.map((b) => b.name), wanted);
  assert.equal(K.stackMake.output.safeParse(out).success, true);

  // Your working folder, index, HEAD and every other branch are exactly as they were.
  const after = await fp();
  assert.equal(after.refs.split(/\r?\n/).filter((l) => !wanted.some((w) => l.startsWith(`refs/heads/${w} `))).join("\n"), before.refs, "no other branch moved");
  assert.deepEqual({ ...after, refs: "" }, { ...before, refs: "" }, "HEAD, the index file, the staged and unstaged changes and your files are as they were");
  assert.deepEqual(await stackTemps(), [], "the temporary index is removed");

  // Each branch holds the base plus the files of the pieces up to it, as HEAD has them.
  const listed = (ref) => names(git(repo, "ls-tree", "-r", "--name-only", ref));
  const baseFiles = new Set(listed(base));
  const headTree = git(repo, "rev-parse", `${head}^{tree}`);
  const expect = new Set(baseFiles);
  const content = (ref, p) => git(repo, "show", `${ref}:${p}`);
  plan.pieces.forEach((piece, k) => {
    for (const f of piece.files) {
      if (f.was) expect.delete(f.was);
      if (f.status === "D") expect.delete(f.path);
      else expect.add(f.path);
    }
    const branch = wanted[k];
    assert.deepEqual(listed(branch), [...expect].sort(), `branch ${k + 1} holds the base and the pieces up to it`);
    for (const f of piece.files) if (f.status !== "D") assert.equal(content(branch, f.path), content(head, f.path), `${f.path} is as HEAD has it`);
    // What the later pieces change isn't there yet.
    for (const later of plan.pieces.slice(k + 1)) for (const f of later.files) if (f.status === "M") assert.equal(content(branch, f.path), content(base, f.path), `${f.path} is still as it was at the base`);
    // One commit each, on the one before; the first on the base.
    assert.equal(git(repo, "rev-parse", `${branch}^`), k === 0 ? base : git(repo, "rev-parse", wanted[k - 1]));
    assert.equal(git(repo, "log", "-1", "--format=%B", branch).trim(), `${piece.title}\n\nPart ${k + 1} of ${plan.pieces.length} of feature/big, split by Faro.`);
    assert.equal(git(repo, "rev-list", "--count", `${base}..${branch}`), String(k + 1));
  });
  assert.equal(git(repo, "rev-parse", `${wanted.at(-1)}^{tree}`), headTree, "the last piece is the branch itself");
  assert.equal(git(repo, "rev-parse", wanted[0] + "^{tree}") === headTree, false);
  assert.equal(git(repo, "log", "-1", "--format=%an <%ae>", wanted[0]), "t <t@t>", "made as you");

  // The card then shows the branches that exist, and a second make refuses: it never overwrites.
  state = await live.call("faro.stack.state", { cwd: repo });
  assert.equal(state.pieces.every((p) => p.exists === true), true);
  const refs = git(repo, "for-each-ref", "--format=%(refname) %(objectname)");
  const again = await live.call("faro.stack.make", { cwd: repo, head: state.head, names: wanted });
  assert.deepEqual([again.ok, again.branches], [false, []]);
  assert.deepEqual([again.message, again.vars], [S.stackWhy.exists, { name: wanted[0] }]);
  assert.equal(git(repo, "for-each-ref", "--format=%(refname) %(objectname)"), refs, "nothing was overwritten or made");
  assert.deepEqual(await fp(), after);
  assert.deepEqual(await stackTemps(), []);

  // One name taken: nothing is made, though the others were free.
  git(repo, "branch", "-q", "-D", wanted.at(-1));
  git(repo, "branch", "-q", "-D", wanted[1]);
  git(repo, "branch", "-q", wanted[1], "main");
  const some = git(repo, "for-each-ref", "--format=%(refname) %(objectname)");
  const partly = await live.call("faro.stack.make", { cwd: repo, head: state.head, names: wanted });
  assert.equal(partly.ok, false);
  assert.deepEqual([partly.message, partly.vars], [S.stackWhy.exists, { name: wanted[0] }]);
  assert.equal(git(repo, "for-each-ref", "--format=%(refname) %(objectname)"), some, "no partial stack");
  git(repo, "branch", "-q", "-D", ...wanted.slice(0, -1));
  const kept = [];
  for (const w of wanted) kept.push(git(repo, "branch", "--list", w));
  assert.deepEqual(kept.filter(Boolean), [], "the test's own cleanup");

  // A name that is taken by case alone counts as taken on every system.
  const upper = wanted[0].toUpperCase().replace("FEATURE/BIG", "Feature/Big");
  git(repo, "branch", "-q", upper, "main");
  const cased = await live.call("faro.stack.make", { cwd: repo, head: state.head, names: wanted });
  assert.equal(cased.ok, false);
  git(repo, "branch", "-q", "-D", upper);

  // ── createStack on its own: refusals that change nothing ──
  const pieces = plan.pieces.map((p) => ({ n: p.n, title: p.title, paths: p.files.flatMap((f) => (f.was ? [f.path, f.was] : [f.path])) }));
  const refsNow = git(repo, "for-each-ref", "--format=%(refname) %(objectname)");
  const ctx = { top: repo, branch: "feature/big", base, head, pieces, names: wanted };
  // A plan that missed a file: the last tree isn't HEAD's.
  const missed = pieces.map((p, i) => (i === pieces.length - 1 ? { ...p, paths: p.paths.filter((x) => x !== "docs/guide.md") } : p));
  await assert.rejects(() => Srv.createStack({ ...ctx, pieces: missed }), (e) => e.name === "Refused" && e.message === S.stackWhy.missed);
  // A path no piece's tree can have: the diff doesn't know it.
  await assert.rejects(() => Srv.createStack({ ...ctx, pieces: pieces.map((p, i) => (i === 0 ? { ...p, paths: [...p.paths, "nope.txt"] } : p)) }), (e) => e.message === S.stackWhy.missed);
  // A name git doesn't accept, and a count that doesn't match.
  await assert.rejects(() => Srv.createStack({ ...ctx, names: wanted.map((w, i) => (i === 1 ? "bad..name" : w)) }), (e) => e.message === S.stackWhy.badName && e.vars.name === "bad..name");
  await assert.rejects(() => Srv.createStack({ ...ctx, names: wanted.slice(1) }), (e) => e.message === S.stackWhy.moved);
  assert.equal(git(repo, "for-each-ref", "--format=%(refname) %(objectname)"), refsNow, "no branch from any refusal");
  assert.deepEqual(await stackTemps(), [], "and no temporary index");
  assert.deepEqual(await fp(), { ...after, refs: (await fp()).refs });

  // Switched off in the settings: nothing is planned, checked or made.
  const off = wire({ values: async () => ({ stackCard: false }) });
  const offState = await off.call("faro.stack.state", { cwd: repo });
  assert.deepEqual([offState.enabled, offState.status, offState.pieces.length], [false, "none", 0]);
  assert.deepEqual(await off.call("faro.stack.make", { cwd: repo, head: state.head, names: wanted }), { ok: false, message: S.stackWhy.off, vars: {}, branches: [] });
  assert.deepEqual(await off.call("faro.stack.check", { cwd: repo }), { ok: false, message: S.stackWhy.off });
  off.wire.dispose();
  live.wire.dispose();

  // ── Quiet outside a big branch ──
  const quiet = wire();
  {
    const q = await newRepo({ "a.txt": "a\n" });
    commitAll(q, "base");
    const onMain = await quiet.call("faro.stack.state", { cwd: q });
    assert.deepEqual([onMain.enabled, onMain.status, onMain.pieces.length], [true, "small", 0], "the default branch with nothing of its own");
    git(q, "checkout", "-q", "-b", "small");
    await put(q, "b.txt", "b\n");
    commitAll(q, "small change");
    const small = await quiet.call("faro.stack.state", { cwd: q });
    assert.deepEqual([small.status, small.files, small.lines, small.pieces.length], ["small", 1, 1, 0], "a small branch");
    git(q, "checkout", "-q", "--detach");
    const detached = await quiet.call("faro.stack.state", { cwd: q });
    assert.deepEqual([detached.status, detached.why], ["none", S.stackWhy.noBranch], "not on a branch");
    const lone = await newRepo({ "a.txt": "a\n" });
    commitAll(lone, "only");
    git(lone, "branch", "-m", "trunk");
    await put(lone, "big.js", body("x", 700));
    commitAll(lone, "big");
    const noBase = await quiet.call("faro.stack.state", { cwd: lone });
    assert.deepEqual([noBase.status, noBase.why], ["none", S.stackWhy.noBase], "no default branch to compare with");
    const notRepo = await tmp("faro-stack-plain-");
    const plainState = await quiet.call("faro.stack.state", { cwd: notRepo });
    assert.deepEqual([plainState.status, plainState.why], ["none", S.stackWhy.notRepo]);
    assert.equal((await quiet.call("faro.stack.state", { cwd: "relative/path" })).status, "none");
    assert.deepEqual(await quiet.call("faro.stack.make", { cwd: q, head: "abcdef123456", names: ["a", "b"] }), { ok: false, message: S.stackWhy.moved, vars: {}, branches: [] });
  }
  // More than 1,500 changed files aren't planned: the card says how many.
  {
    const wide = await newRepo({ "a.txt": "a\n" });
    commitAll(wide, "base");
    git(wide, "checkout", "-q", "-b", "wide");
    await Promise.all(Array.from({ length: S.MAX_FILES + 1 }, (_, i) => put(wide, `gen/f${i}.txt`, `${i}\n`)));
    commitAll(wide, "many");
    const w = await quiet.call("faro.stack.state", { cwd: wide });
    assert.deepEqual([w.status, w.why, w.files, w.pieces.length], ["toobig", S.stackWhy.tooBig, S.MAX_FILES + 1, 0]);
    assert.equal(K.stackState.output.safeParse(w).success, true);
    assert.deepEqual(await quiet.call("faro.stack.check", { cwd: wide }), { ok: false, message: "There is no stack to check on this branch." });
  }
  quiet.wire.dispose();

  // ── A branch whose commits already split it ──
  {
    const r = await newRepo({ "keep.txt": "keep\n" });
    const b0 = commitAll(r, "base");
    git(r, "checkout", "-q", "-b", "tidy");
    await put(r, "lib/a.js", body("module.exports = 1;", 300, "a"));
    commitAll(r, "Add the a module");
    await put(r, "lib/b.js", body('require("./a");', 300, "b"));
    commitAll(r, "b builds on a");
    await put(r, "lib/c.js", body('require("./b");', 300, "c"));
    const h = commitAll(r, "c builds on b");
    Srv.resetStack();
    const tidy = await Srv.readPlan(r);
    assert.equal(tidy.plan.fromCommits, true, "your commits already split it");
    assert.deepEqual(tidy.plan.pieces.map((p) => p.title), ["Add the a module", "b builds on a", "c builds on b"]);
    const sw = wire();
    const st = await sw.call("faro.stack.state", { cwd: r });
    assert.equal(st.fromCommits, true);
    assert.deepEqual(st.pieces.map((p) => p.commit), git(r, "log", "--reverse", "--format=%H", `${b0}..${h}`).split(/\r?\n/));
    const res = await sw.call("faro.stack.make", { cwd: r, head: st.head, names: st.pieces.map((p) => p.name) });
    assert.equal(res.ok, true, res.message);
    assert.equal(git(r, "rev-parse", `${res.branches.at(-1).name}^{tree}`), git(r, "rev-parse", `${h}^{tree}`));
    assert.equal(git(r, "log", "-1", "--format=%s", res.branches[1].name), "b builds on a");
    assert.deepEqual(names(git(r, "ls-tree", "-r", "--name-only", res.branches[0].name)), ["keep.txt", "lib/a.js"]);
    // A merge in the history: the commits aren't offered; the plan is by size.
    git(r, "checkout", "-q", "-b", "side", b0);
    await put(r, "side.txt", "side\n");
    commitAll(r, "side");
    git(r, "checkout", "-q", "tidy");
    git(r, "merge", "-q", "--no-ff", "-m", "merge side", "side");
    Srv.resetStack();
    const merged = await Srv.readPlan(r);
    assert.equal(merged.plan.fromCommits, false);
    sw.wire.dispose();
  }

  // ── Git doesn't know who you are: nothing is made, and it says why ──
  {
    const r = await newRepo({ "keep.txt": "keep\n" });
    const b0 = commitAll(r, "base");
    git(r, "checkout", "-q", "-b", "anon");
    for (const n of ["a", "b"]) await put(r, `lib/${n}.js`, body("module.exports = 1;", 350, n));
    const h = commitAll(r, "two");
    git(r, "config", "--unset", "user.name");
    git(r, "config", "--unset", "user.email");
    const pieces = [{ n: 1, title: "lib: a", paths: ["lib/a.js"] }, { n: 2, title: "lib: b", paths: ["lib/b.js"] }];
    const was = { ...process.env };
    const nowhere = join(await tmp("faro-stack-home-"), "none");
    Object.assign(process.env, { HOME: nowhere, USERPROFILE: nowhere, XDG_CONFIG_HOME: nowhere, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: nowhere, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.useConfigOnly", GIT_CONFIG_VALUE_0: "true" });
    try {
      await assert.rejects(() => Srv.createStack({ top: r, branch: "anon", base: b0, head: h, pieces, names: ["anon-1-lib-a", "anon-2-lib-b"] }), (e) => e.name === "Refused" && e.message === S.stackWhy.noIdentity);
    } finally {
      for (const k of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) {
        if (was[k] === undefined) delete process.env[k];
        else process.env[k] = was[k];
      }
    }
    assert.equal(git(r, "for-each-ref", "--format=%(refname)", "refs/heads"), "refs/heads/anon\nrefs/heads/main");
    assert.deepEqual(await stackTemps(), []);
  }

  // ── Checking each piece, in a copy, behind the lab's gate ──
  const CHECK = 'try { require("./src/main.js"); } catch (e) { console.log("FAIL " + e.message); process.exit(1); }\nconsole.log("ok");\n';
  const checked = await newRepo({
    "check.js": CHECK,
    ".faro/check": "node check.js\n",
    "src/main.js": 'module.exports = "base";\n',
    ".gitignore": "node_modules/\n",
  });
  const checkBase = commitAll(checked, "base");
  git(checked, "checkout", "-q", "-b", "feature/chain");
  await put(checked, "src/a.js", body("module.exports = 1;", 300, "a"));
  await put(checked, "src/b.js", body('require("./a");', 300, "b"));
  await put(checked, "src/c.js", body('require("./b");', 300, "c"));
  // main starts to use c, and zlate by a path Faro can't read (built when it runs): it comes before zlate, and fails until zlate is there.
  await put(checked, "src/main.js", 'require("./c");\nrequire(["./", "zlate"].join(""));\nmodule.exports = "now";\n');
  await put(checked, "src/zlate.js", body("module.exports = 2;", 300, "zlate"));
  const checkHead = commitAll(checked, "chain");
  await trustRepo(checked);
  invalidateCheck();
  Srv.resetStack();

  const gate = new Lab.LabGate(2);
  const lab = wire({ values: async () => ({ stackCard: true }), gate });
  let cs = await lab.call("faro.stack.state", { cwd: checked });
  assert.equal(cs.status, "stack");
  assert.deepEqual(cs.pieces.map((p) => p.files.map((f) => f.path)), [["src/a.js"], ["src/b.js"], ["src/c.js", "src/main.js"], ["src/zlate.js"]], "main comes with c; Faro can't see that it needs zlate");
  assert.deepEqual(cs.check, { command: "node check.js", source: ".faro/check", why: null }, "the command is shown before you tap");
  assert.equal(cs.result, null);

  // The gate: a lab job in this repository holds the check back; nothing is made or left.
  const held = gate.acquire(checked);
  assert.equal(typeof held, "function");
  const refused = await lab.call("faro.stack.check", { cwd: checked });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /lab is already running in this repository/);
  held();
  assert.equal((await lab.call("faro.stack.state", { cwd: checked })).job, null);

  const started = await lab.call("faro.stack.check", { cwd: checked });
  assert.equal(started.ok, true, started.message);
  assert.equal((await lab.call("faro.stack.check", { cwd: checked })).message, S.stackWhy.busy, "one at a time in a folder");
  assert.equal(gate.size, 1, "it holds the repository at the lab's gate while it runs");
  const sawJob = await lab.call("faro.stack.state", { cwd: checked });
  if (sawJob.job) {
    assert.equal(K.stackState.output.safeParse(sawJob).success, true);
    assert.ok(["copy", "run", "base"].includes(sawJob.job.step.code) && sawJob.job.step.of === 4);
  }
  cs = await waitFor("the check to end", async () => {
    const s = await lab.call("faro.stack.state", { cwd: checked });
    return s.job ? null : s;
  });
  assert.equal(gate.size, 0, "the gate is free again");
  assert.ok(cs.result, "the result is kept");
  assert.deepEqual(cs.result.results.map((r) => [r.n, r.verdict]), [[1, "builds"], [2, "builds"], [3, "fails"], [4, "builds"]]);
  assert.deepEqual(cs.result.advice, [{ from: 3, into: 4 }], "piece 3 fails where piece 4 builds: merge 3 into 4");
  assert.equal(cs.result.baseBuilds, null, "the base was only run when the first piece failed");
  assert.equal(cs.result.head, checkHead);
  assert.equal(cs.result.command, "node check.js");
  const bad = cs.result.results[2];
  assert.match(bad.tail, /FAIL/);
  assert.match(bad.tail, /zlate/);
  assert.doesNotMatch(bad.tail, /faro-lab-/, "where the copy was isn't said");
  assert.equal(cs.result.results[0].tail, "");
  assert.equal(K.stackState.output.safeParse(cs).success, true);
  assert.equal(S.stackSummary(cs.result), "Stack: 1 of 4 pieces don't build on their own");
  const lastCheck = Srv.latestStack(checked);
  assert.deepEqual(lastCheck, cs.result);
  // No copy, no link and no temporary index is left, and nothing in your folder moved.
  const manifests = (await readdir(tmpdir())).filter((n) => /^faro-lab-[0-9a-f]{12}\.json$/.test(n));
  for (const m of manifests) assert.notEqual(JSON.parse(await readFile(join(tmpdir(), m), "utf8")).repo.toLowerCase().replace(/\\/g, "/"), checked.toLowerCase().replace(/\\/g, "/"), "a copy of this repository is left");
  assert.equal(git(checked, "worktree", "list").split(/\r?\n/).length, 1, "git forgot every copy");
  assert.deepEqual(await stackTemps(), []);
  assert.equal(git(checked, "status", "--porcelain=v1", "-uall"), "");

  // The result is about those commits: a new commit and it isn't shown.
  await put(checked, "src/more.js", "// more\n");
  commitAll(checked, "one more");
  cs = await lab.call("faro.stack.state", { cwd: checked });
  assert.equal(cs.result, null, "a result is only shown for the commit it was made for");
  assert.ok(Srv.latestStack(checked), "though it is still kept");

  // A check that passes on every piece, and one that fails on the base too.
  const green = await newRepo({ "check.js": 'console.log("fine");\n', ".faro/check": "node check.js\n" });
  commitAll(green, "base");
  git(green, "checkout", "-q", "-b", "g");
  for (const n of ["a", "b", "c"]) await put(green, `src/${n}.js`, body("module.exports = 1;", 300, n));
  commitAll(green, "three");
  await trustRepo(green);
  invalidateCheck();
  assert.equal((await lab.call("faro.stack.check", { cwd: green })).ok, true);
  const gs = await waitFor("the green check", async () => {
    const s = await lab.call("faro.stack.state", { cwd: green });
    return s.job ? null : s;
  });
  assert.deepEqual(gs.result.results.map((r) => r.verdict), ["builds", "builds", "builds"]);
  assert.deepEqual(gs.result.advice, []);
  assert.equal(S.stackSummary(gs.result), "Stack: 3 pieces, each builds");

  const red = await newRepo({ "check.js": 'console.log("broken before any piece");\nprocess.exit(1);\n', ".faro/check": "node check.js\n" });
  commitAll(red, "base");
  git(red, "checkout", "-q", "-b", "r");
  for (const n of ["a", "b"]) await put(red, `src/${n}.js`, body("module.exports = 1;", 400, n));
  commitAll(red, "two");
  await trustRepo(red);
  invalidateCheck();
  assert.equal((await lab.call("faro.stack.check", { cwd: red })).ok, true);
  const rs = await waitFor("the red check", async () => {
    const s = await lab.call("faro.stack.state", { cwd: red });
    return s.job ? null : s;
  });
  assert.deepEqual(rs.result.results.map((r) => r.verdict), ["fails", "fails"]);
  assert.equal(rs.result.baseBuilds, false, "the check fails on the base too: a failing piece says little");
  assert.deepEqual(rs.result.advice, [], "and Faro suggests no merge");
  assert.deepEqual(rs.result.results[0].tail, "broken before any piece");

  // ── Stop ends the run at once: the check's process is killed and the copy is removed ──
  const slow = await newRepo({
    "slow.js": `require("fs").writeFileSync(process.argv[2], String(process.pid));\nsetInterval(() => {}, 1000);\n`,
    ".faro/check": "node slow.js pid.txt\n",
  });
  commitAll(slow, "base");
  git(slow, "checkout", "-q", "-b", "s");
  for (const n of ["a", "b", "c"]) await put(slow, `src/${n}.js`, body("module.exports = 1;", 300, n));
  commitAll(slow, "three");
  await trustRepo(slow);
  invalidateCheck();
  assert.equal((await lab.call("faro.stack.check", { cwd: slow })).ok, true);
  await waitFor("the check to be running", async () => {
    const s = await lab.call("faro.stack.state", { cwd: slow });
    return s.job?.step.code === "run" ? s : null;
  });
  const stopped = await lab.call("faro.stack.stop", { cwd: slow });
  assert.deepEqual(stopped, { ok: true, message: "Stopping." });
  const ended = await waitFor("the stop", async () => {
    const s = await lab.call("faro.stack.state", { cwd: slow });
    return s.job ? null : s;
  }, 30_000);
  assert.equal(ended.result, null, "a stopped check keeps no result");
  assert.equal(ended.error, null, "and isn't an error");
  assert.equal(gate.size, 0);
  assert.equal(git(slow, "worktree", "list").split(/\r?\n/).length, 1, "the copy is gone");
  assert.deepEqual(await lab.call("faro.stack.stop", { cwd: slow }), { ok: false, message: "Nothing is running here." });
  lab.wire.dispose();
  // Quitting Faro stops a run too.
  const quitting = wire({ gate: new Lab.LabGate(2) });
  assert.equal((await quitting.call("faro.stack.check", { cwd: slow })).ok, true);
  await waitFor("the run", async () => (await quitting.call("faro.stack.state", { cwd: slow })).job?.step.code === "run");
  quitting.wire.dispose();
  await waitFor("the run to end after dispose", async () => !(await quitting.call("faro.stack.state", { cwd: slow })).job, 30_000);
  assert.equal(git(slow, "worktree", "list").split(/\r?\n/).length, 1);
  assert.deepEqual(await quitting.call("faro.stack.check", { cwd: slow }), { ok: false, message: "Faro is restarting." });

  // ── No check command: each piece says so, and the daemon refuses to start ──
  const none = await newRepo({ "a.txt": "a\n" });
  const nb = commitAll(none, "base");
  const idle = await Srv.checkPieces({ cwd: none, top: none, base: nb, head: nb, command: null, pieces: [{ n: 1, title: "x", paths: ["a.txt"] }, { n: 2, title: "y", paths: ["b.txt"] }] });
  assert.deepEqual(idle, { results: [{ n: 1, verdict: "none", secs: 0, tail: "" }, { n: 2, verdict: "none", secs: 0, tail: "" }], baseBuilds: null, advice: [] });

  // ── A path is read inside this repository, even through a folder that is a link ──
  {
    const base = await tmp("faro-twice-escape-");
    const repoDir = join(base, "repo");
    const outside = join(base, "outside");
    await mkdir(repoDir, { recursive: true });
    await mkdir(outside, { recursive: true });
    await put(outside, "shared.ts", body("export const OUTSIDE_SECRET = 1;", 20, "outside"));
    git(repoDir, "init", "-q", "-b", "main");
    git(repoDir, "config", "user.email", "t@t");
    git(repoDir, "config", "user.name", "t");
    await put(repoDir, "a.txt", "a\n");
    commitAll(repoDir, "base");
    let linked = false;
    try {
      await symlink(outside, join(repoDir, "link"), process.platform === "win32" ? "junction" : "dir");
      linked = true;
    } catch {
      console.log("twice: folder links are not available here, the link escape test is skipped");
    }
    if (linked) {
      Tw.resetTwice();
      const escaped = await Tw.similarTo(repoDir, { path: "link/shared.ts", startLine: 1, endLine: 12 });
      assert.equal(escaped.problem, "Couldn't read link/shared.ts here.", "a file reached through a linked folder is outside the repository");
      assert.deepEqual(escaped.found, []);
      await rm(join(repoDir, "link"), { force: true }).catch(() => undefined);
    }
    // On Windows a drive letter and a folder name are the same in either case: the guard must be too.
    if (process.platform === "win32") {
      await put(repoDir, "src/local.ts", `${Array.from({ length: 8 }, (_, i) => `export const LOCAL_${i} = ${i};`).join("\n")}\n`);
      Tw.resetTwice();
      const cased = await Tw.similarTo(repoDir, { path: join(repoDir, "src", "local.ts").toUpperCase(), startLine: 1, endLine: 20 });
      assert.equal(cased.problem, null, "an absolute path is read however its drive and folders are cased");
    }
    Tw.resetTwice();
  }

  // ── A rewrite of the provenance file and an append that lands meanwhile keep one line each ──
  {
    const dir = await tmp("faro-prov-store-");
    const file = join(dir, "faro-provenance.jsonl");
    const rec = (n) => ({ v: 1, sha: String(n).padStart(40, "0"), patch: "", agentId: "a", title: `T${n}`, provider: "", model: "", kind: "", turnId: null, ask: "", at: "2026-11-30T10:00:00Z", repo: "", project: "" });
    // A damaged line makes loading rewrite the file; the add that comes right after must not append
    // a record the rewrite already wrote.
    await writeFile(file, `${JSON.stringify(rec(1))}\n{not json\n`);
    const store = new Prov.ProvStore(5);
    store.enable(file);
    assert.equal(await store.add([rec(6)]), 1);
    await store.flush();
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    assert.equal(lines.length, 2, "the kept record and the new one, once");
    assert.equal(new Set(lines).size, lines.length, "no record is written twice");
    assert.deepEqual(lines.map((line) => JSON.parse(line).title), ["T1", "T6"]);
  }

  // ── A subject is read once, not once per word: a long one can't hold the daemon ──
  {
    const longNo = "no fix ".repeat(20_000);
    const started = Date.now();
    assert.equal(Frag.isFixSubject(longNo), false);
    assert.ok(Date.now() - started < 2000, "a 140 KB subject is read in linear time");
    assert.equal(Frag.isFixSubject(`fix: ${"x".repeat(140_000)}`), true, "a fix at the start still counts");
  }

  // ── Never a command a client sent ──
  const src = await readFile(join(root, "server", "stack.ts"), "utf8");
  // Every git subcommand the daemon runs, as written in its source: none pushes, switches, resets, deletes or forces.
  const runs = new Set([...src.matchAll(/(?:plumb|text|git)\((?:top, )?\[([^\]]*)\]/g)].map((m) => m[1].split(",")[0].replace(/["\s]/g, "")));
  for (const bad of ["push", "fetch", "pull", "checkout", "switch", "reset", "clean", "stash", "rebase", "merge", "branch", "commit", "add", "rm", "tag", "gc", "prune"]) assert.equal(runs.has(bad), false, `the daemon runs git ${bad}`);
  assert.ok(runs.has("commit-tree") && runs.has("update-ref") && runs.has("read-tree") && runs.has("write-tree"), [...runs].join(" "));
  assert.doesNotMatch(src, /"--force"|"-f"|"-D"|"-d"|"--delete"/, "nothing is forced or deleted");
  assert.match(src, /runnableCheck\(/, "the command comes from a trusted file");
  assert.match(src, /GIT_INDEX_FILE/);
} finally {
  await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined)));
}

console.log("stack: ok");
