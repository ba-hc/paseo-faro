#!/usr/bin/env node
// Dead-code report: unreferenced files, unused exports and duplicated helpers across client/, server/,
// shared/, tests/ and scripts/. Read-only; it never edits anything.
//
//   node scripts/dead-code-report.mjs            summary plus the detailed lists
//   node scripts/dead-code-report.mjs --summary  summary only
//   node scripts/dead-code-report.mjs --json     everything as JSON
//
// How a reference is counted, and why it errs on the side of "used":
// - Source files (.ts/.tsx) are read with the TypeScript AST. Named imports, `export … from`, `import type`,
//   `import("./x").T` type queries and lazy `import("./x")` calls resolve to the exporting file. A namespace
//   import, `export *` and a lazy `import()` mark every export of the target as used.
// - Tests and scripts (.mjs) mostly load sources with `load("/shared/eta.ts")` and read members off the
//   namespace, so an export counts as used by them when its name appears anywhere in a test or script
//   (identifier, property or string). A source path in a string literal (or split across string arguments,
//   as in `join(root, "server", "bench.ts")`) makes that file reachable; a template such as
//   `../client/${file}.tsx` makes every file it could match reachable.
// - An export used only inside its own file is "local-only": the code is live, only the `export` is spare.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = new Set(process.argv.slice(2));
const SOURCE_DIRS = ["client", "server", "shared"];
const OTHER_DIRS = ["tests", "scripts"];
const SOURCE = /\.(?:ts|tsx)$/;
const SCRIPT = /\.(?:mjs|cjs|js)$/;
const SKIP_DIR = new Set(["node_modules", "fixtures", "i18n-packs"]);

const rel = (file) => relative(root, file).replace(/\\/g, "/");

function walk(dir, test) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIR.has(entry.name) && !entry.name.startsWith(".")) out.push(...walk(path, test));
    } else if (test(entry.name)) out.push(path);
  }
  return out;
}

const isSourceName = (name) => SOURCE.test(name) && !name.endsWith(".d.ts");
const isScriptName = (name) => SCRIPT.test(name) && !name.includes(".bundle.");

const sourceFiles = SOURCE_DIRS.flatMap((d) => walk(join(root, d), isSourceName));
const otherFiles = OTHER_DIRS.flatMap((d) => walk(join(root, d), (n) => isScriptName(n) || isSourceName(n)));
const allFiles = [...sourceFiles, ...otherFiles];
const sourceSet = new Set(sourceFiles);
const fileSet = new Set(allFiles);

const text = new Map();
const ast = new Map();
for (const file of allFiles) {
  const body = readFileSync(file, "utf8");
  text.set(file, body);
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : SOURCE.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  ast.set(file, ts.createSourceFile(file, body, ts.ScriptTarget.Latest, true, kind));
}

function physicalLines(body) {
  if (!body) return 0;
  return body.split(/\r?\n/).length - (body.endsWith("\n") ? 1 : 0);
}

function codeLines(body) {
  // Non-blank lines that are not only a comment.
  let n = 0;
  let inBlock = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      continue;
    }
    if (line.startsWith("//")) continue;
    if (line.startsWith("/*")) {
      if (!line.includes("*/")) inBlock = true;
      continue;
    }
    n++;
  }
  return n;
}

