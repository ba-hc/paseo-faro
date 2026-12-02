import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const X = await load("/shared/twice.ts");
const C = await load("/shared/twice-contracts.ts");
const ES = (await load("/client/i18n/twice.ts")).ES_TWICE;

/** The tokens of some source, as `kind:text` (a literal is `L`, whose text isn't kept) with the line each starts on. */
const toks = (src, file = "a.ts") => {
  const r = X.scan(src, X.dialectOf(file));
  return r.text.map((t, i) => `${["P", "O", "K", "I", "L"][r.kind[i]]}:${t || "L"}@${r.line[i]}`);
};
const bare = (src, file = "a.ts") => toks(src, file).map((t) => t.replace(/@\d+$/, ""));
/** The same, with the imports and requires left out, as a stream leaves them. */
const kept = (src, file = "a.ts") => {
  const r = X.scan(src, X.dialectOf(file));
  const drop = X.boilerplate(r);
  return toks(src, file).filter((_, i) => !drop[i]);
};
const keptBare = (src, file = "a.ts") => kept(src, file).map((t) => t.replace(/@\d+$/, ""));
const stream = (src, file = "a.ts") => X.streamOf(src, X.dialectOf(file));

// Code to look for. Each function is its own shape, so only a deliberate copy of one finds another.
const fnDate = (name, v, sep, note = "") => `export function ${name}(from: Date, to: Date): string {
${note}  const ${v}: string[] = [];
  const cursor = new Date(from.getTime());
  while (cursor.getTime() <= to.getTime()) {
    const year = cursor.getFullYear();
    const month = String(cursor.getMonth() + 1).padStart(2, "0");
    const day = String(cursor.getDate()).padStart(2, "0");
    ${v}.push(year + "${sep}" + month + "${sep}" + day);
    cursor.setDate(cursor.getDate() + 1);
  }
  return ${v}.join(", ");
}
`;
const fnHash = `export function mixHash(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
    h ^= h >>> 13;
    h = (h * 5 + 0xe6546b64) >>> 0;
  }
  h ^= text.length;
  h ^= h >>> 16;
  return h >>> 0;
}
`;
const classQueue = `export class RetryQueue {
  private items: Array<{ id: string; attempts: number }> = [];
  push(id: string): void {
    const found = this.items.find((x) => x.id === id);
    if (found) {
      found.attempts += 1;
      return;
    }
    this.items.push({ id, attempts: 1 });
  }
  next(limit: number): string | null {
    for (const item of this.items) {
      if (item.attempts < limit) return item.id;
    }
    return null;
  }
}
`;
const fnTally = (name, bag, key) => `export function ${name}(rows: Row[]): Record<string, number> {
  const ${bag}: Record<string, number> = {};
  for (const row of rows) {
    const ${key} = row.owner ?? "nobody";
    if (!(${key} in ${bag})) {
      ${bag}[${key}] = 0;
    }
    ${bag}[${key}] += row.weight * 2;
  }
  return ${bag};
}
`;
const fnLevel = `export function parseLevel(input: string): number {
  switch (input.trim().toLowerCase()) {
    case "trace":
      return 0;
    case "debug":
      return 10;
    case "info":
      return 20;
    case "warn":
      return 30;
    case "error":
      return 40;
    default:
      throw new Error("unknown level " + input);
  }
}
`;

// ── The tokenizer ──
{
  // Comments and whitespace are dropped, in every shape of comment; strings keep what looks like a comment.
  const src = ["// line", "/** doc", " * block */", 'const url = "http://x.dev/a"; /* trailing */ let n = 0x1F + 1_000 + 1.5e-3;', "", "# not a comment in this language", "/* a /* b */ still comment? */ ok;"].join("\n");
  assert.deepEqual(bare(src), ["K:const", "I:url", "O:=", "L:L", "P:;", "K:let", "I:n", "O:=", "L:L", "O:+", "L:L", "O:+", "L:L", "P:;", "O:#", "I:not", "I:a", "I:comment", "K:in", "K:this", "I:language", "I:still", "I:comment", "O:?", "O:*", "O:/", "I:ok", "P:;"]);
  // Lines count from 1 and each token carries the line it starts on.
  assert.deepEqual(toks("a\nb\r\nc"), ["I:a@1", "I:b@2", "I:c@3"]);
  // A line comment ends at the line, and a block comment's lines still count.
  assert.deepEqual(toks("a // x\nb /* y\nz */ c"), ["I:a@1", "I:b@2", "I:c@3"]);
  // A JavaScript template literal is one literal, with `${ }` that holds more strings and templates.
  assert.deepEqual(bare("x = `a ${b + `c ${d} //` + \"}\"} e`; y"), ["I:x", "O:=", "L:L", "P:;", "I:y"]);
  // A regular expression after an operator is one literal; a division is not.
  assert.deepEqual(bare("a = /ab+[/]c\\//gi; b = c / d / e"), ["I:a", "O:=", "L:L", "P:;", "I:b", "O:=", "I:c", "O:/", "I:d", "O:/", "I:e"]);
  // An unterminated string ends where its line does: one wrong guess doesn't swallow the file.
  assert.deepEqual(toks("a = 'oops\nb = 1"), ["I:a@1", "O:=@1", "L:L@1", "I:b@2", "O:=@2", "L:L@2"]);
  // Operators in their longest form; the structural marks are their own kind.
  assert.deepEqual(bare("a ??= b?.c >>>= d => e"), ["I:a", "O:??=", "I:b", "O:?.", "I:c", "O:>>>=", "I:d", "O:=>", "I:e"]);
}
{
  // CRLF reads as LF does, line for line.
  const lf = "export function f(a) {\n  // note\n  const s = `x\ny`;\n  return a; /* c\nd */\n}\n";
  assert.deepEqual(toks(lf), toks(lf.replace(/\n/g, "\r\n")));
  assert.deepEqual(toks(lf.replace(/\n/g, "\r\n")).at(-1), "P:}@7");
  // A byte order mark and a script's first line are nothing.
  assert.deepEqual(bare("\uFEFF#!/usr/bin/env node\nlet a;"), ["K:let", "I:a", "P:;"]);
}
{
  // Python: # comments, a docstring on its own is a comment, a string that is a value is not; prefixes belong to the string.
  const py = ['def f(x):', '    """Docstring', '    over lines."""', '    y = r"a\\b" + f\'{x}\'  # why', '    """not a docstring""" + y', '    return y', ''].join("\n");
  assert.deepEqual(toks(py, "a.py"), ["K:def@1", "I:f@1", "P:(@1", "I:x@1", "P:)@1", "O::@1", "I:y@4", "O:=@4", "L:L@4", "O:+@4", "L:L@4", "L:L@5", "O:+@5", "I:y@5", "K:return@6", "I:y@6"]);
  assert.deepEqual(bare("x = 1 if a else 2 // 3 ** 4\n", "a.py"), ["I:x", "O:=", "L:L", "K:if", "I:a", "K:else", "L:L", "O://", "L:L", "O:**", "L:L"]);
  // Ruby: =begin to =end, # inside a string stays, instance variables are names.
  const rb = ["=begin", "a block", "=end", 'puts "# not a comment" # but this is', "@count += 1 if @@total.nil?"].join("\n");
  assert.deepEqual(toks(rb, "a.rb"), ["I:puts@4", "L:L@4", "I:@count@5", "O:+=@5", "L:L@5", "K:if@5", "I:@@total@5", "O:.@5", "K:nil@5", "O:?@5"]);
}
{
  // Rust: nested block comments, a lifetime is not a character, raw strings with hashes, doc comments are comments.
  const rs = ["/// doc", "/* a /* b */ c */ fn f<'a>(x: &'a str) -> char {", '  let r = r#"say "hi""#; // x', "  'x'", "}"].join("\n");
  assert.deepEqual(bare(rs, "a.rs"), ["K:fn", "I:f", "O:<", "I:'a", "O:>", "P:(", "I:x", "O::", "O:&", "I:'a", "I:str", "P:)", "O:->", "I:char", "P:{", "K:let", "I:r", "O:=", "L:L", "P:;", "L:L", "P:}"]);
  // Go: a backtick string is raw, and keeps what looks like a comment.
  assert.deepEqual(bare("s := `a // b\\n`\nt := \"x\" // y", "a.go"), ["I:s", "O::=", "L:L", "I:t", "O::=", "L:L"]);
  // C#: a verbatim string with doubled quotes; Java and Kotlin: a text block over lines.
  assert.deepEqual(bare('var p = @"C:\\dir ""x"" end"; q', "a.cs"), ["K:var", "I:p", "O:=", "L:L", "P:;", "I:q"]);
  assert.deepEqual(toks('String s = """\n  one "quoted"\n  two""";\nint n;', "A.java"), ["I:String@1", "I:s@1", "O:=@1", "L:L@1", "P:;@3", "I:int@4", "I:n@4", "P:;@4"]);
  // PHP: # starts a comment; a Rust or C attribute `#[...]` is not one.
  assert.deepEqual(bare("$a = 1; # note\n$b = 2; // other", "a.php"), ["I:$a", "O:=", "L:L", "P:;", "I:$b", "O:=", "L:L", "P:;"]);
  assert.deepEqual(bare("#[derive(Debug)]\nstruct S;", "a.rs"), ["O:#", "P:[", "I:derive", "P:(", "I:Debug", "P:)", "P:]", "K:struct", "I:S", "P:;"]);
  // C++: a raw string with a delimiter.
  assert.deepEqual(bare('auto s = R"x(a ) " b)x"; int n;', "a.cpp"), ["I:auto", "I:s", "O:=", "L:L", "P:;", "I:int", "I:n", "P:;"]);
  // A file this doesn't read.
  assert.equal(X.dialectOf("README.md"), null);
  assert.equal(X.dialectOf("a.json"), null);
  assert.equal(X.dialectOf("src/Main.KT")?.id, "kt");
}
{
  // The normal form: every name is one placeholder and every literal another; keywords and operators stay.
  const norm = (src) => Array.from(X.normStream(stream(src))).join(",");
  assert.equal(norm("if (a > 1) return x;"), norm("if (zebra > 'q') return yak;"));
  assert.notEqual(norm("if (a > 1) return x;"), norm("if (a >= 1) return x;"));
  assert.notEqual(norm("if (a > 1) return x;"), norm("while (a > 1) return x;"));
  assert.notEqual(norm("a(b);"), norm("a(b, c);"));
}

