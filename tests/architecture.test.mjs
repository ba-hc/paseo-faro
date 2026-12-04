// T14 architecture: one-way imports, small entry points, and the plugin still registering its
// full public surface (54 RPCs and 13 lifecycle hooks before the feature wires add theirs).
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

const SOURCE_DIRS = ["server", "shared", "client"];
const CODE = /\.(?:ts|tsx)$/;

async function sources(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sources(path)));
    else if (CODE.test(entry.name)) out.push(path);
  }
  return out;
}

function resolveImport(from, spec) {
  if (!spec.startsWith(".")) return null;
  let base = resolve(dirname(from), spec);
  const ext = extname(base);
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs") base = base.slice(0, -ext.length);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")];
  return candidates.find((p) => CODE.test(p)) ?? null;
}

/** Relative value imports and re-exports, read from the AST. Type-only and lazy `import()` edges
 * are erased or deliberately deferred, so they are not runtime cycles. */
function importsOf(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) {
      const target = resolveImport(file, node.text);
      if (target) out.push(target);
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier && !node.importClause?.isTypeOnly) add(node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) add(node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** Tarjan's strongly connected components, iterative so a long chain cannot overflow a stack. */
function sccs(graph) {
  let index = 0;
  const indices = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];
  for (const start of graph.keys()) {
    if (indices.has(start)) continue;
    const work = [{ node: start, edge: 0 }];
    while (work.length) {
      const frame = work[work.length - 1];
      const node = frame.node;
      if (frame.edge === 0) {
        indices.set(node, index);
        low.set(node, index);
        index++;
        stack.push(node);
        onStack.add(node);
      }
      const next = graph.get(node) ?? [];
      if (frame.edge < next.length) {
        const to = next[frame.edge++];
        if (!indices.has(to)) work.push({ node: to, edge: 0 });
        else if (onStack.has(to)) low.set(node, Math.min(low.get(node), indices.get(to)));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].node;
        low.set(parent, Math.min(low.get(parent), low.get(node)));
      }
      if (low.get(node) === indices.get(node)) {
        const component = [];
        let popped;
        do {
          popped = stack.pop();
          onStack.delete(popped);
          component.push(popped);
        } while (popped !== node);
        components.push(component);
      }
    }
  }
  return components;
}

function relative(file) {
  return file.slice(root.length + 1).replace(/\\/g, "/");
}

function lines(text) {
  return text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0);
}

// ── One-way imports across every source module ──
{
  const files = (await Promise.all(SOURCE_DIRS.map((dir) => sources(join(root, dir))))).flat();
  const graph = new Map();
  for (const file of files) graph.set(file, importsOf(file, await readFile(file, "utf8")));
  const cycles = sccs(graph)
    .filter((component) => component.length > 1)
    .map((component) => component.map(relative).sort());
  assert.deepEqual(cycles, [], `no import cycles, found ${cycles.length}: ${JSON.stringify(cycles.slice(0, 5))}`);
}

// ── The barrel is tiny and every split module stays focused ──
{
  const main = await readFile(join(root, "server", "main.ts"), "utf8");
  assert.ok(lines(main) <= 50, `server/main.ts is ${lines(main)} lines`);
  assert.match(main, /export \{ mainNote \} from "\.\/plugin\/notes";/);
  assert.match(main, /export \{ default \} from "\.\/plugin\/contribute";/);
  const dirs = ["server/plugin", "server/rpc", "server/hooks"];
  for (const dir of dirs) {
    for (const file of await sources(join(root, dir))) {
      const count = lines(await readFile(file, "utf8"));
      assert.ok(count <= 450, `${relative(file)} is ${count} lines`);
    }
  }
}

// ── The contribution still registers everything, and mainNote still comes from server/main.ts ──
{
  const home = await mkdtemp(join(tmpdir(), "faro-architecture-"));
  const before = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let cleanups = null;
  try {
    const handlers = new Map();
    const hooks = [];
    const host = {
      handle(contract, handler) {
        assert.ok(contract && typeof contract.name === "string", "every RPC has a name");
        handlers.set(contract.name, handler);
      },
      addHook(name, handler) {
        assert.equal(typeof handler, "function");
        hooks.push(name);
        return () => undefined;
      },
      registerSettings() {
        return { read: async () => ({ status: "ready", revision: "1", values: {} }), subscribe: () => () => undefined };
      },
      notifications: { send: async () => ({}) },
    };
    const plugin = await import(pathToFileURL(join(root, "server", "main.ts")).href);
    assert.equal(typeof plugin.mainNote, "function");
    assert.match(plugin.mainNote(["claude/claude-sonnet-*"]), /model: "haiku"/);
    cleanups = plugin.default(host);
    assert.ok(handlers.size >= 54, `registered ${handlers.size} RPCs`);
    assert.ok(hooks.length >= 13, `registered ${hooks.length} hooks`);
    for (const name of ["faro.profiles", "faro.route", "faro.guard-action", "faro.arena.judge", "faro.track.table", "faro.taint.reset"]) {
      assert.ok(handlers.has(name), `missing RPC ${name}`);
    }
    for (const name of ["agent.create.before", "agent.open.before", "agent.turn.before", "agent.turn.after", "agent.permission.before", "agent.archive.after"]) {
      assert.ok(hooks.includes(name), `missing hook ${name}`);
    }
    await cleanups();
    cleanups = null;
  } finally {
    if (cleanups) await cleanups();
    if (before === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = before;
    // State and profile stores debounce their writes; let them land before the folder goes.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}

console.log("architecture: ok");
