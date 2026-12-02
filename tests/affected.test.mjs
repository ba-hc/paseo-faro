import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const A = await load("/shared/affected.ts");
const K = await load("/shared/affected-contracts.ts");
const { ES_AFFECTED } = await load("/client/i18n/affected.ts");

// ── Imports in TypeScript and JavaScript ──
{
  const specs = (text) => A.jsImports(text).map((i) => (i.typeOnly ? `type:${i.spec}` : i.spec));
  // Every way a module is named.
  assert.deepEqual(
    specs(`
import a from "./a";
import * as ns from '../ns';
import def, { x, y as z } from "pkg";
import def2, * as all from "pkg2";
import { default as d3, "string name" as s } from "./names";
import "./side-effect";
export * from "./re";
export * as q from "./reas";
export { a1, b1 as c1 } from "./reb";
export { default } from "./redefault";
const lazy = await import("./lazy");
const c = require("./cjs");
import eq = require("./eq");
import json from "./data.json" with { type: "json" };
import("./dyn2", { with: {} });
`),
    ["./a", "../ns", "pkg", "pkg2", "./names", "./side-effect", "./re", "./reas", "./reb", "./redefault", "./lazy", "./cjs", "./eq", "./data.json", "./dyn2"],
  );
  // Type-only imports are kept, marked, because a type checker reads them; a default import named `type` is not one.
  assert.deepEqual(specs(`import type { T } from "./types";\nimport type X from "./x";\nimport type * as Y from "./y";\nexport type { Foo } from "./foo";\nexport type * from "./bar";\nimport type from "./typed";\nimport { type A, b } from "./mixed";`), ["type:./types", "type:./x", "type:./y", "type:./foo", "type:./bar", "./typed", "./mixed"]);
  // Comments, strings and templates that only look like imports are skipped, and so are calls that are not imports.
  assert.deepEqual(
    specs(`
// import comment from "./comment";
/* import block from "./block";
   require("./block2"); */
const s = 'import nope from "./str"';
const d = "require('./nope2')";
const t = \`import nope from "./template"\`;
const r = /import x from "y"/.test(s) && /["']/.test(d);
const m = foo.require("./method");
foo.import("./method2");
const imported = import_things("./nope3");
const o = { import: "./nope4", export: "./nope5" };
const real = require("./real");
`),
    ["./real"],
  );
  // A dynamic import whose argument is built when it runs is ignored; one with a plain template is a plain string.
  assert.deepEqual(specs("const a = import(`./tpl/${name}`);\nconst b = import(`./plain`);\nconst c = import(\"./x\" + y);\nconst d = require(name);\nconst e = require(`./dir/${n}`);"), ["./plain"]);
  // The module a mock names is tied to the test.
  assert.deepEqual(specs('jest.mock("./mocked");\nvi.mock("./vimocked", () => ({}));\njest.requireActual("./actual");\nvi.importActual("./vi-actual");\nfoo.mock("./nope");'), ["./mocked", "./vimocked", "./actual", "./vi-actual"]);
  // Code that confuses a naive scanner: a stray apostrophe in JSX text, a regex with quotes, a division, a template with a nested template.
  assert.deepEqual(specs(`const x = a / b; import after from "./after";\nconst el = <p>don't stop</p>;\nimport next from "./next";\nconst re = /'/g; import re2 from "./re2";\nconst t = \`a \${\`b \${c}\`} d\`; import tpl from "./tpl";`), ["./after", "./next", "./re2", "./tpl"]);
  // A statement that merely starts with the word: `export const`, `export default`, `import.meta`.
  assert.deepEqual(specs('export const x = 1;\nexport default function f() {}\nexport { local };\nconst u = import.meta.url;\nexport class A { from() {} }\nimport z from "./z";'), ["./z"]);
  // A byte order mark, and a shebang.
  assert.deepEqual(specs('\uFEFF#!/usr/bin/env node\nimport "./bom";'), ["./bom"]);
  // A file Faro doesn't read has no imports.
  assert.deepEqual(A.extractImports("notes.md", 'import x from "./x"'), []);
  assert.deepEqual(A.extractImports("src/a.rs", "use crate::b;"), []);
  assert.equal(A.langOf("src/App.vue"), "js");
  assert.equal(A.langOf("a/b.go"), "go");
  assert.equal(A.langOf("README.md"), null);
}

// ── File paths named by a test ──
{
  const lits = A.pathLiterals([
    'const A = await load("/shared/affected.ts");',
    "const b = await load('../src/b.mjs');",
    'const c = "bin/cli.js";',
    'readFileSync("./fixtures/a.json");',
    'const url = "https://example.com/a.js";',
    'const bare = "a.js";',
    'const glob = "src/**/*.ts";',
    'const win = "C:\\x\\a.ts";',
    'const tpl = `src/${x}/a.ts`;',
    'const prose = "see src/a.ts for details";',
    '// "src/commented.ts"',
    'const data = "src/data.json"; const py = "scripts/run.py"; const again = "bin/cli.js";',
    'const doc = "docs/readme.md"; const q = "src/a.ts?raw";',
  ].join("\n"));
  assert.deepEqual(lits,["/shared/affected.ts", "../src/b.mjs", "bin/cli.js", "./fixtures/a.json", "src/data.json", "scripts/run.py"], "paths only: no URLs, globs, prose, templates, comments or other kinds of file");
  // They are not imports: the import extractor doesn't return them.
  assert.deepEqual(A.jsImports('const x = "./not-an-import.ts";'), []);
}

// ── Imports in Python and Go ──
{
  const py = A.pyImports(`
import os, sys as system
import a.b.c
import x . y
from . import x
from .. import y
from .mod import name1, name2 as n
from ...deep.pkg import z
from pkg.sub import (
    one,
    two,  # trailing comment
)
from long import a, \\
    b
"""
import in_docstring
from in_docstring import nothing
"""
x = 'import inline_string'
# import commented
try: import yaml
except ImportError: import json
from a import b; import c
if TYPE_CHECKING:
    from typing_only import T
def f():
    import lazy.mod
    from . import star_free
from star import *
`);
  assert.deepEqual(py.map((i) => `${".".repeat(i.level ?? 0)}${i.spec}${i.names ? `[${i.names.join(",")}]` : ""}`), [
    "os",
    "sys",
    "a.b.c",
    "x.y",
    ".[x]",
    "..[y]",
    ".mod[name1,name2]",
    "...deep.pkg[z]",
    "pkg.sub[one,two]",
    "long[a,b]",
    "yaml",
    "json",
    "a[b]",
    "c",
    "typing_only[T]",
    "lazy.mod",
    ".[star_free]",
    "star[]",
  ]);
  const go = A.goImports(`package main

import "fmt"
import alias "github.com/acme/app/pkg/a"
import (
	"os"
	// "commented/out"
	_ "github.com/acme/app/pkg/b"
	. "github.com/acme/app/pkg/c"
	/* "block/comment" */
	str "strings" // trailing "comment"
)
var s = "import \\"nope\\""
// import "also/nope"
`);
  assert.deepEqual(
    go.map((i) => i.spec),
    ["fmt", "github.com/acme/app/pkg/a", "os", "github.com/acme/app/pkg/b", "github.com/acme/app/pkg/c", "strings"],
  );
  assert.deepEqual(A.goImports("package x\nimport `raw/path`\n").map((i) => i.spec), ["raw/path"]);
}

// ── A folder as a graph ──
/** A folder from `{ path: text }`: every key is a file, source files are read, configs kept. */
function folder(files) {
  const imports = new Map();
  const configs = new Map();
  for (const [path, text] of Object.entries(files)) {
    if (A.langOf(path)) imports.set(path, A.extractImports(path, text));
    if (A.readsConfig(path)) configs.set(path, text);
  }
  return A.buildGraph({ files: Object.keys(files), imports, configs });
}
const importers = (g, path) => [...(g.rev.get(path) ?? [])].sort();
const named = (path) => /\.test\.[cm]?[jt]sx?$/.test(path);
const reach = (g, changed, isTest = named) => A.reachTests(g, changed, isTest).map((r) => r.chain.join(" > "));

// Relative paths: extensions, index files, the `.js` name of a TypeScript source, folders, a path out of the folder.
{
  const g = folder({
    "src/a.ts": 'import b from "./b";\nimport c from "./c";\nimport d from "./d.js";\nimport e from "./e.json";\nimport f from "../lib/f";\nimport g from "./g";\nimport "./missing";\nimport out from "../../outside";\nimport node from "node:fs";\nimport bare from "react";',
    "src/b.ts": "",
    "src/c/index.ts": "",
    "src/d.ts": "",
    "src/e.json": "{}",
    "lib/f.tsx": "",
    "src/g.js": "",
    "src/g.ts": "",
  });
  assert.deepEqual(importers(g, "src/b.ts"), ["src/a.ts"]);
  assert.deepEqual(importers(g, "src/c/index.ts"), ["src/a.ts"], "a folder means its index");
  assert.deepEqual(importers(g, "src/d.ts"), ["src/a.ts"], "./d.js means d.ts in a TypeScript project");
  assert.deepEqual(importers(g, "src/e.json"), ["src/a.ts"]);
  assert.deepEqual(importers(g, "lib/f.tsx"), ["src/a.ts"]);
  assert.deepEqual(importers(g, "src/g.ts"), ["src/a.ts"], "a TypeScript source wins over a built file of the same name");
  assert.deepEqual(importers(g, "src/g.js"), []);
  // What an import named but no file has is kept, so a deleted file's importers are still found.
  assert.deepEqual(importers(g, "src/missing.ts"), ["src/a.ts"]);
  assert.deepEqual(importers(g, "src/missing/index.js"), ["src/a.ts"]);
  assert.equal([...g.rev.keys()].some((k) => k.includes("outside") || k.includes("react") || k.includes("fs")), false, "paths out of the folder, packages and built-ins are not edges");
  const del = folder({ "src/a.ts": 'export { x } from "./gone";', "tests/a.test.ts": 'import "../src/a";' });
  assert.deepEqual(reach(del, ["src/gone.ts"]), ["tests/a.test.ts > src/a.ts > src/gone.ts"], "a deleted file still reaches the tests that import it");
}