// ── What isn't the logic of the code ──
{
  // Imports, requires and re-exports, over as many lines as their brackets run, are left out; the code after them stays.
  const src = [
    '"use strict";',
    "import a from 'a';",
    "import type { T } from \"./t\";",
    "import {",
    "  one,",
    "  two,",
    '} from "./many";',
    'const fs = require("fs");',
    'const { x, y } = require("./xy");',
    'export * from "./barrel";',
    'export { z } from "./z";',
    "const real = compute(1);",
  ].join("\n");
  assert.deepEqual(kept(src), ["L:L@1", "P:;@1", "K:const@12", "I:real@12", "O:=@12", "I:compute@12", "P:(@12", "L:L@12", "P:)@12", "P:;@12"]);
  // Dynamic import() is code. Python and Go imports go too.
  assert.deepEqual(keptBare("import('x').then(f);"), ["K:import", "P:(", "L:L", "P:)", "O:.", "I:then", "P:(", "I:f", "P:)", "P:;"]);
  assert.deepEqual(keptBare("import os\nfrom a.b import (\n  c,\n  d,\n)\nx = 1\n", "a.py"), ["I:x", "O:=", "L:L"]);
  assert.deepEqual(keptBare('package main\n\nimport (\n  "fmt"\n  "os"\n)\n\nfunc main() {}\n', "a.go"), ["K:func", "I:main", "P:(", "P:)", "P:{", "P:}"]);
  assert.deepEqual(keptBare("use std::io;\nfn main() {}\n", "a.rs"), ["K:fn", "I:main", "P:(", "P:)", "P:{", "P:}"]);
  assert.deepEqual(keptBare("#include <stdio.h>\nint main() {}\n", "a.c"), ["I:int", "I:main", "P:(", "P:)", "P:{", "P:}"]);
}
{
  assert.equal(X.skipPath("node_modules/a/b.js"), true);
  assert.equal(X.skipPath("packages/x/vendor/y.go"), true);
  assert.equal(X.skipPath("third_party/y.c"), true);
  assert.equal(X.skipPath("web/dist/app.js"), true);
  assert.equal(X.skipPath("app/build/out.js"), true);
  assert.equal(X.skipPath(".next/server/a.js"), true);
  assert.equal(X.skipPath("target/debug/a.rs"), true);
  assert.equal(X.skipPath("src/app.min.js"), true);
  assert.equal(X.skipPath("api/x.pb.go"), true);
  assert.equal(X.skipPath("api/x_pb2.py"), true);
  assert.equal(X.skipPath("ui/__snapshots__/a.test.js.snap"), true);
  assert.equal(X.skipPath("src/schema.generated.ts"), true);
  assert.equal(X.skipPath("src/builder/index.ts"), false, "a folder named like build is not build");
  assert.equal(X.skipPath("src/outer/a.ts"), false);
  assert.equal(X.looksGenerated("// Code generated by protoc-gen-go. DO NOT EDIT.\npackage x"), true);
  assert.equal(X.looksGenerated("// hand written\nexport {};"), false);
  assert.equal(X.hasLongLines("a\n" + "x".repeat(4000) + "\nb"), true);
  assert.equal(X.hasLongLines("a\nb\n"), false);
}

