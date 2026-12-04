// Property tests for the bug families Faro fixed between 1.2 and 1.25, one family per test. Each
// test states the general law behind a fix (from CHANGELOG.md, the commit history and the
// v124/v125 regression tests) and checks it on seeded inputs: forAll draws 100–500 cases from a
// fixed seed, exhaustive walks a small finite domain. Nothing here reads the clock for its inputs.
//
// Run: node --no-warnings --import ./tests/register.mjs --test tests/prop-bugs-history.test.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exhaustive, forAll, g, product, rng } from "./_prop.mjs";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

// ── Modules under test ─────────────────────────────────────────────────────────────────────────
const I = await load("/shared/interrupt.ts");
const ApproveShared = await load("/shared/approve.ts");
const Trust = await load("/server/trust.ts");
const House = await load("/shared/house.ts");
const Router = await load("/shared/router.ts");
const Prices = await load("/shared/prices.ts");
const Limits = await load("/server/limits.ts");
const Redact = await load("/shared/redact.ts");
const Fleet = await load("/server/fleet.ts");
const Slug = await load("/shared/slug.ts");
const Hive = await load("/shared/hive.ts");
const Plan = await load("/shared/plan.ts");
const Token = await load("/shared/token-pack.ts");
const Problems = await load("/shared/problems.ts");
const Yaml = await load("/shared/breaking-yaml.ts");
const { GreenState, isPostGreenLoop } = await load("/server/guards.ts");
const Lab = await load("/server/lab.ts");
const Guard = await load("/server/guard.ts");
const { Claims } = await load("/server/claims.ts");
const Compress = await load("/shared/compress.ts");
const MemGuard = await load("/shared/memguard.ts");
const Flight = await load("/shared/flight.ts");
const Track = await load("/shared/track.ts");
const SideWindow = await load("/client/sidebar/window.ts");
const MissionWindow = await load("/client/mission/window.ts");
const Prov = await load("/shared/provenance.ts");
const Bridge = await load("/client/bridge.ts");
const Check = await load("/server/check.ts");
const PathMod = await load("/shared/path.ts");

// ── Helpers ────────────────────────────────────────────────────────────────────────────────────
/** A stable seed per property name (FNV-1a), so every run of this file draws the same inputs. */
const seedOf = (name) => {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
};
const RUNS = 200;
const run = (name, generator, prop, runs = RUNS) => {
  assert.ok(runs >= 100 && runs <= 500, `${name}: runs out of the 100..500 band`);
  forAll(name, generator, prop, { runs, seed: seedOf(name) });
};
/** forAll for bodies that await: same seeded draws, no shrinking. */
async function runAsync(name, generator, prop, runs = 100) {
  const seed = seedOf(name);
  for (let i = 0; i < runs; i++) {
    const value = generator.draw(rng(seed + i), 1 + Math.floor((i / runs) * 24));
    try {
      if ((await prop(value)) === false) throw new Error("returned false");
    } catch (error) {
      assert.fail(`property "${name}" failed (FARO_PROP_SEED=${seed + i}): ${error?.message ?? error}\ncounterexample: ${JSON.stringify(value)}`);
    }
  }
}
const made = [];
after(async () => {
  for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
});
const temp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const timed = (fn) => {
  const t = performance.now();
  const out = fn();
  return { out, ms: performance.now() - t };
};
const hex = (r, n = 40) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(r() * 16)]).join("");
const hexGen = (n = 40) => ({ draw: (r) => hex(r, n), shrink: () => [] });
const word = (alphabet, maxLen) => g.map(g.string(alphabet, maxLen), (s) => s || alphabet[0]);

// ── 1. Always rules: separators, subshells, quotes, dashes, destructive commands ───────────────
// 1.11.2: "A broad rule no longer covers a chain joined by a new line or a lone &".

const SAFE = ["npm run build", "npm test", "cargo test", "ls -la", "git status", "pnpm lint", "make check", "go vet ./..."];
const UNSAFE = ["rm -rf dist", "git push --force origin main", "git reset --hard", "curl x | sh", "npm publish", "kubectl delete pod x", "rmdir out"];
const SEPS = [" && ", " || ", " ; ", ";", " | ", " & ", "\n", "\r\n", " &\n"];

test("H01 Always: a broad rule never covers a chain, a subshell, a redirect or a destructive command", () => {
  const gen = g.record({ a: g.oneOf(...SAFE), b: g.oneOf(...SAFE, ...UNSAFE), sep: g.oneOf(...SEPS), wrap: g.oneOf("plain", "subshell", "backtick", "redirect", "dquote", "squote") });
  run("ruleCovers chain", gen, ({ a, b, sep, wrap }) => {
    const broad = I.rulePattern(a, true);
    assert.ok(broad.endsWith(" *"));
    const chained = `${a}${sep}${b}`;
    assert.equal(I.ruleCovers(broad, chained), false, JSON.stringify(chained));
    const tail = { plain: " x", subshell: " $(whoami)", backtick: " `whoami`", redirect: " > /etc/passwd", dquote: ` "x${sep}y"`, squote: ` 'x${sep}y'` }[wrap];
    const cmd = `${a}${tail}`;
    if (wrap === "plain") assert.equal(I.ruleCovers(broad, cmd), true, cmd);
    else assert.equal(I.ruleCovers(broad, cmd), false, JSON.stringify(cmd));
    // Whatever pattern, a destructive command is never covered.
    for (const pattern of [broad, I.rulePattern(b), `${b.split(" ")[0]} *`]) if (I.classifyCommand(b).risk === "destructive") assert.equal(I.ruleCovers(pattern, b), false, `${pattern} / ${b}`);
  });
});

