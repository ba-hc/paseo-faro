import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const H = await load("/shared/hardchecks.ts");
const R = await load("/shared/ripple.ts");

// A one-hunk diff of one file: the removed and added lines, as `git diff --unified=0` writes them.
const hunk = (path, removed, added, { old = 10, now = 10 } = {}) =>
  [`diff --git a/${path} b/${path}`, "index 1111111..2222222", `--- a/${path}`, `+++ b/${path}`, `@@ -${old},${removed.length} +${now},${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n") + "\n";
const files = (...parts) => H.parseDiff(parts.join(""));
const how = (symbols) => symbols.map((s) => `${s.owner ? s.owner + "." : ""}${s.name}: ${R.howWords(s.how)}`);

// ── TypeScript and JavaScript, from the changed lines ──
{
  // Removed: a definition in the removed lines, none of the name added anywhere.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/user.ts", ["export function loadUser(id: string) {"], [])))), ["loadUser: removed"]);
  // Renamed: same file, same parameter list.
  const renamed = R.changedSymbols(files(hunk("src/user.ts", ["export async function loadUser(id: string, opts?: Opts) {"], ["export async function fetchUser(id: string, opts?: Opts) {"])));
  assert.deepEqual(how(renamed), ["loadUser: renamed to fetchUser"]);
  assert.deepEqual(renamed[0].how, { kind: "renamed", to: "fetchUser" });
  // A parameter went away.
  const fewer = R.changedSymbols(files(hunk("src/config.ts", ["export function parseConfig(path: string, opts: Opts) {"], ["export function parseConfig(path: string) {"])));
  assert.deepEqual(how(fewer), ["parseConfig: one parameter fewer"]);
  assert.deepEqual(fewer[0].shape, { required: 1, total: 1 });
  // A required parameter came.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/config.ts", ["export function parseConfig(path: string) {"], ["export function parseConfig(path: string, strict: boolean, mode: Mode) {"])))), ["parseConfig: 2 more required parameters"]);
  // A parameter that has a default, or is optional, is not a break. Neither is a change of types or a body.
  assert.deepEqual(R.changedSymbols(files(hunk("src/config.ts", ["export function parseConfig(path: string) {"], ["export function parseConfig(path: string, opts: Opts = {}) {"]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("src/config.ts", ["export function parseConfig(path: string) {"], ["export function parseConfig(path: string, opts?: Opts) {"]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("src/config.ts", ["export function parseConfig(path: string) {"], ["export function parseConfig(path: string, ...more: string[]) {"]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("src/config.ts", ["export function parseConfig(path: string): Config {"], ["export function parseConfig(file: Path): Config | null {"]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("src/config.ts", ["  return read(path);"], ["  return readSync(path);"]))), []);
  // Arrow functions, with generics and a function-typed parameter whose own `=` and `,` are not the list's.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export const pick = <T,>(items: T[], by: (a: T, b: T) => number, n = 2) => {"], ["export const pick = <T,>(items: T[]) => {"])))), ["pick: 2 parameters fewer"]);
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export const pick = (items: Map<string, number>, by: (a: string, b: string) => number) => {"], ["export const pick = (items: Map<string, number>, by: (a: string, b: string) => number, n: number) => {"])))[0].how, { kind: "more", n: 1 });
  // `x => ...` takes one; a value that is not a function is not a definition at all.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export const double = x => x * 2;"], ["export const double = (x, y) => x * y;"])))), ["double: one more required parameter"]);
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export const LIMIT = 5;", "export const area = (width * height) * 2;"], []))), []);
  // `export default function name`, a class, `declare`, a generator.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export default function main(a, b) {", "export class Store {", "export function* ids() {"], [])))), ["main: removed", "Store: removed", "ids: removed"]);
  // An anonymous default export has no name to look for.
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export default function (a, b) {", "export default class extends Base {"], []))), []);
  // Not public: not exported, or indented.
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["function helper(a) {", "  export function inner(a) {", "const x = (a) => a;"], []))), []);
  // A destructured parameter is one parameter; `this` is not one.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export function f(this: Ctx, { a, b }: Opts, c) {"], ["export function f({ a, b }: Opts) {"])))), ["f: one parameter fewer"]);
  // Rest taken away from a list that accepted any number is a change we can't count.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export function f(a, ...rest) {"], ["export function f(a) {"])))), ["f: its parameters changed"]);
  // Other extensions are read the same way; other files are not read at all.
  for (const ext of ["js", "jsx", "mjs", "cjs", "tsx", "mts"]) assert.equal(R.changedSymbols(files(hunk(`src/a.${ext}`, ["export function f(a, b) {"], []))).length, 1, ext);
  assert.deepEqual(R.changedSymbols(files(hunk("docs/a.md", ["export function f(a, b) {"], []))), []);
  // Test files are not a public API.
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.test.ts", ["export function helper(a, b) {"], []), hunk("tests/util.ts", ["export function helper(a, b) {"], []))), []);
}

// ── A signature over several lines ──
{
  // Rewritten whole: readable from the diff.
  const rewrite = files(hunk("src/a.ts", ["export function send(", "  to: string,", "  body: string,", "  retries: number,", ") {"], ["export function send(to: string, body: string) {"]));
  assert.deepEqual(how(R.changedSymbols(rewrite)), ["send: one parameter fewer"]);
  // Reformatted onto several lines: the same parameters, nothing changed.
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export function send(to: string, body: string) {"], ["export function send(", "  to: string,", "  body: string,", ") {"]))), []);
  // Only the head moved and the rest is not in the diff: can't be read, so it is "changed", not guessed.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export function send(to: string,"], ["export function send(to: string, body: string,"])))), ["send: its parameters changed"]);
  // ...but the same line moved is nothing.
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export function send("], ["export function send("]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export function send("], ["export async function send("]))), []);
  // A rename whose parameters are over lines nobody changed still has the same line after the name.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export function send("], ["export function deliver("])))), ["send: renamed to deliver"]);

  // With the whole file before and after, a parameter taken from the middle of a list is found, though the
  // line with the name did not change at all.
  const before = ["import x from 'x';", "", "export function send(", "  to: string,", "  body: string,", "  retries: number,", ") {", "  return 1;", "}", ""].join("\n");
  const after = ["import x from 'x';", "", "export function send(", "  to: string,", "  body: string,", ") {", "  return 1;", "}", ""].join("\n");
  const diff = files(hunk("src/a.ts", ["  retries: number,"], [], { old: 6, now: 5 }));
  assert.deepEqual(R.changedSymbols(diff), []); // from the changed lines alone it can't be seen
  const seen = R.changedSymbols(diff, new Map([["src/a.ts", { before, after }]]));
  assert.deepEqual(how(seen), ["send: one parameter fewer"]);
  // Comments between parameters don't count as any.
  const noisy = ["export function send(", "  to: string, // who", "  /* the text, maybe a, b */ body: string,", ") {}"].join("\n");
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["x"], ["y"])), new Map([["src/a.ts", { before: noisy, after: noisy }]])), []);
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["x"], ["y"])), new Map([["src/a.ts", { before: noisy, after: "export function send(to: string) {}" }]]))), ["send: one parameter fewer"]);
  // A new file is all additions; a deleted one is all removals.
  const created = files("diff --git a/src/n.ts b/src/n.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/n.ts\n@@ -0,0 +1,1 @@\n+export function made(a) {}\n");
  assert.deepEqual(R.changedSymbols(created), []);
  const deleted = files("diff --git a/src/d.ts b/src/d.ts\ndeleted file mode 100644\n--- a/src/d.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-export function gone(a) {}\n-export class Gone {}\n");
  assert.deepEqual(how(R.changedSymbols(deleted)), ["gone: removed", "Gone: removed"]);
}

// ── Overloads, moves and renames among several ──
{
  // TypeScript overloads count as one: a call that any of them accepts is accepted.
  const over = ["export function f(a: string): string;", "export function f(a: string, b: number): string;", "export function f(a: any, b?: any) {"];
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", over, over))), []);
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", over, ["export function f(a: string): string;", "export function f(a: any) {"])))), ["f: one parameter fewer"]);
  // A function that moved to another file with its parameters is not removed; with fewer of them it is changed there.
  const moved = files(hunk("src/a.ts", ["export function util(a, b) {"], []), hunk("src/b.ts", [], ["export function util(a, b) {"], { old: 0, now: 1 }));
  assert.deepEqual(R.changedSymbols(moved), []);
  const movedAndCut = R.changedSymbols(files(hunk("src/a.ts", ["export function util(a, b) {"], []), hunk("src/b.ts", [], ["export function util(a) {"], { old: 0, now: 1 })));
  assert.deepEqual(how(movedAndCut), ["util: one parameter fewer"]);
  assert.equal(movedAndCut[0].path, "src/b.ts");
  // Two renames in one file with the same parameters are paired by how alike the names are, not by order.
  const pairs = R.changedSymbols(files(hunk("src/a.ts", ["export function getUser(req, res) {", "export function getPost(req, res) {"], ["export function fetchPost(req, res) {", "export function fetchUser(req, res) {"])));
  assert.deepEqual(how(pairs), ["getUser: renamed to fetchUser", "getPost: renamed to fetchPost"]);
  // An old name kept as an alias, or re-exported from where it moved, still resolves: not gone, not renamed.
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export function loadUser(id) {"], ["export function fetchUser(id) {", "/** @deprecated */", "export const loadUser = fetchUser;"]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export function loadUser(id) {"], ["export function fetchUser(id) {", "export { fetchUser as loadUser };"]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("src/a.ts", ["export function util(a) {"], []), hunk("src/index.ts", [], ["export { util } from './b';"]))), []);
  assert.deepEqual(R.changedSymbols(files(hunk("app/a.py", ["def load_user(uid):"], ["def fetch_user(uid):", "load_user = fetch_user"]))), []);
  // ...but a line that only uses the name is not an alias.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export function loadUser(id) {"], ["export function fetchUser(id) {", "export const user = loadUser(1);"])))), ["loadUser: renamed to fetchUser"]);
  // A removal and a new function with other parameters are two things: the old one is just gone.
  assert.deepEqual(how(R.changedSymbols(files(hunk("src/a.ts", ["export function oldOne(a) {"], ["export function newOne(a, b) {"])))), ["oldOne: removed"]);
}

// ── Python ──
{
  const py = (removed, added) => how(R.changedSymbols(files(hunk("app/config.py", removed, added))));
  assert.deepEqual(py(["def load(path, opts):"], ["def load(path):"]), ["load: one parameter fewer"]);
  assert.deepEqual(py(["def load(path):"], ["def load(path, strict, mode=None):"]), ["load: one more required parameter"]);
  // A default is not a break; neither is `*args` or a keyword-only default.
  assert.deepEqual(py(["def load(path):"], ["def load(path, opts=None, *args, flag: bool = False, **kw):"]), []);
  assert.deepEqual(py(["async def load(path: str, opts: Dict[str, int] = {}) -> X:"], ["async def load(path: str, opts: Dict[str, int] = {}) -> Y:"]), []);
  // Commas inside brackets and strings belong to one parameter.
  assert.deepEqual(py(["def load(path, sep=\", \", pairs: Dict[str, Tuple[int, int]] = {}):"], ["def load(path, sep=\", \"):"]), ["load: one parameter fewer"]);
  assert.deepEqual(py(["def load(path, *, strict):"], ["def load(path, *, strict, mode):"]), ["load: one more required parameter"]);
  // Gone, renamed, classes; private names are not public.
  assert.deepEqual(py(["def load(path):", "class Loader(Base):", "def _helper(a):", "class _Inner:"], []), ["load: removed", "Loader: removed"]);
  assert.deepEqual(py(["def load_user(uid):"], ["def fetch_user(uid):"]), ["load_user: renamed to fetch_user"]);
  assert.deepEqual(py(["class Loader(Base):"], ["class Fetcher(Base):"]), ["Loader: renamed to Fetcher"]);
  // Indented defs are methods and nested functions.
  assert.deepEqual(py(["    def load(self, path):", "  def inner(a):"], []), []);
  // A signature over lines.
  assert.deepEqual(py(["def load(", "    path,", "    opts,", "):"], ["def load(path):"]), ["load: one parameter fewer"]);
  // A comment line inside a list: its commas are not parameters.
  assert.deepEqual(py(["def load(", "    path,  # a, b, c", "    opts,", "):"], ["def load(path, opts):"]), []);
}

// ── Go ──
{
  const go = (removed, added) => how(R.changedSymbols(files(hunk("pkg/config/load.go", removed, added))));
  assert.deepEqual(go(["func Parse(path string, opts Options) (*Config, error) {"], ["func Parse(path string) (*Config, error) {"]), ["Parse: one parameter fewer"]);
  // `a, b int` is two parameters.
  assert.deepEqual(go(["func Add(a, b int) int {"], ["func Add(a, b, c int) int {"]), ["Add: one more required parameter"]);
  // A variadic one is optional.
  assert.deepEqual(go(["func Log(msg string) {"], ["func Log(msg string, args ...any) {"]), []);
  // Methods carry their type; the receiver is not a parameter.
  const method = R.changedSymbols(files(hunk("pkg/server.go", ["func (s *Server) Handle(w http.ResponseWriter, r *http.Request) {"], ["func (s *Server) Handle(w http.ResponseWriter) {"])));
  assert.deepEqual(how(method), ["Server.Handle: one parameter fewer"]);
  assert.equal(method[0].name, "Handle");
  assert.equal(method[0].owner, "Server");
  assert.deepEqual(how(R.changedSymbols(files(hunk("pkg/server.go", ["func (Server) Close() error {"], [])))), ["Server.Close: removed"]);
  // Only exported names, and generics are skipped over.
  assert.deepEqual(go(["func parse(path string, opts Options) {", "func (s *Server) handle(w int) {"], []), []);
  assert.deepEqual(go(["func Map[T, U any](xs []T, f func(T) U) []U {"], ["func Map[T, U any](xs []T) []U {"]), ["Map: one parameter fewer"]);
  assert.deepEqual(go(["func Open(path string) {"], ["func Open(path string, flags int) {"]), ["Open: one more required parameter"]);
}

// ── Rust ──
{
  const rs = (removed, added) => how(R.changedSymbols(files(hunk("src/config.rs", removed, added))));
  assert.deepEqual(rs(["pub fn load(path: &str, opts: &Opts) -> Config {"], ["pub fn load(path: &str) -> Config {"]), ["load: one parameter fewer"]);
  assert.deepEqual(rs(["pub async fn load<'a>(path: &'a str) -> Config {"], ["pub async fn load<'a>(path: &'a str, strict: bool) -> Config {"]), ["load: one more required parameter"]);
  assert.deepEqual(rs(["pub fn run<T: Fn(i32) -> i32>(f: T, n: usize) {"], ["pub fn run<T: Fn(i32) -> i32>(f: T) {"]), ["run: one parameter fewer"]);
  assert.deepEqual(rs(["pub(crate) fn load(path: &str) -> Config {", "fn private(a: i32) {", "    pub fn method(&self, a: i32) {"], []), ["load: removed"]);
  assert.deepEqual(rs(["pub fn load(path: &str) -> Config {"], ["pub fn read(path: &str) -> Config {"]), ["load: renamed to read"]);
}

// ── What is found by the search ──
{
  assert.deepEqual(R.parseGrep("src/a.ts\0 12\0    parseConfig(p, o);\r\nsrc/b:c.ts\0 4\0x\n".replace(/ (\d)/g, "$1")), [
    { path: "src/a.ts", line: 12, text: "    parseConfig(p, o);" },
    { path: "src/b:c.ts", line: 4, text: "x" },
  ]);
  assert.deepEqual(R.parseGrep(""), []);

  const sym = (extra = {}) => ({ name: "parseConfig", owner: null, lang: "ts", how: { kind: "fewer", n: 1 }, shape: { required: 1, total: 1 }, ...extra });
  const hit = (path, line, text) => ({ path, line, text });
  const none = new Map();

  // The definition of the name elsewhere, comments and strings are not uses; the rest are.
  const uses = R.staleUses(
    sym({ how: { kind: "removed" }, shape: null }),
    [
      hit("src/a.ts", 3, "import { parseConfig } from './config';"),
      hit("src/a.ts", 9, "  const c = parseConfig(path, opts);"),
      hit("src/b.ts", 1, "// parseConfig reads the file"),
      hit("src/b.ts", 2, " * see parseConfig"),
      hit("src/b.ts", 3, "log('parseConfig failed');"),
      hit("src/b.ts", 4, 'const msg = "call parseConfig(path) first";'),
      hit("src/b.ts", 5, "run(); // then parseConfig()"),
      hit("src/c.ts", 7, "export function parseConfig(other: string) {"),
      hit("src/d.ts", 2, "const parseConfigs = 1;"),
      hit("src/d.ts", 3, "const my_parseConfig = 1;"),
      hit("src/d.ts", 4, "x.parseConfig(a);"),
    ],
    none,
  );
  assert.deepEqual(uses.list.map((u) => `${u.path}:${u.line}`), ["src/a.ts:3", "src/a.ts:9", "src/d.ts:4"]);
  assert.equal(uses.total, 3);
  assert.equal(uses.files, 2);
  assert.equal(uses.list[1].text, "const c = parseConfig(path, opts);");

  // A file the diff touched counts for the lines the diff did not write.
  const touched = new Map([["src/a.ts", new Set([9])]]);
  assert.deepEqual(R.staleUses(sym({ how: { kind: "removed" }, shape: null }), [hit("src/a.ts", 3, "import { parseConfig } from './config';"), hit("src/a.ts", 9, "  parseConfig(path);")], touched).list.map((u) => u.line), [3]);

  // For a changed list, a call that already fits is fine, one that doesn't is not, and imports count only where nothing else does.
  const shaped = R.staleUses(
    sym(),
    [
      hit("src/a.ts", 1, "import { parseConfig } from './config';"),
      hit("src/a.ts", 5, "parseConfig(path, opts);"),
      hit("src/b.ts", 1, "import { parseConfig } from './config';"),
      hit("src/b.ts", 5, "parseConfig(path);"),
      hit("src/c.ts", 1, "export { parseConfig } from './config';"),
      hit("src/d.ts", 4, "items.map(parseConfig);"),
      hit("src/e.ts", 2, "const x = parseConfig(...args);"),
      hit("src/e.ts", 3, "const y = parseConfig(make(a, b), [1, 2],"),
      hit("src/e.ts", 4, "const z = parseConfig(`a, b`, 'c');"),
    ],
    none,
  );
  assert.deepEqual(shaped.list.map((u) => `${u.path}:${u.line}`), ["src/a.ts:5", "src/c.ts:1", "src/d.ts:4", "src/e.ts:2", "src/e.ts:3", "src/e.ts:4"]);
  // More required parameters: a call with too few arguments is the stale one.
  const more = R.staleUses(sym({ how: { kind: "more", n: 1 }, shape: { required: 2, total: 2 } }), [hit("a.ts", 1, "parseConfig(path)"), hit("a.ts", 2, "parseConfig(path, strict)"), hit("a.ts", 3, "parseConfig(path, strict, extra)")], none);
  assert.deepEqual(more.list.map((u) => u.line), [1, 3]);
  // A list that took any number: a call with any number is fine.
  assert.equal(R.staleUses(sym({ shape: { required: 1, total: null } }), [hit("a.ts", 1, "parseConfig(a, b, c, d)")], none).total, 0);

  // A common name is a use only where it is called.
  const generic = R.staleUses(sym({ name: "get", how: { kind: "removed" }, shape: null }), [hit("a.ts", 1, "import { get } from './x';"), hit("a.ts", 2, "const get = 5;"), hit("a.ts", 3, "get(url);")], none);
  assert.deepEqual(generic.list.map((u) => u.line), [3]);

  // Other languages' files are other functions. Generated code and build output are not the project's.
  assert.equal(R.staleUses(sym(), [hit("a.py", 1, "parseConfig(a, b)"), hit("dist/a.js", 1, "parseConfig(a, b)"), hit("node_modules/x/a.js", 1, "parseConfig(a, b)"), hit("a.min.js", 1, "parseConfig(a, b)"), hit("a.vue", 1, "parseConfig(a, b)")], none).list.map((u) => u.path).join(), "a.vue");

  // A key in a line of someone's code is masked in what is listed.
  const key = "sk-" + "ant-api03-" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";
  const masked = R.staleUses(sym(), [hit("src/a.ts", 3, `parseConfig("${key}", opts);`)], none);
  assert.equal(masked.total, 1);
  assert.doesNotMatch(masked.list[0].text, /A1b2C3d4E5f6G7h8I9j0/);

  // Tests are listed after the code, and no more than 20 are listed, with the total.
  const many = Array.from({ length: 30 }, (_, i) => hit(`src/f${String(i).padStart(2, "0")}.ts`, 1, "parseConfig(a, b);"));
  const capped = R.staleUses(sym(), [hit("a.test.ts", 1, "parseConfig(a, b);"), ...many], none);
  assert.equal(capped.total, 31);
  assert.equal(capped.files, 31);
  assert.equal(capped.list.length, 20);
  assert.equal(capped.list[0].path, "src/f00.ts");
  assert.equal(R.staleUses(sym(), [hit("a.test.ts", 1, "parseConfig(a, b);"), hit("src/z.ts", 1, "parseConfig(a, b);")], none).list[0].path, "src/z.ts");

  // Python: a `#` comment, `def` of the same name, an import; Go: only calls on a value for a method.
  const py = R.staleUses({ name: "read_config", owner: null, lang: "py", how: { kind: "removed" }, shape: null }, [hit("a.py", 1, "from config import read_config"), hit("a.py", 2, "x = read_config(p)  # read_config it"), hit("a.py", 3, "# read_config later"), hit("a.py", 4, "def read_config(p):"), hit("a.py", 5, "print('read_config')")], none);
  assert.deepEqual(py.list.map((u) => u.line), [1, 2]);
  const goHits = [hit("a.go", 1, "s.Handle(w, r)"), hit("a.go", 2, "func (s *Server) Handle(w int) {"), hit("a.go", 3, "Handle(w, r)"), hit("a.go", 4, "// Handle serves"), hit("a.go", 5, "srv.Handle(w)")];
  const method = R.staleUses({ name: "Handle", owner: "Server", lang: "go", how: { kind: "fewer", n: 1 }, shape: { required: 1, total: 1 } }, goHits, none);
  assert.deepEqual(method.list.map((u) => u.line), [1]);
}