// ── Fingerprints ──
{
  // The paper's example: windows of four over these hashes keep 17, 17, 8, 39, 17 (the rightmost of equals).
  const h = Uint32Array.from([77, 74, 42, 17, 98, 50, 17, 98, 8, 88, 67, 39, 77, 74, 42, 17, 98]);
  assert.deepEqual(X.winnow(h, 4), [3, 6, 8, 11, 15]);
  assert.deepEqual(Array.from(X.winnow(h, 4), (i) => h[i]), [17, 17, 8, 39, 17]);
  assert.deepEqual(X.winnow(Uint32Array.from([5, 3, 9]), 4), [1], "fewer than a window keeps the smallest");
  assert.deepEqual(X.winnow(new Uint32Array(0)), []);
  assert.deepEqual(X.winnow(Uint32Array.from([4, 4, 4, 4, 4, 4]), 4), [3, 4, 5], "rightmost among equals, each kept once");

  // Deterministic: the same text, the same fingerprints, however many times and from whatever stream it came.
  const src = fnDate("a", "b", "-") + fnHash + classQueue;
  const n1 = X.normStream(stream(src));
  const n2 = X.normStream(stream(src.replace(/\n/g, "\r\n")));
  assert.deepEqual(Array.from(n1), Array.from(n2));
  const k1 = X.kgrams(n1);
  assert.deepEqual(Array.from(X.kgrams(n2)), Array.from(k1));
  assert.deepEqual(X.winnow(k1), X.winnow(X.kgrams(n1)));
  assert.equal(k1.length, n1.length - X.K + 1);
  // The rolling hash is the hash of each window, whichever way it is reached.
  const direct = (norm, at) => X.kgrams(norm.subarray(at, at + X.K))[0];
  for (const at of [0, 1, 17, 40, k1.length - 1]) assert.equal(k1[at], direct(n1, at), `k-gram at ${at}`);
  // A few kept in each window of W: about 2 / (W + 1) of them.
  const share = X.winnow(k1).length / k1.length;
  assert.ok(share > 0.3 && share < 0.55, `share ${share}`);
  // The guarantee: any stretch of K + W - 1 tokens two texts share has a fingerprint they both keep.
  let seed = 12345;
  const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
  const tokens = (n) => Uint32Array.from({ length: n }, () => 1 + Math.floor(rnd() * 5000));
  for (let trial = 0; trial < 40; trial++) {
    const common = tokens(X.K + X.W - 1 + Math.floor(rnd() * 20));
    const join = (a, b) => Uint32Array.from([...a, ...common, ...b]);
    const one = join(tokens(10 + Math.floor(rnd() * 60)), tokens(30));
    const two = join(tokens(40), tokens(5 + Math.floor(rnd() * 50)));
    const fa = new Set(X.winnow(X.kgrams(one)).map((i) => X.kgrams(one)[i]));
    const fb = new Set(X.winnow(X.kgrams(two)).map((i) => X.kgrams(two)[i]));
    assert.ok([...fa].some((v) => fb.has(v)), `shared stretch ${trial} shares a fingerprint`);
  }
}

// ── Looking a block up ──
{
  const base = `import { pad } from "./pad";\n\n// Dates.\n${fnDate("formatRange", "parts", "-")}\nexport const LAST = 2;\n`;
  const corpus = new X.Corpus();
  assert.equal(corpus.add("src/util/date.ts", base), true);
  assert.equal(corpus.add("src/queue.ts", classQueue), true);
  assert.equal(corpus.add("README.md", "# not code\n".repeat(30)), false);
  assert.equal(corpus.add("src/tiny.ts", "export const a = 1;\n"), false, "too short to hold a fingerprint");
  corpus.seal();
  const find = (path, src, opts) => X.matchQuery(corpus, X.queryOf(path, stream(src, path)), opts);

  // An exact copy is a "copy".
  const exact = find("src/a.ts", fnDate("formatRange", "parts", "-"));
  assert.equal(exact.length, 1);
  assert.equal(exact[0].kind, "copy");
  assert.equal(exact[0].similarity, 1);
  assert.equal(corpus.files[exact[0].file].path, "src/util/date.ts");
  assert.equal(corpus.lineAt(exact[0].file, exact[0].cs), 4, "the old code starts on the line of `export function`");

  // The same code with different whitespace and comments is still a copy.
  const spaced = fnDate("formatRange", "parts", "-").replace(/\n/g, "\r\n").replace(/  /g, "\t") + "// and a comment\n";
  assert.equal(find("src/a.ts", spaced)[0].kind, "copy");

  // A copy with names and values changed is "same shape".
  const renamed = find("src/b.ts", fnDate("describeSpan", "labels", "/"));
  assert.equal(renamed.length, 1);
  assert.equal(renamed[0].kind, "shape");
  assert.equal(renamed[0].similarity, 1);
  assert.ok(renamed[0].lines >= 10);
  // ...and the part of a block that repeats is found when the rest is new.
  const inside = find("src/c.ts", `export const before = compute(1);\n\n${fnDate("describeSpan", "labels", "/")}\nexport const after = compute(2);\n`);
  assert.equal(inside.length, 1);
  assert.equal(inside[0].kind, "shape");
  // A statement added in the middle is still the same region when the gap is small, and counted as less alike.
  const editedSrc = fnDate("describeSpan", "labels", "/").replace("    labels.push", "    if (labels.length > 400) break;\n    labels.push");
  const edited = find("src/d.ts", editedSrc);
  assert.equal(edited.length, 1);
  assert.ok(edited[0].similarity < 1 && edited[0].similarity >= 0.7, `similarity ${edited[0].similarity}`);
  assert.equal(edited[0].kind, "shape");
  assert.deepEqual(find("src/d.ts", editedSrc, { minSimilarity: 0.99 }), [], "less alike than the bar is not reported");
  // A class copied from another file is found there, not in the first.
  const q = find("src/e.ts", classQueue.replace(/RetryQueue/g, "Backoff").replace(/attempts/g, "tries"));
  assert.equal(q.length, 1);
  assert.equal(corpus.files[q[0].file].path, "src/queue.ts");
  // The same code in two places: the best one, the other as an alternative.
  const twin = new X.Corpus();
  twin.add("src/one.ts", fnDate("three", "c", "-"));
  twin.add("src/two.test.ts", fnDate("two", "b", "+"));
  twin.seal();
  const both = X.matchQuery(twin, X.queryOf("src/new.ts", stream(fnDate("three", "c", "-"), "src/new.ts")));
  assert.equal(both.length, 1);
  assert.equal(twin.files[both[0].file].path, "src/one.ts", "the copy is likelier than the shape, and a test comes after");
  assert.equal(both[0].kind, "copy");
  assert.equal(both[0].alts.length, 1);
  assert.equal(twin.files[both[0].alts[0].file].path, "src/two.test.ts");

  // Not repeated: different code, a short stretch, and code that is only alike in a few places.
  assert.deepEqual(find("src/f.ts", fnHash), []);
  assert.deepEqual(find("src/f.ts", fnLevel), []);
  assert.deepEqual(find("src/g.ts", "const rows = items.filter(Boolean).map((x) => x.id);\nconst out = rows.join(',');\nreturn out;\n"), []);
  const shortCommon = fnDate("a", "b", "-").split("\n").slice(0, 5).join("\n") + "\n}\n";
  assert.deepEqual(find("src/h.ts", shortCommon), [], "five lines of it are fewer than six");
  // An import block, the same everywhere, says nothing.
  const imports = Array.from({ length: 14 }, (_, i) => `import { thing${i}, other${i} } from "./module${i}";`).join("\n") + "\n";
  const withImports = new X.Corpus();
  withImports.add("src/x.ts", imports + fnHash);
  withImports.seal();
  assert.deepEqual(X.matchQuery(withImports, X.queryOf("src/y.ts", stream(imports + "export const b = 2;\n", "src/y.ts"))), []);
  assert.equal(stream(imports).n, 0);
  // With the code after it the block is found, and it starts at the code, not at the imports.
  const afterImports = X.matchQuery(withImports, X.queryOf("src/y.ts", stream(imports + fnHash, "src/y.ts")));
  assert.equal(afterImports.length, 1);
  assert.equal(withImports.lineAt(afterImports[0].file, afterImports[0].cs), 15);
  // A table of values, the same shape as another, is data.
  const table = (n) => `export const ROWS = [\n${Array.from({ length: 30 }, (_, i) => `  { id: ${i + n}, name: "row${i}", code: "x${i * n}", on: ${i % 2 === 0} },`).join("\n")}\n];\n`;
  const tables = new X.Corpus();
  tables.add("src/rows.ts", table(1));
  tables.seal();
  assert.deepEqual(X.matchQuery(tables, X.queryOf("src/rows2.ts", stream(table(7), "src/rows2.ts"))), []);
  assert.ok(X.isDataTable(stream(table(1)), 0, stream(table(1)).n));
  assert.equal(X.isDataTable(stream(fnHash), 0, stream(fnHash).n), false);
  // One kind of statement over and over is boilerplate too.
  const calls = (v) => Array.from({ length: 16 }, (_, i) => `server.handle(${v}${i}, async (input) => run(input.${v}));`).join("\n") + "\n";
  const regs = new X.Corpus();
  regs.add("src/regs.ts", calls("alpha"));
  regs.seal();
  assert.deepEqual(X.matchQuery(regs, X.queryOf("src/regs2.ts", stream(calls("beta"), "src/regs2.ts"))), []);
  assert.ok(X.isRepetitive(stream(calls("beta")), 0, stream(calls("beta")).n));
  // Half of a block repeats: the repeated half is found, and rated for itself, not for the block it sits in.
  const half = fnDate("x", "y", "-") + fnHash;
  const halfSrc = fnDate("x", "y", "-") + "\n" + fnTally("t", "u", "v");
  const lone = new X.Corpus();
  lone.add("src/a.ts", half);
  lone.seal();
  const partial = X.matchQuery(lone, X.queryOf("src/z.ts", stream(halfSrc, "src/z.ts")));
  assert.equal(partial.length, 1, "the repeated half is found");
  assert.equal(partial[0].similarity, 1, "and rated for itself, not for the block it sits in");
  assert.ok(partial[0].qe < stream(halfSrc).n * 0.7);
  // Thresholds can be tightened or loosened by the asker.
  assert.deepEqual(find("src/a.ts", fnDate("formatRange", "parts", "-"), { minTokens: 400 }), []);
  assert.deepEqual(find("src/a.ts", fnDate("formatRange", "parts", "-"), { minLines: 30 }), []);
  assert.deepEqual(find("src/a.ts", fnDate("formatRange", "parts", "-"), { drop: () => true }), []);
}
{
  // Two new blocks that repeat each other: found once, with the later one as the place, and never against themselves.
  const a = fnTally("tallyOwners", "bag", "key");
  const b = fnTally("tallyOwners2", "totals", "owner");
  const blocks = [...X.blocksOf("src/d.ts", stream(a, "src/d.ts"), [[1, 11]]), ...X.blocksOf("src/e.ts", stream(`export const x = 1;\n\n${b}`, "src/e.ts"), [[3, 13]])];
  assert.equal(blocks.length, 2);
  const mini = new X.Corpus();
  const index = blocks.map((blk) => mini.addStream(blk.path, blk.query.stream));
  mini.seal();
  const first = X.matchQuery(mini, blocks[0].query, { self: index[0] });
  assert.equal(first.length, 1);
  assert.equal(first[0].file, index[1]);
  assert.equal(first[0].kind, "shape");
  assert.deepEqual(X.matchQuery(mini, blocks[1].query, { self: index[1] }), [], "the pair is said once, from the earlier block");
  // One block that holds the same function twice, apart: the later copy repeats the earlier one.
  const twice = fnTally("one", "bag", "key") + "\nexport const mid = compute(0);\n\n" + fnTally("two", "sum", "who");
  const one = X.blocksOf("src/t.ts", stream(twice, "src/t.ts"), [[1, twice.split("\n").length]]);
  assert.equal(one.length, 1);
  const own = new X.Corpus();
  const at = own.addStream("src/t.ts", one[0].query.stream);
  own.seal();
  const within = X.matchQuery(own, one[0].query, { self: at });
  assert.equal(within.length, 1);
  assert.ok(within[0].cs >= within[0].qe, "the repeat lies after the stretch it repeats");
  // A block that only repeats a pattern against itself, overlapping, is not two copies.
  const solo = X.blocksOf("src/l.ts", stream(fnLevel, "src/l.ts"), [[1, fnLevel.split("\n").length]]);
  assert.equal(solo.length, 1);
  const soloIndex = new X.Corpus();
  const at2 = soloIndex.addStream("src/l.ts", solo[0].query.stream);
  soloIndex.seal();
  assert.deepEqual(X.matchQuery(soloIndex, solo[0].query, { self: at2 }), []);
}

