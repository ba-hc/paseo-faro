// Architecture lint: rules that used to live as prose in the contributor docs (deleted after the blinded
// ablation, see docs/ABLATION-SCORECARD.md), now checked on every `npm test` instead of read and forgotten.
// Static only: the TypeScript AST and the files on disk, no build, no bundle. Every exception is named here with its reason.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const rel = (file) => relative(root, file).replace(/\\/g, "/");
const CODE = /\.(?:ts|tsx)$/;
const BUNDLE = /\.bundle\.(?:js|d\.ts)$/;

async function walk(dir, keep = (name) => CODE.test(name) && !BUNDLE.test(name)) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path, keep)));
    else if (keep(entry.name)) out.push(path);
  }
  return out;
}

const parsed = new Map();
async function parse(file) {
  if (!parsed.has(file)) {
    const text = await readFile(file, "utf8");
    parsed.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  }
  return parsed.get(file);
}

function each(node, fn) {
  const visit = (n) => {
    fn(n);
    ts.forEachChild(n, visit);
  };
  visit(node);
}

const lineOf = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
const where = (source, node) => `${rel(source.fileName)}:${lineOf(source, node)}`;

/** Every module specifier a file names: static imports and re-exports (type-only included), `import()`, `require()`. */
function specifiers(source) {
  const out = [];
  each(source, (n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteralLike(n.moduleSpecifier)) out.push([n.moduleSpecifier.text, n]);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteralLike(n.moduleReference.expression)) out.push([n.moduleReference.expression.text, n]);
    else if (ts.isCallExpression(n) && n.arguments.length && ts.isStringLiteralLike(n.arguments[0])) {
      const callee = n.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) out.push([n.arguments[0].text, n]);
    }
  });
  return out;
}

/** Which top-level folder a specifier lands in, from the importing file. */
function layerOf(from, spec) {
  if (spec.startsWith("node:")) return "node";
  if (!spec.startsWith(".")) return null;
  const target = rel(resolve(dirname(from), spec));
  return target.split("/")[0];
}

// ── Layer purity ─────────────────────────────────────────────────────────────

test("shared/ imports no node:*, server/ or client/ code", async () => {
  const bad = [];
  for (const file of await walk(join(root, "shared"))) {
    const source = await parse(file);
    for (const [spec, node] of specifiers(source)) {
      const layer = layerOf(file, spec);
      if (layer === "node" || layer === "server" || layer === "client") bad.push(`${where(source, node)} ${spec}`);
    }
  }
  assert.deepEqual(bad, [], "shared/ is pure: it runs in the daemon and in the app");
});

test("client/ imports no node:* or server/ code", async () => {
  const bad = [];
  for (const file of await walk(join(root, "client"))) {
    const source = await parse(file);
    for (const [spec, node] of specifiers(source)) {
      const layer = layerOf(file, spec);
      if (layer === "node" || layer === "server") bad.push(`${where(source, node)} ${spec}`);
    }
  }
  assert.deepEqual(bad, [], "client/ runs in the app: no Node built-ins, no daemon code");
});

// ── KV-cache prefix hygiene ──────────────────────────────────────────────────

const PROMPT_FILES = ["server/roles.ts", "server/plugin/notes.ts", "server/plugin/constants.ts"];

test("static prompt files never read the clock", async () => {
  const bad = [];
  for (const name of PROMPT_FILES) {
    const source = await parse(join(root, name));
    each(source, (n) => {
      const isDateNow = ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "Date" && n.expression.name.text === "now";
      const isNewDate = ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Date";
      if (isDateNow || isNewDate) bad.push(where(source, n));
    });
  }
  assert.deepEqual(bad, [], "a timestamp in a system prompt breaks the provider's prefix cache on every turn");
});

// ── Resource hygiene ─────────────────────────────────────────────────────────

/** setInterval calls in server/ that are allowed without `.unref?.()`, with the reason. Empty today. */
const INTERVAL_EXCEPTIONS = new Map();

/** Strip `( … )`, `x as T`, `x!` and `<T>x` wrappers. */
function bare(n) {
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression;
  return n;
}

/** The innermost block, function body or file around a node: where its binding must be unref'd. */
function scopeOf(node) {
  for (let n = node.parent; n; n = n.parent) if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n) || ts.isFunctionLike(n)) return n;
  return node.getSourceFile();
}

