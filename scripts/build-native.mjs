#!/usr/bin/env node
/**
 * Build `faro-native` and put it where the daemon looks:
 *
 *   native/faro-native/bin/<platform>-<arch>/faro-native[.exe]
 *   native/faro-native/manifest.json
 *
 * Usage:
 *   node scripts/build-native.mjs                     # build for this machine
 *   node scripts/build-native.mjs --target <triple>   # cargo cross-target
 *   node scripts/build-native.mjs --manifest-only     # re-hash existing binaries
 *
 * The manifest is the security boundary: `server/native.ts` refuses to spawn a binary whose
 * SHA-256 does not match. Run `--manifest-only` after copying a cross-built binary into `bin/`.
 */
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CRATE = join(ROOT, "native", "faro-native");
const BIN = join(CRATE, "bin");
const MANIFEST = join(CRATE, "manifest.json");

const TARGETS = {
  "x86_64-pc-windows-msvc": ["win32", "x64"],
  "aarch64-pc-windows-msvc": ["win32", "arm64"],
  "x86_64-unknown-linux-gnu": ["linux", "x64"],
  "aarch64-unknown-linux-gnu": ["linux", "arm64"],
  "x86_64-apple-darwin": ["darwin", "x64"],
  "aarch64-apple-darwin": ["darwin", "arm64"],
};

const args = process.argv.slice(2);
const manifestOnly = args.includes("--manifest-only");
const targetAt = args.indexOf("--target");
const triple = targetAt >= 0 ? args[targetAt + 1] : null;
if (targetAt >= 0 && !triple) {
  console.error("--target needs a Rust target triple, for example aarch64-unknown-linux-gnu");
  process.exit(2);
}

const [platform, cpu] = triple ? TARGETS[triple] ?? [] : [process.platform, process.arch];
if (!platform || !cpu) {
  console.error(`Unknown target ${triple}. Known: ${Object.keys(TARGETS).join(", ")}`);
  process.exit(2);
}
const folder = `${platform}-${cpu}`;
const name = platform === "win32" ? "faro-native.exe" : "faro-native";

async function packageVersion() {
  const cargo = await readFile(join(CRATE, "Cargo.toml"), "utf8");
  return /^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1] ?? "0.0.0";
}

async function hash(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function regenerate(version) {
  const binaries = {};
  const folders = await readdir(BIN, { withFileTypes: true }).catch(() => []);
  for (const entry of folders) {
    if (!entry.isDirectory()) continue;
    const files = await readdir(join(BIN, entry.name)).catch(() => []);
    const name = files.find((file) => file === "faro-native" || file === "faro-native.exe");
    if (!name) continue;
    const file = join(BIN, entry.name, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) continue;
    binaries[entry.name] = { sha256: await hash(file), version };
    console.log(`  ${entry.name}: ${binaries[entry.name].sha256}`);
  }
  await mkdir(dirname(MANIFEST), { recursive: true });
  await writeFile(MANIFEST, `${JSON.stringify({ version: 1, binaries }, null, 2)}\n`);
  console.log(`Wrote ${MANIFEST}`);
}

const version = await packageVersion();
if (!manifestOnly) {
  const cargo = process.env.CARGO || "cargo";
  const cargoArgs = ["build", "--release"];
  if (triple) cargoArgs.push("--target", triple);
  console.log(`Running ${cargo} ${cargoArgs.join(" ")} in ${CRATE}`);
  const result = spawnSync(cargo, cargoArgs, { cwd: CRATE, stdio: "inherit", env: process.env });
  if (result.error) {
    console.error(`Could not run ${cargo}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);

  const built = triple
    ? join(CRATE, "target", triple, "release", name)
    : join(CRATE, "target", "release", name);
  const destination = join(BIN, folder, name);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(built, destination);
  if (process.platform !== "win32") await chmod(destination, 0o755);
  console.log(`Copied ${built} -> ${destination}`);
}

console.log("Hashing every binary in bin/:");
await regenerate(version);