// ── What the branch added ──
{
  const lines = (n, f = (i) => `const v${i} = compute(${i}, "x");`) => Array.from({ length: n }, (_, i) => f(i)).join("\n") + "\n";
  const body = fnDate("a", "b", "-");
  const file = `import x from "x";\n${lines(3)}\n${body}\nexport const t = 1;\n`; // the function is on lines 6 to 17
  const s = stream(file);
  // A run of six or more meaningful lines counts; fewer doesn't.
  assert.equal(X.blocksOf("a.ts", s, [[5, 18]]).length, 1);
  const found = X.blocksOf("a.ts", s, [[5, 18]])[0];
  assert.deepEqual([found.start, found.end], [6, 17], "from the first token to the last");
  assert.equal(X.blocksOf("a.ts", s, [[5, 8]]).length, 0, "three lines are not a run");
  assert.equal(X.blocksOf("a.ts", s, [[2, 4]]).length, 0);
  // Two changes with only blank lines, comments or a brace between are one run; a line of code between them splits them.
  const gapped = lines(8) + "\n// note\n" + lines(8, (i) => `const w${i} = other(${i}, "y");`);
  const g = stream(gapped);
  assert.equal(X.blocksOf("g.ts", g, [[1, 8], [11, 18]], 8).length, 1);
  const coded = lines(8) + 'keep(1);\n' + lines(8, (i) => `const w${i} = other(${i}, "y");`);
  assert.equal(X.blocksOf("g.ts", stream(coded), [[1, 8], [10, 17]], 8).length, 2);
  // A file's imports aren't in the run.
  const head = X.blocksOf("a.ts", s, [[1, 18]])[0];
  assert.equal(head.start, 2, "the import line is not part of the first block");
}
{
  // What `git diff -U0 -M` says: new, changed in two places, deleted, renamed with a change, renamed as it was.
  const diff = [
    "diff --git a/src/new.ts b/src/new.ts",
    "new file mode 100644",
    "index 0000000..1111111",
    "--- /dev/null",
    "+++ b/src/new.ts",
    "@@ -0,0 +1,3 @@",
    "+a",
    "+b",
    "+c",
    "diff --git a/src/mod.ts b/src/mod.ts",
    "index 1111111..2222222 100644",
    "--- a/src/mod.ts",
    "+++ b/src/mod.ts",
    "@@ -5,2 +5,4 @@ function ctx() {",
    "-x",
    "-y",
    "+p",
    "+q",
    "+r",
    "+s",
    "@@ -20 +22,0 @@",
    "-gone",
    "diff --git a/src/del.ts b/src/del.ts",
    "deleted file mode 100644",
    "index 1111111..0000000",
    "--- a/src/del.ts",
    "+++ /dev/null",
    "@@ -1,30 +0,0 @@",
    "-...",
    "diff --git a/src/a.ts b/src/b.ts",
    "similarity index 90%",
    "rename from src/a.ts",
    "rename to src/b.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/b.ts",
    "@@ -3 +3 @@",
    "-old +++ b/not-a-header",
    "+new",
    "diff --git a/src/c.ts b/src/d.ts",
    "similarity index 100%",
    "rename from src/c.ts",
    "rename to src/d.ts",
    "",
  ].join("\r\n");
  const files = X.parseBranchDiff(diff);
  assert.deepEqual(files.map((f) => [f.path, f.from, f.status, f.hunks.length]), [["src/new.ts", null, "A", 1], ["src/mod.ts", null, "M", 2], ["src/del.ts", null, "D", 1], ["src/b.ts", "src/a.ts", "R", 1], ["src/d.ts", "src/c.ts", "R", 0]]);
  assert.deepEqual(files[1].hunks, [{ oldStart: 5, oldCount: 2, newStart: 5, newCount: 4 }, { oldStart: 20, oldCount: 1, newStart: 22, newCount: 0 }]);
  const [, mod, del, ren] = files;
  // How many of the old lines it removed: the lines inside a hunk, or all of a deleted file's.
  assert.equal(X.removedIn(mod, 1, 4), 0);
  assert.equal(X.removedIn(mod, 4, 8), 2);
  assert.equal(X.removedIn(mod, 1, 30), 3);
  assert.equal(X.removedIn(del, 10, 20), 11);
  assert.equal(X.removedIn(ren, 1, 5), 1);
  assert.equal(X.removedIn(files[0], 1, 5), 0, "a new file removed nothing");
  // Where an old line is now, past what was added and removed above it.
  assert.equal(X.lineNow(mod, 4), 4);
  assert.equal(X.lineNow(mod, 7), 9);
  assert.equal(X.lineNow(mod, 25), 26);
  assert.equal(X.lineNow(undefined, 25), 25);
  assert.equal(X.lineNow({ path: "x", from: null, status: "M", hunks: [{ oldStart: 3, oldCount: 0, newStart: 4, newCount: 5 }] }, 3), 3, "an insertion after line 3 moves the lines after it");
  assert.equal(X.lineNow({ path: "x", from: null, status: "M", hunks: [{ oldStart: 3, oldCount: 0, newStart: 4, newCount: 5 }] }, 4), 9);
  assert.deepEqual(X.parseBranchDiff(""), []);
  assert.deepEqual(X.parseBranchDiff("Binary files a/x.png and b/x.png differ\n"), []);
}

