import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const missionEntry = join(root, "client", "mission.tsx");
const missionDir = join(root, "client", "mission");
const LIMIT = 12 * 1024;

function codeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return codeFiles(path);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

const modules = [missionEntry, ...codeFiles(missionDir)];

// 1. The public entry keeps every export it had before the split.
{
  const source = readFileSync(missionEntry, "utf8");
  const names = new Set();
  for (const match of source.matchAll(/export\s+(?:const|function|type|class)\s+([A-Za-z0-9_]+)/g)) names.add(match[1]);
  for (const match of source.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  for (const name of ["NEED_MIN", "NEED_GAP", "WIDE_MIN", "gridColumns", "gridCell", "slashFocuses", "boxShows", "MissionScreen"]) {
    assert.ok(names.has(name), `client/mission.tsx still exports ${name}`);
  }
  assert.match(source, /export function MissionScreen\(props: PluginScreenProps\)/, "MissionScreen keeps its PluginScreenProps signature");
}

// 2. Every module in the split stays small enough to read at a glance.
{
  for (const file of modules) {
    const size = readFileSync(file).length;
    assert.ok(size <= LIMIT, `${file.slice(root.length + 1)} is ${size} bytes (limit ${LIMIT})`);
  }
}

// 3. No import cycle across the Mission entry and its modules.
{
  const set = new Set(modules.map((file) => resolve(file)));
  const graph = new Map();
  for (const file of modules) {
    const source = readFileSync(file, "utf8");
    const edges = [];
    for (const match of source.matchAll(/(?:from\s*|import\s*\(\s*)["']([^"']+)["']/g)) {
      const spec = match[1];
      if (!spec.startsWith(".")) continue;
      let base = resolve(dirname(file), spec);
      const ext = extname(base);
      if (ext === ".js" || ext === ".jsx" || ext === ".mjs") base = base.slice(0, -ext.length);
      const target = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((candidate) => set.has(resolve(candidate)));
      if (target) edges.push(resolve(target));
    }
    graph.set(resolve(file), edges);
  }
  const state = new Map();
  const stack = [];
  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (state.get(next) === 1) {
        const cycle = [...stack.slice(stack.indexOf(next)), next].map((file) => file.slice(root.length + 1));
        assert.fail(`import cycle: ${cycle.join(" -> ")}`);
      }
      if (!state.has(next)) visit(next);
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const file of graph.keys()) if (!state.has(file)) visit(file);
}

// 4. The pure windowing helper: <= 50 rows pass through untouched, 500 rows stay bounded.
{
  const { WINDOW_SIZE, nextWindowLimit, windowRows } = await import(pathToFileURL(join(missionDir, "window.ts")).href);
  const make = (n) => Array.from({ length: n }, (_, i) => ({ key: `row:${i}` }));
  const keyOf = (row) => row.key;

  const small = windowRows(make(50), WINDOW_SIZE, keyOf, null);
  assert.equal(small.rows.length, 50);
  assert.equal(small.remaining, 0);
  assert.equal(small.truncated, false);

  const large = windowRows(make(500), WINDOW_SIZE, keyOf, null);
  assert.equal(large.rows.length, 50);
  assert.equal(large.remaining, 450);
  assert.equal(large.truncated, true);
  assert.equal(large.rows[0].key, "row:0");
  assert.equal(large.rows[49].key, "row:49");

  const active = windowRows(make(500), WINDOW_SIZE, keyOf, "row:400");
  assert.equal(active.rows.length, 50);
  assert.ok(active.rows.some((row) => row.key === "row:400"), "an active row past the fold stays mounted");

  assert.equal(nextWindowLimit(WINDOW_SIZE, 500), 100);
  const second = windowRows(make(500), nextWindowLimit(WINDOW_SIZE, 500), keyOf, null);
  assert.equal(second.rows.length, 100);
  assert.equal(second.remaining, 400);
}

console.log("mission-split: ok");