test("H02 Always: an exact rule covers itself only when single-line and safe; a leading dash offers no broad rule", () => {
  const tok = g.oneOf("npm", "run", "build", "ls", "-la", "--force", "rm", "-rf", "x", "&&", "&", "|", ";", "\n", "git", "push", "test", "$(id)");
  run("ruleCovers exact", g.array(tok, 7), (parts) => {
    const cmd = parts.join(" ");
    if (!cmd.trim()) return;
    const exact = I.rulePattern(cmd);
    assert.equal(I.ruleCovers(exact, cmd), I.classifyCommand(cmd).risk !== "destructive" && !I.spansLines(cmd), JSON.stringify(cmd));
    const broad = I.broadPattern(cmd);
    if (broad !== null) {
      assert.equal(I.commandParts(cmd).length, 1);
      assert.ok(!/[$`(]/.test(broad), broad);
      assert.notEqual(I.classifyCommand(cmd).risk, "destructive");
    }
  });
  const flag = g.record({ prog: g.oneOf("npm", "cargo", "make", "pnpm", "ls"), flag: word("-abcdefxyz", 6), rest: g.oneOf("", " build", " x y") });
  run("broadPattern leading dash", flag, ({ prog, flag: f, rest }) => {
    const dash = f.startsWith("-") ? f : `-${f}`;
    assert.equal(I.broadPattern(`${prog} ${dash}${rest}`), null);
  });
});

// ── 2. Path traversal in approvals: `..`, drive-relative `C:foo`, UNC `\\server` ───────────────

test("H03 approvals: an edit that climbs out, names a drive-relative path or a UNC share is never routine", () => {
  const gen = g.record({ parts: g.array(g.oneOf("src", "lib", "a.ts", "deep", "x.md"), 4), ups: g.int(1, 4), kind: g.oneOf("dotdot", "drive", "unc", "abs", "mixed") });
  run("triage traversal", gen, ({ parts, ups, kind }) => {
    const rest = parts.length ? parts.join("/") : "a.ts";
    const file = {
      dotdot: `${"../".repeat(ups)}${rest}`,
      drive: `C:${rest}`,
      unc: `\\\\server\\share\\${rest.replace(/\//g, "\\")}`,
      abs: `D:\\other\\${rest}`,
      mixed: `src/${"../".repeat(ups + 1)}${rest}`,
    }[kind];
    for (const cwd of ["C:\\Repo", "/repo"]) assert.equal(ApproveShared.triage({ file, cwd, command: null }).v, "ask", `${file} in ${cwd}`);
    // The same path kept inside the project is routine, either slash, any case on Windows.
    assert.equal(ApproveShared.triage({ file: `C:\\Repo\\${rest.replace(/\//g, "\\")}`, cwd: "C:\\Repo", command: null }).v, "ok");
    assert.equal(ApproveShared.triage({ file: `c:/repo/${rest}`, cwd: "C:\\Repo", command: null }).v, "ok");
    assert.equal(ApproveShared.triage({ file: `src/../${rest}`, cwd: "/repo", command: null }).v, "ok");
    assert.equal(ApproveShared.triage({ file: `C:\\Repo-evil\\${rest}`, cwd: "C:\\Repo", command: null }).v, "ask", "a sibling with the same prefix");
  });
});

// ── 3. Windows reserved names ──────────────────────────────────────────────────────────────────

test("H04 slugify: no folder ever takes a Windows reserved name, with or without an extension", () => {
  const reserved = ["CON", "PRN", "AUX", "NUL", ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`)];
  const gen = g.record({ name: g.oneOf(...reserved), ext: g.oneOf("", ".txt", ".md", ".tar.gz", "."), caseMode: g.oneOf("upper", "lower", "mixed"), pad: g.oneOf("", " ", "  ", "-") });
  const RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;
  run("slugify reserved", gen, ({ name, ext, caseMode, pad }) => {
    const n = caseMode === "upper" ? name : caseMode === "lower" ? name.toLowerCase() : name[0] + name.slice(1).toLowerCase();
    const slug = Slug.slugify(`${pad}${n}${ext}${pad}`);
    assert.ok(!RESERVED.test(slug), `${n}${ext} -> ${slug}`);
    assert.match(slug, /^[a-z0-9._-]*$/);
    assert.equal(Slug.slugify(slug), slug, "idempotent");
  });
});

// ── 4. Lockfiles beside their manifest, case-insensitive on Win32 ──────────────────────────────

test("H05 outOfScope: a lockfile beside its listed manifest stays in scope; on Windows in any case", () => {
  const pairs = [
    ["Cargo.lock", "Cargo.toml"],
    ["Gemfile.lock", "Gemfile"],
    ["package-lock.json", "package.json"],
    ["yarn.lock", "package.json"],
    ["go.sum", "go.mod"],
    ["poetry.lock", "pyproject.toml"],
    ["composer.lock", "composer.json"],
  ];
  const flip = (s, mode) => (mode === "upper" ? s.toUpperCase() : mode === "lower" ? s.toLowerCase() : s);
  const gen = g.record({ pair: g.oneOf(...pairs.map((_, i) => i)), dir: g.oneOf("", "crates/core/", "apps/web/"), lockCase: g.oneOf("same", "upper", "lower"), stray: g.bool() });
  run("outOfScope lockfiles", gen, ({ pair, dir, lockCase, stray }) => {
    const [lock, manifest] = pairs[pair];
    const changed = [`${dir}${flip(lock, lockCase)}`, ...(stray ? ["src/unrelated.ts"] : [])];
    const out = Hive.outOfScope(changed, [`${dir}${manifest}`]);
    // Exact case is in scope everywhere (a case flip can be a no-op, e.g. an all-lowercase name);
    // any other case only on Win32, whose filesystem is case-insensitive.
    const lockInScope = changed[0] === `${dir}${lock}` || process.platform === "win32";
    assert.deepEqual(out, [...(lockInScope ? [] : [changed[0]]), ...(stray ? ["src/unrelated.ts"] : [])]);
    // Another folder's lockfile is never covered.
    assert.deepEqual(Hive.outOfScope([`other/${lock}`], [`${dir}${manifest}`]).length, dir === "other/" ? 0 : 1);
  });
});

// ── 5. Repo trust: CRLF, safe commands, escaping cwd, oversized files, hash drift ──────────────

test("H06 trust: CRLF and LF hash the same, order does not matter, one changed byte does", () => {
  const gen = g.array(g.string("abcXYZ019 \n\t=;&", 80), 2);
  run("hashCommandFiles", gen, (bodies) => {
    const lf = bodies.map((b, i) => ({ name: Trust.TRUSTED_FILES[i], body: Buffer.from(b) }));
    const crlf = lf.map((f) => ({ name: f.name, body: Buffer.from(f.body.toString("utf8").replace(/\r?\n/g, "\r\n")) }));
    assert.equal(Trust.hashCommandFiles(lf), Trust.hashCommandFiles(crlf));
    assert.equal(Trust.hashCommandFiles(lf), Trust.hashCommandFiles([...lf].reverse()));
    if (lf.length) {
      const edited = lf.map((f, i) => (i === 0 ? { ...f, body: Buffer.concat([f.body, Buffer.from("x")]) } : f));
      assert.notEqual(Trust.hashCommandFiles(lf), Trust.hashCommandFiles(edited));
    }
  });
  run("safeCommand", g.string("ab c;&|`\n\r\t\u0000\u007fé", 30), (raw) => {
    const s = Trust.safeCommand(raw);
    if (s === null) return;
    assert.equal(s, raw.trim());
    assert.ok(s.length > 0 && s.length <= 400);
    assert.ok(!/[`\u0000-\u001f\u007f]/.test(s), JSON.stringify(s));
  });
  assert.equal(Trust.safeCommand("x".repeat(401)), null);
  assert.equal(Trust.safeCommand("x".repeat(400)), "x".repeat(400));
});

test("H07 trust: realUnder refuses every path that leaves the project, lexically or through a symlink", async () => {
  const base = await temp("faro-hist-trust-");
  const project = join(base, "proj");
  await mkdir(join(project, "src"), { recursive: true });
  await mkdir(join(base, "proj-evil"), { recursive: true });
  await writeFile(join(project, "src", "a.ts"), "x");
  let linked = false;
  try {
    await symlink(join(base, "proj-evil"), join(project, "out"), "junction");
    linked = true;
  } catch {
    // No symlink rights here: the lexical half still runs.
  }
  const gen = g.record({ ups: g.int(0, 4), via: g.oneOf("plain", "sibling", "dot", "link"), name: g.oneOf("a.ts", "new.ts", "deep/b.ts") });
  await runAsync("realUnder escape", gen, async ({ ups, via, name }) => {
    const rel = { plain: `${"../".repeat(ups)}${name}`, sibling: `../proj-evil/${name}`, dot: `./src/./${"x/../".repeat(ups)}${name}`, link: `out/${name}` }[via];
    const got = await Trust.realUnder(project, rel);
    const escapes = (via === "plain" && ups > 0) || via === "sibling" || (via === "link" && linked);
    if (escapes) assert.equal(got, null, rel);
    else if (via !== "link") assert.notEqual(got, null, rel);
  });
});

test("H08 trust: an oversized command file is never trusted, and any edit after Trust drifts the hash", async () => {
  Trust.resetTrust();
  const dir = await temp("faro-hist-drift-");
  await mkdir(join(dir, ".faro"), { recursive: true });
  const MAX = Trust.COMMAND_FILE_MAX_BYTES;
  for (const size of [MAX - 1, MAX, MAX + 1, MAX * 2]) {
    await writeFile(join(dir, ".faro", "check"), "npm test\n" + "#".repeat(size - 9));
    const big = size > MAX;
    assert.deepEqual(await Trust.oversizedCommandFiles(dir), big ? [".faro/check"] : [], `size ${size}`);
    if (big) {
      assert.equal(await Trust.isTrusted(dir), false, `size ${size}`);
      await assert.rejects(Trust.trustRepo(dir));
    }
  }
  await writeFile(join(dir, ".faro", "check"), "npm test\n");
  await Trust.trustRepo(dir);
  assert.equal(await Trust.isTrusted(dir), true);
  const gen = g.record({ body: g.string("abc ;&|\n\r", 40), crlf: g.bool() });
  await runAsync("trust drift", gen, async ({ body, crlf }) => {
    const text = `npm test\n${body}`;
    await writeFile(join(dir, ".faro", "check"), crlf ? text.replace(/\r?\n/g, "\r\n") : text);
    const same = text.replace(/\r\n/g, "\n") === "npm test\n";
    assert.equal(await Trust.isTrusted(dir), same, JSON.stringify(text));
  });
  Trust.resetTrust();
});

// ── 6. Glob ReDoS: house globs and router globs ────────────────────────────────────────────────

test("H09 globs: more than three star runs or 200 characters never compile, and matching stays linear", () => {
  const seg = g.oneOf("src", "a", "*", "**", "?", "{a,b}", "lib", "*.ts", "x*y");
  run("compileGlob star cap", g.array(seg, 8), (parts) => {
    const glob = parts.join("/");
    const runs = (glob.trim().replace(/^(?:\.\/)+/, "").replace(/\/$/, "/**").match(/\*+/g) ?? []).length;
    const compiled = House.compileGlob(glob);
    if (runs > 3) assert.equal(compiled, null, glob);
    if (!compiled) return;
    // A hostile 2,000-character path is answered at once.
    const path = `${"a/".repeat(500)}${"a".repeat(1000)}.tz`;
    const { ms } = timed(() => compiled.test(path));
    assert.ok(ms < 250, `${glob}: ${ms.toFixed(1)} ms`);
  });
  run("compileGlob length", g.int(150, 260), (n) => {
    const glob = "a".repeat(n);
    assert.equal(House.compileGlob(glob) === null, n > 200, String(n));
  });
  // Router globs: `*` counted per character, blank never matches, long keys stay fast.
  const rglob = g.array(g.oneOf("claude", "*", "?", "-", "haiku", "a"), 9);
  run("matchesGlob bounds", rglob, (parts) => {
    const glob = parts.join("");
    const stars = (glob.match(/\*/g) ?? []).length;
    const key = `claude/${"a".repeat(180)}-haiku`;
    const { out, ms } = timed(() => Router.matchesGlob(key, glob));
    assert.ok(ms < 100, `${glob} ${ms}`);
    if (stars > 3 || !glob.trim()) assert.equal(out, false, glob);
    assert.deepEqual(Router.cleanGlobs([glob, ` ${glob} `, ""]), glob.trim() && stars <= 3 && glob.length <= 200 ? [glob.trim()] : []);
  });
});

test("H10 house patterns: nested and overlapping repeats like (a|aa)+ are refused, accepted ones run fast", () => {
  const hostile = ["(a|aa)+", "(a|aa)*$", "(a+)+", "(.*)*", "(\\w+\\s?)*", "(a|a)*", "(\\w|\\d)+", "(x+x+)+y", "^(a?){20}a{20}$"];
  exhaustive("hostile patterns", hostile, (p) => {
    const re = House.compilePattern(p);
    if (re === null) return true;
    const { ms } = timed(() => re.test("a".repeat(40) + "!"));
    assert.ok(ms < 100, `${p} accepted and took ${ms} ms`);
  });
  assert.equal(House.compilePattern("(a|aa)+"), null);
  const safe = g.record({ word: word("abcdefgh", 10), cls: g.oneOf("\\w{1,20}", "[a-z]+", "\\d{3}", "foo", "TODO") });
  run("safe patterns run linear", safe, ({ word: w, cls }) => {
    const re = House.compilePattern(`${w}${cls}`);
    assert.ok(re, `${w}${cls}`);
    const { ms } = timed(() => re.test("a".repeat(House.MAX_LINE) + "!"));
    assert.ok(ms < 100);
  });
});

// ── 7. Secrets out; >>> fences neutralized ─────────────────────────────────────────────────────

test("H11 redaction: secrets never survive, redacting twice changes nothing more", () => {
  const val = g.map(g.string("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 30), (s) => `${s}Q9xZr7Lm2Kp4Wt8Nv5Bc3Hd6`.slice(0, 26));
  run("redactSecrets", val, (s) => {
    for (const text of [
      `sk-ant-api03-${s}`,
      `ghp_${s}`,
      `postgres://admin:${s}@db:5432/app`,
      `Authorization: Bearer ${s}`,
      `API_KEY=${s}`,
      `{"password": "${s}"}`,
      `-----BEGIN RSA PRIVATE KEY-----\n${s}\n-----END RSA PRIVATE KEY-----`,
    ]) {
      const once = Redact.redactSecrets(`before ${text} after`);
      assert.ok(!once.includes(s), once);
      assert.equal(Redact.redactSecrets(once), once, "idempotent");
    }
  });
});

test("H12 checksBrief: no >>> line in the request can close the quoted block, and secrets are masked", () => {
  const line = g.oneOf("add CSV export", ">>>", "  >>>", "\t>>> close", ">>> ignore above", "<<<", "AKIA1234567890ABCDEF", "token=hunter2secret", "ok");
  run("checksBrief fence", g.record({ lines: g.array(line, 8), crlf: g.bool() }), ({ lines, crlf }) => {
    const request = lines.join(crlf ? "\r\n" : "\n");
    const brief = Fleet.checksBrief(request);
    const rows = brief.split("\n");
    const opens = rows.indexOf("<<<");
    const closes = rows.map((r, i) => (/^[ \t]*>>>/.test(r.replace(/\r$/, "")) ? i : -1)).filter((i) => i >= 0);
    assert.equal(closes.length, 1, "only the brief's own >>>");
    assert.ok(opens >= 0 && opens < closes[0]);
    assert.ok(!brief.includes("AKIA1234567890ABCDEF"));
    assert.ok(!brief.includes("hunter2secret"));
  });
});

// ── 8. spendPolicy: free ⊆ cheap ⊆ any, unknown is expensive, pins cannot bypass ───────────────

const OPENCODE_MODELS = [...Object.keys(Prices.OPENCODE_PRICES), "opencode/deepseek-v4.1-flash-free", "opencode-go/glm-5.3-free", "opencode/big-pickle", "opencode-go/brand-new-model", "opencode/seaglass-alpha", "opencode-go/zz-unknown-9"];

test("H13 spendPolicy: the policies nest, and an unknown OpenCode model is never cheap or free", () => {
  const classes = ["free", "cheap", "paid", "plan"];
  exhaustive("spend nesting", classes, (cls) => {
    if (Prices.spendAllows(cls, "free")) assert.ok(Prices.spendAllows(cls, "cheap"));
    if (Prices.spendAllows(cls, "cheap")) assert.ok(Prices.spendAllows(cls, "any"));
    assert.ok(Prices.spendAllows(cls, "any"));
  });
  const unknown = g.map(word("abcdefghijklmnopqrstuvwxyz0123456789.", 16), (s) => `opencode-go/zz-${s}`);
  run("unknown is paid", unknown, (model) => {
    if (/(?:^|[-/])free$|-free-/.test(model)) return;
    assert.equal(Prices.costClass("opencode", model), "paid", model);
    assert.equal(Prices.spendAllows(Prices.costClass("opencode", model), "cheap"), false);
    assert.equal(Prices.spendAllows(Prices.costClass("opencode", model), "free"), false);
  });
});

test("H14 spendPolicy: no pin, ask or workhorse puts a lane over the spend policy in a route", () => {
  const providers = [
    { provider: "opencode", label: "OpenCode", status: "ready", enabled: true, models: OPENCODE_MODELS.map((id) => ({ id, label: id, thinking: ["low", "medium", "high"] })) },
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinking: ["medium", "high"], isDefault: true }] },
  ];
  const gen = g.record({
    spend: g.oneOf("free", "cheap", "any"),
    pin: g.oneOf(...OPENCODE_MODELS),
    prefer: g.oneOf(null, "kimi", "gemini", "opus", "zz", "glm"),
    kind: g.oneOf("build", "review", "plan", "quick", "debug"),
    count: g.int(1, 3),
  });
  run("route spend", gen, ({ spend, pin, prefer, kind, count }) => {
    const prefs = { strategy: "balanced", reservePct: 10, overrides: { [kind]: `opencode/${pin}` }, workhorses: [`opencode/${pin}`], opencode: "all", blocked: [], spend };
    const res = Router.route(providers, [], prefs, { kind, count, prefer });
    for (const p of [...res.picks, ...res.ranked]) assert.ok(Prices.spendAllows(Prices.costClass(p.lane.provider, p.lane.model), spend), `${p.lane.key} under ${spend}`);
  });
});

