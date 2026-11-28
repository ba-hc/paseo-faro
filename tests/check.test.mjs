import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { checkCommand, checkNote } = await import(pathToFileURL(root + "/server/check.ts").href);

let t = 0;
async function dir(files) {
  const d = await mkdtemp(join(tmpdir(), "faro-check-"));
  for (const [name, body] of Object.entries(files)) {
    const p = join(d, name);
    if (body === null) {
      await mkdir(p, { recursive: true });
      continue;
    }
    await mkdir(join(p, ".."), { recursive: true });
    await writeFile(p, body);
  }
  return d;
}
const now = () => 1_000_000 + ++t * 10_000_000; // past the cache each call
const cmd = async (files) => (await checkCommand(await dir(files), now()))?.command ?? null;
const pkg = (o) => JSON.stringify(o);

// package.json: verify beats test; npm placeholder skipped; lockfile picks the manager.
assert.equal(await cmd({ "package.json": pkg({ scripts: { test: "vitest", verify: "tsc && vitest" } }) }), "npm run verify");
assert.equal(await cmd({ "package.json": pkg({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }), null);
assert.equal(await cmd({ "package.json": pkg({ scripts: { test: "vitest" } }), "pnpm-lock.yaml": "" }), "pnpm test");
assert.equal(await cmd({ "package.json": pkg({ scripts: { check: "biome check" } }), "yarn.lock": "" }), "yarn check");
assert.equal(await cmd({ "package.json": pkg({ scripts: { test: "bun test" } }), "bun.lockb": "" }), "bun run test");
assert.equal(await cmd({ "package.json": pkg({ packageManager: "pnpm@9.1.0", scripts: { typecheck: "tsc" } }) }), "pnpm run typecheck");
assert.equal(await cmd({ "package.json": "{not json" }), null);
// .faro/check wins over everything, comments skipped.
assert.equal(await cmd({ ".faro/check": "# comprobación\n\nmake ci-local\n", "package.json": pkg({ scripts: { test: "x" } }) }), "make ci-local");
// Makefile and justfile targets; `verifyfoo:` and `check :=` are not targets.
assert.equal(await cmd({ Makefile: ".PHONY: test\nbuild:\n\tgo build\ntest: build\n\tgo test ./...\n" }), "make test");
assert.equal(await cmd({ Makefile: "verifyfoo:\n\ttrue\ncheck := 1\n" }), null);
assert.equal(await cmd({ justfile: "check:\n  cargo clippy\nverify: check\n  cargo test\n" }), "just verify");
// Languages.
assert.equal(await cmd({ "Cargo.toml": "[package]\nname='x'" }), "cargo test");
assert.equal(await cmd({ "go.mod": "module x" }), "go test ./...");
assert.equal(await cmd({ "pyproject.toml": "[project]\nname='x'", "uv.lock": "", tests: null }), "uv run pytest");
assert.equal(await cmd({ "pyproject.toml": "[tool.poetry]\nname='x'\n[tool.pytest.ini_options]\n" }), "poetry run pytest");
assert.equal(await cmd({ "pyproject.toml": "[project]\nname='x'" }), null); // no tests, no pytest config
assert.equal(await cmd({ "README.md": "hola" }), null);
// Relative, missing and cached.
assert.equal(await checkCommand("relative/path"), null);
assert.equal(await checkCommand(join(tmpdir(), "faro-no-such-dir-xyz"), now()), null);
const d = await dir({ "package.json": pkg({ scripts: { test: "vitest" } }) });
const at = now();
assert.equal((await checkCommand(d, at)).command, "npm test");
await writeFile(join(d, "package.json"), pkg({ scripts: { verify: "x" } }));
assert.equal((await checkCommand(d, at + 1000)).command, "npm test", "cached within 2 min");
assert.equal((await checkCommand(d, at + 3 * 60_000)).command, "npm run verify", "re-read after the cache");
// Note.
const note = checkNote({ command: "npm test", source: "package.json → test" });
assert.ok(note.startsWith("## Project check\n`npm test` (from package.json → test)."), note);
console.log("check: all passed");