/** True when `name.unref` (through any cast or parentheses) appears inside `scope`. */
function unrefsIn(scope, name) {
  let found = false;
  each(scope, (n) => {
    if (found || !ts.isPropertyAccessExpression(n) || n.name.text !== "unref") return;
    const target = bare(n.expression);
    if (target && ts.isIdentifier(target) && target.text === name) found = true;
  });
  return found;
}

/** setInterval calls whose timer is never unref'd, as file:line. AST only: the bound name must be unref'd in its own scope. */
function intervalViolations(source) {
  const bad = [];
  each(source, (n) => {
    if (!(ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "setInterval")) return;
    const at = where(source, n);
    if (INTERVAL_EXCEPTIONS.has(at)) return;
    // Climb through casts and parentheses to what receives the timer.
    let up = n;
    while (up.parent && (ts.isParenthesizedExpression(up.parent) || ts.isAsExpression(up.parent) || ts.isNonNullExpression(up.parent) || ts.isTypeAssertionExpression(up.parent))) up = up.parent;
    const parent = up.parent;
    // setInterval(...).unref?.() directly
    if (parent && ts.isPropertyAccessExpression(parent) && parent.expression === up && parent.name.text === "unref") return;
    // const t = setInterval(...) / let t = setInterval(...): t.unref in the declaration's scope
    if (parent && ts.isVariableDeclaration(parent) && parent.initializer === up && ts.isIdentifier(parent.name)) {
      if (unrefsIn(scopeOf(parent), parent.name.text)) return;
    }
    // t = setInterval(...) on an existing binding: t.unref in the scope of the assignment
    if (parent && ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === up && ts.isIdentifier(bare(parent.left))) {
      if (unrefsIn(scopeOf(parent), bare(parent.left).text)) return;
    }
    bad.push(at);
  });
  return bad;
}

/** Constructor parameter properties (`constructor(private x: T)`): Node's type stripping (tests/register.mjs) can't run them. */
function parameterPropertyViolations(source) {
  const bad = [];
  each(source, (n) => {
    if (ts.isParameter(n) && ts.isParameterPropertyDeclaration(n, n.parent)) bad.push(`${where(source, n)} ${n.name.getText(source)}`);
  });
  return bad;
}

test("every setInterval in server/ is unref'd", async () => {
  const bad = [];
  for (const file of await walk(join(root, "server"))) bad.push(...intervalViolations(await parse(file)));
  assert.deepEqual(bad, [], "an interval that isn't unref'd keeps the daemon alive on shutdown");
});

test("no TypeScript parameter properties in shared/, server/ or client/", async () => {
  const bad = [];
  for (const dir of ["shared", "server", "client"]) for (const file of await walk(join(root, dir))) bad.push(...parameterPropertyViolations(await parse(file)));
  assert.deepEqual(bad, [], "constructor(private|public|protected|readonly x) needs a TS transform; Node's type stripping rejects it. Assign the field in the body");
});

test("no JSON.parse(JSON.stringify(...)) deep copies in the hive and contract builders", async () => {
  const bad = [];
  for (const name of ["server/hive.ts", "server/contract-build.ts"]) {
    const source = await parse(join(root, name));
    each(source, (n) => {
      if (!ts.isCallExpression(n) || n.expression.getText(source) !== "JSON.parse") return;
      const arg = n.arguments[0];
      if (arg && ts.isCallExpression(arg) && arg.expression.getText(source) === "JSON.stringify") bad.push(where(source, n));
    });
  }
  assert.deepEqual(bad, [], "use structuredClone or build the value fresh: these run per step on big objects");
});

// ── Path hygiene ─────────────────────────────────────────────────────────────

const PERSONAL_PATH = /(?<![.\w])\/home\/[A-Za-z_][\w.-]*|[A-Za-z]:[\\/]+Users[\\/]/;

test("no hardcoded /home/<user> or C:\\Users\\ paths in shipped code", async () => {
  const bad = [];
  for (const dir of ["server", "shared", "client"]) {
    for (const file of await walk(join(root, dir))) {
      const source = await parse(file);
      // Strings and templates only: a comment may describe such a path, code must not contain one.
      each(source, (n) => {
        const literal =
          ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isRegularExpressionLiteral(n);
        if (literal && PERSONAL_PATH.test(n.text)) bad.push(`${where(source, n)} ${JSON.stringify(n.text.slice(0, 60))}`);
      });
    }
  }
  assert.deepEqual(bad, [], "paths come from os.homedir(), PASEO_HOME or the agent's cwd");
});

// ── Client query hygiene ─────────────────────────────────────────────────────