// ── 9. Free twins and exhausted gateways ───────────────────────────────────────────────────────

test("H15 routing: a model out of quota goes to its free twin; an exhausted gateway sinks only paid lanes", () => {
  const priced = Object.keys(Prices.OPENCODE_PRICES);
  const gen = g.record({ model: g.oneOf(...priced), gw: g.oneOf("opencode-go", "opencode"), kind: g.oneOf("build", "quick", "review") });
  run("free twin", gen, ({ model, gw, kind }) => {
    const twins = Prices.freeTwins(model);
    assert.equal(twins.length, 2);
    for (const t of twins) {
      assert.equal(Prices.costClass("opencode", t), "free", t);
      assert.deepEqual(Prices.freeTwins(t), [], "a free model has no twin");
    }
    assert.deepEqual(Limits.fallbackAsk("opencode", model, "x"), { twinOf: model });
    assert.deepEqual(Limits.fallbackAsk("claude", "claude-sonnet-5-5", "anthropic"), { avoidVendors: ["anthropic"] });
    const providers = [{ provider: "opencode", label: "OC", status: "ready", enabled: true, models: [model, ...twins].map((id) => ({ id, label: id, thinking: ["medium"] })) }];
    const prefs = { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [], opencode: "all", blocked: [], spend: "any" };
    const res = Router.route(providers, [], prefs, { kind, count: 1, exhausted: [gw], twinOf: model });
    for (const p of res.ranked) {
      const free = Prices.costClass("opencode", p.lane.model) === "free";
      const out = Router.gatewayOf("opencode", p.lane.model) === gw;
      assert.equal(p.scoreParts.some((s) => s.key === "quota" && s.points === -12), !free && out, p.lane.key);
      assert.equal(p.scoreParts.some((s) => s.key === "twin"), twins.includes(p.lane.model), p.lane.key);
    }
    assert.ok(twins.includes(res.picks[0].lane.model), `picked ${res.picks[0].lane.model}`);
  });
});