// tsconfig: `paths`, `baseUrl`, comments and trailing commas, `extends`; the nearest config first.
{
  const g = folder({
    "tsconfig.base.json": `{
      // paths are from here
      "compilerOptions": {
        "baseUrl": ".",
        "paths": { "@lib": ["src/lib/index.ts"], "@app/*": ["src/app/*"], "@app/deep/*": ["src/deep/*"], }, /* trailing comma above */
      },
    }`,
    "tsconfig.json": '{ "extends": "./tsconfig.base.json" }',
    "src/lib/index.ts": "",
    "src/app/util.ts": "",
    "src/deep/x.ts": "",
    "src/app/deep/x.ts": "",
    "src/other/mod.ts": "",
    "src/main.ts": 'import a from "@lib";\nimport b from "@app/util";\nimport c from "@app/deep/x";\nimport d from "src/other/mod";\nimport e from "@nope/x";',
    "packages/web/tsconfig.json": '{ "extends": "../../tsconfig.base", "compilerOptions": { "baseUrl": "src", "paths": { "~/*": ["./*"] } } }',
    "packages/web/src/ui.ts": "",
    "packages/web/src/page.ts": 'import u from "~/ui";\nimport v from "ui";\nimport w from "@lib";',
  });
  assert.deepEqual(importers(g, "src/lib/index.ts"), ["packages/web/src/page.ts", "src/main.ts"], "an exact `paths` key, and a package that extends the config reaches it too");
  assert.deepEqual(importers(g, "src/app/util.ts"), ["src/main.ts"], "a `*` pattern");
  assert.deepEqual(importers(g, "src/deep/x.ts"), ["src/main.ts"], "the longest prefix wins");
  assert.deepEqual(importers(g, "src/app/deep/x.ts"), []);
  assert.deepEqual(importers(g, "src/other/mod.ts"), ["src/main.ts"], "baseUrl alone");
  assert.deepEqual(importers(g, "packages/web/src/ui.ts"), ["packages/web/src/page.ts"], "a package's own paths and baseUrl, twice over");
  // A tsconfig that isn't JSON is left alone.
  assert.doesNotThrow(() => folder({ "tsconfig.json": "{ not json", "src/a.ts": 'import "./b";', "src/b.ts": "" }));
  assert.equal(A.parseJsonc('{"a": "// not a comment", "b": [1, 2,],}').a, "// not a comment");
  assert.equal(A.parseJsonc("nope"), null);
}

// A test that names a file by its path depends on it: from the folder's root, else from the test's own folder.
{
  const g = A.buildGraph({
    files: ["src/a.ts", "tests/t.test.ts", "tests/fixtures/data.json", "bin/cli.js", "tests/e2e.test.ts", "src/x/y.ts", "src/self.test.ts"],
    imports: new Map(),
    configs: new Map(),
    literals: new Map([
      ["tests/t.test.ts", ["/src/a.ts", "./fixtures/data.json", "nope/missing.ts"]],
      ["tests/e2e.test.ts", ["bin/cli.js", "../src/x/y.ts", "tests/t.test.ts"]],
      ["src/self.test.ts", ["src/self.test.ts"]],
      ["tests/gone.test.ts", ["src/a.ts"]],
    ]),
  });
  assert.deepEqual(importers(g, "src/a.ts"), ["tests/t.test.ts"], "a leading slash is the folder's root");
  assert.deepEqual(importers(g, "tests/fixtures/data.json"), ["tests/t.test.ts"], "./ is the test's own folder");
  assert.deepEqual(importers(g, "bin/cli.js"), ["tests/e2e.test.ts"], "a program a test starts");
  assert.deepEqual(importers(g, "src/x/y.ts"), ["tests/e2e.test.ts"]);
  assert.deepEqual(importers(g, "tests/t.test.ts"), ["tests/e2e.test.ts"]);
  assert.equal([...g.rev.keys()].some((k) => k.includes("missing") || k === "src/self.test.ts"), false, "a name no file has, and a file naming itself, are not edges");
  assert.deepEqual(reach(g, ["bin/cli.js"]), ["tests/e2e.test.ts > bin/cli.js"]);
}

// package.json: `imports` (#aliases) and workspace packages by name.
{
  const g = folder({
    "package.json": JSON.stringify({ name: "root", imports: { "#utils/*": "./src/utils/*.js", "#cfg": { import: "./src/cfg.js", default: "./src/cfg.cjs" }, "#x": "pkg-from-npm" } }),
    "src/utils/str.ts": "",
    "src/cfg.ts": "",
    "src/main.ts": 'import a from "#utils/str";\nimport b from "#cfg";\nimport c from "#x";\nimport d from "#nope";',
    "packages/core/package.json": JSON.stringify({ name: "@acme/core", main: "dist/index.js", exports: { ".": "./dist/index.js", "./extra": "./src/extra-entry.ts" } }),
    "packages/core/src/index.ts": "",
    "packages/core/src/util.ts": "",
    "packages/core/src/extra-entry.ts": "",
    "packages/lib/package.json": JSON.stringify({ name: "lib", module: "./esm/lib.js" }),
    "packages/lib/esm/lib.ts": "",
    "apps/web/src/page.ts": 'import a from "@acme/core";\nimport b from "@acme/core/util";\nimport c from "@acme/core/extra";\nimport d from "lib";\nimport e from "@acme/unknown";',
  });
  assert.deepEqual(importers(g, "src/utils/str.ts"), ["src/main.ts"], "#utils/* to ./src/utils/*.js, which is a TypeScript file");
  assert.deepEqual(importers(g, "src/cfg.ts"), ["src/main.ts"], "conditions are all tried");
  assert.deepEqual(importers(g, "packages/core/src/index.ts"), ["apps/web/src/page.ts"], "the workspace package's entry falls back to src/index when dist isn't tracked");
  assert.deepEqual(importers(g, "packages/core/src/util.ts"), ["apps/web/src/page.ts"]);
  assert.deepEqual(importers(g, "packages/core/src/extra-entry.ts"), ["apps/web/src/page.ts"], "a subpath from `exports`");
  assert.deepEqual(importers(g, "packages/lib/esm/lib.ts"), ["apps/web/src/page.ts"], "`module` as the entry");
}

// Python: absolute and relative imports, packages, `src/` layouts, the test's own folder.
{
  const g = folder({
    "pyproject.toml": "[tool.pytest.ini_options]\n",
    "src/pkg/__init__.py": "",
    "src/pkg/mod.py": "from . import sub\nfrom .sub import leaf\nfrom .sub.leaf import thing\nfrom .. import nowhere\nimport pkg.other",
    "src/pkg/other.py": "",
    "src/pkg/sub/__init__.py": "",
    "src/pkg/sub/leaf.py": "",
    "src/pkg/sub/skip.py": "",
    "scripts/tool.py": "import helper\nfrom pkg import mod",
    "scripts/helper.py": "",
    "tests/helpers.py": "",
    "tests/test_a.py": "import helpers\nfrom pkg.mod import f\nimport pkg.sub.leaf as lf\nfrom pkg.sub import leaf, skip\nimport os, json",
    "tests/conftest.py": "",
    "other/test_b.py": "from pkg import other",
  });
  assert.deepEqual(importers(g, "src/pkg/mod.py"), ["scripts/tool.py", "tests/test_a.py"]);
  assert.deepEqual(importers(g, "src/pkg/__init__.py"), ["scripts/tool.py", "tests/test_a.py", "other/test_b.py", "src/pkg/mod.py"].sort(), "importing a.b runs a/__init__.py first");
  assert.deepEqual(importers(g, "src/pkg/sub/__init__.py"), ["src/pkg/mod.py", "tests/test_a.py"].sort(), "from . import sub, and pkg.sub.leaf");
  assert.deepEqual(importers(g, "src/pkg/sub/leaf.py"), ["src/pkg/mod.py", "tests/test_a.py"].sort(), "relative and absolute, with names that are modules");
  assert.deepEqual(importers(g, "src/pkg/sub/skip.py"), ["tests/test_a.py"], "a name that is a module of the package");
  assert.deepEqual(importers(g, "src/pkg/other.py"), ["src/pkg/mod.py", "other/test_b.py"].sort());
  assert.deepEqual(importers(g, "tests/helpers.py"), ["tests/test_a.py"], "a module beside the test, found without a package");
  assert.deepEqual(importers(g, "scripts/helper.py"), ["scripts/tool.py"], "a script's own folder");
  // Without the project file there is no src/ root to try, but the repo root and the file's own folder still are.
  const flat = folder({ "app/models.py": "", "app/views.py": "from . import models\nfrom app import models as m\nfrom app.models import X", "tests/test_v.py": "from app.views import v" });
  assert.deepEqual(importers(flat, "app/models.py"), ["app/views.py"]);
  assert.deepEqual(importers(flat, "app/views.py"), ["tests/test_v.py"]);
}

// Go: a package is its files together; a test file reaches its own package; a module's path from go.mod; `replace`.
{
  const g = folder({
    "go.mod": "module example.com/app\n\ngo 1.22\n\nrequire example.com/lib v1.0.0\n\nreplace example.com/lib => ./third/lib\n",
    "main.go": 'package main\nimport (\n\t"fmt"\n\t"example.com/app/pkg/util"\n\t"example.com/lib"\n)',
    "main_test.go": "package main",
    "pkg/util/util.go": "package util",
    "pkg/util/other.go": "package util",
    "pkg/util/util_test.go": 'package util_test\nimport "example.com/app/pkg/util"',
    "pkg/clean/clean.go": "package clean",
    "pkg/clean/clean_test.go": "package clean",
    "third/lib/go.mod": "module example.com/lib\n",
    "third/lib/lib.go": "package lib",
    "third/lib/lib_test.go": "package lib",
    "svc/go.mod": "module example.com/svc\n",
    "svc/svc.go": 'package svc\nimport "example.com/app/pkg/util"',
    "svc/svc_test.go": "package svc",
  });
  const goTest = (p) => p.endsWith("_test.go");
  assert.deepEqual(reach(g, ["pkg/util/util.go"], goTest), ["main_test.go > main.go > pkg/util/util.go", "pkg/util/util_test.go > pkg/util/util.go", "svc/svc_test.go > svc/svc.go > pkg/util/util.go"], "its own package's tests, and the tests of whoever imports it; the folder is not a step");
  assert.deepEqual(reach(g, ["pkg/clean/clean.go"], goTest), ["pkg/clean/clean_test.go > pkg/clean/clean.go"], "a package nobody imports reaches only its own tests");
  assert.deepEqual(reach(g, ["pkg/util/util_test.go"], goTest), ["pkg/util/util_test.go"], "a changed test file reaches only itself");
  assert.deepEqual(reach(g, ["third/lib/lib.go"], goTest), ["main_test.go > main.go > third/lib/lib.go", "third/lib/lib_test.go > third/lib/lib.go"], "a module path replaced by a folder of this repository");
}