// ── The words ──
{
  const m = (o) => ({
    id: "x",
    where: "repo",
    at: { path: "src/a.ts", start: 10, end: 31 },
    like: { path: "src/util/date.ts", start: 4, end: 25 },
    kind: "shape",
    similarity: 90,
    tokens: 120,
    lines: 20,
    others: 0,
    tests: false,
    atText: [],
    likeText: [],
    ...o,
  });
  assert.equal(X.placeText({ path: "a.ts", start: 3, end: 9 }), "a.ts:3-9");
  assert.equal(X.placeText({ path: "a.ts", start: 3, end: 3 }), "a.ts:3");
  assert.equal(X.twiceShipText(null), null);
  assert.equal(X.twiceShipText({ matches: [] }), null);
  assert.equal(X.twiceShipText({ matches: [m({ tests: true })] }), null, "a repeat between tests isn't said");
  assert.equal(X.twiceShipText({ matches: [m()] }), "New code repeating code already in the repo: 1 block (src/a.ts:10-31 like src/util/date.ts:4-25)");
  const many = [m(), m({ at: { path: "src/b.ts", start: 1, end: 9 }, like: { path: "src/q.ts", start: 5, end: 13 } }), m({ at: { path: "src/c.ts", start: 2, end: 9 }, like: { path: "src/r.ts", start: 5, end: 12 } })];
  assert.equal(X.twiceShipText({ matches: many }), "New code repeating code already in the repo: 3 blocks (src/a.ts:10-31 like src/util/date.ts:4-25, src/b.ts:1-9 like src/q.ts:5-13, …)");
  assert.equal(
    X.twiceShipText({ matches: [m({ where: "branch", like: { path: "src/e.ts", start: 3, end: 13 } })] }),
    "New code written twice in this branch: 1 block (src/a.ts:10-31 like src/e.ts:3-13)",
  );
  assert.match(X.twiceShipText({ matches: [m(), m({ where: "branch", like: { path: "src/e.ts", start: 3, end: 13 } })] }), /^New code repeating code already in the repo: 1 block \(.*\) and written twice in this branch: 1 block \(/);
  assert.ok(X.twiceShipText({ matches: Array.from({ length: 40 }, () => m()) }).length <= 400);
  // The note to the agent: one line for each, the way a reviewer would put it.
  assert.equal(X.tellText({ matches: [] }), null);
  assert.equal(X.tellText({ matches: [m({ tests: true })] }), null);
  const note = X.tellText({ matches: [m(), m({ where: "branch", at: { path: "src/d.ts", start: 1, end: 11 }, like: { path: "src/e.ts", start: 3, end: 13 } })] });
  assert.match(note, /^Faro compared the lines this branch adds with the code that was already in the repository\./);
  assert.ok(note.includes("- Reuse `src/util/date.ts:4-25` instead of the copy in `src/a.ts:10-31`, or say why both are needed."));
  assert.ok(note.includes("- `src/d.ts:1-11` and `src/e.ts:3-13` are written twice in this branch: write it once and use it from both, or say why both are needed."));
  assert.equal(X.tellText({ matches: Array.from({ length: 9 }, (_, i) => m({ at: { path: `src/${i}.ts`, start: 1, end: 9 } })) }).split("\n").length, 6, "five at most");
  assert.equal(X.signatureOf({ matches: [m()] }), X.signatureOf({ matches: [m(), m({ tests: true })] }), "tests don't make a new list");
  assert.notEqual(X.signatureOf({ matches: [m()] }), X.signatureOf({ matches: [m({ like: { path: "src/z.ts", start: 1, end: 9 } })] }));
  // Ranking: not tests first, then bigger and likelier.
  const ranked = X.rank([m({ tests: true, tokens: 900, id: "t" }), m({ tokens: 100, similarity: 80, id: "small" }), m({ tokens: 300, similarity: 100, id: "big" })]);
  assert.deepEqual(ranked.map((x) => x.id), ["big", "small", "t"]);
  // Snippets: set against the left, a few lines, long lines cut.
  assert.deepEqual(X.snippetOf(["", "    a", "      b", "", "    c", "    d"], 1, 6, 3), ["a", "  b"]);
  assert.deepEqual(X.snippetOf(["", "    a", "", "    c", "    d"], 1, 5, 4), ["a", "", "c", "d"]);
  assert.deepEqual(X.snippetOf(["x".repeat(200)], 1, 1, 6, 10), ["xxxxxxxxx…"]);
  assert.deepEqual(X.snippetOf(["\tindented", "\t\tmore"], 1, 2), ["indented", "  more"]);
  assert.deepEqual(X.snippetOf([], 1, 3), []);
  // The tool's answer.
  assert.match(X.similarText([], null), /^Nothing like this found in the repository\.$/);
  const answer = X.similarText([{ path: "src/util/date.ts", start: 4, end: 25, similarity: 93, kind: "shape", where: "repo", text: ["export function a() {", "  return 1;"] }, { path: "src/a.ts", start: 1, end: 9, similarity: 71, kind: "copy", where: "branch", text: [] }], "Partial.");
  assert.match(answer, /^2 places in this repository with code like this:\n1\. src\/util\/date\.ts:4-25: 93% alike, the same shape, names or values changed\n   \| export function a\(\) \{\n   \|   return 1;\n2\. src\/a\.ts:1-9: 71% alike, the same code \(new in this branch\)\n/);
  assert.match(answer, /Reuse it where it fits[^\n]*\nPartial\.$/);
  // The view, as the daemon sends it.
  const view = { matches: [m()], total: 1, partial: false, capped: false, ready: true, files: 4, base: "abc123def456", at: new Date().toISOString() };
  assert.deepEqual(C.twiceRead.output.parse(view), view);
  assert.equal(C.twiceRead.output.safeParse({ ...view, matches: Array.from({ length: 21 }, () => m()) }).success, false, "twenty at most");
  assert.equal(C.twiceRead.input.safeParse({ cwd: "" }).success, false);
  assert.equal(C.twiceTell.name, "faro.twice.tell");
  assert.deepEqual(X.emptyView("t"), { matches: [], total: 0, partial: false, capped: false, ready: true, files: 0, base: null, at: "t" });
  assert.equal(X.emptyView("t", false).ready, false);
  // Spanish for every string the screens use: the ones this file owns, and the few shared with other screens.
  const shared = new Set(["Tell the agent", "Told", "Show fewer", "Show all {n}"]);
  for (const file of ["client/twice.tsx", "client/settings-twice.tsx"]) {
    const text = await readFile(join(root, file), "utf8");
    for (const hit of text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) {
      const key = JSON.parse(`"${hit[1]}"`);
      assert.ok(key in ES || shared.has(key), `${file}: "${key}" has no Spanish`);
    }
  }
  for (const [en, es] of Object.entries(ES)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), `placeholders of "${en}"`);
}

// ── A repository: a branch adds code that repeats code ──
let git = null;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
  git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
} catch {
  console.log("twice: git not installed, repository part skipped");
}
if (git) {
  const S = await load("/server/twice.ts");
  const T = await load("/server/twice-tool.ts");
  const made = [];
  const repo = async (name = "faro-twice-") => {
    const dir = await mkdtemp(join(tmpdir(), name));
    made.push(dir);
    git(dir, "init", "-q", "-b", "main");
    return dir;
  };
  const put = async (dir, rel, body) => {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), body);
  };
  const lineOf = (text, needle) => text.split("\n").findIndex((l) => l.includes(needle)) + 1;
  // A line of the old code that holds a key: the first lines shown must not.
  const KEY = "sk-" + "ant-api03-" + "abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
  const OLD_DATE = `import { pad } from "./pad";\n\n// Dates.\n${fnDate("formatRange", "parts", "-", `  // legacy token ${KEY}\n`)}\nexport const LAST = 2;\n`;
  try {
    const dir = await repo();
    await put(dir, "src/util/date.ts", OLD_DATE);
    await put(dir, "src/old.ts", `export const VERSION = 1;\n\n${fnHash}\nexport const END = 2;\n`);
    await put(dir, "src/queue.ts", classQueue);
    await put(dir, "src/parse.ts", fnLevel);
    // Left out of the index: vendored, built, generated, minified, too big, binary, not source, and too small to matter.
    await put(dir, "node_modules/dep/index.js", fnDate("vendored", "v", "-"));
    await put(dir, "dist/bundle.js", fnDate("built", "v", "-"));
    await put(dir, "src/gen.ts", `// Code generated by a tool. DO NOT EDIT.\n${fnDate("generated", "v", "-")}`);
    await put(dir, "src/app.min.js", fnDate("minified", "v", "-"));
    await put(dir, "src/big.ts", "export const BIG = [\n" + '  "a long line of text to make this file bigger than the limit for source files",\n'.repeat(5000) + "];\n");
    await put(dir, "src/blob.ts", `export const b = 1;\n${"\u0000".repeat(300)}\n${fnDate("binary", "v", "-")}`);
    await put(dir, "src/tiny.ts", "export const t = 1;\n");
    await put(dir, "NOTES.md", fnDate("notes", "v", "-"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "feature");

    // Nothing added: nothing to say, and the index isn't even built.
    S.resetTwice();
    const quiet = await S.readTwice(dir, { wait: true });
    assert.equal(quiet.matches.length, 0);
    assert.equal(quiet.ready, true);
    assert.equal(quiet.partial, false);
    assert.equal(await S.twiceEvidence(dir), null);

    // The branch: a near-copy of formatRange in a file of its own (and two lines above the original); the same code moved from
    // one file to another; a new file that copies the queue; and two new files that repeat each other.
    await put(dir, "src/util/date.ts", `// Reviewed.\n// Twice.\n${OLD_DATE}`);
    const near = `import { pad } from "./pad";\n\n${fnDate("formatSpan", "days", "/")}\nexport type Other = number;\n`;
    await put(dir, "src/a.ts", near);
    await put(dir, "src/old.ts", `export const VERSION = 1;\n\nexport const END = 2;\n`);
    await put(dir, "src/new.ts", `import { x } from "./x";\n\n${fnHash}`);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "work");
    await put(dir, "src/c.ts", classQueue);
    await put(dir, "src/d.ts", fnTally("tallyOwners", "bag", "key"));
    await put(dir, "src/e.ts", `export const x = 1;\n\n${fnTally("sumWeights", "totals", "owner")}`);

    const view = await S.readTwice(dir, { wait: true });
    assert.equal(view.ready, true);
    assert.equal(view.partial, false);
    assert.equal(view.capped, false);
    assert.equal(view.files, 4, "date, old, queue and parse: the rest is left out");
    assert.match(view.base, /^[0-9a-f]{12}$/);
    const key = (m) => `${m.where} ${m.kind} ${m.at.path} ${m.like.path}`;
    assert.deepEqual(view.matches.map(key).sort(), ["branch shape src/d.ts src/e.ts", "repo copy src/c.ts src/queue.ts", "repo shape src/a.ts src/util/date.ts"]);
    assert.equal(view.total, 3);
    const shape = view.matches.find((m) => m.at.path === "src/a.ts");
    assert.equal(shape.at.start, lineOf(near, "export function formatSpan"));
    assert.equal(shape.at.end, lineOf(near, "return days.join") + 1);
    // The old place as it is now: past the two lines the branch added above it.
    const nowDate = await readFile(join(dir, "src/util/date.ts"), "utf8");
    assert.equal(shape.like.start, lineOf(nowDate, "export function formatRange"));
    assert.equal(shape.like.end, lineOf(nowDate, "return parts.join") + 1);
    assert.equal(shape.similarity, 100);
    assert.equal(shape.others, 0, "the vendored, built and generated copies are not places");
    assert.ok(shape.tokens >= 100 && shape.lines >= 10);
    // The first lines of each, with the key in the old code masked.
    assert.equal(shape.atText[0], "export function formatSpan(from: Date, to: Date): string {");
    assert.equal(shape.likeText[0], "export function formatRange(from: Date, to: Date): string {");
    assert.ok(shape.likeText.some((l) => l.includes("legacy token")), "the comment line is shown");
    assert.ok(!JSON.stringify(view).includes(KEY.slice(0, 20)), "no key in the answer");
    assert.ok(shape.likeText.some((l) => l.includes("[key]")));
    const copy = view.matches.find((m) => m.at.path === "src/c.ts");
    assert.equal(copy.similarity, 100);
    assert.deepEqual([copy.like.start, copy.like.end], [1, classQueue.trimEnd().split("\n").length]);
    const twin = view.matches.find((m) => m.where === "branch");
    assert.equal(twin.like.path, "src/e.ts");
    assert.equal(twin.like.start, 3);
    assert.ok(!view.matches.some((m) => m.at.path === "src/new.ts"), "code that moved from src/old.ts is not written twice");
    assert.ok(!view.matches.some((m) => m.like.path === "src/old.ts"));
    assert.ok(view.matches.every((m) => !m.tests));
    C.twiceRead.output.parse(view);

    // Kept until a changed file changes.
    assert.equal(await S.readTwice(dir, { wait: true }), view);
    await put(dir, "src/c.ts", classQueue + "\nexport const more = 1;\n");
    const next = await S.readTwice(dir, { wait: true });
    assert.notEqual(next, view);
    assert.equal(next.matches.length, 3);
    // A value changed in the copy: the same shape, no longer the same code.
    await put(dir, "src/c.ts", classQueue.replace("found.attempts += 1;", "found.attempts += 2;"));
    const changed = await S.readTwice(dir, { wait: true });
    assert.equal(changed.matches.find((m) => m.at.path === "src/c.ts").kind, "shape");
    // `fresh` reads again.
    assert.notEqual(await S.readTwice(dir, { wait: true, fresh: true }), changed);

    // Evidence for Checked by Faro.
    const evidence = await S.twiceEvidence(dir);
    assert.match(evidence, /^New code repeating code already in the repo: 2 blocks \(.*\) and written twice in this branch: 1 block \(src\/d\.ts:1-\d+ like src\/e\.ts:3-\d+\)$/);
    assert.ok(/src\/a\.ts:\d+-\d+ like src\/util\/date\.ts:\d+-\d+/.test(evidence) && /src\/c\.ts:1-\d+ like src\/queue\.ts:1-\d+/.test(evidence));

    // The card doesn't wait for the index: the first look says "not ready", then it is.
    S.resetTwice();
    const first = await S.readTwice(dir, { wait: false });
    assert.equal(first.ready, false);
    assert.equal(first.matches.length, 0);
    let again = first;
    for (let i = 0; i < 200 && !again.ready; i++) {
      await new Promise((r) => setTimeout(r, 50));
      again = await S.readTwice(dir, { wait: false });
    }
    assert.equal(again.ready, true);
    assert.equal(again.matches.length, 3);

    // ── For an agent ──
    S.resetTwice();
    const ask = await S.similarTo(dir, { code: fnDate("describeSpan", "labels", ".") });
    assert.equal(ask.problem, null);
    assert.equal(ask.note, null);
    assert.deepEqual(ask.found.map((f) => `${f.where} ${f.path}`), ["repo src/util/date.ts", "branch src/a.ts"]);
    assert.equal(ask.found[0].kind, "shape");
    assert.equal(ask.found[0].similarity, 100);
    assert.equal(ask.found[0].start, lineOf(nowDate, "export function formatRange"));
    assert.equal(ask.found[0].text.length, 3);
    assert.equal(ask.found[0].text[0], "export function formatRange(from: Date, to: Date): string {");
    assert.ok(ask.found[0].text.some((l) => l.includes("[key]")) && !ask.found[0].text.join("").includes(KEY.slice(0, 20)));
    // A range of the repository's own code: the other places, never itself.
    const own = await S.similarTo(dir, { path: "src/util/date.ts", startLine: lineOf(nowDate, "export function formatRange"), endLine: lineOf(nowDate, "return parts.join") + 1 });
    assert.deepEqual(own.found.map((f) => f.path), ["src/a.ts"]);
    const ownBranch = await S.similarTo(dir, { path: "src/a.ts", startLine: 3, endLine: 15 });
    assert.deepEqual(ownBranch.found.map((f) => f.path), ["src/util/date.ts"]);
    // Nothing like it, too little, and what can't be read.
    const unrelated = `export function weirdShape(n: number): number[] {
  const seen = new Set<number>();
  let cur = n;
  while (cur !== 1 && !seen.has(cur)) {
    seen.add(cur);
    cur = cur % 2 === 0 ? cur / 2 : cur * 3 + 1;
  }
  return [...seen];
}
`;
    const none = await S.similarTo(dir, { code: unrelated });
    assert.deepEqual(none, { found: [], note: null, problem: null });
    assert.equal((await T.similarTool({ enabled: async () => true, similar: S.similarTo }).execute({ code: unrelated }, { agent: { cwd: dir } })).text, "Nothing like this found in the repository.");
    assert.equal((await S.similarTo(dir, { code: "const a = 1;" })).problem, "Too little to compare: send about six lines or more.");
    assert.match((await S.similarTo(dir, {})).problem, /Send either `code` or a `path`/);
    assert.equal((await S.similarTo(dir, { path: "src/nope.ts", startLine: 1, endLine: 9 })).problem, "Couldn't read src/nope.ts here.");
    assert.equal((await S.similarTo(dir, { path: "../outside.ts", startLine: 1, endLine: 9 })).problem, "Couldn't read ../outside.ts here.");
    assert.equal((await S.similarTo(dir, { path: "NOTES.md", startLine: 1, endLine: 9 })).problem, "Faro doesn't read this kind of file.");
    assert.match((await S.similarTo(dir, { path: "src/a.ts", startLine: 9, endLine: 3 })).problem, /must be line numbers/);
    assert.match((await S.similarTo("relative/dir", { code: fnHash })).problem, /isn't a git project/);
    const plain = await mkdtemp(join(tmpdir(), "faro-twice-plain-"));
    made.push(plain);
    assert.match((await S.similarTo(plain, { code: fnHash })).problem, /isn't a git project/);
    assert.equal((await S.readTwice(plain, { wait: true })).matches.length, 0);
    assert.equal((await S.readTwice("relative/folder", { wait: true })).matches.length, 0);

    // The tool itself: the text, turned off, and a secret in an answer.
    const tool = T.similarTool({ enabled: async () => true, similar: S.similarTo });
    assert.equal(tool.name, "faro_similar_code");
    const said = await tool.execute({ code: fnDate("describeSpan", "labels", ".") }, { agent: { cwd: dir } });
    assert.match(said.text, /^2 places in this repository with code like this:\n1\. src\/util\/date\.ts:\d+-\d+: 100% alike, the same shape, names or values changed\n/);
    assert.ok(!said.text.includes(KEY.slice(0, 20)));
    assert.ok(said.text.includes("[key]"));
    const off = await T.similarTool({ enabled: async () => false, similar: S.similarTo }).execute({ code: fnHash }, { agent: { cwd: dir } });
    assert.equal(off.text, "The similar-code search is turned off in Faro's settings.");
    const leaky = await T.similarTool({ enabled: async () => true, similar: async () => ({ found: [{ path: "a.ts", start: 1, end: 9, similarity: 90, kind: "copy", where: "repo", text: [`const k = "${KEY}";`] }], note: null, problem: null }) }).execute({ code: fnHash }, { agent: { cwd: dir } });
    assert.ok(!leaky.text.includes(KEY.slice(0, 20)));
    const broken = await T.similarTool({ enabled: async () => true, similar: async () => { throw new Error("boom"); } }).execute({ code: fnHash }, { agent: { cwd: dir } });
    assert.deepEqual(broken, { isError: true, text: "Couldn't search this repository." });
    assert.equal((await T.similarTool({ enabled: async () => true, similar: async () => ({ found: [], note: null, problem: "Too little to compare: send about six lines or more." }) }).execute({ code: "x" }, { agent: { cwd: dir } })).text, "Too little to compare: send about six lines or more.");
    assert.match(T.TWICE_NOTE, /^- `faro_similar_code`/);
    assert.equal(T.TWICE_NOTE.includes("\n"), false);

    // The registration: who gets the tool, and "Tell the agent" once for each list.
    const handlers = new Map();
    const wire = S.registerTwice({ handle: (rpc, fn) => handlers.set(rpc.name, fn) }, { values: async () => ({ twiceTool: true }) });
    assert.deepEqual([...handlers.keys()].sort(), ["faro.twice.read", "faro.twice.tell"]);
    assert.equal(wire.tools()[0].name, "faro_similar_code");
    assert.equal(await wire.wants({ cwd: dir, role: undefined, kind: null }), true);
    assert.equal(await wire.wants({ cwd: dir, role: undefined, kind: "explore" }), false);
    assert.equal(await wire.wants({ cwd: dir, role: undefined, kind: "quick" }), false);
    assert.equal(await wire.wants({ cwd: dir, role: "critic", kind: null }), false);
    assert.equal(await wire.wants({ cwd: plain, role: undefined, kind: null }), false);
    assert.equal(await wire.wants({ cwd: "relative", role: undefined, kind: null }), false);
    assert.equal(await wire.wants({ cwd: "", role: undefined, kind: null }), false);
    const read = await handlers.get("faro.twice.read")({ cwd: dir });
    C.twiceRead.output.parse(read);
    assert.equal(read.ready, true, "the index was built by the tool above");
    assert.equal(read.matches.length, 3);
    const agents = new Map();
    const fake = (id, status) => {
      const meta = {};
      const sent = [];
      agents.set(id, { meta, sent, status });
      return { meta, sent };
    };
    const paseo = {
      agents: {
        ref: (id) => ({
          refresh: async () => undefined,
          current: () => (agents.has(id) ? { status: agents.get(id).status, metadata: agents.get(id).meta } : null),
          send: async (text) => void agents.get(id).sent.push(text),
          setMetadata: async (patch) => void Object.assign(agents.get(id).meta, patch),
        }),
      },
    };
    const tellRpc = handlers.get("faro.twice.tell");
    const idle = fake("lead", "idle");
    const told = await tellRpc({ cwd: dir, agentId: "lead" }, { paseo });
    assert.deepEqual(told, { ok: true, queued: false, message: "Sent to the agent." });
    assert.equal(idle.sent.length, 1);
    assert.match(idle.sent[0], /^Faro compared the lines this branch adds with the code that was already in the repository\./);
    assert.match(idle.sent[0], /- Reuse `src\/util\/date\.ts:\d+-\d+` instead of the copy in `src\/a\.ts:\d+-\d+`, or say why both are needed\./);
    assert.match(idle.sent[0], /- Reuse `src\/queue\.ts:1-\d+` instead of the copy in `src\/c\.ts:1-\d+`/);
    assert.ok(!idle.sent[0].includes(KEY.slice(0, 20)));
    assert.ok(typeof idle.meta["faro.twice.told"] === "string");
    // The same list is not sent twice; a new one is.
    assert.deepEqual(await tellRpc({ cwd: dir, agentId: "lead" }, { paseo }), { ok: true, queued: false, message: "The agent already has this list." });
    assert.equal(idle.sent.length, 1);
    await put(dir, "src/f.ts", fnDate("describeSpan", "labels", "."));
    assert.equal((await tellRpc({ cwd: dir, agentId: "lead" }, { paseo })).message, "Sent to the agent.");
    assert.equal(idle.sent.length, 2);
    // A working agent gets it at the end of its turn.
    const working = fake("busy", "running");
    const queued = await tellRpc({ cwd: dir, agentId: "busy" }, { paseo });
    assert.equal(queued.ok, true);
    assert.equal(queued.queued, true);
    assert.equal(queued.message, "Queued for when the turn ends.");
    assert.equal(working.sent.length, 0);
    assert.equal((await tellRpc({ cwd: dir, agentId: "gone" }, { paseo })).message, "That agent is gone.");
    // Nothing to say when nothing repeats.
    const calm = await repo("faro-twice-calm-");
    await put(calm, "src/a.ts", classQueue);
    git(calm, "add", "-A");
    git(calm, "commit", "-q", "-m", "base");
    git(calm, "checkout", "-q", "-b", "feature");
    await put(calm, "src/b.ts", fnHash);
    fake("calm", "idle");
    assert.deepEqual(await tellRpc({ cwd: calm, agentId: "calm" }, { paseo }), { ok: false, message: "Nothing to send: no new code repeats old code.", queued: false });
    assert.equal((await S.readTwice(calm, { wait: true })).matches.length, 0);
  } finally {
    for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }

  // No default branch to fork from: the last commit is the old code, and what isn't committed is the new.
  const made2 = [];
  try {
    const solo = await mkdtemp(join(tmpdir(), "faro-twice-solo-"));
    made2.push(solo);
    git(solo, "init", "-q", "-b", "trunk");
    await put(solo, "a.ts", classQueue);
    git(solo, "add", "-A");
    git(solo, "commit", "-q", "-m", "first");
    await put(solo, "b.ts", classQueue.replace(/RetryQueue/g, "Other"));
    const view = await S.readTwice(solo, { wait: true });
    assert.deepEqual(view.matches.map((m) => `${m.at.path} ${m.like.path} ${m.kind}`), ["b.ts a.ts shape"]);
    // A repository with no commit yet has nothing to compare with.
    const bare = await mkdtemp(join(tmpdir(), "faro-twice-bare-"));
    made2.push(bare);
    git(bare, "init", "-q", "-b", "main");
    await put(bare, "a.ts", classQueue);
    assert.equal((await S.readTwice(bare, { wait: true })).matches.length, 0);
    assert.equal((await S.similarTo(bare, { code: classQueue })).problem, "This folder isn't a git project with a commit.");
  } finally {
    for (const dir of made2) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}
console.log("twice: ok");