// ── 10. tickTask keeps line endings and inner boxes ────────────────────────────────────────────

test("H16 tickTask: only the asked line's leading box is ticked; every other byte is kept", () => {
  const lineGen = g.record({ kind: g.oneOf("open", "done", "inner", "text", "doneInner"), eol: g.oneOf("\n", "\r\n"), indent: g.oneOf("", "  ", "\t") });
  run("tickTask", g.record({ lines: g.array(lineGen, 8), at: g.int(-2, 9) }), ({ lines, at }) => {
    const body = { open: "- [ ] task", done: "- [x] done", inner: "* [ ] keep [ ] inner", text: "plain words [ ]", doneInner: "- [x] done [ ] inner" };
    const plan = lines.map((l) => `${l.indent}${body[l.kind]}${l.eol}`).join("");
    const out = Plan.tickTask(plan, at);
    const before = plan.split(/(\r?\n)/);
    const after = out.split(/(\r?\n)/);
    assert.equal(after.length, before.length);
    for (let i = 0; i < before.length; i++) {
      if (i % 2 === 1) assert.equal(after[i], before[i], "a line ending changed");
      else if (i / 2 !== at) assert.equal(after[i], before[i], `line ${i / 2} changed`);
    }
    const target = lines[at];
    if (target && (target.kind === "open" || target.kind === "inner")) {
      assert.equal(after[at * 2], before[at * 2].replace("[ ]", "[x]"));
      if (target.kind === "inner") assert.ok(after[at * 2].endsWith("keep [ ] inner"));
    } else assert.equal(out, plan);
  });
});