// ── Walking from the change to the tests ──
{
  // Cycles are walked once; the chain is the shortest one.
  const g = folder({
    "src/a.ts": 'import "./b";',
    "src/b.ts": 'import "./a";\nimport "./c";',
    "src/c.ts": 'import "./a";',
    "src/direct.ts": 'import "./c";',
    "tests/t.test.ts": 'import "../src/a";\nimport "../src/direct";',
  });
  assert.deepEqual(reach(g, ["src/c.ts"]), ["tests/t.test.ts > src/direct.ts > src/c.ts"], "the nearer of two chains");
  assert.deepEqual(reach(g, ["src/b.ts"]), ["tests/t.test.ts > src/a.ts > src/b.ts"], "through a cycle");
  assert.deepEqual(reach(g, ["src/a.ts", "src/c.ts"]), ["tests/t.test.ts > src/a.ts"], "each test once, by its shortest chain from any changed file");

  // Depth: up to 12 imports away.
  const long = {};
  for (let i = 1; i <= 14; i++) long[`src/f${i}.ts`] = i < 14 ? `import "./f${i + 1}";` : "";
  long["tests/deep.test.ts"] = 'import "../src/f1";';
  const chain = folder(long);
  assert.equal(reach(chain, ["src/f12.ts"]).length, 1, "12 imports from the test to the change is reached");
  assert.equal(reach(chain, ["src/f12.ts"])[0].split(" > ").length, 13, "the chain names the test and the 12 files after it");
  assert.equal(reach(chain, ["src/f13.ts"]).length, 0, "13 is not");
  assert.equal(A.reachTests(chain, ["src/f13.ts"], named, 13).length, 1, "the limit is a parameter");
  assert.equal(A.MAX_DEPTH, 12);

  // Changed test files count as themselves, when they exist.
  assert.deepEqual(reach(g, ["tests/t.test.ts"]), ["tests/t.test.ts"]);
  assert.deepEqual(reach(g, ["tests/gone.test.ts"]), [], "a deleted test can't be run");
  assert.deepEqual(reach(g, ["README.md", "src/unrelated.ts"]), [], "nothing imports them");
  assert.deepEqual(A.reachTests(g, [], named), []);
}

// ── Which files are tests ──
{
  const node = [{ kind: "node", source: "x", flags: [] }];
  const vitest = [{ kind: "vitest", source: "x" }];
  const jest = [{ kind: "jest", source: "x" }];
  const mocha = [{ kind: "mocha", source: "x" }];
  assert.equal(A.isRunnableTest("tests/a.test.mjs", node), true);
  assert.equal(A.isRunnableTest("tests/loader.mjs", node), false, "a helper under tests/ is not a test for node --test");
  assert.equal(A.isRunnableTest("test/helper.js", node), true, "but node --test takes anything under a test/ folder");
  assert.equal(A.isRunnableTest("src/x-test.js", node), true);
  assert.equal(A.isRunnableTest("tests/helper.ts", vitest), false);
  assert.equal(A.isRunnableTest("src/a.spec.tsx", vitest), true);
  assert.equal(A.isRunnableTest("src/__tests__/a.ts", vitest), false, "vitest only takes named files");
  assert.equal(A.isRunnableTest("src/__tests__/a.ts", jest), true);
  assert.equal(A.isRunnableTest("src/__tests__/__fixtures__/data.ts", jest), false);
  assert.equal(A.isRunnableTest("test/a.js", mocha), true);
  assert.equal(A.isRunnableTest("test/sub/a.js", mocha), false);
  assert.equal(A.isRunnableTest("tests/test_a.py", []), true);
  assert.equal(A.isRunnableTest("tests/helpers.py", []), false);
  assert.equal(A.isRunnableTest("pkg/a_test.go", []), true);
  assert.equal(A.isRunnableTest("pkg/a.go", []), false);
  assert.equal(A.isRunnableTest("src/test/java/FooTest.java", []), true, "listed, though no command is named for it");
  assert.equal(A.isRunnableTest("src/a.test.ts", []), true, "with no runner found, files are named by their name");
  assert.equal(A.isRunnableTest("src/a.ts", []), false);
}

// ── "Run everything" ──
{
  const base = {
    "package.json": JSON.stringify({ scripts: { test: "vitest" }, devDependencies: { vitest: "^3" } }),
    "src/x.ts": "",
    "src/orphan.ts": "",
    "src/y.ts": 'import "./x";',
    "tests/x.test.ts": 'import "../src/x";',
    "tests/y.test.ts": 'import "../src/y";',
    "tests/setup.ts": "",
    "tests/helpers/db.ts": "",
    "tests/db.test.ts": 'import "./helpers/db";',
    "tests/__snapshots__/x.test.ts.snap": "",
    "tests/fixtures/data.json": "{}",
    "docs/guide.md": "",
    "tests/unit/conftest.py": "",
    "tests/unit/test_u.py": "",
    "tests/other/test_o.py": "",
    "pyproject.toml": "[tool.pytest]\n",
    "conftest.py": "",
    "src/lib.rs": "",
  };
  const g = folder(base);
  const runners = A.detectRunners({ packageJson: base["package.json"], paths: Object.keys(base), python: [{ name: "pyproject.toml", text: base["pyproject.toml"] }] });
  const ans = (changes) => A.answerFor({ graph: g, changes: changes.map((p) => (typeof p === "string" ? { status: "M", path: p } : p)), runners });
  const every = (file) => ans([file]).everything;

  // Files every test depends on: no graph needed.
  for (const [file, key] of [
    ["package.json", A.everythingWhy.config],
    ["packages/a/package.json", A.everythingWhy.config],
    ["tsconfig.json", A.everythingWhy.config],
    ["apps/web/tsconfig.build.json", A.everythingWhy.config],
    ["jsconfig.json", A.everythingWhy.config],
    ["vitest.config.ts", A.everythingWhy.config],
    ["vite.config.mjs", A.everythingWhy.config],
    ["jest.config.cjs", A.everythingWhy.config],
    ["vitest.setup.ts", A.everythingWhy.config],
    ["setupTests.js", A.everythingWhy.config],
    [".mocharc.json", A.everythingWhy.config],
    ["babel.config.js", A.everythingWhy.config],
    ["go.mod", A.everythingWhy.config],
    ["setup.py", A.everythingWhy.config],
    ["pyproject.toml", A.everythingWhy.config],
    ["pytest.ini", A.everythingWhy.config],
    ["requirements-dev.txt", A.everythingWhy.config],
    [".env.test", A.everythingWhy.config],
    ["package-lock.json", A.everythingWhy.lock],
    ["pnpm-lock.yaml", A.everythingWhy.lock],
    ["yarn.lock", A.everythingWhy.lock],
    ["go.sum", A.everythingWhy.lock],
    ["poetry.lock", A.everythingWhy.lock],
    ["conftest.py", A.everythingWhy.root],
  ]) {
    const e = every(file);
    assert.equal(e?.key, key, file);
    assert.equal(e?.file, file);
  }
  assert.equal(A.everythingText({ key: A.everythingWhy.config, file: "package.json", n: 0 }), "package.json changed, and every test depends on it");
  assert.equal(A.everythingText({ key: A.everythingWhy.many, file: "", n: 61 }), "61 test files reach this change, more than one command takes");
  // A config wins over everything else that changed, and needs no graph.
  assert.equal(ans(["src/x.ts", "package.json", "src/y.ts"]).everything?.file, "package.json");
  assert.equal(A.answerFor({ graph: null, tooBig: { key: A.tooBigWhy.files, n: 20000 }, changes: [{ status: "M", path: "package.json" }], runners: [] }).everything?.file, "package.json");
  // A file the test runner loads before any test (a script's --import) is a change to every test, wherever it lives.
  const loaders = A.detectRunners({ packageJson: JSON.stringify({ scripts: { test: "node --import ./setup/loader.mjs --require ./setup/cjs.cjs --import tsx --test" } }), paths: [] });
  assert.deepEqual(loaders[0].setup, ["setup/loader.mjs", "setup/cjs.cjs"], "relative files only; a package name is not one");
  const loaded = A.answerFor({ graph: folder({ "setup/loader.mjs": "", "setup/other.mjs": "", "src/x.ts": "" }), changes: [{ status: "M", path: "setup/loader.mjs" }], runners: loaders });
  assert.deepEqual([loaded.everything?.key, loaded.everything?.file], [A.everythingWhy.config, "setup/loader.mjs"]);
  assert.equal(A.answerFor({ graph: folder({ "setup/other.mjs": "" }), changes: [{ status: "M", path: "setup/other.mjs" }], runners: loaders }).everything, null);
  // Rust: unit tests live in the source file.
  assert.equal(every("src/lib.rs")?.key, A.everythingWhy.rust);
  // A helper in a test folder that nothing imports (a setup file, a loader a script names) is one every test may lean on.
  assert.equal(every("tests/setup.ts")?.key, A.everythingWhy.helper);
  assert.equal(every("tests/setup.ts")?.file, "tests/setup.ts");
  // ...one that a test imports is not: the tests that import it are the answer.
  const helper = ans(["tests/helpers/db.ts"]);
  assert.equal(helper.everything, null);
  assert.deepEqual(helper.tests.map((t) => t.chain), [["tests/db.test.ts", "tests/helpers/db.ts"]]);
  // A conftest.py beside tests applies to the tests under it.
  const conf = ans(["tests/unit/conftest.py"]);
  assert.equal(conf.everything, null);
  assert.deepEqual(conf.tests.map((t) => t.path), ["tests/unit/test_u.py"]);
  assert.deepEqual(conf.tests[0].chain, ["tests/unit/test_u.py", "tests/unit/conftest.py"]);
  // A snapshot belongs to its test; a fixture to the tests of the folder that holds it.
  assert.deepEqual(ans(["tests/__snapshots__/x.test.ts.snap"]).tests.map((t) => t.path), ["tests/x.test.ts"]);
  const fix = ans(["tests/fixtures/data.json"]);
  assert.equal(fix.everything, null);
  assert.deepEqual(fix.tests.map((t) => t.path), ["tests/db.test.ts", "tests/other/test_o.py", "tests/unit/test_u.py", "tests/x.test.ts", "tests/y.test.ts"], "every test under the folder that holds it, whatever the language");
  assert.deepEqual(fix.tests[0].chain, ["tests/db.test.ts", "tests/fixtures/data.json"]);

  // Nothing changed, and nothing that a test imports.
  assert.equal(ans([]).none, A.affectedWhy.noChanges);
  assert.equal(ans([]).changed, 0);
  const none = ans(["src/orphan.ts", "docs/guide.md"]);
  assert.deepEqual([none.tests.length, none.none, none.everything, none.commands], [0, A.affectedWhy.noTests, null, []]);
  // A deleted helper has nothing to be a helper of, and a deleted source still reaches its importers.
  assert.equal(ans([{ status: "D", path: "tests/setup.ts" }]).everything, null);
  assert.deepEqual(ans([{ status: "D", path: "src/x.ts" }]).tests.map((t) => t.path), ["tests/x.test.ts", "tests/y.test.ts"]);
  // Reached tests, their chains and the command.
  const r = ans(["src/x.ts"]);
  assert.deepEqual(r.tests.map((t) => t.chain), [["tests/x.test.ts", "src/x.ts"], ["tests/y.test.ts", "src/y.ts", "src/x.ts"]]);
  assert.equal(r.changed, 1);
  assert.deepEqual(r.commands.map((c) => [c.runner, c.dir, c.text, c.files]), [["vitest", "", "npx --no-install vitest run tests/x.test.ts tests/y.test.ts", ["tests/x.test.ts", "tests/y.test.ts"]]]);
  assert.equal(r.noCommand, null);
  // A changed test is itself, with a chain of one.
  assert.deepEqual(ans(["tests/y.test.ts", "src/orphan.ts"]).tests.map((t) => t.chain), [["tests/y.test.ts"]]);

  // Too big to map: the answer says so, whatever changed (apart from the files above, which need no map).
  const big = A.answerFor({ graph: null, tooBig: { key: A.tooBigWhy.files, n: 20000 }, changes: [{ status: "M", path: "src/x.ts" }], runners });
  assert.deepEqual([big.tooBig, big.tests, big.everything, big.commands], [{ key: A.tooBigWhy.files, n: 20000 }, [], null, []]);
  assert.equal(A.tooBigText(big.tooBig), "Too big to map: this folder has more than 20,000 source files.");
  assert.equal(A.tooBigText({ key: A.tooBigWhy.slow, n: 0 }), A.tooBigWhy.slow);
  assert.equal(A.answerFor({ graph: null, changes: [{ status: "M", path: "src/x.ts" }], runners }).tooBig?.key, A.tooBigWhy.list, "no graph and no reason is still too big to map");
}

