import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
const readme = await readFile(join(root, "README.md"), "utf8");
const ops = await readFile(join(root, "docs/OPERATIONS.md"), "utf8");
const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");

assert.equal(lock.version, pkg.version, "package-lock root version matches package.json");
assert.equal(lock.packages?.[""]?.version, pkg.version, "package-lock packages[''].version matches package.json");
assert.match(readme, new RegExp(`\\*\\*v${pkg.version.replace(/\./g, "\\.")}\\*\\*`), "README.md cites current version");
assert.match(ops, new RegExp(`--ref v${pkg.version.replace(/\./g, "\\.")}\\b`), "docs/OPERATIONS.md install ref matches package.json");
assert.match(changelog, new RegExp(`^## ${pkg.version.replace(/\./g, "\\.")}\\b`, "m"), "CHANGELOG.md has a section for current version");
console.log("version: ok", pkg.version);