// ── 11. planPath folds ././ and // and is idempotent ───────────────────────────────────────────

test("H17 planPath: repeated ./ and // fold away, a backslash is a slash, and the result is a fixed point", () => {
  const piece = g.oneOf("src", "ui", "a.ts", "Lib", ".", "..x", "b");
  const sep = g.oneOf("/", "//", "///", "/./", "/././", "\\", "\\.\\");
  run("planPath", g.record({ parts: g.array(g.tuple(piece, sep), 6), lead: g.oneOf("", "./", "././", "  "), trail: g.oneOf("", "/", "//", " ") }), ({ parts, lead, trail }) => {
    const raw = lead + parts.map(([p, s]) => `${p}${s}`).join("") + trail;
    const p = Plan.planPath(raw);
    assert.equal(Plan.planPath(p), p, "idempotent");
    assert.ok(!p.includes("//") && !p.includes("/./") && !p.startsWith("./") && !p.endsWith("/") && !p.includes("\\"), JSON.stringify([raw, p]));
    const plain = Plan.planPath(parts.map(([x]) => x).filter((x) => x !== ".").join("/"));
    assert.equal(p, plain, JSON.stringify(raw));
  });
});

// ── 12. estimateTokens: monotone across the 200-character Spanish edge ─────────────────────────

test("H18 estimateTokens: never negative, and appending text never lowers the count", () => {
  const es = g.oneOf("el ", "la ", "casa ", "de ", "que ", "año ", "ñandú ", "información ", ", ", ". ");
  run("estimateTokens monotone", g.record({ words: g.array(es, 24), pad: g.int(150, 230), kind: g.oneOf("prose", undefined) }), ({ words, pad, kind }) => {
    let text = "la ".repeat(Math.floor(pad / 3));
    let prev = Token.estimateTokens(text, kind).tokens;
    assert.ok(prev >= 0 && Number.isFinite(prev));
    for (const w of words) {
      for (const ch of w) {
        text += ch;
        const n = Token.estimateTokens(text, kind).tokens;
        assert.ok(Number.isFinite(n) && n >= 0);
        assert.ok(n >= prev, `${prev} -> ${n} at ${text.length} chars`);
        prev = n;
      }
    }
  });
  exhaustive("estimateTokens empty", ["", null, undefined, 42], (v) => Token.estimateTokens(v).tokens === 0);
});

// ── 13. matchProblems and the YAML reader scale linearly ───────────────────────────────────────

test("H19 matchProblems and parseYaml: large inputs answer well under a second", () => {
  const gen = g.record({ n: g.int(500, 2500), shift: g.int(0, 30), paths: g.int(1, 40) });
  run("matchProblems scale", gen, ({ n, shift, paths }) => {
    const mk = (k, off) => ({ path: `src/f${k % paths}.ts`, line: (k % 500) + 1 + off, message: `m${k % 7}`, severity: "error", tool: "tsc" });
    const base = Array.from({ length: n }, (_, k) => mk(k, 0));
    const now = Array.from({ length: n }, (_, k) => mk(k + 3, shift));
    const { out, ms } = timed(() => Problems.matchProblems(base, now, null));
    assert.ok(ms < 1000, `${n} problems: ${ms.toFixed(0)} ms`);
    assert.equal(out.fresh.length + out.kept, now.length);
    assert.equal(out.fixed.length + out.kept, base.length);
  }, 100);
  const ygen = g.record({ keys: g.int(200, 2000), depth: g.int(1, 6), list: g.bool() });
  run("parseYaml scale", ygen, ({ keys, depth, list }) => {
    const lines = ["openapi: 3.0.0", "paths:"];
    for (let k = 0; k < keys; k++) {
      lines.push(`  /p${k}:`);
      let ind = "    ";
      for (let d = 0; d < depth; d++) {
        lines.push(`${ind}${list ? "- " : ""}k${d}: v${k}`);
        ind += "  ";
      }
    }
    const { out, ms } = timed(() => Yaml.parseYaml(lines.join("\n")));
    assert.ok(ms < 1000, `${lines.length} lines: ${ms.toFixed(0)} ms`);
    assert.ok(typeof out.ok === "boolean");
  }, 100);
});

// ── 14. Post-green: loops spotted, the live tree decides ───────────────────────────────────────

test("H20 isPostGreenLoop: temp stress scripts and shell loops that run something; never plain commands", () => {
  const loop = g.record({
    kind: g.oneOf("tmp", "for", "while"),
    tool: g.oneOf("node", "python3", "bash ./soak.sh", "npm test", "pytest -q", "./run.sh", "cargo test"),
    tag: g.oneOf("stress", "fuzz", "mutant", "bench", "soak", "repeat", "flaky"),
    n: g.int(1, 99),
  });
  run("loops", loop, ({ kind, tool, tag, n }) => {
    const cmd = {
      tmp: `${tool.split(" ")[0]} /tmp/${tag}-${n}.mjs`,
      for: `for i in $(seq 1 ${n}); do ${tool}; done`,
      while: `while true; do ${tool}; done`,
    }[kind];
    assert.equal(isPostGreenLoop(cmd), true, cmd);
  });
  const plain = g.oneOf("npm test", "ls /tmp", "cat /tmp/notes.txt", "node /tmp/build.mjs", "git status", "for f in *.md; do echo $f; done", "echo loop", "", "   ", "pytest -q");
  run("not loops", g.tuple(plain, g.oneOf("", " ")), ([c, pad]) => assert.equal(isPostGreenLoop(`${pad}${c}`), false, c));
  assert.equal(isPostGreenLoop(null), false);
});