/** The panel's hooks and the analyzer cards in the Changes and Checks tabs (tests/cards.test.mjs) plus Review. */
const ANALYZER_CARDS = ["review", "twice", "envs", "stack", "bench", "breaking", "house", "fragile", "size", "boot", "coverage", "problems", "affected", "ripple", "radar", "lab"];

test("every useQuery in the panel and the analyzer cards sets staleTime", async () => {
  const files = [...(await walk(join(root, "client", "panel"))), ...ANALYZER_CARDS.map((name) => join(root, "client", `${name}.tsx`))];
  const bad = [];
  let seen = 0;
  for (const file of files) {
    const source = await parse(file);
    each(source, (n) => {
      if (!(ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "useQuery")) return;
      seen++;
      const options = n.arguments[0];
      const ok = options && ts.isObjectLiteralExpression(options) && options.properties.some((p) => p.name && p.name.getText(source) === "staleTime");
      if (!ok) bad.push(where(source, n));
    });
  }
  assert.ok(seen >= ANALYZER_CARDS.length, `found ${seen} useQuery calls`);
  assert.deepEqual(bad, [], "without staleTime every remount refetches: a panel switch re-runs the analyzer RPC");
});

// ── Tool input bounds ────────────────────────────────────────────────────────

/** Unbounded inputs that are allowed, keyed `file tool field`, with the reason. Fix the code, then drop the entry. */
const UNBOUNDED_INPUTS = new Map([
  ["server/fleet.ts faro_result agent", "an id or the checks alias, looked up in a map; an unknown value is answered with an error, never stored"],
  ["server/contract-ask.ts faro_ask default", "the default answer; read only for the question it belongs to, which is bounded (5 questions, 8 options)"],
]);

function toolName(call, source) {
  const arg = call.arguments[0];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return "?";
  const name = arg.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(source) === "name");
  return name && ts.isStringLiteralLike(name.initializer) ? name.initializer.text : "?";
}

/** The z.string()/z.array() calls reachable from a tool's `input`, following consts declared in the same file. */
function schemaLeaves(expr, source, declared, seen = new Set()) {
  const out = [];
  each(expr, (n) => {
    if (ts.isIdentifier(n) && declared.has(n.text) && !seen.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      seen.add(n.text);
      out.push(...schemaLeaves(declared.get(n.text), source, declared, seen));
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(source) === "z" && ["string", "array"].includes(n.expression.name.text)) out.push(n);
  });
  return out;
}

/** The methods chained after a call: z.string().min(1).max(300) → [min, max]. */
function chain(call) {
  const names = [];
  let n = call;
  while (ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n && ts.isCallExpression(n.parent.parent)) {
    names.push(n.parent.name.text);
    n = n.parent.parent;
  }
  return names;
}

function fieldOf(node, source) {
  for (let n = node; n; n = n.parent) if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) return n.name.getText(source);
  return "?";
}

/** The agent tools a file defines and their unbounded string/array inputs, keyed `file tool field`. */
function toolViolations(source) {
  const out = { tools: 0, bad: [], allowed: [] };
  if (!source.getFullText().includes("defineAgentTool(")) return out;
  const declared = new Map();
  each(source, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) declared.set(n.name.text, n.initializer);
  });
  each(source, (n) => {
    if (!(ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "defineAgentTool")) return;
    out.tools++;
    const arg = n.arguments[0];
    const input = arg && ts.isObjectLiteralExpression(arg) && arg.properties.find((p) => p.name && p.name.getText(source) === "input");
    const expr = !input ? null : ts.isShorthandPropertyAssignment(input) ? declared.get(input.name.text) : input.initializer;
    if (!expr) {
      out.bad.push(`${where(source, n)} no input schema Faro can read`);
      return;
    }
    const name = toolName(n, source);
    for (const leaf of schemaLeaves(expr, source, declared)) {
      const methods = chain(leaf);
      if (methods.includes("max") || methods.includes("length")) continue;
      const key = `${rel(source.fileName)} ${name} ${fieldOf(leaf, source)}`;
      if (UNBOUNDED_INPUTS.has(key)) out.allowed.push(key);
      else out.bad.push(`${where(source, leaf)} ${key}`);
    }
  });
  return out;
}