function resolveSpec(from, spec) {
  if (!spec.startsWith(".")) return null;
  let base = resolve(dirname(from), spec);
  const ext = extname(base);
  const tries = [];
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs") {
    const stem = base.slice(0, -ext.length);
    tries.push(base, `${stem}.ts`, `${stem}.tsx`);
  } else tries.push(base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`);
  tries.push(join(base, "index.ts"), join(base, "index.tsx"), join(base, "index.mjs"));
  return tries.find((p) => fileSet.has(p)) ?? null;
}

// ── Per-file facts ──

/** file -> Set of target files (any edge: value, type, lazy, path-in-string) */
const edges = new Map();
/** target file -> Set of names imported by name ("*" = all) */
const importedNames = new Map();
/** file -> [{ name, kind, start, end, decl }] */
const exportsOf = new Map();
/** file -> [{ name, from }] re-exports by name, and [{from}] for export * */
const reexports = new Map();
const starExports = new Map();
/** Every identifier, property name and string in tests/ and scripts/ */
const outsideNames = new Set();

const addEdge = (from, to) => {
  if (!to || to === from) return;
  if (!edges.has(from)) edges.set(from, new Set());
  edges.get(from).add(to);
};
const addImported = (target, name) => {
  if (!target) return;
  if (!importedNames.has(target)) importedNames.set(target, new Set());
  importedNames.get(target).add(name);
};

const PATH_IN_TEXT = /(?:^|[/\\.])((?:client|server|shared)\/[\w./-]+?\.(?:tsx?|mjs))(?![\w])/g;
function pathsInString(str) {
  const out = [];
  const norm = str.replace(/\\/g, "/");
  for (const m of norm.matchAll(PATH_IN_TEXT)) {
    const file = join(root, m[1]);
    if (fileSet.has(file)) out.push(file);
  }
  return out;
}
function templateTargets(head, tail) {
  // `../client/${file}.tsx` → every client/*.tsx directly under that folder (or deeper).
  const norm = head.replace(/\\/g, "/");
  const m = /(?:^|[/.])((?:client|server|shared)(?:\/[\w.-]+)*\/)$/.exec(norm);
  if (!m) return [];
  const prefix = m[1];
  return allFiles.filter((f) => {
    const r = rel(f);
    return r.startsWith(prefix) && r.endsWith(tail || "");
  });
}

function exportName(node) {
  return node.name && ts.isIdentifier(node.name) ? node.name.text : null;
}
const hasExport = (node) => node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const hasDefault = (node) => node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

function collect(file) {
  const sf = ast.get(file);
  const isSource = sourceSet.has(file);
  const exp = [];
  const re = [];
  const star = [];
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const record = (name, kind, node) => exp.push({ name, kind, start: lineOf(node.getStart(sf)), end: lineOf(node.end), node });

  const visit = (node) => {
    // Static imports and re-exports
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const target = resolveSpec(file, node.moduleSpecifier.text);
      addEdge(file, target);
      const clause = node.importClause;
      if (target && clause) {
        if (clause.name) addImported(target, "default");
        const nb = clause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) addImported(target, "*");
        else if (nb) for (const el of nb.elements) addImported(target, (el.propertyName ?? el.name).text);
      } else if (target && !clause) addImported(target, "*side-effect");
    } else if (ts.isExportDeclaration(node)) {
      const target = node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier) ? resolveSpec(file, node.moduleSpecifier.text) : null;
      if (node.moduleSpecifier) addEdge(file, target);
      if (!node.exportClause) {
        if (target) star.push(target);
      } else if (ts.isNamespaceExport(node.exportClause)) {
        if (target) addImported(target, "*");
        record(node.exportClause.name.text, "namespace", node);
      } else {
        for (const el of node.exportClause.elements) {
          const local = (el.propertyName ?? el.name).text;
          if (target) re.push({ name: el.name.text, from: target, original: local });
          else if (isSource) record(el.name.text, "specifier", el);
        }
      }
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const e = node.moduleReference.expression;
      if (ts.isStringLiteralLike(e)) {
        const target = resolveSpec(file, e.text);
        addEdge(file, target);
        addImported(target, "*");
      }
    } else if (ts.isImportTypeNode(node)) {
      const lit = node.argument && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : null;
      if (lit && ts.isStringLiteralLike(lit)) {
        const target = resolveSpec(file, lit.text);
        addEdge(file, target);
        if (node.qualifier) {
          let q = node.qualifier;
          while (ts.isQualifiedName(q)) q = q.left;
          addImported(target, q.text);
        } else addImported(target, "*");
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const lazy = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require");
      const first = node.arguments[0];
      if (lazy && first && ts.isStringLiteralLike(first)) {
        const target = resolveSpec(file, first.text);
        addEdge(file, target);
        addImported(target, "*");
      }
      // Paths split over string arguments: join(root, "server", "bench.ts")
      const parts = node.arguments.filter(ts.isStringLiteralLike).map((a) => a.text);
      if (parts.length > 1) for (const t of pathsInString(parts.join("/"))) {
        addEdge(file, t);
        if (!isSource) addImported(t, "*outside");
      }
    }
    if (ts.isStringLiteralLike(node) && !ts.isImportDeclaration(node.parent) && !ts.isExportDeclaration(node.parent)) {
      for (const t of pathsInString(node.text)) {
        addEdge(file, t);
        if (!isSource) addImported(t, "*outside");
      }
      if (!isSource) outsideNames.add(node.text);
    }
    if (ts.isTemplateExpression(node)) {
      const tail = node.templateSpans.at(-1)?.literal.text ?? "";
      for (const t of templateTargets(node.head.text, tail)) {
        addEdge(file, t);
        if (!isSource) addImported(t, "*outside");
      }
    }
    if (!isSource && (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))) outsideNames.add(node.text);

    // Exported declarations (top level of source files only)
    if (isSource && node.parent === sf && hasExport(node)) {
      if (hasDefault(node)) record("default", ts.SyntaxKind[node.kind], node);
      else if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) record(d.name.text, "const", node);
          else for (const el of d.name.elements ?? []) if (el.name && ts.isIdentifier(el.name)) record(el.name.text, "const", node);
        }
      } else {
        const name = exportName(node);
        const kind = ts.isFunctionDeclaration(node) ? "function" : ts.isClassDeclaration(node) ? "class" : ts.isInterfaceDeclaration(node) ? "interface" : ts.isTypeAliasDeclaration(node) ? "type" : ts.isEnumDeclaration(node) ? "enum" : "other";
        if (name) record(name, kind, node);
      }
    }
    if (isSource && node.parent === sf && ts.isExportAssignment(node)) record("default", "default", node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (isSource) {
    exportsOf.set(file, exp);
    reexports.set(file, re);
    starExports.set(file, star);
  }
}
for (const file of allFiles) collect(file);

// Propagate re-exports: a name imported from a barrel marks the original export as used.
{
  let changed = true;
  while (changed) {
    changed = false;
    for (const [file, list] of reexports) {
      const names = importedNames.get(file) ?? new Set();
      const all = names.has("*");
      for (const r of list) {
        const want = all || names.has(r.name) || outsideNames.has(r.name);
        if (!want) continue;
        const before = importedNames.get(r.from)?.size ?? 0;
        addImported(r.from, r.original);
        if ((importedNames.get(r.from)?.size ?? 0) !== before) changed = true;
      }
    }
    for (const [file, targets] of starExports) {
      const names = importedNames.get(file) ?? new Set();
      for (const target of targets) {
        const before = importedNames.get(target)?.size ?? 0;
        if (names.has("*")) addImported(target, "*");
        else for (const n of names) if (!n.startsWith("*")) addImported(target, n);
        // Names the tests/scripts read off the barrel's namespace.
        for (const e of exportsOf.get(target) ?? []) if (outsideNames.has(e.name)) addImported(target, e.name);
        if ((importedNames.get(target)?.size ?? 0) !== before) changed = true;
      }
    }
  }
}

// ── Reachability ──
const ENTRIES = [join(root, "client", "main.tsx"), join(root, "server", "main.ts")];
function reach(starts) {
  const seen = new Set();
  const stack = starts.filter((f) => fileSet.has(f));
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const t of edges.get(f) ?? []) if (!seen.has(t)) stack.push(t);
  }
  return seen;
}
const productReach = reach(ENTRIES);
const testRoots = otherFiles.filter((f) => /[/\\]tests[/\\][^/\\]+\.test\.mjs$/.test(f));
const scriptRoots = otherFiles.filter((f) => /[/\\]scripts[/\\]/.test(f));
const testReach = reach(testRoots);
const scriptReach = reach(scriptRoots);

const unreferencedFiles = sourceFiles.filter((f) => !productReach.has(f) && !testReach.has(f) && !scriptReach.has(f));
const testOnlyFiles = sourceFiles.filter((f) => !productReach.has(f) && (testReach.has(f) || scriptReach.has(f)));

// ── Unused exports ──
function localUses(file, name) {
  // Identifier occurrences of the name in its own file beyond the declaration itself.
  const sf = ast.get(file);
  let count = 0;
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === name) {
      const p = node.parent;
      const isDeclName = p && p.name === node && (ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isVariableDeclaration(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isEnumDeclaration(p));
      const isExportSpec = p && ts.isExportSpecifier(p);
      const isProp = p && ts.isPropertyAccessExpression(p) && p.name === node;
      const isKey = p && (ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name === node;
      if (!isDeclName && !isExportSpec && !isProp && !isKey) count++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return count;
}

const unusedExports = [];
for (const file of sourceFiles) {
  if (unreferencedFiles.includes(file)) continue; // counted with the file
  const names = importedNames.get(file) ?? new Set();
  if (names.has("*")) continue;
  const fileEntries = ENTRIES.includes(file);
  for (const e of exportsOf.get(file) ?? []) {
    if (fileEntries) continue;
    if (names.has(e.name)) continue;
    if (e.name === "default" && names.has("default")) continue;
    if (outsideNames.has(e.name)) continue;
    const local = localUses(file, e.name);
    unusedExports.push({ file: rel(file), name: e.name, kind: e.kind, line: e.start, lines: e.end - e.start + 1, local });
  }
}
const deadExports = unusedExports.filter((u) => u.local === 0);
const localOnlyExports = unusedExports.filter((u) => u.local > 0);

// ── Duplicate helpers ──
const IGNORE_DUP_NAMES = new Set(["default"]);
function fnNodes(file) {
  const sf = ast.get(file);
  const out = [];
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && st.body) out.push({ name: st.name.text, node: st, start: lineOf(st.getStart(sf)), end: lineOf(st.end) });
    else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
          out.push({ name: d.name.text, node: d.initializer, start: lineOf(st.getStart(sf)), end: lineOf(st.end) });
        }
      }
    }
  }
  return out;
}
function shape(node) {
  // Alpha-renamed token stream of the function: parameters/locals become $n, types are dropped.
  const ids = new Map();
  const toks = [];
  const visit = (n) => {
    if (ts.isTypeNode(n) && !ts.isFunctionLike(n)) return;
    if (ts.isIdentifier(n)) {
      const p = n.parent;
      const isMember = p && ts.isPropertyAccessExpression(p) && p.name === n;
      if (isMember) toks.push("." + n.text);
      else {
        if (!ids.has(n.text)) ids.set(n.text, `$${ids.size}`);
        toks.push(ids.get(n.text));
      }
      return;
    }
    if (n.getChildCount() === 0) {
      toks.push(ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || ts.isRegularExpressionLiteral(n) ? n.getText() : ts.SyntaxKind[n.kind]);
      return;
    }
    for (const c of n.getChildren()) visit(c);
  };
  visit(node);
  return toks.join(" ");
}
const byShape = new Map();
const byName = new Map();
for (const file of sourceFiles) {
  for (const f of fnNodes(file)) {
    if (IGNORE_DUP_NAMES.has(f.name)) continue;
    const s = shape(f.node);
    if (s.split(" ").length < 12) continue; // too trivial to be worth sharing
    const entry = { file: rel(file), name: f.name, line: f.start, lines: f.end - f.start + 1 };
    if (!byShape.has(s)) byShape.set(s, []);
    byShape.get(s).push(entry);
    if (!byName.has(f.name)) byName.set(f.name, []);
    byName.get(f.name).push(entry);
  }
}
const exactDuplicates = [...byShape.values()].filter((g) => new Set(g.map((e) => e.file)).size > 1).sort((a, b) => b.length - a.length || b[0].lines - a[0].lines);
const HELPER_NAME = /^(clamp\w*|oneLine|one_line|safeParse\w*|parseJson\w*|tryParse\w*|readJson\w*|errorMessage|errMessage|messageOf|errText|norm\w*Path|posix\w*|toPosix|slash\w*|shellQuote|quote\w*|escape\w*|shq|truncate|trim\w*|short\w*|plural\w*|sleep|delay|uniq\w*|dedupe\w*|isRecord|isObject|asRecord|asString|asNumber|str|num|pct|percent\w*|fmt\w*|format\w*|ago|since)$/;
const sameNameHelpers = [...byName.entries()]
  .filter(([name, g]) => HELPER_NAME.test(name) && new Set(g.map((e) => e.file)).size > 1)
  .map(([name, g]) => ({ name, copies: g }))
  .sort((a, b) => b.copies.length - a.copies.length);

// ── Summary ──
const sum = (files, fn) => files.reduce((n, f) => n + fn(text.get(f)), 0);
const totalLines = sum(sourceFiles, physicalLines);
const totalCode = sum(sourceFiles, codeLines);
const unrefLines = sum(unreferencedFiles, physicalLines);
const deadExportLines = deadExports.reduce((n, e) => n + e.lines, 0);
const dupExtraLines = exactDuplicates.reduce((n, g) => n + g.slice(1).reduce((m, e) => m + e.lines, 0), 0);
const perDir = Object.fromEntries(SOURCE_DIRS.map((d) => {
  const fs = sourceFiles.filter((f) => rel(f).startsWith(d + "/"));
  return [d, { files: fs.length, lines: sum(fs, physicalLines), code: sum(fs, codeLines) }];
}));
const testLines = sum(otherFiles.filter((f) => rel(f).startsWith("tests/")), physicalLines);

const report = {
  root,
  totals: {
    sourceFiles: sourceFiles.length,
    sourceLines: totalLines,
    sourceCodeLines: totalCode,
    perDir,
    testAndScriptFiles: otherFiles.length,
    testLines,
  },
  unreferencedFiles: unreferencedFiles.map((f) => ({ file: rel(f), lines: physicalLines(text.get(f)) })),
  testOnlyFiles: testOnlyFiles.map((f) => ({ file: rel(f), lines: physicalLines(text.get(f)) })),
  unusedExports: { dead: deadExports, localOnly: localOnlyExports },
  duplicates: { exact: exactDuplicates, sameNameHelpers },
  candidateRemovableLines: { unreferencedFiles: unrefLines, deadExports: deadExportLines, duplicateCopies: dupExtraLines, total: unrefLines + deadExportLines + dupExtraLines },
};

if (args.has("--json")) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const out = [];
const p = (s = "") => out.push(s);
p("Faro dead-code report");
p("=====================");
p(`Source files: ${sourceFiles.length} (${totalLines} lines, ${totalCode} code lines)`);
for (const [d, v] of Object.entries(perDir)) p(`  ${d.padEnd(7)} ${String(v.files).padStart(4)} files  ${String(v.lines).padStart(6)} lines  ${String(v.code).padStart(6)} code`);
p(`Tests and scripts: ${otherFiles.length} files (${testLines} test lines)`);
p(`Unreferenced source files: ${unreferencedFiles.length} (${unrefLines} lines)`);
p(`Test/script-only source files (not in the product graph): ${testOnlyFiles.length} (${sum(testOnlyFiles, physicalLines)} lines)`);
p(`Unused exports: ${unusedExports.length} — dead (no reference anywhere): ${deadExports.length} (${deadExportLines} lines), local-only (just a spare \`export\`): ${localOnlyExports.length}`);
p(`Exact duplicate helper groups (across files): ${exactDuplicates.length} (${dupExtraLines} lines in extra copies)`);
p(`Same-name helper families across files: ${sameNameHelpers.length}`);
p(`Candidate removable lines: ${report.candidateRemovableLines.total} (files ${unrefLines} + dead exports ${deadExportLines} + duplicate copies ${dupExtraLines})`);

if (!args.has("--summary")) {
  const list = (title, rows) => {
    p();
    p(`── ${title} (${rows.length}) ──`);
    for (const r of rows) p("  " + r);
  };
  list("Unreferenced source files", report.unreferencedFiles.map((f) => `${f.file} (${f.lines})`));
  list("Test/script-only source files", report.testOnlyFiles.map((f) => `${f.file} (${f.lines})`));
  list("Dead exports", deadExports.map((e) => `${e.file}:${e.line} ${e.kind} ${e.name} (${e.lines} lines)`));
  list("Local-only exports", localOnlyExports.map((e) => `${e.file}:${e.line} ${e.kind} ${e.name}`));
  list("Exact duplicate helpers", exactDuplicates.map((g) => g.map((e) => `${e.file}:${e.line} ${e.name}`).join("  ==  ")));
  list("Same-name helpers", sameNameHelpers.map((g) => `${g.name}: ${g.copies.map((e) => `${e.file}:${e.line}`).join(", ")}`));
}
console.log(out.join("\n"));