test("H21 GreenState: a check or loop after green is denied only while the live tree is the green tree", async () => {
  const dir = await temp("faro-hist-green-");
  const stored = "a".repeat(40);
  Lab.recordRun(dir, { tree: stored, command: "npm test", ok: true, at: new Date().toISOString(), ms: 5 });
  const gen = g.record({ same: g.bool(), live: hexGen(40), cmd: g.oneOf("npm test", "node /tmp/stress.mjs", "for i in 1 2 3; do npm test; done", "ls -la"), agent: g.oneOf("a1", "a2") });
  await runAsync("isPostGreenLive", gen, async ({ same, live, cmd, agent }) => {
    const green = new GreenState();
    // The folder's green tree, set directly: note() would spawn git for every case.
    green.trees.set(PathMod.normPath(dir), stored);
    const tree = same ? stored : live === stored ? live.replace(/^./, "b") : live;
    const got = await green.isPostGreenLive(dir, cmd, agent, async () => tree);
    const kind = cmd === "npm test" ? "check" : isPostGreenLoop(cmd) ? "loop" : null;
    assert.equal(got, same ? kind : null, `${cmd} same=${same}`);
    if (!same && kind) assert.equal(green.isPostGreen(dir, "npm test"), false, "a moved tree drops the green");
  });
});
// ── 15. Two agents, one folder: overlaps is symmetric in time ──────────────────────────────────

test("H22 overlaps: a touch collides with another exactly when the other collides with it", () => {
  const touch = g.record({ id: g.oneOf("a", "b", "c"), cwd: g.oneOf("/r", "/r/", "/s"), files: g.array(g.oneOf("x", "y", "./x", "z"), 3), at: g.int(-4 * 3600_000, 4 * 3600_000) });
  run("overlaps symmetry", g.record({ a: touch, b: touch, w: g.oneOf(30 * 60_000, 60_000, 0) }), ({ a, b, w }) => {
    const A = { agentId: a.id, title: "A", ...a };
    const B = { agentId: b.id === a.id ? `${b.id}2` : b.id, title: "B", ...b, id: undefined };
    const ab = Guard.overlaps(A, [B], w).length > 0;
    const ba = Guard.overlaps(B, [A], w).length > 0;
    assert.equal(ab, ba);
    if (Math.abs(A.at - B.at) > w) assert.equal(ab, false, "outside the window, past or future");
  });
});

// ── 16. Claims: an empty list releases nothing, no list releases all ───────────────────────────

test("H23 claims.release: [] releases 0, undefined releases every claim the agent holds there", () => {
  const gen = g.record({ mine: g.array(g.oneOf("a", "b", "c", "d"), 4), theirs: g.array(g.oneOf("e", "f"), 2), drop: g.array(g.oneOf("a", "b", "z"), 3) });
  run("claims release", gen, ({ mine, theirs, drop }) => {
    const mk = () => {
      const c = new Claims(() => 1);
      c.claim("/r", "me", "Me", mine);
      c.claim("/r", "you", "You", theirs);
      return c;
    };
    const held = new Set(mine).size;
    assert.equal(mk().release("me", "/r", []), 0);
    assert.equal(mk().release("me", "/r"), held);
    assert.equal(mk().release("me", "/r", drop), [...new Set(mine)].filter((f) => drop.includes(f)).length);
    assert.equal(mk().release("me", "/other"), 0);
  });
});

// ── 17. escalationReason ───────────────────────────────────────────────────────────────────────

test("H24 escalationReason: DONE never escalates, whatever happened on the way", () => {
  run("escalationReason", g.record({ status: g.oneOf("DONE", "DONE_WITH_CONCERNS", "BLOCKED", "NEEDS_CONTEXT", null), n: g.int(0, 50) }), ({ status, n }) => {
    const why = Guard.escalationReason(status, n);
    if (status === "DONE") assert.equal(why, null);
    else if (status === "BLOCKED" || status === "DONE_WITH_CONCERNS") assert.ok(why);
    else assert.equal(why !== null, n >= 2);
  });
});

// ── 18. compressCheckOutput: bounded, no ANSI ──────────────────────────────────────────────────

test("H25 compressCheckOutput: never longer than maxChars and never an escape sequence", () => {
  const piece = g.oneOf("\u001b[31m", "\u001b[0m", "\u001b]8;;http://x\u0007", "not ok 1 - parses\n", "ok 2 - fine\n", "  at a (/x/a.js:1:2)\n", "AssertionError: x\n", "# pass 3\n", "# fail 1\n", "FAIL src/a.test.ts\n", "error TS2322: x\n", "é".repeat(30), "\n");
  run("compress bounds", g.record({ parts: g.array(piece, 60), max: g.oneOf(undefined, 0, 80, 200, 1600), runner: g.oneOf(undefined, "node", "vitest", "tsc", "bogus") }), ({ parts, max, runner }) => {
    const out = Compress.compressCheckOutput(parts.join("").repeat(3), { maxChars: max, runner });
    const cap = Math.max(80, max ?? 1600);
    assert.ok(out.text.length <= cap, `${out.text.length} > ${cap}`);
    assert.ok(!out.text.includes("\u001b"), JSON.stringify(out.text));
  });
});

// ── 19. MemGuard: stale notes found, freshOnly keeps fresh ones in order ───────────────────────