test("every agent tool bounds its string and array inputs with .max()", async () => {
  const bad = [];
  const allowed = new Set();
  let tools = 0;
  for (const file of await walk(join(root, "server"))) {
    const found = toolViolations(await parse(file));
    tools += found.tools;
    bad.push(...found.bad);
    for (const key of found.allowed) allowed.add(key);
  }
  assert.ok(tools >= 15, `found ${tools} agent tools`);
  assert.deepEqual(bad, [], "a model can send megabytes into a tool: bound every string and array, or name the exception above");
  // Not a failure: another change may bound one while this list still names it.
  for (const key of UNBOUNDED_INPUTS.keys()) if (!allowed.has(key)) console.log(`arch-lint: ${key} is bounded now; drop it from UNBOUNDED_INPUTS`);
});


// ── Doc link integrity ───────────────────────────────────────────────────────

test("every repo-relative link in README, OVERVIEW and docs/ exists", async () => {
  const docs = [join(root, "README.md"), join(root, "OVERVIEW.md"), ...(await walk(join(root, "docs"), (name) => name.endsWith(".md")))];
  const bad = [];
  for (const doc of docs) {
    const text = (await readFile(doc, "utf8")).replace(/```[\s\S]*?```/g, "");
    for (const m of text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const target = m[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) continue;
      const path = decodeURIComponent(target.split("#")[0].split("?")[0]);
      if (!path) continue;
      if (!existsSync(resolve(dirname(doc), path))) bad.push(`${rel(doc)} → ${target}`);
    }
  }
  assert.deepEqual(bad, [], "a doc points at a file that isn't there");
});

// ── Prompt token ceilings ────────────────────────────────────────────────────

// Measured with estimateTokens (JS path) on 2026-12-04 plus ~5%. Raising one is a decision: say why in the commit.
// 1.25 Turn-1 cut: DISCIPLINE 255 → 212, mainNote 906 → 455, ORCHESTRATOR_NOTE 333 → 220.
const CEILINGS = {
  DISCIPLINE: 225, // 212
  mainNote: 485, // 455, the longest variant
  ORCHESTRATOR_NOTE: 235, // 220
  SOLO_NOTE: 40, // 37
};
// The lead's tool schemas (routingTools + claimTools, as scripts/bench-micro.mjs measures them) and the
// whole Turn-1 overhead a project code lead pays: DISCIPLINE + mainNote + those schemas. 956 → 556 tools.
const TOOL_CEILING = 620; // 556
const TURN1_CEILING = 1350; // 1223

test("the always-on prompts stay under their token ceilings", async () => {
  const { estimateTokens, setTokenWasm } = await import(pathToFileURL(join(root, "shared", "token-pack.ts")).href);
  setTokenWasm(null);
  const { DISCIPLINE } = await import(pathToFileURL(join(root, "server", "roles.ts")).href);
  const { mainNote, ORCHESTRATOR_NOTE, SOLO_NOTE } = await import(pathToFileURL(join(root, "server", "plugin", "notes.ts")).href);
  // The longest mainNote: Claude workhorses (the Haiku hint), auto checks and faro_inspect.
  const longest = [mainNote(["claude/claude-sonnet-*", "opencode/deepseek-v4-flash"], [], true, true), mainNote(["claude/claude-sonnet-*"], [], false, true)].reduce((a, b) => (a.length > b.length ? a : b));
  const measured = {
    DISCIPLINE: estimateTokens(DISCIPLINE, "prose").tokens,
    mainNote: estimateTokens(longest, "prose").tokens,
    ORCHESTRATOR_NOTE: estimateTokens(ORCHESTRATOR_NOTE, "prose").tokens,
    SOLO_NOTE: estimateTokens(SOLO_NOTE, "prose").tokens,
  };
  console.log(`arch-lint tokens: ${JSON.stringify(measured)}`);
  for (const [name, tokens] of Object.entries(measured)) assert.ok(tokens <= CEILINGS[name], `${name} is ${tokens} tokens, ceiling ${CEILINGS[name]}`);
});