// More than 60 test files in one command is "run everything".
{
  const many = { "package.json": JSON.stringify({ devDependencies: { vitest: "1" } }), "src/hub.ts": "" };
  for (let i = 0; i < 61; i++) many[`tests/t${String(i).padStart(2, "0")}.test.ts`] = 'import "../src/hub";';
  const runners = A.detectRunners({ packageJson: many["package.json"], paths: Object.keys(many) });
  const g = folder(many);
  const over = A.answerFor({ graph: g, changes: [{ status: "M", path: "src/hub.ts" }], runners });
  assert.deepEqual([over.everything?.key, over.everything?.n, over.tests.length, over.commands.length], [A.everythingWhy.many, 61, 61, 0]);
  delete many["tests/t60.test.ts"];
  const exact = A.answerFor({ graph: folder(many), changes: [{ status: "M", path: "src/hub.ts" }], runners });
  assert.deepEqual([exact.everything, exact.tests.length, exact.commands.length, exact.commands[0].files.length], [null, 60, 1, 60]);
  assert.ok(exact.commands[0].text.length > 400, "a command line over several files is longer than the shell helper accepts");
}

// ── The runner and the command ──
{
  const detect = (o) => A.detectRunners({ paths: [], ...o });
  const pkg = (o) => JSON.stringify(o);
  // vitest, jest, mocha: from the test script, else from what is installed or configured.
  assert.deepEqual(detect({ packageJson: pkg({ scripts: { test: "vitest run --coverage" } }) }).map((r) => [r.kind, r.source]), [["vitest", "package.json: the test script"]]);
  assert.equal(detect({ packageJson: pkg({ devDependencies: { vitest: "^3" } }) })[0].kind, "vitest");
  assert.equal(detect({ packageJson: pkg({}), paths: ["packages/a/vitest.config.ts"] })[0].kind, "vitest");
  assert.equal(detect({ packageJson: pkg({ scripts: { test: "jest --ci" } }) })[0].kind, "jest");
  assert.equal(detect({ packageJson: pkg({ devDependencies: { "ts-jest": "1" } }) })[0].kind, "jest");
  assert.equal(detect({ packageJson: pkg({ jest: { preset: "x" } }) })[0].kind, "jest");
  assert.equal(detect({ packageJson: pkg({ scripts: { test: "mocha 'test/**/*.js'" } }) })[0].kind, "mocha");
  assert.equal(detect({ packageJson: pkg({}), paths: [".mocharc.yml"] })[0].kind, "mocha");
  assert.equal(detect({ packageJson: pkg({ scripts: { lint: "eslint .", test: "vitest", "test:e2e": "jest" } }) })[0].kind, "vitest", "the test script says most");
  assert.deepEqual(detect({ packageJson: pkg({ scripts: { build: "tsc" } }) }), []);
  assert.deepEqual(detect({ packageJson: "{ nope" }), []);
  assert.deepEqual(detect({}), []);
  // node --test keeps the loader and warnings a test needs to load, and drops the rest.
  const self = detect({ packageJson: pkg({ scripts: { test: 'node --no-warnings --import ./tests/register.mjs --test "tests/*.test.mjs"' } }) })[0];
  assert.deepEqual([self.kind, self.flags], ["node", ["--no-warnings", "--import", "./tests/register.mjs"]]);
  assert.deepEqual(A.nodeTestFlags("node --test"), []);
  assert.deepEqual(A.nodeTestFlags("cross-env FOO=1 node --experimental-strip-types --require ./setup.cjs --test-reporter=spec --test --watch tests/"), ["--experimental-strip-types", "--require", "./setup.cjs"]);
  assert.deepEqual(A.nodeTestFlags("npm run lint && node --import tsx --test-concurrency=2 --test src/"), ["--import", "tsx"]);
  assert.deepEqual(A.nodeTestFlags("node --import $(evil) --require `x` --env-file=.env.test --test"), ["--env-file=.env.test"], "anything a shell would expand is dropped");
  assert.equal(A.nodeTestFlags("node server.js"), null);
  assert.equal(A.nodeTestFlags("vitest"), null);
  // pytest and Go.
  assert.deepEqual(detect({ python: [{ name: "pyproject.toml", text: "[tool.pytest.ini_options]\naddopts = '-q'" }] }).map((r) => [r.kind, r.source]), [["pytest", "pyproject.toml"]]);
  assert.deepEqual(detect({ python: [{ name: "requirements-dev.txt", text: "pytest==8\nblack" }] })[0].kind, "pytest");
  assert.deepEqual(detect({ python: [{ name: "setup.cfg", text: "[metadata]\nname = x" }] }), [], "a Python project that doesn't mention pytest has no runner Faro knows");
  assert.equal(detect({ paths: ["tests/conftest.py"] })[0].kind, "pytest");
  assert.deepEqual(detect({ paths: ["go.mod", "svc/go.mod"] }).map((r) => [r.kind, r.dirs]), [["go", ["", "svc"]]]);
  assert.deepEqual(detect({ packageJson: pkg({ scripts: { test: "vitest" } }), python: [{ name: "pytest.ini", text: "" }], paths: ["go.mod"] }).map((r) => r.kind), ["vitest", "pytest", "go"], "one runner per language");

  // The argv, for each.
  const run = (kind, extra = {}) => ({ kind, source: "x", ...extra });
  const text = (runners, tests) => A.commandsFor(runners, tests).commands.map((c) => c.text);
  assert.deepEqual(text([run("vitest")], ["src/a.test.ts", "src/b.test.ts"]), ["npx --no-install vitest run src/a.test.ts src/b.test.ts"]);
  assert.deepEqual(text([run("jest")], ["src/a.test.ts"]), ["npx --no-install jest --runTestsByPath src/a.test.ts"]);
  assert.deepEqual(text([run("mocha")], ["test/a.js"]), ["npx --no-install mocha test/a.js"]);
  assert.deepEqual(text([run("node", { flags: ["--no-warnings", "--import", "./tests/register.mjs"] })], ["tests/a.test.mjs"]), ["node --no-warnings --import ./tests/register.mjs --test tests/a.test.mjs"]);
  assert.deepEqual(text([run("pytest")], ["tests/test_a.py"]), ["python -m pytest tests/test_a.py"]);
  const gos = A.commandsFor([run("go", { dirs: [""] })], ["pkg/a/a_test.go", "pkg/a/b_test.go", "main_test.go", "pkg/c/c_test.go"]);
  assert.deepEqual(gos.commands.map((c) => [c.dir, c.text]), [["", "go test . ./pkg/a ./pkg/c"]], "a package once, by its folder; the root is `.`");
  const mods = A.commandsFor([run("go", { dirs: ["", "svc"] })], ["pkg/a_test.go", "svc/svc_test.go", "svc/inner/i_test.go"]);
  assert.deepEqual(mods.commands.map((c) => [c.dir, c.text]), [["", "go test ./pkg"], ["svc", "go test . ./inner"]], "a nested module is run from its own folder");
  // argv is an array of Faro's own words and the paths, nothing joined by a shell.
  assert.deepEqual(A.commandsFor([run("vitest")], ["src/a.test.ts"]).commands[0].argv, ["npx", "--no-install", "vitest", "run", "src/a.test.ts"]);
  // Each language gets its own runner: two commands; a file no runner runs is listed without one.
  const both = A.commandsFor([run("vitest"), run("pytest")], ["src/a.test.ts", "tests/test_a.py", "src/FooTest.java"]);
  assert.deepEqual(both.commands.map((c) => c.runner), ["vitest", "pytest"]);
  assert.deepEqual(both.unrunnable, ["src/FooTest.java"]);
  assert.deepEqual(A.commandsFor([], ["src/a.test.ts"]), { commands: [], unrunnable: ["src/a.test.ts"], tooMany: 0, unsafe: [] }, "unknown runner: no command, the list only");
  // Quoting and refusal: a space or a bracket is quoted; a character a shell would act on, or a leading dash, is refused.
  assert.deepEqual(text([run("vitest")], ["app/[id]/page.test.ts", "src/with space.test.ts", "src/ünï.test.ts"]), ['npx --no-install vitest run "app/[id]/page.test.ts" "src/with space.test.ts" "src/ünï.test.ts"']);
  for (const bad of ["src/a&b.test.ts", "src/$HOME.test.ts", "src/a`b`.test.ts", 'src/a"b.test.ts', "src/a;b.test.ts", "src/a|b.test.ts", "src/100%.test.ts", "-weird.test.ts", "src/a\nb.test.ts"]) {
    const r = A.commandsFor([run("vitest")], ["src/ok.test.ts", bad]);
    assert.deepEqual([r.commands, r.unsafe], [[], [bad]], bad);
  }
  assert.equal(A.safeArg("tests/a.test.ts"), true);
  assert.equal(A.argvLine(["a", "b c", "d/e-f_g.h"]), 'a "b c" d/e-f_g.h');
  // The answer says why there is no command.
  const unsafe = A.answerFor({ graph: folder({ "src/x.ts": "", "tests/a&b.test.ts": 'import "../src/x";' }), changes: [{ status: "M", path: "src/x.ts" }], runners: [run("vitest")] });
  assert.deepEqual([unsafe.tests.length, unsafe.commands.length, unsafe.noCommand], [1, 0, A.affectedWhy.unsafe]);
  const bare = A.answerFor({ graph: folder({ "src/x.ts": "", "tests/a.test.ts": 'import "../src/x";' }), changes: [{ status: "M", path: "src/x.ts" }], runners: [] });
  assert.deepEqual([bare.tests.length, bare.commands.length, bare.noCommand], [1, 0, A.affectedWhy.noRunner]);
}