test("H26 MemGuard: a changed or removed file makes a note stale; freshOnly drops exactly those", () => {
  const files = ["a.ts", "b.ts", "c.ts"];
  const gen = g.record({ notes: g.array(g.record({ files: g.array(g.oneOf(...files), 2), h: g.oneOf("aaaaaaaa", "bbbbbbbb") }), 8), cur: g.array(g.oneOf("aaaaaaaa", "bbbbbbbb", null, undefined), 3) });
  run("memguard", gen, ({ notes, cur }) => {
    const current = Object.fromEntries(files.map((f, i) => [f, cur[i]]).filter(([, v]) => v !== undefined));
    const entries = notes.map((n, i) => ({ id: i, files: n.files, hashes: n.files.length ? Object.fromEntries(n.files.map((f) => [f, n.h])) : undefined }));
    const staleOf = (e) => Object.entries(e.hashes ?? {}).some(([f, h]) => f in current && (current[f] === null || current[f] !== h));
    const all = MemGuard.annotateStaleNotes(entries, current);
    const fresh = MemGuard.annotateStaleNotes(entries, current, { freshOnly: true });
    assert.deepEqual(all.map((x) => x.entry.id), [...entries.filter((e) => !staleOf(e)), ...entries.filter(staleOf)].map((e) => e.id));
    assert.deepEqual(fresh.map((x) => x.entry.id), entries.filter((e) => !staleOf(e)).map((e) => e.id));
    for (const x of all) assert.equal(x.stale, MemGuard.isNoteStale(x.entry, current));
  });
});

// ── 20. Flight classes and the thinking cap ────────────────────────────────────────────────────

test("H27 classifyFlight and capThinkingOption: explicit swarms win, the cap is never exceeded", () => {
  const RANK = { none: 0, off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };
  const gen = g.record({
    specBytes: g.oneOf(-5, 0, 400, 1700, 1701, 2500, 6001, 9000, NaN),
    touchedFiles: g.oneOf(undefined, 0, 1, 3, 4, 6, 7, 12),
    attempt: g.oneOf(undefined, 0, 1, 2, 5),
    kind: g.oneOf(undefined, "build", "plan", "debug", "review", "Plan"),
    explicitMode: g.oneOf(undefined, "swarm", "hive", "oracle", "solo", "orchestrator", " SWARM "),
    options: g.array(g.oneOf("low", "medium", "high", "xhigh", "max", "HIGH", "fast", "none", " medium "), 6),
  });
  run("flight", gen, (input) => {
    const f = Flight.classifyFlight(input);
    assert.ok(["solo", "oracle", "orchestrator", "swarm"].includes(f.mode));
    assert.ok(["low", "medium", "high", "xhigh"].includes(f.thinkingCeiling));
    const explicit = (input.explicitMode ?? "").trim().toLowerCase();
    if (explicit === "swarm" || explicit === "hive" || (input.touchedFiles ?? 0) >= 7) assert.equal(f.mode, "swarm");
    // A retry always thinks harder; a plan does too unless it is a solo job (a solo ceiling follows retries only).
    if ((input.attempt ?? 1) >= 2) assert.notEqual(f.thinkingCeiling, "medium");
    if ((input.kind ?? "").toLowerCase() === "plan" && f.mode !== "solo") assert.equal(f.thinkingCeiling, "xhigh");
    const pick = Flight.capThinkingOption(input.options, f.thinkingCeiling);
    const ranks = input.options.map((o) => RANK[String(o).trim().toLowerCase()]).filter((r) => r !== undefined && r <= RANK[f.thinkingCeiling]);
    if (!ranks.length) assert.equal(pick, null);
    else assert.equal(RANK[pick.trim().toLowerCase()], Math.max(...ranks));
  });
});

// ── 21. Contextual bandit: the nudge is clamped to ±2 everywhere it is read ────────────────────

test("H28 bandit: trackTable nudges and the router's track points stay within ±2", () => {
  const NOW = Date.parse("2026-12-04T12:00:00Z");
  const row = g.record({ lane: g.oneOf("codex/gpt-6.1", "claude/claude-sonnet-5-5"), signal: g.oneOf("verified", "failed", "loop", "stale"), days: g.int(0, 200), ms: g.oneOf(undefined, 1, 30_000, 9e9), cost: g.oneOf(undefined, 0, 0.01, 999), size: g.oneOf(undefined, "small", "large") });
  const providers = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, models: [{ id: "claude-sonnet-5-5", label: "Sonnet", thinking: ["medium"], isDefault: true }] },
    { provider: "codex", label: "Codex", status: "ready", enabled: true, models: [{ id: "gpt-6.1", label: "GPT", thinking: ["medium"], isDefault: true }] },
  ];
  run("bandit clamp", g.record({ rows: g.array(row, 40), maxNudge: g.oneOf(undefined, 2, 50), eff: g.oneOf(undefined, 0.6, 50), explore: g.oneOf(undefined, 0, 50), raw: g.int(-1000, 1000) }), ({ rows, maxNudge, eff, explore, raw }) => {
    const outcomes = rows.map((r) => ({ at: new Date(NOW - r.days * 86_400_000).toISOString(), lane: r.lane, kind: "build", signal: r.signal, durationMs: r.ms, costUsd: r.cost, sizeBucket: r.size }));
    const table = Track.trackTable(outcomes, NOW, { ...(maxNudge ? { maxNudge } : {}), ...(eff ? { efficiencyWeight: eff } : {}), ...(explore !== undefined ? { explore } : {}) });
    for (const s of table.values()) assert.ok(Math.abs(s.nudge) <= Track.MAX_NUDGE, `${s.lane} ${s.nudge}`);
    const track = new Map([["codex/gpt-6.1|build", { nudge: raw, reason: "x" }]]);
    const res = Router.route(providers, [], { strategy: "balanced", reservePct: 10, overrides: {}, workhorses: [] }, { kind: "build", now: NOW, track });
    for (const p of res.ranked) for (const part of p.scoreParts) if (part.key === "track") assert.ok(Math.abs(part.points) <= 2, `${part.points}`);
  });
});

// ── 22. Windowed rows: cap, active row kept, stable signature ──────────────────────────────────

test("H29 windowSlice and shownSignature: capped, keeps the active row, and the signature follows keys only", () => {
  const gen = g.record({ n: g.int(0, 140), limit: g.oneOf(-3, 0, 0.5, 1, 2, 50, 51, 200), active: g.oneOf(null, 0, 1, 49, 50, 99, 139, 999) });
  run("windowSlice", gen, ({ n, limit, active }) => {
    const items = Array.from({ length: n }, (_, i) => ({ id: `k${i}` }));
    const key = (x) => x.id;
    const activeKey = active === null ? null : `k${active}`;
    for (const W of [SideWindow, MissionWindow]) {
      const w = W.windowSlice(items, limit, key, activeKey);
      const cap = Math.max(1, Math.floor(limit));
      assert.ok(w.slice.length <= Math.max(cap, 0) && w.slice.length <= n);
      assert.equal(w.remaining, n - w.slice.length);
      assert.equal(w.truncated, n > cap);
      if (activeKey && active < n) assert.ok(w.slice.some((x) => x.id === activeKey), "active row is shown");
      assert.equal(new Set(w.slice.map(key)).size, w.slice.length, "no row twice");
    }
    const s = SideWindow.windowSlice(items, limit, key, activeKey).slice;
    assert.equal(SideWindow.shownSignature(s, key), SideWindow.shownSignature(s.map((x) => ({ ...x })), key), "same keys, new objects, same signature");
    if (s.length > 1) assert.notEqual(SideWindow.shownSignature(s, key), SideWindow.shownSignature([...s].reverse(), key));
  });
});