// ── What is said ──
{
  const view = {
    symbols: [
      { name: "parseConfig", owner: null, path: "src/config.ts", how: { kind: "fewer", n: 1 }, uses: { total: 7, files: 4, list: [{ path: "src/a.ts", line: 12, text: "parseConfig(p, o)" }, { path: "src/b.ts", line: 3, text: "parseConfig(p, o)" }] } },
      { name: "loadUser", owner: null, path: "src/user.ts", how: { kind: "renamed", to: "fetchUser" }, uses: { total: 0, files: 0, list: [] } },
      { name: "Handle", owner: "Server", path: "a.go", how: { kind: "removed" }, uses: null },
    ],
    more: 0,
    at: "now",
  };
  const text = R.rippleText(view);
  assert.match(text, /^parseConfig: one parameter fewer\. 7 uses in 4 files not updated by this change: src\/a\.ts:12, src\/b\.ts:3, and 5 more\.$/m);
  assert.match(text, /^loadUser: renamed to fetchUser\. No other uses found\.$/m);
  assert.match(text, /^Server\.Handle: removed\. Couldn't search for its uses\.$/m);
  assert.match(text, /say why they are fine/);
  assert.equal(R.rippleText({ symbols: [], more: 0, at: "" }), "No public function changed shape.");
  assert.equal(R.rippleText(view, 100).length, 100);
  assert.equal(R.hasStale(view), true);
  assert.equal(R.hasStale({ symbols: [view.symbols[1]] }), false);
  const tell = R.tellText(view);
  assert.match(tell, /- parseConfig: one parameter fewer\. 7 uses in 4 files:\n  src\/a\.ts:12  parseConfig\(p, o\)/);
  assert.match(tell, /… and 5 more/);
  assert.doesNotMatch(tell, /loadUser/);
  assert.equal(R.tellText({ symbols: [view.symbols[1]], more: 0, at: "" }), null);
  assert.equal(R.howWords({ kind: "more", n: 1 }), "one more required parameter");
  assert.equal(R.howWords({ kind: "fewer", n: 3 }), "3 parameters fewer");
  assert.equal(R.howWords({ kind: "changed" }), "its parameters changed");
}

// ── A repository: a function changes shape on a branch, one caller is updated, two are not ──
let git = null;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
  git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
} catch {
  console.log("ripple: git not installed, repository part skipped");
}
if (git) {
  const S = await load("/server/ripple.ts");
  const T = await load("/server/ripple-tool.ts");
  const made = [];
  const repo = async () => {
    const dir = await mkdtemp(join(tmpdir(), "faro-ripple-"));
    made.push(dir);
    git(dir, "init", "-q", "-b", "main");
    return dir;
  };
  const put = async (dir, rel, body) => {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), body);
  };
  const CONFIG = ["export function parseConfig(path: string, opts: Opts) {", "  return read(path, opts);", "}", "", "export function unrelated(a: number) {", "  return a;", "}", ""].join("\n");
  try {
    const dir = await repo();
    await put(dir, "src/config.ts", CONFIG);
    await put(dir, "src/app.ts", "import { parseConfig } from './config';\n\nexport const boot = () => parseConfig('a.json', {});\n");
    await put(dir, "src/cli.ts", "import { parseConfig } from './config';\n\nconst cfg = parseConfig(process.argv[2], { strict: true });\n// parseConfig is also mentioned here\nconst note = 'parseConfig';\n");
    await put(dir, "src/server.ts", "import { parseConfig } from './config';\n\nexport function start() {\n  return parseConfig(\n    'server.json',\n    {},\n  );\n}\n");
    await put(dir, "src/fine.ts", "import { parseConfig } from './config';\n\nexport const quick = () => parseConfig('x');\n");
    await put(dir, "src/other.ts", "export function unrelated2() {\n  return 1;\n}\n");
    await put(dir, "tests/config.test.ts", "import { parseConfig } from '../src/config';\nparseConfig('t.json', {});\n");
    await put(dir, "README.md", "Call parseConfig(path, opts).\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "feature");

    // Nothing changed yet.
    S.resetRipple();
    assert.deepEqual((await S.readRipple(dir)).symbols, []);
    assert.equal(R.rippleText(await S.readRipple(dir)), "No public function changed shape.");

    // The agent drops a parameter, updates the caller it knew about (app.ts) and commits.
    await put(dir, "src/config.ts", CONFIG.replace("path: string, opts: Opts", "path: string").replace("read(path, opts)", "read(path)"));
    await put(dir, "src/app.ts", "import { parseConfig } from './config';\n\nexport const boot = () => parseConfig('a.json');\n");
    git(dir, "commit", "-q", "-am", "drop opts");

    const view = await S.readRipple(dir);
    assert.equal(view.symbols.length, 1);
    const [sym] = view.symbols;
    assert.equal(sym.name, "parseConfig");
    assert.equal(sym.path, "src/config.ts");
    assert.deepEqual(sym.how, { kind: "fewer", n: 1 });
    // cli.ts (a call with two arguments), server.ts (a call over lines) and the test: not updated. app.ts was
    // updated, fine.ts already fits, the README and the string and the comment are not code.
    assert.deepEqual(sym.uses.list.map((u) => `${u.path}:${u.line}`), ["src/cli.ts:3", "src/server.ts:4", "tests/config.test.ts:2"]);
    assert.equal(sym.uses.total, 3);
    assert.equal(sym.uses.files, 3);
    assert.equal(sym.uses.list[0].text, "const cfg = parseConfig(process.argv[2], { strict: true });");

    // The same answer again comes from the cache, and an edit that changes the tree computes it again.
    assert.deepEqual((await S.readRipple(dir)).symbols, view.symbols);
    await put(dir, "src/cli.ts", "import { parseConfig } from './config';\n\nconst cfg = parseConfig(process.argv[2]);\n");
    assert.deepEqual((await S.readRipple(dir)).symbols[0].uses.list.map((u) => `${u.path}:${u.line}`), ["src/server.ts:4", "tests/config.test.ts:2"]);

    // An uncommitted change counts too, and so does a file nobody has added yet. A function no other file mentions has no uses.
    await put(dir, "src/config.ts", (await import("node:fs/promises").then((m) => m.readFile(join(dir, "src/config.ts"), "utf8"))).replace("unrelated(a: number)", "unrelated(a: number, b: number)"));
    const again = await S.readRipple(dir);
    assert.deepEqual(again.symbols.map((s) => `${s.name}: ${R.howWords(s.how)}`), ["parseConfig: one parameter fewer", "unrelated: one more required parameter"]);
    assert.equal(again.symbols[1].uses.total, 0);

    // `paths` narrows what the tool reports to the files named.
    assert.deepEqual((await S.readRipple(dir, { paths: ["src/other.ts"] })).symbols, []);
    assert.equal((await S.readRipple(dir, { paths: ["./src\\config.ts"] })).symbols.length, 2);

    // The agent tool says it in a few lines.
    const out = await T.rippleTool({ enabled: async () => true }).execute({}, { agent: { cwd: dir } });
    assert.equal(out.isError, undefined);
    assert.match(out.text, /^parseConfig: one parameter fewer\. 2 uses in 2 files not updated by this change: src\/server\.ts:4, tests\/config\.test\.ts:2\.$/m);
    assert.match(out.text, /^unrelated: one more required parameter\. No other uses found\.$/m);
    const off = await T.rippleTool({ enabled: async () => false }).execute({}, { agent: { cwd: dir } });
    assert.match(off.text, /turned off/);
    // A folder that isn't a repository says there is nothing.
    const plain = await mkdtemp(join(tmpdir(), "faro-ripple-plain-"));
    made.push(plain);
    assert.equal((await T.rippleTool({ enabled: async () => true }).execute({}, { agent: { cwd: plain } })).text, "No public function changed shape.");
  } finally {
    for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }

  // A rename and a removal, in a repository with a Python file and a Go file as well.
  const made2 = [];
  try {
    const dir = await mkdtemp(join(tmpdir(), "faro-ripple2-"));
    made2.push(dir);
    git(dir, "init", "-q", "-b", "main");
    await put(dir, "lib/users.py", "def load_user(uid):\n    return uid\n\n\ndef drop_user(uid):\n    return None\n");
    await put(dir, "lib/use.py", "from users import load_user, drop_user\n\nprint(load_user(1))\nprint(drop_user(2))\n");
    await put(dir, "pkg/a.go", "package pkg\n\nfunc Parse(path string, opts int) int { return 0 }\n");
    await put(dir, "pkg/b.go", "package pkg\n\nfunc Use() int { return Parse(\"x\", 1) }\n");
    // A signature over several lines: the line with the name is the same before and after.
    await put(dir, "src/send.ts", "export function send(\n  to: string,\n  body: string,\n  retries: number,\n) {\n  return 1;\n}\n");
    await put(dir, "src/mail.ts", "import { send } from './send';\nsend('a', 'b', 3);\nsend('c', 'd');\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "feature");
    await put(dir, "lib/users.py", "def fetch_user(uid):\n    return uid\n");
    await put(dir, "pkg/a.go", "package pkg\n\nfunc Parse(path string) int { return 0 }\n");
    await put(dir, "src/send.ts", "export function send(\n  to: string,\n  body: string,\n) {\n  return 1;\n}\n");
    S.resetRipple();
    const view = await S.readRipple(dir);
    assert.deepEqual(view.symbols.map((s) => `${s.name}: ${R.howWords(s.how)}`), ["load_user: renamed to fetch_user", "drop_user: removed", "Parse: one parameter fewer", "send: one parameter fewer"]);
    // Read whole, the dropped parameter of a list over lines is seen though the line with the name did not change;
    // the call that already passes two arguments is left alone.
    assert.deepEqual(view.symbols[3].uses.list.map((u) => `${u.path}:${u.line}`), ["src/mail.ts:2"]);
    assert.deepEqual(view.symbols[0].uses.list.map((u) => `${u.path}:${u.line}`), ["lib/use.py:1", "lib/use.py:3"]);
    assert.deepEqual(view.symbols[1].uses.list.map((u) => `${u.path}:${u.line}`), ["lib/use.py:1", "lib/use.py:4"]);
    assert.deepEqual(view.symbols[2].uses.list.map((u) => `${u.path}:${u.line}`), ["pkg/b.go:3"]);
    // What "Tell the agent" sends names each one with its lines.
    const tell = R.tellText(view);
    assert.match(tell, /- load_user: renamed to fetch_user\. 2 uses in 1 file:\n  lib\/use\.py:1  from users import load_user, drop_user/);
    assert.match(tell, /- Parse: one parameter fewer\. 1 use in 1 file:\n  pkg\/b\.go:3  func Use\(\) int \{ return Parse\("x", 1\) \}/);
  } finally {
    for (const dir of made2) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}
console.log("ripple: ok");