// ── What is said ──
{
  const runners = [{ kind: "vitest", source: "x" }];
  const g = folder({ "src/x.ts": "", "src/y.ts": 'import "./x";', "tests/x.test.ts": 'import "../src/x";', "tests/y.test.ts": 'import "../src/y";' });
  const a = A.answerFor({ graph: g, changes: [{ status: "M", path: "src/x.ts" }, { status: "A", path: "tests/y.test.ts" }], runners });
  const text = A.affectedText(a, { check: "npm test" });
  assert.equal(
    text,
    [
      "2 test files reach this change (2 files changed):",
      "- tests/x.test.ts  (tests/x.test.ts → src/x.ts)",
      "- tests/y.test.ts  (changed itself)",
      "",
      "Run them: `npx --no-install vitest run tests/x.test.ts tests/y.test.ts`",
      "",
      "Run these while you work; run the project check before you finish.",
    ].join("\n"),
  );
  assert.equal(A.countText(1), "1 test file reaches this change");
  const tell = A.tellText(a, { check: "npm test" });
  assert.match(tell, /^Faro read this repository's imports\. These test files reach what you changed:\n\n```text\ntests\/x\.test\.ts\ntests\/y\.test\.ts\n```\n\n`npx --no-install vitest run tests\/x\.test\.ts tests\/y\.test\.ts`\n\nRun these while you work instead of the whole suite, and run the project check once before you finish\.$/);
  // The other states, in words.
  const every = A.answerFor({ graph: g, changes: [{ status: "M", path: "package.json" }], runners });
  assert.equal(A.affectedText(every, { check: "npm test" }), "Run everything: package.json changed, and every test depends on it. Run the project check (`npm test`) rather than a subset.");
  assert.match(A.tellText(every), /^Faro read this repository's changes: package\.json changed, and every test depends on it\. Run the project check rather than a subset\.$/);
  const none = A.answerFor({ graph: g, changes: [{ status: "M", path: "src/other.ts" }], runners });
  assert.equal(A.affectedText(none), `${A.affectedWhy.noTests} Run the project check before you finish.`);
  assert.equal(A.tellText(none), null);
  assert.equal(A.affectedText(A.answerFor({ graph: g, changes: [], runners })), `${A.affectedWhy.noChanges} Run the project check before you finish.`);
  const big = A.answerFor({ graph: null, tooBig: { key: A.tooBigWhy.slow, n: 0 }, changes: [{ status: "M", path: "src/x.ts" }], runners });
  assert.equal(A.affectedText(big), `${A.tooBigWhy.slow} Run the project check before you finish.`);
  assert.equal(A.tellText(big), null);
  // Long lists are cut in the text, and said to be.
  const many = {};
  for (let i = 0; i < 30; i++) many[`tests/t${String(i).padStart(2, "0")}.test.ts`] = 'import "../src/x";';
  const wide = A.answerFor({ graph: folder({ "src/x.ts": "", ...many }), changes: [{ status: "M", path: "src/x.ts" }], runners });
  assert.match(A.affectedText(wide), /\nand 5 more\.\n/);
  assert.match(A.tellText(wide), /\n5 more files not listed\.\n/);
  // The tag.
  assert.deepEqual(A.affectedTitle({ total: 4, everything: null, tooBig: null, changed: 2 }), { key: "{n} test files", vars: { n: 4 } });
  assert.deepEqual(A.affectedTitle({ total: 1, everything: null, tooBig: null, changed: 2 }), { key: "1 test file" });
  assert.deepEqual(A.affectedTitle({ total: 0, everything: null, tooBig: null, changed: 2 }), { key: "No test file reaches it" });
  assert.deepEqual(A.affectedTitle({ total: 0, everything: {}, tooBig: null, changed: 2 }), { key: "Run everything" });
  assert.deepEqual(A.affectedTitle({ total: 0, everything: null, tooBig: {}, changed: 2 }), { key: "Too big to map" });
  assert.equal(A.affectedTitle({ total: 0, everything: null, tooBig: null, changed: 0 }), null);
}

// ── Spanish, and the shape of what the card reads ──
{
  const words = [...Object.values(A.everythingWhy), ...Object.values(A.affectedWhy), ...Object.values(A.tooBigWhy), "Too big to map", "Run everything", "No test file reaches it", "1 test file", "{n} test files"];
  for (const w of words) assert.ok(ES_AFFECTED[w], `Spanish for "${w}"`);
  for (const [en, es] of Object.entries(ES_AFFECTED)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), en);
  const result = { at: new Date().toISOString(), scope: "turn", ok: false, timedOut: false, secs: 3, files: 2, commands: ["npx --no-install vitest run a b"], tail: "x", tree: "a".repeat(40) };
  assert.deepEqual(K.affectedRecord.parse(result), result);
  assert.throws(() => K.affectedRecord.parse({ ...result, scope: "everything" }));
  for (const rpc of ["affectedRead", "affectedRun", "affectedStop", "affectedTell"]) assert.match(K[rpc].name, /^faro\.affected\.(?:read|run|stop|tell)$/);
}

// ── A real folder: git, files, the cache, the run in a copy ──
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("affected: git not installed, git sections skipped");
  process.exit(0);
}

const Git = await load("/server/git.ts");
const S = await load("/server/affected.ts");
const T = await load("/server/affected-tool.ts");
const Lab = await load("/server/lab.ts");
const { trustRepo } = await load("/server/trust.ts");

const made = [];
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
const put = async (repo, rel, body) => {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), body);
};
const head = (repo) => git(repo, "rev-parse", "HEAD");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(60);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const readPid = async (file) => {
  const text = await readFile(file, "utf8").catch(() => "");
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
};
const labCopies = async (repo) => {
  const out = [];
  for (const name of await readdir(tmpdir())) {
    if (!/^faro-lab-[0-9a-f]{12}\.json$/.test(name)) continue;
    try {
      if (JSON.parse(await readFile(join(tmpdir(), name), "utf8")).repo.toLowerCase().replace(/\\/g, "/") === repo.toLowerCase().replace(/\\/g, "/")) out.push(name);
    } catch {
      // Another run's manifest, gone as we read it.
    }
  }
  return out;
};
/** What a user would notice if the run touched their repo. */
const fingerprint = (repo) => ({ head: head(repo), status: git(repo, "status", "--porcelain=v1", "-uall"), staged: git(repo, "ls-files", "-s"), diff: git(repo, "diff"), stash: git(repo, "stash", "list"), worktrees: git(repo, "worktree", "list"), refs: git(repo, "for-each-ref") });
/** `git` that counts what is asked of it. */
const counting = () => {
  const calls = [];
  const run = (cwd, args, opts) => {
    calls.push(args[0]);
    return Git.git(cwd, args, opts);
  };
  return { calls, run };
};

const NODE_TEST = (imp, expected, extra = "") => `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { v } from "${imp}";\n${extra}test("works", () => assert.equal(v(), ${expected}));\n`;