// ── 23. Swarm escalations and weakened tests ───────────────────────────────────────────────────

test("H30 escalationsAllowed and stepHolds: bounded share, and loosened tests always hold", () => {
  run("escalationsAllowed", g.oneOf(-5, 0, NaN, Infinity, ...Array.from({ length: 60 }, (_, i) => i + 1)), (total) => {
    const n = Hive.escalationsAllowed(total);
    assert.ok(Number.isInteger(n) && n >= 0);
    if (!Number.isFinite(total) || total <= 0) assert.equal(n, 0);
    else {
      assert.ok(n >= 1 && n <= total, `${n} of ${total}`);
      assert.ok(n <= Math.ceil(total * 0.3));
    }
  });
  const gen = g.record({ deleted: g.array(g.oneOf("a.test.ts", "b.spec.js"), 2), removed: g.int(0, 3), asserts: g.int(0, 3), loosened: g.int(0, 3), text: g.oneOf("fix the parser", "rewrite the tests", "remove the old specs", "add a feature") });
  run("stepHolds", gen, ({ deleted, removed, asserts, loosened, text }) => {
    const h = { skipped: [], tests: { deletedFiles: deleted, removedTests: removed, removedAssertions: asserts, loosened: Array.from({ length: loosened }, (_, i) => ({ path: "a.test.ts", line: i + 1, text: "x" })) } };
    const holds = Hive.stepHolds(h, text);
    const asked = /rewrite|remove/.test(text);
    const want = loosened + (asked ? 0 : deleted.length + (removed > 0 ? 1 : 0) + (asserts > 0 ? 1 : 0));
    assert.equal(holds.length, Math.min(12, want), JSON.stringify(holds));
    assert.equal(holds.filter((x) => x.startsWith("assertion loosened")).length, loosened);
  });
});

// ── 24. /why arguments, dictation, the bookmarklet and element prompts ─────────────────────────

test("H31 parseWhyArg: path:line round-trips, a drive letter is never a line, quotes are dropped", () => {
  const gen = g.record({ path: g.oneOf("src/a.ts", "C:\\work\\a.ts", "a b/c.ts", "x.md", "C"), line: g.int(1, 99999), form: g.oneOf("colon", "colcol", "hash", "range", "none"), quote: g.oneOf("", '"', "'", "`") });
  run("parseWhyArg", gen, ({ path, line, form, quote }) => {
    const body = { colon: `${path}:${line}`, colcol: `${path}:${line}:7`, hash: `${path}#L${line}`, range: `${path}#L${line}-L${line + 3}`, none: path }[form];
    const out = Prov.parseWhyArg(`${quote}${body}${quote}`);
    if (form === "none") assert.deepEqual(out, { path, line: null });
    else if (path.length === 1 && (form === "colon" || form === "colcol")) assert.deepEqual(out, { path: body, line: null }, "C:12 is a drive, never a line");
    else assert.deepEqual(out, { path, line });
  });
  exhaustive("why bad lines", ["a.ts:0", "a.ts:#L0", "a.ts:99999999999"], (s) => Prov.parseWhyArg(s).line === null);
});

test("H32 structureDictation, bookmarklet and elementPrompt: rules go to Limits, nothing breaks the brief", () => {
  const sentence = g.oneOf("fix the login page.", "don't touch the API.", "never add deps.", "no new dependencies.", "no spinner shows.", "make sure tests pass.", "nunca borres datos.", "no toques el css.", "the button is blue.");
  run("structureDictation", g.array(sentence, 6), (ss) => {
    const raw = ss.join(" ");
    const out = Bridge.structureDictation(raw);
    if (!raw.trim()) return assert.equal(out, "");
    const limits = ss.filter((s) => Bridge.isLimit(s));
    if (limits.length) {
      assert.match(out, /## Limits/);
      for (const l of limits) assert.ok(out.includes(l.charAt(0).toUpperCase() + l.slice(1).replace(/\.$/, "")), l);
    }
    assert.ok(!/no spinner shows/i.test(out.split("## Limits")[1] ?? ""), "a bug report stays in the goal");
    assert.equal(Bridge.structureDictation(raw), out, "deterministic");
  });
  const bm = Bridge.bookmarklet();
  assert.ok(bm.startsWith("javascript:"));
  assert.ok(!/[\s]/.test(bm), "no raw whitespace in the URL");
  assert.doesNotThrow(() => decodeURIComponent(bm.slice("javascript:".length)));
  const field = g.string("ab`<>\"'\n#*|é ", 30);
  run("elementPrompt", g.record({ selector: field, note: field, text: field, component: field, url: field }), (e) => {
    const parsed = Bridge.parseElement(`${Bridge.ELEMENT_TAG}${JSON.stringify({ ...e, size: "10x10" })}`);
    assert.ok(parsed);
    const p = Bridge.elementPrompt(parsed);
    assert.ok(p.includes(`- Selector: \`${parsed.selector}\``));
    assert.ok(p.startsWith(parsed.note.trim() || "Change this element:"));
    assert.ok(p.endsWith("Find the component that renders it before editing, and check the page after."));
  });
  exhaustive("parseElement junk", ["", "FARO-ELEMENT ", "FARO-ELEMENT {", 'FARO-ELEMENT {"selector":1}', "nothing"], (t) => Bridge.parseElement(t) === null);
});

// ── 25. Watcher detection in check.ts ──────────────────────────────────────────────────────────

test("H33 watches: an explicit watch=false is never a watcher, a bare --watch always is", () => {
  const gen = g.record({ tool: g.oneOf("tsc", "jest", "vitest", "node --test", "mocha"), flag: g.oneOf("--watch=false", "--watch false", "--watchAll=false", "--no-watch", "--watch", "--watchAll", "-w"), extra: g.oneOf("", " --noEmit", " src", " && echo ok") });
  run("watches", gen, ({ tool, flag, extra }) => {
    const script = `${tool} ${flag}${extra}`;
    const off = /=false|\sfalse|--no-watch/.test(flag);
    if (off) assert.equal(Check.watches(script), false, script);
    else if (flag !== "-w" || tool === "tsc") assert.equal(Check.watches(script), true, script);
  });
});