test("the lead's tool schemas and Turn-1 overhead stay under their token ceilings", async () => {
  const { estimateTokens, setTokenWasm } = await import(pathToFileURL(join(root, "shared", "token-pack.ts")).href);
  setTokenWasm(null);
  const { z } = await import("zod");
  const { DISCIPLINE } = await import(pathToFileURL(join(root, "server", "roles.ts")).href);
  const { mainNote } = await import(pathToFileURL(join(root, "server", "plugin", "notes.ts")).href);
  const { routingTools } = await import(pathToFileURL(join(root, "server", "fleet.ts")).href);
  const { claimTools, Claims } = await import(pathToFileURL(join(root, "server", "claims.ts")).href);
  // The same text scripts/bench-micro.mjs builds: name, title, description and the JSON schema per tool.
  const schemaText = (tools) => tools.map((t) => [t.name, t.title ?? "", t.description, JSON.stringify(z.toJSONSchema(t.input))].filter(Boolean).join("\n")).join("\n\n");
  const tools = estimateTokens(schemaText(routingTools(async () => null)), "json").tokens + estimateTokens(schemaText(claimTools(new Claims())), "json").tokens;
  const notes = estimateTokens(DISCIPLINE, "prose").tokens + estimateTokens(mainNote(["claude/claude-sonnet-*", "opencode/deepseek-v4-flash"], [], true, true), "prose").tokens;
  console.log(`arch-lint turn-1 tokens: ${JSON.stringify({ tools, notes, total: tools + notes })}`);
  assert.ok(tools <= TOOL_CEILING, `routingTools + claimTools are ${tools} tokens, ceiling ${TOOL_CEILING}`);
  assert.ok(tools + notes <= TURN1_CEILING, `Turn-1 lead overhead is ${tools + notes} tokens, ceiling ${TURN1_CEILING}`);
});

// ── The detectors themselves ─────────────────────────────────────────────────

const fake = (name, text) => ts.createSourceFile(join(root, name), text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

test("the detectors catch what they claim to", () => {
  const nl = String.fromCharCode(10);
  const src = (...lines) => fake("server/x.ts", lines.join(nl));
  assert.equal(intervalViolations(src("const t = setInterval(() => {}, 1000);", "clearInterval(t);")).length, 1, "a bare interval");
  assert.equal(intervalViolations(src("setInterval(() => {}, 1000);")).length, 1, "an anonymous interval");
  assert.equal(intervalViolations(src("const t = setInterval(() => {}, 1000);", "(t as { unref?: () => void }).unref?.();")).length, 0);
  assert.equal(intervalViolations(src("setInterval(() => {}, 1000).unref();")).length, 0);
  assert.equal(intervalViolations(src("const t = setInterval(() => {}, 1000);", "t.unref?.();")).length, 0, "const, unref'd");
  assert.equal(intervalViolations(src("let t = setInterval(() => {}, 1000);", "(t as { unref?: () => void }).unref?.();")).length, 0, "let, unref'd");
  assert.equal(intervalViolations(src("let t = setInterval(() => {}, 1000);", "clearInterval(t);")).length, 1, "let, never unref'd");
  assert.equal(intervalViolations(src("let t: unknown;", "function start() { t = setInterval(() => {}, 1000); }")).length, 1, "assigned, never unref'd");
  assert.equal(intervalViolations(src("let t: any;", "function start() { t = setInterval(() => {}, 1000); t.unref(); }")).length, 0, "assigned, unref'd");
  assert.equal(intervalViolations(src("function a() { const t = setInterval(() => {}, 1000); }", "function b() { const t = { unref() {} }; t.unref(); }")).length, 1, "an unref on a same-named binding elsewhere doesn't count");
  assert.equal(intervalViolations(src("const t = setInterval(() => {}, 1000); // t.unref() later")).length, 1, "a comment is not a call");

  const params = (text) => parameterPropertyViolations(src(text)).length;
  assert.equal(params("class A { constructor(private x: number) {} }"), 1, "private");
  assert.equal(params("class A { constructor(public x: number, protected y: string) {} }"), 2, "public, protected");
  assert.equal(params("class A { constructor(readonly x: number) {} }"), 1, "readonly");
  assert.equal(params("class A { x: number; constructor(x: number) { this.x = x; } }"), 0, "an assigned field");
  assert.equal(params("function f(x: number) { return x; }"), 0);

  const tool = (input) => toolViolations(src("const opts = { q: z.string().min(1) };", `const t = defineAgentTool({ name: "faro_x", input: ${input} });`)).bad.length;
  assert.equal(tool("z.object({ q: z.string().min(1).max(9) })"), 0);
  assert.equal(tool("z.object({ q: z.string().min(1).describe('x') })"), 1, "an unbounded string");
  assert.equal(tool("z.object({ q: z.array(z.string().max(9)).optional() })"), 1, "an unbounded array");
  assert.equal(tool("z.object({ ...opts })"), 1, "an unbounded string behind a spread const");

  assert.ok(PERSONAL_PATH.test("/home/alice/project"));
  assert.ok(PERSONAL_PATH.test(["C:", "Users", "alice"].join(String.fromCharCode(92))));
  assert.ok(!PERSONAL_PATH.test("./home/constants"));
});