async function makeRepo(extra = {}) {
  const repo = await tmp("faro-aff-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "package.json", JSON.stringify({ name: "demo", type: "module", scripts: { test: "node --test" } }));
  await put(repo, "src/a.mjs", "export const v = () => 1;\n");
  await put(repo, "src/b.mjs", "export const v = () => 2;\n");
  await put(repo, "src/orphan.mjs", "export const v = () => 3;\n");
  await put(repo, "tests/a.test.mjs", NODE_TEST("../src/a.mjs", 1));
  await put(repo, "tests/b.test.mjs", NODE_TEST("../src/b.mjs", 2));
  await put(repo, ".gitignore", "node_modules/\n");
  for (const [rel, body] of Object.entries(extra)) await put(repo, rel, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  return repo;
}

const sections = [];

// The graph and its cache: built once, patched when a few files change, built again when the listing can change.
sections.push(async () => {
  const repo = await makeRepo();
  const { calls, run } = counting();
  const first = await S.folderGraph(repo, { run });
  assert.ok(first.graph && !first.tooBig);
  assert.deepEqual([...first.graph.files].sort(), [".gitignore", "package.json", "src/a.mjs", "src/b.mjs", "src/orphan.mjs", "tests/a.test.mjs", "tests/b.test.mjs"]);
  assert.deepEqual(first.runners.map((r) => r.kind), ["node"]);
  assert.deepEqual(importers(first.graph, "src/a.mjs"), ["tests/a.test.mjs"]);
  assert.equal(calls.filter((c) => c === "ls-files").length, 3, "a full read lists the files once (tracked, untracked, deleted)");

  // Nothing changed: the same answer, from three cheap questions.
  calls.length = 0;
  const again = await S.folderGraph(repo, { run });
  assert.equal(again.graph, first.graph, "the same graph");
  assert.equal(calls.includes("ls-files"), false);

  // One file edited: only it is read again.
  await put(repo, "src/orphan.mjs", 'import "./b.mjs";\nexport const v = () => 3;\n');
  const edited = await S.folderGraph(repo, { run });
  assert.notEqual(edited.graph, first.graph);
  assert.equal(calls.includes("ls-files"), false, "patched, not listed again");
  assert.deepEqual(importers(edited.graph, "src/b.mjs"), ["src/orphan.mjs", "tests/b.test.mjs"].sort());
  // A new untracked file, and a deleted tracked one.
  await put(repo, "tests/c.test.mjs", NODE_TEST("../src/a.mjs", 1));
  await rm(join(repo, "tests/b.test.mjs"));
  const moved = await S.folderGraph(repo, { run });
  assert.equal(calls.includes("ls-files"), false);
  assert.deepEqual(importers(moved.graph, "src/a.mjs"), ["tests/a.test.mjs", "tests/c.test.mjs"]);
  assert.equal(moved.graph.files.has("tests/b.test.mjs"), false);
  assert.deepEqual(importers(moved.graph, "src/b.mjs"), ["src/orphan.mjs"]);
  // A commit: the files that differ between the two commits are read again.
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "second");
  const committed = await S.folderGraph(repo, { run });
  assert.equal(calls.includes("ls-files"), false, "a new commit is patched from the diff");
  assert.deepEqual(importers(committed.graph, "src/a.mjs"), ["tests/a.test.mjs", "tests/c.test.mjs"]);
  // A package.json change is read as a config: the runner is found again.
  await put(repo, "package.json", JSON.stringify({ name: "demo", scripts: { test: "vitest" } }));
  assert.deepEqual((await S.folderGraph(repo, { run })).runners.map((r) => r.kind), ["vitest"]);
  assert.equal(calls.includes("ls-files"), false);
  // What git lists depends on .gitignore: a change to it is a full read.
  await put(repo, "src/scratch.mjs", "export {};\n");
  assert.equal((await S.folderGraph(repo, { run })).graph.files.has("src/scratch.mjs"), true, "a new untracked file is in the graph");
  await put(repo, ".gitignore", "node_modules/\nsrc/scratch.mjs\n");
  calls.length = 0;
  const ignored = await S.folderGraph(repo, { run });
  assert.equal(calls.includes("ls-files"), true);
  assert.equal(ignored.graph.files.has("src/scratch.mjs"), false, "an ignored file is not in the graph");
  // `fresh` reads everything again; a folder that isn't a repository has no graph.
  calls.length = 0;
  await S.folderGraph(repo, { run, fresh: true });
  assert.equal(calls.includes("ls-files"), true);
  assert.equal(await S.folderGraph(await tmp("faro-aff-nogit-")), null);
  assert.deepEqual(await S.computeAffected(await tmp("faro-aff-nogit2-"), [{ status: "M", path: "a.ts" }]).then((a) => [a.none, a.tests.length]), [A.affectedWhy.noGit, 0]);
  S.resetAffected();
});

// A test that starts a program by its path is linked to it; only test files are read for that.
sections.push(async () => {
  const repo = await makeRepo({
    "bin/cli.mjs": "console.log('cli');\n",
    "tests/cli.test.mjs": 'import { execFileSync } from "node:child_process";\nimport test from "node:test";\ntest("cli", () => { execFileSync("node", ["bin/cli.mjs"]); });\n',
    "src/lib.mjs": 'export const note = "bin/cli.mjs";\n',
  });
  const g = (await S.folderGraph(repo)).graph;
  assert.deepEqual(importers(g, "bin/cli.mjs"), ["tests/cli.test.mjs"], "the test's string links it; the source file's string does not");
  const a = await S.computeAffected(repo, [{ status: "M", path: "bin/cli.mjs" }]);
  assert.deepEqual(a.tests.map((t) => t.chain), [["tests/cli.test.mjs", "bin/cli.mjs"]]);
  assert.equal(a.commands[0].text, "node --test tests/cli.test.mjs");
  S.resetAffected();
});

// The caps: more than 20,000 source files, a listing git can't give, a file over 2 MB.
sections.push(async () => {
  const repo = await makeRepo();
  const names = Array.from({ length: 20_001 }, (_, i) => `gen/f${i}.ts`).join("\0");
  const huge = (cwd, args, opts) => (args[0] === "ls-files" && args.includes("--cached") ? Promise.resolve(names) : Git.git(cwd, args, opts));
  const big = await S.folderGraph(repo, { run: huge, fresh: true });
  assert.deepEqual([big.graph, big.tooBig], [null, { key: A.tooBigWhy.files, n: 20000 }]);
  const said = await S.computeAffected(repo, [{ status: "M", path: "src/a.mjs" }], { run: huge, fresh: true });
  assert.deepEqual([said.tooBig?.key, said.tests.length, said.commands.length], [A.tooBigWhy.files, 0, 0]);
  // Over the cap stays over it until the commit changes: an edit doesn't make Faro list and read everything again.
  const asked = [];
  const watched = (cwd, args, opts) => (asked.push(args[0]), huge(cwd, args, opts));
  await S.folderGraph(repo, { run: watched, fresh: true });
  await put(repo, "src/a.mjs", "export const v = () => 1; // edit\n");
  asked.length = 0;
  assert.equal((await S.folderGraph(repo, { run: watched })).tooBig?.key, A.tooBigWhy.files);
  assert.equal(asked.includes("ls-files"), false);
  git(repo, "checkout", "-q", "src/a.mjs");
  const broken = await S.folderGraph(repo, { run: (cwd, args, opts) => (args[0] === "ls-files" ? Promise.reject(new Error("stdout maxBuffer length exceeded")) : Git.git(cwd, args, opts)), fresh: true });
  assert.equal(broken.tooBig?.key, A.tooBigWhy.list);
  // Exactly 20,000 is fine.
  const edge = Array.from({ length: 20_000 }, (_, i) => `gen/f${i}.ts`).join("\0");
  const fits = await S.folderGraph(repo, { run: (cwd, args, opts) => (args[0] === "ls-files" && args.includes("--cached") ? Promise.resolve(edge) : Git.git(cwd, args, opts)), fresh: true });
  assert.equal(fits.tooBig, null, "20,000 source files can be mapped (the ones that aren't there are left out)");
  // A file over 2 MB is not read: it keeps its place as a file, and gives no imports.
  await put(repo, "tests/huge.test.mjs", `import "../src/a.mjs";\n// ${"x".repeat(2 * 1024 * 1024)}\n`);
  S.resetAffected();
  const g = (await S.folderGraph(repo, { fresh: true })).graph;
  assert.equal(g.files.has("tests/huge.test.mjs"), true);
  assert.deepEqual(importers(g, "src/a.mjs"), ["tests/a.test.mjs"], "nothing was read from it");
  assert.equal(A.MAX_FILE_BYTES, 2 * 1024 * 1024);
  assert.equal(A.MAX_FILES, 20_000);
  S.resetAffected();
});

// A folder inside a repository sees its own files and its own changes.
sections.push(async () => {
  const repo = await tmp("faro-aff-sub-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "app/package.json", JSON.stringify({ scripts: { test: "node --test" } }));
  await put(repo, "app/src/x.mjs", "export const v = () => 1;\n");
  await put(repo, "app/tests/x.test.mjs", NODE_TEST("../src/x.mjs", 1));
  await put(repo, "other/src/y.mjs", "export const v = () => 1;\n");
  await put(repo, "other/tests/y.test.mjs", NODE_TEST("../src/y.mjs", 1));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  await put(repo, "app/src/x.mjs", "export const v = () => 1; // edit\n");
  await put(repo, "other/src/y.mjs", "export const v = () => 1; // edit\n");
  await put(repo, "app/tests/new.test.mjs", NODE_TEST("../src/x.mjs", 1));
  const app = join(repo, "app");
  const changes = await S.changesIn(app, head(repo));
  assert.deepEqual(changes.map((c) => `${c.status} ${c.path}`).sort(), ["A tests/new.test.mjs", "M src/x.mjs"], "paths relative to the folder, and only its own");
  const a = await S.computeAffected(app, changes);
  assert.deepEqual(a.tests.map((t) => t.path), ["tests/new.test.mjs", "tests/x.test.mjs"]);
  assert.equal(a.commands[0].text, "node --test tests/new.test.mjs tests/x.test.mjs");
  assert.deepEqual((await S.branchChanges(app)).changes.map((c) => c.path).sort(), ["src/x.mjs", "tests/new.test.mjs"]);
  S.resetAffected();
});

// One after the other: they share the graph cache, and each ends by clearing it.
for (const section of sections.splice(0)) await section();

// The run itself: a copy, the command in it, the result read, the copy removed.
{
  const repo = await makeRepo();
  const base = head(repo);
  // The agent's turn: a.mjs now returns 2, which the a test doesn't expect; b.mjs and the orphan are not touched.
  await put(repo, "src/a.mjs", "export const v = () => 2;\n");
  const before = fingerprint(repo);
  const changes = (await S.branchChanges(repo)).changes;
  assert.deepEqual(changes, [{ status: "M", path: "src/a.mjs" }]);
  const answer = await S.computeAffected(repo, changes);
  assert.deepEqual(answer.tests.map((t) => t.chain), [["tests/a.test.mjs", "src/a.mjs"]], "one test reaches the change, the other doesn't");
  assert.equal(answer.commands[0].text, "node --test tests/a.test.mjs");
  assert.deepEqual(answer.commands[0].argv, ["node", "--test", "tests/a.test.mjs"]);

  const steps = [];
  const failed = await S.runAffectedWith({ cwd: repo, commands: answer.commands, step: (code, n, of) => steps.push([code, n, of]) });
  assert.equal(failed.ok, false, "the a test fails in the copy, where the agent's change is");
  assert.equal(failed.timedOut, false);
  assert.match(failed.tail, /works|not ok|fail/i);
  assert.doesNotMatch(failed.tail, /b\.test/, "the other test was not run");
  assert.ok(failed.tail.split("\n").length <= 40);
  assert.equal(failed.files, 1);
  assert.deepEqual(steps, [["copy", undefined, undefined], ["run", 1, 1]]);
  assert.equal(failed.tree, await Lab.treeOf(repo), "the id of the files it ran on is the id of your folder");
  assert.deepEqual(fingerprint(repo), before, "your folder is as the agent left it");
  assert.equal((await labCopies(repo)).length, 0, "the copy is removed");

  // The same change made right: the test passes, and the command that ran is the one named.
  await put(repo, "tests/a.test.mjs", NODE_TEST("../src/a.mjs", 2));
  const fixed = await S.computeAffected(repo, (await S.branchChanges(repo)).changes);
  assert.deepEqual(fixed.tests.map((t) => t.path), ["tests/a.test.mjs"], "a changed test is run too");
  const passed = await S.runAffectedWith({ cwd: repo, commands: fixed.commands });
  assert.equal(passed.ok, true);
  assert.ok(passed.secs >= 1);
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(head(repo), base);

  // A secret in the output is masked in what is kept.
  const secret = "sk-" + "ant-api03-" + "abcdefghijklmnopqrstuvwxyz0123456789";
  await put(repo, "tests/a.test.mjs", `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { v } from "../src/a.mjs";\ntest("works", () => { console.log("key ${secret}"); assert.equal(v(), 99); });\n`);
  const leaky = await S.runAffectedWith({ cwd: repo, commands: (await S.computeAffected(repo, (await S.branchChanges(repo)).changes)).commands });
  assert.equal(leaky.ok, false);
  assert.equal(leaky.tail.includes(secret), false, "secrets are masked");
  assert.match(leaky.tail, /key /);

  // Stop: the run is killed at once and its copy removed.
  const pidFile = join(await tmp("faro-aff-pid-"), "pid.txt");
  await put(repo, "tests/a.test.mjs", `import { writeFileSync } from "node:fs";\nimport "../src/a.mjs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
  const slow = await S.computeAffected(repo, (await S.branchChanges(repo)).changes);
  const ctl = new AbortController();
  const running = S.runAffectedWith({ cwd: repo, commands: slow.commands, signal: ctl.signal });
  const pid = await waitFor("the command to start", () => readPid(pidFile));
  ctl.abort();
  await assert.rejects(() => running, (e) => e.name === "Stopped");
  await waitFor("the process to be gone", () => !alive(pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  const early = new AbortController();
  early.abort();
  await assert.rejects(() => S.runAffectedWith({ cwd: repo, commands: slow.commands, signal: early.signal }), (e) => e.name === "Stopped");
  // A run that outlasts its time is killed and says so.
  const late = await S.runAffectedWith({ cwd: repo, commands: slow.commands, timeoutMs: 1500 });
  assert.deepEqual([late.ok, late.timedOut], [false, true]);
  await waitFor("the process to be gone", async () => {
    const p = await readPid(pidFile);
    return !p || !alive(p);
  }, 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  // A command line that is long runs: the shell helper would have refused it.
  const longCommand = { runner: "node", dir: "", argv: [], text: `node -e "process.exit(0)" ${"a".repeat(600)}`, files: [] };
  assert.equal((await S.runLine(repo, longCommand.text)).ok, true, "lines over 400 characters run");
  assert.deepEqual(await S.runLine(repo, 'node -e "process.exit(3)"').then((r) => [r.ok, r.code]), [false, 3]);
  // The environment of a run: no colour, CI set, and whatever a caller adds (Go runs with the network off).
  const env = await S.runLine(repo, 'node -e "console.log(process.env.CI + process.env.NO_COLOR + process.env.FARO_TEST)"', { env: { FARO_TEST: "yes" } });
  assert.equal(env.output.trim(), "11yes");
  S.resetAffected();
}

// The agent's tool.
{
  const repo = await makeRepo();
  await put(repo, "src/a.mjs", "export const v = () => 1; // edit\n");
  const tool = T.affectedTool({ enabled: async () => true });
  assert.equal(tool.name, "faro_affected");
  assert.ok(T.AFFECTED_NOTE.includes("faro_affected"));
  const agent = { cwd: repo };
  const out = await tool.execute({}, { agent });
  assert.equal(out.isError, undefined);
  assert.match(out.text, /^1 test file reaches this change \(1 file changed\):\n- tests\/a\.test\.mjs {2}\(tests\/a\.test\.mjs → src\/a\.mjs\)\n\nRun them: `node --test tests\/a\.test\.mjs`\n\nRun these while you work; run the project check before you finish\.$/);
  // Named paths are taken as the change; a path outside the project is refused; the project check is named when it says "run everything".
  const named = await tool.execute({ paths: ["src/b.mjs", "./src/orphan.mjs"] }, { agent });
  assert.match(named.text, /^1 test file reaches this change \(2 files changed\):\n- tests\/b\.test\.mjs {2}\(tests\/b\.test\.mjs → src\/b\.mjs\)/);
  assert.match((await tool.execute({ paths: ["../elsewhere/x.ts", "/etc/passwd"] }, { agent })).text, /outside this project/);
  const every = await tool.execute({ paths: ["package.json"] }, { agent });
  assert.match(every.text, /^Run everything: package\.json changed, and every test depends on it\. Run the project check \(`npm test`\) rather than a subset\.$/);
  const none = await tool.execute({ paths: ["src/orphan.mjs"] }, { agent });
  assert.match(none.text, /^No test file imports the code that changed\./);
  // A deleted file still reaches the tests that import it.
  await rm(join(repo, "src/b.mjs"));
  assert.match((await tool.execute({}, { agent })).text, /tests\/b\.test\.mjs/);
  // Off, a folder with no repository, a folder with nothing changed.
  assert.match((await T.affectedTool({ enabled: async () => false }).execute({}, { agent })).text, /turned off/);
  assert.equal((await tool.execute({}, { agent: { cwd: await tmp("faro-aff-nogit3-") } })).text, A.affectedWhy.noGit);
  const clean = await makeRepo();
  assert.match((await tool.execute({}, { agent: { cwd: clean } })).text, /^Nothing changed here, so there are no tests to pick\./);
  assert.ok(tool.description.includes("imports"));
  assert.deepEqual(tool.input.safeParse({ paths: ["a"] }).success, true);
  assert.deepEqual(tool.input.safeParse({ paths: "a" }).success, false);
  S.resetAffected();
}

// The daemon's calls: read, run, stop, tell, and who gets the tool.
{
  const handlers = new Map();
  const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
  const call = (name, input, paseo) => handlers.get(name)(input, { paseo });
  const gate = new Lab.LabGate(2);
  let settings = { affectedTool: true };
  const wire = T.registerAffected(server, { values: async () => settings, gate });
  for (const name of ["faro.affected.read", "faro.affected.run", "faro.affected.stop", "faro.affected.tell"]) assert.ok(handlers.has(name), name);
  assert.deepEqual(wire.tools().map((t) => t.name), ["faro_affected"]);

  const pidFile = join(await tmp("faro-aff-pid2-"), "pid.txt");
  const repo = await makeRepo({ "src/slow.mjs": "export const v = () => 4;\n", "tests/slow.test.mjs": `import { writeFileSync } from "node:fs";\nimport "../src/slow.mjs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n` });
  // A branch with a commit of its own (b.mjs), so "branch" and "last turn" differ; the turn starts after that commit.
  git(repo, "checkout", "-q", "-b", "feature");
  await put(repo, "src/b.mjs", "export const v = () => 2; // feature\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "feature");
  const meta = { "faro.rewind": [{ id: "t1", n: 1, at: new Date().toISOString(), p: "work", head: head(repo), stash: null, branch: "feature", cwd: repo, files: 1 }] };
  const sent = [];
  let status = "idle";
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { id: "A", status, cwd: repo, metadata: meta } }),
        current: () => ({ id: "A", status, cwd: repo, metadata: meta }),
        setMetadata: async (patch) => {
          for (const [k, v] of Object.entries(JSON.parse(JSON.stringify(patch)))) {
            if (v === null) delete meta[k];
            else meta[k] = v;
          }
        },
        timeline: { append: async () => undefined },
        send: async (text) => sent.push(text),
      }),
    },
  };
  const read = (scope, agentId = "A", cwd = repo) => call("faro.affected.read", { cwd, scope, agentId }, paseo);
  const idle = () => waitFor("the job to end", async () => !(await read("branch")).job);

  // Nothing has changed since the turn started.
  let v = await read("turn");
  assert.deepEqual([v.scope, v.turns, v.changed, v.total, v.why, v.commands.length, v.runnable, v.canTell, v.job, v.result], ["turn", 1, 0, 0, A.affectedWhy.noChanges, 0, false, false, null, null]);
  // The branch: what it committed and what it didn't. The last turn: only what came after the checkpoint.
  await put(repo, "src/a.mjs", "export const v = () => 1; // edit\n");
  v = await read("branch");
  assert.deepEqual([v.changed, v.total, v.tests.map((t) => t.path)], [2, 2, ["tests/a.test.mjs", "tests/b.test.mjs"]]);
  assert.deepEqual(v.tests[1].chain, ["tests/b.test.mjs", "src/b.mjs"]);
  assert.deepEqual(v.commands, [{ runner: "node", dir: "", text: "node --test tests/a.test.mjs tests/b.test.mjs", files: 2 }]);
  assert.deepEqual([v.runnable, v.blocked, v.canTell, v.everything, v.tooBig, v.note], [true, null, true, null, null, null]);
  v = await read("turn");
  assert.deepEqual([v.changed, v.total, v.tests.map((t) => t.path), v.commands[0].text], [1, 1, ["tests/a.test.mjs"], "node --test tests/a.test.mjs"]);
  K.affectedRead.output.parse(v);
  K.affectedRead.output.parse(await read("branch"));
  // A turn that isn't kept, an agent that isn't named, a folder that isn't a repository, a relative path.
  assert.equal((await read("turn", null)).why, A.affectedWhy.noTurn);
  assert.equal((await read("turn", "A", await tmp("faro-aff-nogit4-"))).why, A.affectedWhy.noGit);
  assert.equal((await read("turn", "A", "relative/dir")).why, A.affectedWhy.noGit);
  // A config means "run everything": no list, no command to run.
  await put(repo, "package.json", JSON.stringify({ name: "demo", type: "module", scripts: { test: "node --test" }, extra: true }));
  v = await read("turn");
  assert.deepEqual([v.everything?.key, v.everything?.file, v.total, v.commands.length, v.runnable, v.canTell], [A.everythingWhy.config, "package.json", 0, 0, false, true]);
  K.affectedRead.output.parse(v);
  assert.match((await call("faro.affected.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo)).message, /^Run the whole check instead: package\.json changed/);
  git(repo, "checkout", "-q", "package.json");

  // Untrusted .faro files mean nothing is run: what runs must be what the trust card showed.
  await put(repo, ".faro/config.json", JSON.stringify({ check: "node --version" }));
  v = await read("turn");
  assert.deepEqual([v.runnable, v.blocked, v.commands.length], [false, A.affectedWhy.untrusted, 1], "the command is shown, but can't be run from here");
  assert.deepEqual(await call("faro.affected.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo), { ok: false, message: A.affectedWhy.untrusted });
  await trustRepo(repo);
  assert.equal((await read("turn")).runnable, true);

  // Run: one job per folder, polled; the result is stored and survives for the next look.
  const before = fingerprint(repo);
  const started = await call("faro.affected.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual(started.ok, true);
  const second = await call("faro.affected.run", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual([second.ok, /already/.test(second.message)], [false, true], "one run per folder");
  v = await read("turn");
  assert.ok(v.job?.startedAt);
  assert.ok(["copy", "run"].includes(v.job.step.code));
  await idle();
  v = await read("turn");
  const r = v.result;
  assert.deepEqual([r.ok, r.timedOut, r.scope, r.files, r.commands], [true, false, "turn", 1, ["node --test tests/a.test.mjs"]]);
  assert.equal(r.tree, await Lab.treeOf(repo), "the id of the files it ran on, for a later look");
  assert.deepEqual(T.latestAffected(repo), r);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, "plain JSON");
  assert.deepEqual(fingerprint(repo), { ...before }, "your folder is as the agent left it");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(gate.size, 0, "the lab's gate is free again");
  assert.equal(T.latestAffected(await tmp("faro-aff-none-")), null);

  // A run that fails is a result too.
  await put(repo, "src/a.mjs", "export const v = () => 5;\n");
  assert.equal((await call("faro.affected.run", { cwd: repo, agentId: null, scope: "branch" }, paseo)).ok, true);
  await idle();
  const bad = (await read("branch")).result;
  assert.deepEqual([bad.ok, bad.scope, bad.files, bad.commands], [false, "branch", 2, ["node --test tests/a.test.mjs tests/b.test.mjs"]]);
  assert.match(bad.tail, /works|not ok|fail/i);
  await put(repo, "src/a.mjs", "export const v = () => 1; // edit\n");

  // Tell the agent: sent now when it is idle, queued behind a running turn, once.
  const told = await call("faro.affected.tell", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual([told.ok, told.queued], [true, false]);
  assert.match(sent[0], /^Faro read this repository's imports\. These test files reach what you changed:\n\n```text\ntests\/a\.test\.mjs\n```\n\n`node --test tests\/a\.test\.mjs`\n\nRun these while you work/);
  status = "running";
  const queued = await call("faro.affected.tell", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual([queued.ok, queued.queued], [true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  assert.equal(sent.length, 1, "nothing was sent into a running turn");
  const again = await call("faro.affected.tell", { cwd: repo, agentId: "A", scope: "turn" }, paseo);
  assert.deepEqual([again.ok, again.queued, /already queued/.test(again.message)], [true, true, true]);
  assert.equal(meta["faro.queue"].items.length, 1, "queued once");
  status = "idle";
  git(repo, "checkout", "-q", "src/a.mjs");
  assert.deepEqual(await call("faro.affected.tell", { cwd: repo, agentId: "A", scope: "turn" }, paseo), { ok: false, message: "There is nothing to send: no test file reaches this change.", queued: false });

  // Stop: the command in progress is killed, its copy removed, and the last result stands.
  assert.deepEqual(await call("faro.affected.stop", { cwd: repo }, paseo), { ok: false, message: "Nothing is running here." });
  await put(repo, "src/slow.mjs", "export const v = () => 4; // edit\n");
  const slow = await call("faro.affected.run", { cwd: repo, agentId: null, scope: "branch" }, paseo);
  assert.equal(slow.ok, true);
  const slowPid = await waitFor("the command to start", () => readPid(pidFile));
  assert.deepEqual(await call("faro.affected.stop", { cwd: repo }, paseo), { ok: true, message: "Stopping." });
  assert.equal((await read("branch")).job?.stopping ?? true, true);
  await idle();
  await waitFor("the process to be gone", () => !alive(slowPid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  assert.deepEqual([(await read("branch")).result.ok, (await read("branch")).result.scope], [false, "branch"], "a stopped run leaves the last result alone");
  assert.equal(gate.size, 0);

  // The lab's gate is shared: a job in the same repository makes this one wait for its turn.
  const hold = gate.acquire(repo);
  assert.equal(typeof hold, "function");
  const refused = await call("faro.affected.run", { cwd: repo, agentId: null, scope: "branch" }, paseo);
  assert.deepEqual([refused.ok, /already running/.test(refused.message)], [false, true]);
  hold();

  // Who gets the tool: a git project, not a read-only helper, not a quick task.
  assert.equal(await wire.wants({ cwd: repo, role: undefined, kind: null }), true);
  assert.equal(await wire.wants({ cwd: repo, role: "captain", kind: "build" }), true);
  for (const role of ["critic", "judge", "council", "council-chair", "btw"]) assert.equal(await wire.wants({ cwd: repo, role, kind: null }), false, role);
  assert.equal(await wire.wants({ cwd: repo, role: undefined, kind: "explore" }), false);
  assert.equal(await wire.wants({ cwd: repo, role: undefined, kind: "quick" }), false);
  assert.equal(await wire.wants({ cwd: await tmp("faro-aff-nogit5-"), role: undefined, kind: null }), false, "a folder with no repository");
  assert.equal(await wire.wants({ cwd: "relative", role: undefined, kind: null }), false);
  // The setting is read when the tool runs: an agent opened before it was turned off hears so.
  settings = { affectedTool: false };
  assert.match((await wire.tools()[0].execute({}, { agent: { cwd: repo } })).text, /turned off/);
  settings = null;
  assert.doesNotMatch((await wire.tools()[0].execute({}, { agent: { cwd: repo } })).text, /turned off/, "unreadable settings leave the tool on");

  // Dispose stops what is running.
  await put(repo, "src/slow.mjs", "export const v = () => 4; // edit again\n");
  const last = await call("faro.affected.run", { cwd: repo, agentId: null, scope: "branch" }, paseo);
  assert.equal(last.ok, true);
  const pid2 = await waitFor("the command to start again", async () => {
    const p = await readPid(pidFile);
    return p && p !== slowPid ? p : null;
  });
  wire.dispose();
  await waitFor("the process to be gone", () => !alive(pid2), 10_000);
  await waitFor("the gate to be free", () => gate.size === 0, 15_000);
  assert.deepEqual(await call("faro.affected.run", { cwd: repo, agentId: null, scope: "branch" }, paseo), { ok: false, message: "Faro is restarting." });
  assert.equal((await labCopies(repo)).length, 0);
  S.resetAffected();
}

// Only the last result of each of 20 folders is kept.
{
  const { faroState } = await load("/server/state.ts");
  // Dated well ahead of any real run, so what the sections above left is the oldest.
  const rec = (n) => ({ at: new Date(Date.UTC(2099, 11, 1, 10, n)).toISOString(), scope: "branch", ok: true, timedOut: false, secs: 1, files: 1, commands: ["x"], tail: "", tree: `t${n}` });
  for (let i = 0; i < 25; i++) T.noteAffected(`/projects/folder-${i}`, rec(i));
  assert.equal(Object.keys(faroState.get("affectedResults")).length, 20);
  assert.equal(T.latestAffected("/projects/folder-0"), null, "the oldest are dropped");
  assert.equal(T.latestAffected("/projects/folder-24")?.tree, "t24");
  T.noteAffected("/projects/folder-24", { ...rec(30), tree: "newer" });
  assert.equal(T.latestAffected("/projects/folder-24")?.tree, "newer", "a new result replaces the folder's last");
  assert.equal(Object.keys(faroState.get("affectedResults")).length, 20);
}

// Python on this machine: `python`, else `python3`, else the `py` launcher.
{
  const cmds = A.commandsFor([{ kind: "pytest", source: "x" }], ["tests/test_a.py"]);
  S.resetPython();
  const name = await S.pythonExe();
  assert.ok(["python", "python3", "py"].includes(name), name);
  assert.equal(await S.pythonExe(), name, "asked once");
  const repo = await makeRepo({ "pytest.ini": "[pytest]\n", "tests/test_a.py": "from app import x\n", "app/x.py": "" });
  const a = await S.computeAffected(repo, [{ status: "M", path: "app/x.py" }]);
  assert.deepEqual(a.tests.map((t) => t.chain), [["tests/test_a.py", "app/x.py"]]);
  assert.equal(a.commands[0].text, `${name} -m pytest tests/test_a.py`);
  assert.equal(cmds.commands[0].argv[0], "python");
  S.resetAffected();
}

for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
console.log("affected: ok");
