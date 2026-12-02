import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const E = await load("/shared/envs.ts");
const C = await load("/shared/envs-contracts.ts");
const ES = (await load("/client/i18n/envs.ts")).ES_ENVS;

/** What a file reads, as `NAME:mode` in the order of the lines. */
const reads = (path, text) => E.readEnvReads(path, text).map((r) => `${r.name}:${r.mode}`);
const lines = (path, text) => E.readEnvReads(path, text).map((r) => `${r.name}@${r.line}`);

// ── JavaScript and TypeScript ──
{
  assert.deepEqual(
    reads(
      "src/a.ts",
      [
        "const a = process.env.FOO;",
        'const b = process.env["BAR"] ?? "x";',
        "const c = process.env['BAZ'] || '';",
        "const d = process.env.QUX!;",
        "const e = process.env.WITH_NUM ?? 3000;",
        "const f = process.env.NO_VALUE ||",
        "  'on the next line';",
      ].join("\n"),
    ),
    ["FOO:required", "BAR:default", "BAZ:default", "QUX:required", "WITH_NUM:default", "NO_VALUE:default"],
  );
  // `|| throw` and `?? process.exit` aren't defaults: they are a way of insisting.
  assert.deepEqual(reads("a.js", "const k = process.env.KEY || process.exit(1);\nconst m = process.env.OTHER_KEY ?? (() => 'd')();"), ["KEY:required", "OTHER_KEY:default"]);
  // Other runtimes
  assert.deepEqual(reads("a.ts", 'const a = import.meta.env.VITE_API ?? "/api"; const b = Bun.env.BUN_KEY; const c = Deno.env.get("DENO_KEY") ?? "d"; const d = Deno.env.get("DENO_OTHER");'), ["BUN_KEY:required", "DENO_KEY:default", "DENO_OTHER:required", "VITE_API:default"]);
  // What Vite sets itself isn't a setting
  assert.deepEqual(reads("a.ts", "if (import.meta.env.DEV || import.meta.env.MODE === 'x' || import.meta.env.PROD) {}"), []);
  // Single-file components are scripts
  assert.deepEqual(reads("App.vue", "<script>\nexport default { data: () => ({ k: process.env.VUE_KEY }) }\n</script>"), ["VUE_KEY:required"]);
}

// ── Destructuring, over as many lines as it takes ──
{
  assert.deepEqual(reads("a.ts", 'const { X1, Y1: y = "d", Z1 } = process.env;'), ["X1:required", "Y1:default", "Z1:required"]);
  const multi = ["const {", "  MULTI_A,", '  MULTI_B = "x", // a note, with a comma', "  MULTI_C: c,", "  // MULTI_D,", "  ...rest", "} = process.env;"].join("\n");
  assert.deepEqual(lines("b.ts", multi), ["MULTI_A@2", "MULTI_B@3", "MULTI_C@4"], "the line of each name");
  assert.deepEqual(reads("b.ts", multi), ["MULTI_A:required", "MULTI_B:default", "MULTI_C:required"]);
  // A default with a URL in it is a default, not a comment
  assert.deepEqual(reads("c.ts", 'const { API = "http://localhost:3000", NEXT_ONE } = import.meta.env;'), ["API:default", "NEXT_ONE:required"]);
  // Destructuring something that isn't the environment reads nothing
  assert.deepEqual(reads("d.ts", "const { A_B, C_D } = props;\nconst { E_F } = process.env.X_Y_Z;"), ["X_Y_Z:required"]);
}

// ── Not a read ──
{
  const text = [
    "process.env.SET_IT = '1';", // sets
    "process.env.SET_TOO ??= 'd';", // reads and sets a default
    "delete process.env.GONE_ONE;",
    "// process.env.IN_COMMENT",
    " * @see process.env.IN_JSDOC",
    "const s = 'process.env.IN_STRING';",
    "const t = `plain process.env.IN_TEMPLATE text`;",
    "const u = `joined ${process.env.IN_EXPR} here`;",
    "const key = 'X'; const dyn = process.env[key] + process.env['PRE_' + key] + process.env[`TPL_${key}`];",
    "const low = process.env.lowerCase + process.env.Mixed + process.env.A;",
    "const url = 'http://x.test/' + process.env.AFTER_URL;",
    "if (process.env.SAME == process.env.OTHER_SAME) {}",
  ].join("\n");
  assert.deepEqual(reads("a.ts", text), ["SET_TOO:default", "IN_EXPR:required", "AFTER_URL:required", "OTHER_SAME:required", "SAME:required"]);
  // A dynamic name is ignored in every language
  assert.deepEqual(reads("a.py", 'x = os.environ[name]\ny = os.environ.get("PRE_" + name)\nz = os.getenv(f"X_{n}")'), []);
  // A name longer than 64 characters, or one letter, isn't a setting
  assert.deepEqual(reads("a.ts", `process.env.${"A".repeat(65)}; process.env.A;`), []);
  // Files that aren't code, built files and declarations
  assert.deepEqual(E.readEnvReads("README.md", "process.env.IN_DOCS"), []);
  assert.deepEqual(E.readEnvReads("dist/app.min.js", "process.env.MINIFIED"), []);
  assert.deepEqual(E.readEnvReads("types/env.d.ts", "process.env.TYPES"), []);
  assert.equal(E.countsAsCode("src/app.test.ts"), false);
  assert.equal(E.countsAsCode("tests/helper.js"), false);
  assert.equal(E.countsAsCode("src/__mocks__/db.ts"), false);
  assert.equal(E.countsAsCode("src/app.ts"), true);
  assert.equal(E.countsAsCode("README.md"), false);
}

// ── Python ──
{
  const py = [
    "import os",
    'a = os.environ["PYA"]',
    'b = os.environ.get("PYB")',
    'c = os.environ.get("PYC", "d")',
    'd = os.getenv("PYD", None)',
    'e = os.getenv("PYE") or "d"',
    'f = environ.get("PYF", default="x")',
    'g = getenv("PYG")',
    'os.environ["PYSET"] = "1"',
    '# os.environ["IN_COMMENT"]',
    'h = os.environ.get("PYH", int(os.environ.get("PYI", 5)))',
  ].join("\n");
  assert.deepEqual(reads("app.py", py), ["PYA:required", "PYB:required", "PYC:default", "PYD:required", "PYE:default", "PYF:default", "PYG:required", "PYH:default", "PYI:default"]);
}

// ── Go, Rust, Ruby ──
{
  assert.deepEqual(reads("main.go", 'a := os.Getenv("GOA")\nb, ok := os.LookupEnv("GOB")\n*p = os.Getenv("GOC")'), ["GOA:required", "GOB:optional", "GOC:required"]);
  const rs = [
    'let a = std::env::var("RSA").unwrap_or("x".into());',
    'let b = env::var("RSB")?;',
    'let c = option_env!("RSC");',
    'let d = env!("RSD");',
    'let e = env::var_os("RSE").ok();',
    'let f = env::var("RSF").unwrap_or_else(|_| "d".to_string());',
    'let g = std::env::var("RSG").unwrap_or_default();',
    "fn lifetime<'a>(x: &'a str) -> &'a str { std::env::var(\"RSH\").unwrap() }",
  ].join("\n");
  assert.deepEqual(reads("src/main.rs", rs), ["RSA:default", "RSB:required", "RSC:optional", "RSD:required", "RSE:optional", "RSF:default", "RSG:default", "RSH:required"]);
  const rb = ['a = ENV["RBA"]', 'b = ENV.fetch("RBB", "d")', 'c = ENV.fetch("RBC")', "d = ENV['RBD'] || \"x\"", 'ENV["RBSET"] = "1"', 'e = "#{ENV[\'RBE\']}"', 'f = ENV.fetch("RBF") { "block" }', 'g = ENV.fetch("RBG", nil)'].join("\n");
  assert.deepEqual(reads("config/app.rb", rb), ["RBA:required", "RBB:default", "RBC:required", "RBD:default", "RBE:required", "RBF:default", "RBG:optional"]);
}

// ── Java and friends, C#, PHP, Elixir ──
{
  assert.deepEqual(reads("A.java", 'String a = System.getenv("JVA");\nvar b = System.getenv().getOrDefault("JVB", "x");\nvar c = System.getenv().get("JVC");'), ["JVA:required", "JVB:default", "JVC:required"]);
  assert.deepEqual(reads("A.kt", 'val a = System.getenv("KTA") ?: "d"\nval b = System.getenv("KTB")'), ["KTA:default", "KTB:required"]);
  assert.deepEqual(reads("A.cs", 'var a = Environment.GetEnvironmentVariable("CSA");\nvar b = Environment.GetEnvironmentVariable("CSB") ?? "d";'), ["CSA:required", "CSB:default"]);
  assert.deepEqual(reads("a.php", "$a = getenv('PHA');\n$b = $_ENV['PHB'];\n$c = env('PHC', 'd');\n$d = getenv('PHD') ?: 'x';\n$_ENV['PHSET'] = 1;\n$e = env('PHE');"), ["PHA:required", "PHB:required", "PHC:default", "PHD:default", "PHE:required"]);
  assert.deepEqual(reads("a.ex", 'a = System.get_env("EXA")\nb = System.get_env("EXB", "d")\nc = System.fetch_env!("EXC")'), ["EXA:required", "EXB:default", "EXC:required"]);
}

// ── Names the system sets ──
{
  for (const name of ["NODE_ENV", "PATH", "HOME", "USER", "PWD", "SHELL", "TMPDIR", "TEMP", "CI", "TERM", "LANG", "TZ", "HOSTNAME", "GITHUB_TOKEN", "GITHUB_SHA", "RUNNER_OS", "VERCEL_URL", "VERCEL_ENV", "NETLIFY", "XDG_CONFIG_HOME", "LC_ALL", "JAVA_HOME", "PYTHONPATH"]) {
    assert.equal(E.isWellKnown(name), true, name);
    assert.deepEqual(reads("a.ts", `const x = process.env.${name};`), [], name);
  }
  for (const name of ["STRIPE_KEY", "DATABASE_URL", "PORT", "DEBUG", "NETLIFY_AUTH_TOKEN", "API_URL"]) {
    assert.equal(E.isWellKnown(name), false, name);
    assert.equal(reads("a.ts", `const x = process.env.${name};`).length, 1, name);
  }
}

// ── What declares a setting ──
{
  const k = (path) => E.declKind(path);
  for (const p of [".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults", "example.env", "prod.env.example", ".env.local.example", "api/.env.example"]) assert.equal(k(p), "example", p);
  for (const p of [".env", ".env.local", ".env.development", "src/env.ts", "environment.example.ts"]) assert.equal(k(p), null, p);
  for (const p of ["docker-compose.yml", "docker-compose.override.yaml", "compose.yaml", "compose.dev.yml", "deploy/docker-compose.prod.yml"]) assert.equal(k(p), "compose", p);
  for (const p of ["Dockerfile", "Dockerfile.dev", "api/Dockerfile", "web.Dockerfile"]) assert.equal(k(p), "docker", p);
  assert.equal(k(".github/workflows/ci.yml"), "ci");
  assert.equal(k(".github/workflows/release.yaml"), "ci");
  assert.equal(k(".gitlab-ci.yml"), "ci");
  assert.equal(k(".github/dependabot.yml"), null);
  for (const p of ["fly.toml", "render.yaml", "app.json", "vercel.json", "netlify.toml", "wrangler.toml", "apps/web/vercel.json"]) assert.equal(k(p), "deploy", p);
  assert.equal(k("k8s/deployment.yaml"), "k8s");
  assert.equal(k("charts/app/templates/deploy.yaml"), "k8s");
  assert.equal(k("src/config.yaml"), null);
  assert.equal(k("README.md"), "docs");
  assert.equal(k("docs/setup.md"), "docs");
  assert.equal(k("docs/deep/guide.md"), "docs");
  assert.equal(k("packages/x/README.md"), null, "only the root and docs/ are the docs");

  const names = (path, text) => E.declaredNames(path, text)?.names;
  // Example files: `NAME=`, `export NAME=`, and a commented-out setting; not prose, not lower case
  assert.deepEqual(names(".env.example", "# Where the database is\nDATABASE_URL=postgres://localhost/app\nexport REDIS_URL=\n# SENTRY_DSN=\n# Note: this is just a comment\nlower_case=1\nSPACED = 1\n"), ["DATABASE_URL", "REDIS_URL", "SENTRY_DSN", "SPACED"]);

  // Compose: a map, a list, quoted items, a flow value, and ${X} substitutions (with defaults); $$X is an escape
  const compose = [
    "services:",
    "  app:",
    "    environment:",
    "      - DB_URL=postgres://x",
    "      - SECRET_KEY",
    '      - "QUOTED=1"',
    "    image: app",
    "    ports: [\"${PORT_X:-80}:80\"]",
    "    command: echo $$NOT_A_NAME $PLAIN_ONE",
    "  web:",
    "    environment:",
    '      WEB_A: "1"',
    "      WEB_B:",
    "    env_file: [.env]",
    "  job:",
    "    environment: { FLOW_A: 1, FLOW_B: 2 }",
    "    environment_not: { NOT_HERE: 1 }",
  ].join("\n");
  assert.deepEqual(names("docker-compose.yml", compose), ["DB_URL", "FLOW_A", "FLOW_B", "PLAIN_ONE", "PORT_X", "QUOTED", "SECRET_KEY", "WEB_A", "WEB_B"]);

  // Dockerfile: ENV pairs (quoted values), the old `ENV NAME value`, ARG, and a continuation line
  const docker = ["FROM node:22", "ARG BUILD_A=1", 'ENV ENV_A=1 ENV_B="x y" \\', "    ENV_C=3", "ENV OLD_STYLE some value here", "RUN echo ENV NOPE=1", "ARG ONLY_ARG"].join("\n");
  assert.deepEqual(names("Dockerfile", docker), ["BUILD_A", "ENV_A", "ENV_B", "ENV_C", "OLD_STYLE", "ONLY_ARG"]);

  // GitHub workflows: env at every level, secrets.X and vars.X; GitLab: variables
  const workflow = [
    "name: ci",
    "env:",
    "  GLOBAL_A: 1",
    "jobs:",
    "  b:",
    "    steps:",
    "      - run: x",
    "        env:",
    "          STEP_A: ${{ secrets.STEP_SECRET }}",
    "      - run: y",
    "        env: { INLINE_A: 1 }",
    "      - run: z",
    "        # env: COMMENTED_OUT is nothing",
    "        with: { k: ${{ vars.A_VAR }} }",
    "# ${{ secrets.COMMENTED_SECRET }}",
  ].join("\n");
  assert.deepEqual(names(".github/workflows/ci.yml", workflow), ["A_VAR", "GLOBAL_A", "INLINE_A", "STEP_A", "STEP_SECRET"]);
  assert.deepEqual(names(".gitlab-ci.yml", ["variables:", "  GL_A: \"1\"", "  GL_B:", "    value: x", "    description: y", "job:", "  variables:", "    JOB_A: 2", "  script: [x]"].join("\n")), ["GL_A", "GL_B", "JOB_A"]);

  // Kubernetes: env lists, and a ConfigMap's data (but not its file-like keys)
  const kube = ["apiVersion: apps/v1", "kind: Deployment", "spec:", "  containers:", "    - name: app", "      env:", "        - name: K_ONE", "          value: \"1\"", "        - name: K_TWO", "          valueFrom:", "            secretKeyRef: { name: s, key: k }", "---", "apiVersion: v1", "kind: ConfigMap", "data:", "  CM_A: x", "  config.txt: y"].join("\n");
  assert.deepEqual(names("k8s/app.yaml", kube), ["CM_A", "K_ONE", "K_TWO"]);

  // Deploy files
  assert.deepEqual(names("fly.toml", 'app = "x"\n[env]\n  FLY_A = "1"\n  PORT = "8080"\n[http_service]\n  internal_port = 8080\n'), ["FLY_A", "PORT"]);
  assert.deepEqual(names("render.yaml", "services:\n  - type: web\n    envVars:\n      - key: RENDER_A\n        value: 1\n      - key: RENDER_B\n        sync: false\n"), ["RENDER_A", "RENDER_B"]);
  assert.deepEqual(names("app.json", JSON.stringify({ name: "x", env: { APP_A: { description: "x" }, APP_B: { required: false } } })), ["APP_A", "APP_B"]);
  assert.deepEqual(names("vercel.json", JSON.stringify({ env: { VER_A: "@a" }, build: { env: { VER_B: "x" } } })), ["VER_A", "VER_B"]);
  assert.deepEqual(names("app.json", "{ not json"), []);
  assert.deepEqual(names("netlify.toml", '[build]\n  command = "x"\n[build.environment]\n  NET_A = "1"\n[context.production.environment]\n  NET_B = "2"\n'), ["NET_A", "NET_B"]);
  assert.deepEqual(names("wrangler.toml", 'name = "w"\n[vars]\nWR_A = "1"\n[env.production.vars]\nWR_B = "2"\n'), ["WR_A", "WR_B"]);
  assert.deepEqual(names("wrangler.toml", 'name = "w"\nvars = { WR_C = "1", "WR_D" = "2" }\n'), ["WR_C", "WR_D"]);

  // Docs: whole words only
  assert.deepEqual(names("README.md", "Set STRIPE_KEY and DATABASE_URL. Not a part of FOO_BAR_2 or xFOO_BAR, nor foo_bar.").sort(), ["DATABASE_URL", "FOO_BAR_2", "STRIPE_KEY"]);

  // Which kinds a repository uses: a workflow that only sets CI isn't a place for settings; the docs count when they mention one that is declared
  const decls = E.collectDecls([
    { path: ".env.example", text: "DATABASE_URL=\nSTRIPE_KEY=\n" },
    { path: "docker-compose.yml", text: "services:\n a:\n  environment:\n   - DATABASE_URL\n" },
    { path: ".github/workflows/ci.yml", text: "env:\n  CI: true\n" },
    { path: "Dockerfile", text: "ENV NODE_ENV=production\n" },
    { path: "README.md", text: "DATABASE_URL is the database" },
    { path: "api/.env.example", text: "OTHER_ONE=\n" },
  ]);
  assert.deepEqual(decls.kinds, ["example", "compose", "docs"]);
  assert.equal(decls.example, ".env.example");
  assert.ok(decls.names.example.has("OTHER_ONE"), "any example file declares");
  const quiet = E.collectDecls([{ path: ".env.example", text: "A_B=1" }, { path: "README.md", text: "Nothing about settings, just SOME_WORD." }]);
  assert.deepEqual(quiet.kinds, ["example"], "a README that mentions none of the declared names isn't a place for settings");
  assert.deepEqual(E.collectDecls([]).kinds, []);
  // An empty example file is still the place
  assert.deepEqual(E.collectDecls([{ path: ".env.example", text: "" }]).kinds, ["example"]);
}

// ── Your own .env: names only, never a value ──
{
  // Two halves, so this file never holds a whole key.
  const VALUE = "sk-" + "ant-api03-" + "TheValueNeverTravels0123456789";
  const TAIL = "NeverTravels0123456789";
  const text = [`STRIPE_KEY=${VALUE}`, `export OTHER_KEY = "${VALUE}"`, `  SPACED_KEY=${VALUE}  `, "# COMMENTED=x", "lower_case=1", `QUOTED_KEY='${VALUE}'`, `NO_VALUE=`, "not a setting"].join("\r\n");
  const names = E.localNames(text);
  assert.deepEqual(names, ["NO_VALUE", "OTHER_KEY", "QUOTED_KEY", "SPACED_KEY", "STRIPE_KEY"]);
  const out = JSON.stringify(names);
  assert.ok(!out.includes(VALUE) && !out.includes(TAIL) && !out.includes("sk-"), "no part of a value is in what it returns");
  assert.deepEqual(E.localNames(""), []);
  assert.deepEqual(E.LOCAL_ENV_FILES, [".env", ".env.local", ".env.development", ".env.development.local"]);
}

// ── The words ──
{
  const dec = (kinds, example = ".env.example") => ({ kinds, example, names: Object.fromEntries(E.KINDS.map((x) => [x, new Set()])) });
  const view = E.assemble({
    added: [
      { name: "STRIPE_KEY", places: [{ path: "src/pay.ts", line: 12, }, { path: "src/billing.ts", line: 3 }], modes: ["required", "default"] },
      { name: "SENTRY_DSN", places: [{ path: "src/obs.ts", line: 4 }], modes: ["default"] },
      { name: "LOG_LEVEL", places: [{ path: "src/log.ts", line: 9 }], modes: ["optional"] },
    ],
    gone: ["OLD_TOKEN", "NEVER_DECLARED"],
    decls: { ...dec(["example", "deploy", "docs"]), names: { ...dec([]).names, example: new Set(["SENTRY_DSN", "LOG_LEVEL", "OLD_TOKEN"]), deploy: new Set(["SENTRY_DSN", "LOG_LEVEL", "STRIPE_KEY_NOT"]), docs: new Set(["SENTRY_DSN", "LOG_LEVEL", "OLD_TOKEN"]) } },
    base: "abc",
    at: "2026-01-01T00:00:00.000Z",
  });
  // The one with something missing first; the first place is the first by path
  assert.deepEqual(view.added.map((a) => a.name), ["STRIPE_KEY", "LOG_LEVEL", "SENTRY_DSN"]);
  const stripe = view.added[0];
  assert.deepEqual(stripe.first, { path: "src/billing.ts", line: 3 });
  assert.equal(stripe.places, 2);
  assert.equal(stripe.need, "required", "any read with no default makes it required");
  assert.deepEqual(stripe.where, [{ kind: "example", has: false }, { kind: "deploy", has: false }, { kind: "docs", has: false }]);
  assert.equal(view.added.find((a) => a.name === "LOG_LEVEL").need, "optional");
  assert.equal(view.added.find((a) => a.name === "SENTRY_DSN").need, "default");
  // A name nothing declares isn't "left over"
  assert.deepEqual(view.gone, [{ name: "OLD_TOKEN", still: ["example", "docs"] }]);

  assert.equal(E.verdictLine(view), "3 new settings, 1 missing from .env.example, 1 no longer read");
  assert.equal(
    E.envsShipText(view),
    "New settings: STRIPE_KEY (not in .env.example, deploy config and README), LOG_LEVEL, SENTRY_DSN. No longer read: OLD_TOKEN (still in .env.example and README)",
  );
  assert.equal(E.envsTellText({ ...view, gone: [] }).split("\n")[1], "- Add STRIPE_KEY to .env.example and the deploy config, and say in the README what it is for.");
  const tell = E.envsTellText(view);
  assert.ok(tell.includes("- Nothing reads OLD_TOKEN any more but it is still in .env.example and the README: remove it there"));
  assert.ok(tell.endsWith("Put placeholder values in example files, never real ones."));
  assert.ok(!tell.includes("LOG_LEVEL") && !tell.includes("SENTRY_DSN"), "a name that is declared everywhere isn't asked for");

  // Everything declared: still said once, and nothing to send
  const fine = E.assemble({ added: [{ name: "SENTRY_DSN", places: [{ path: "a.ts", line: 1 }], modes: ["default"] }], gone: [], decls: { ...dec(["example"]), names: { ...dec([]).names, example: new Set(["SENTRY_DSN"]) } }, base: null, at: "x" });
  assert.equal(E.verdictLine(fine), "1 new setting, all declared");
  assert.equal(E.envsShipText(fine), "New settings: SENTRY_DSN");
  assert.equal(E.envsTellText(fine), null);
  // A repository with no place for settings: no kinds, no missing
  const bare = E.assemble({ added: [{ name: "SENTRY_DSN", places: [{ path: "a.ts", line: 1 }], modes: ["required"] }], gone: [], decls: dec([], null), base: null, at: "x" });
  assert.equal(E.verdictLine(bare), "1 new setting");
  assert.deepEqual(bare.added[0].where, []);
  assert.equal(E.envsTellText(bare), null);
  // Nothing at all
  const none = E.assemble({ added: [], gone: [], decls: dec(["example"]), base: null, at: "x" });
  assert.equal(E.envsShipText(none), null);
  assert.equal(E.verdictLine(none), null);
  assert.equal(E.envsTellText(none), null);
  assert.equal(E.hasEnvs(none), false);
  // Left over alone
  const left = { added: [], gone: [{ name: "OLD_TOKEN", still: ["example"] }], example: ".env.example" };
  assert.equal(E.envsShipText(left), "No longer read: OLD_TOKEN (still in .env.example)");
  assert.equal(E.verdictLine({ ...left, kinds: ["example"] }), "1 no longer read");
  // More than four are counted, not listed
  const many = { added: Array.from({ length: 6 }, (_, i) => ({ name: `NAME_${i}`, where: [{ kind: "example", has: true }] })), gone: [], example: ".env.example" };
  assert.equal(E.envsShipText(many), "New settings: NAME_0, NAME_1, NAME_2, NAME_3, and 2 more");
  // The tie goes to the example file
  assert.deepEqual(E.verdictFacts({ added: [{ where: [{ kind: "docs", has: false }, { kind: "example", has: false }] }], gone: [], kinds: ["example", "docs"], example: ".env.example" }), { added: 1, missing: 1, where: "example", gone: 0 });
  // Local names say something only about a name with no default
  const withLocal = E.withLocal(view, new Set(["STRIPE_KEY"]));
  assert.deepEqual(withLocal.added.map((a) => [a.name, a.local]), [["STRIPE_KEY", "set"], ["LOG_LEVEL", null], ["SENTRY_DSN", null]]);
  assert.deepEqual(E.withLocal(view, new Set()).added[0].local, "unset");
  assert.deepEqual(E.withLocal(view, null).added.map((a) => a.local), [null, null, null]);
  // The same list is the same signature
  assert.equal(E.envsSignature(view), E.envsSignature(JSON.parse(JSON.stringify(view))));
  assert.notEqual(E.envsSignature(view), E.envsSignature(fine));
  // The answer fits its contract, and the words are translated
  C.envsRead.output.parse(view);
  C.envsRead.output.parse({ added: [], gone: [], kinds: [], example: null, more: 0, partial: false, base: null, at: "x" });
  for (const key of ["1 new setting", "{n} new settings", "{n} missing from {where}", "No default", "read in {n} places", "not in {where}", "Settings the change needs", "Look in your local .env for the names", "Nothing to send: no setting is missing and none is left over."]) assert.ok(key in ES, `translated: ${key}`);
  for (const [en, es] of Object.entries(ES)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), `placeholders: ${en}`);
}

// ── A real repository: a base, a branch that reads new names, a read that went away, and files not tracked yet ──
let git = null;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
  git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
} catch {
  console.log("envs: git not installed, repository part skipped");
}
if (git) {
  const S = await load("/server/envs.ts");
  const { git: realRun } = await load("/server/git.ts");
  const made = [];
  const repo = async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "faro-envs-")));
    made.push(dir);
    git(dir, "init", "-q", "-b", "main");
    return dir;
  };
  const put = async (dir, rel, body) => {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), body);
  };
  try {
    const dir = await repo();
    // The base: DATABASE_URL and OLD_TOKEN are declared in the example file and compose; MULTI_BASE is read in a destructuring over lines
    await put(dir, ".gitignore", ".env\n.env.local\n");
    await put(dir, "src/config.ts", ["export const db = process.env.DATABASE_URL;", "export const old = process.env.OLD_TOKEN;", "export const shared = process.env.SHARED_ONE;", "export const extra = process.env.NEW_ONE_EXTRA;", ""].join("\n"));
    await put(dir, "src/multi.ts", ["const {", "  MULTI_BASE,", "  OTHER_BASE = 1,", "} = process.env;", "export { MULTI_BASE, OTHER_BASE };", ""].join("\n"));
    await put(dir, ".env.example", "DATABASE_URL=\nOLD_TOKEN=\nSHARED_ONE=\n");
    await put(dir, "docker-compose.yml", "services:\n  app:\n    environment:\n      - DATABASE_URL\n      - OLD_TOKEN\n");
    await put(dir, "README.md", "Set DATABASE_URL to the database, and OLD_TOKEN for the old thing.\n");
    await put(dir, ".github/workflows/ci.yml", "name: ci\nenv:\n  CI: true\njobs: {}\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "feature");

    // Nothing changed yet
    S.resetEnvs();
    const clean = await S.readEnvs(dir, { fresh: true, localNames: true });
    assert.deepEqual([clean.added, clean.gone], [[], []]);
    assert.equal(await S.envsEvidence(dir), null);

    // The branch: OLD_TOKEN's read goes, two new reads come, one is in a test, one is already read elsewhere, one is a longer name's prefix
    await put(dir, "src/config.ts", ["export const db = process.env.DATABASE_URL;", "export const shared = process.env.SHARED_ONE;", "export const extra = process.env.NEW_ONE_EXTRA;", "export const stripe = process.env.NEW_ONE;", 'export const level = process.env.WITH_DEFAULT ?? "info";', ""].join("\n"));
    await put(dir, "src/b.ts", "export const m = process.env.MULTI_BASE;\n// process.env.IN_A_COMMENT\n");
    await put(dir, "tests/config.test.ts", "process.env.ONLY_IN_TESTS = process.env.ONLY_IN_TESTS ?? 'x';\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "reads");
    // Not committed, and not tracked: a Python file
    await put(dir, "scripts/job.py", 'import os\nkey = os.environ["PY_NEW"]\n');
    // Your own .env (ignored by git): sets NEW_ONE, not PY_NEW. The value is two halves, so this file never holds a whole key.
    const VALUE = "sk-" + "live-" + "NeverLeavesTheMachine987654";
    await put(dir, ".env", `NEW_ONE=${VALUE}\nOTHER_THING=${VALUE}\n`);

    const calls = [];
    const run = (cwd, args, opts) => {
      calls.push(args[0]);
      return realRun(cwd, args, opts);
    };
    S.resetEnvs();
    const view = await S.readEnvs(dir, { run, localNames: true });
    assert.deepEqual(view.added.map((a) => a.name), ["NEW_ONE", "PY_NEW", "WITH_DEFAULT"], "new: read in what the branch added, and nowhere at the fork");
    assert.deepEqual(view.kinds, ["example", "compose", "docs"], "the kinds this repository declares settings in: a workflow that only sets CI isn't one");
    assert.equal(view.example, ".env.example");
    const one = view.added.find((a) => a.name === "NEW_ONE");
    assert.deepEqual(one.first, { path: "src/config.ts", line: 4 });
    assert.equal(one.places, 1);
    assert.equal(one.need, "required");
    assert.deepEqual(one.where, [{ kind: "example", has: false }, { kind: "compose", has: false }, { kind: "docs", has: false }]);
    assert.equal(one.local, "set", "your .env sets it");
    const py = view.added.find((a) => a.name === "PY_NEW");
    assert.deepEqual(py.first, { path: "scripts/job.py", line: 2 });
    assert.equal(py.local, "unset", "your .env doesn't");
    const dflt = view.added.find((a) => a.name === "WITH_DEFAULT");
    assert.equal(dflt.need, "default");
    assert.equal(dflt.local, null, "nothing is said about a name with a default");
    assert.deepEqual(view.gone, [{ name: "OLD_TOKEN", still: ["example", "compose", "docs"] }], "no longer read, and still declared");
    assert.equal(view.partial, false);
    assert.equal(view.more, 0);
    assert.match(view.base ?? "", /^[0-9a-f]{40}$/);
    C.envsRead.output.parse(view);

    // Never a value: not in the answer, the line for the pull request, or what the agent is told
    const everything = JSON.stringify(view) + (await S.envsEvidence(dir)) + E.envsTellText(view);
    assert.ok(!everything.includes(VALUE) && !everything.includes("NeverLeavesTheMachine") && !everything.includes("sk-live"), "no value anywhere");
    assert.equal(E.verdictLine(view), "3 new settings, 3 missing from .env.example, 1 no longer read");
    assert.equal(
      await S.envsEvidence(dir),
      "New settings: NEW_ONE (not in .env.example, compose file and README), PY_NEW (not in .env.example, compose file and README), WITH_DEFAULT (not in .env.example, compose file and README). No longer read: OLD_TOKEN (still in .env.example, compose file and README)",
    );
    assert.ok(!JSON.stringify(await S.readEnvs(dir, { localNames: false })).includes("NeverLeaves"));
    assert.deepEqual((await S.readEnvs(dir, { localNames: false })).added.map((a) => a.local), [null, null, null], "off reads no .env: nothing is said of it");

    // Kept per state of the files: asking again reads nothing, a changed file reads again
    const greps = () => calls.filter((c) => c === "grep").length;
    assert.equal(greps(), 2, "one grep for the fork, one for now");
    await S.readEnvs(dir, { run, localNames: true });
    assert.equal(greps(), 2, "the second ask came from what was kept");
    await appendFile(join(dir, "scripts/job.py"), 'other = os.environ.get("PY_OTHER", "d")\n');
    const again = await S.readEnvs(dir, { run, localNames: true });
    assert.equal(greps(), 4, "a changed file reads again");
    assert.deepEqual(again.added.map((a) => a.name), ["NEW_ONE", "PY_NEW", "PY_OTHER", "WITH_DEFAULT"]);
    // Your .env is read each time, so a name you add shows at once
    await put(dir, ".env", `NEW_ONE=${VALUE}\nPY_NEW=${VALUE}\n`);
    assert.equal((await S.readEnvs(dir, { run, localNames: true })).added.find((a) => a.name === "PY_NEW").local, "set");
    assert.equal(greps(), 4, "and costs no read of the repository");

    // The example file is brought up to date, and what is left over is removed: nothing missing, nothing left
    await put(dir, ".env.example", "DATABASE_URL=\nSHARED_ONE=\nNEW_ONE=\nPY_NEW=\nPY_OTHER=\nWITH_DEFAULT=\n");
    await put(dir, "docker-compose.yml", "services:\n  app:\n    environment:\n      - DATABASE_URL\n      - NEW_ONE\n      - PY_NEW\n      - PY_OTHER\n      - WITH_DEFAULT\n");
    await put(dir, "README.md", "Set DATABASE_URL to the database. NEW_ONE, PY_NEW, PY_OTHER and WITH_DEFAULT are new.\n");
    const done = await S.readEnvs(dir, { run, localNames: true });
    assert.deepEqual(done.gone, []);
    assert.ok(done.added.every((a) => a.where.every((w) => w.has)), "all declared now");
    assert.equal(E.envsTellText(done), null);
    assert.equal(E.verdictLine(done), "4 new settings, all declared");

    // A removed read that nothing declares is not said (nothing is left over)
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "declared");
    await put(dir, "src/config.ts", ["export const db = process.env.DATABASE_URL;", ""].join("\n"));
    const dropped = await S.readEnvs(dir, { fresh: true, localNames: false });
    assert.deepEqual(dropped.gone.map((g) => g.name), ["SHARED_ONE"], "SHARED_ONE is in the example file and nothing reads it now");

    // A folder that is not a repository, and one that is not a path
    const plain = await realpath(await mkdtemp(join(tmpdir(), "faro-envs-plain-")));
    made.push(plain);
    assert.deepEqual((await S.readEnvs(plain, { localNames: true })).added, []);
    assert.deepEqual((await S.readEnvs("relative/path", { localNames: true })).added, []);

    // A repository with only an example file: no compose, no deploy, no docs row
    const small = await repo();
    await put(small, "app.py", 'import os\nx = os.environ["OLD_ONE"]\n');
    await put(small, ".env.example", "OLD_ONE=\n");
    git(small, "add", "-A");
    git(small, "commit", "-q", "-m", "base");
    git(small, "checkout", "-q", "-b", "work");
    await put(small, "app.py", 'import os\nx = os.environ["OLD_ONE"]\ny = os.getenv("FRESH_ONE")\n');
    S.resetEnvs();
    const only = await S.readEnvs(small, { fresh: true, localNames: true });
    assert.deepEqual(only.kinds, ["example"]);
    assert.deepEqual(only.added.map((a) => [a.name, a.where.map((w) => w.kind)]), [["FRESH_ONE", ["example"]]], "a repository with no compose file gets no compose row");
    assert.equal(only.added[0].local, null, "no local .env file at all: nothing is said");
    assert.equal(E.verdictLine(only), "1 new setting, 1 missing from .env.example");

    // A repository that declares its settings nowhere: the names are listed, nothing is missing
    const bare = await repo();
    await put(bare, "main.go", 'package main\nfunc main() { _ = os.Getenv("HOME") }\n');
    git(bare, "add", "-A");
    git(bare, "commit", "-q", "-m", "base");
    git(bare, "checkout", "-q", "-b", "work");
    await put(bare, "main.go", 'package main\nfunc main() { _ = os.Getenv("HOME"); _, _ = os.LookupEnv("TOKEN_X") }\n');
    const nothing = await S.readEnvs(bare, { fresh: true });
    assert.deepEqual(nothing.kinds, []);
    assert.deepEqual(nothing.added.map((a) => [a.name, a.need, a.where.length]), [["TOKEN_X", "optional", 0]]);
    assert.equal(E.envsTellText(nothing), null);

    // Every kind of file that declares settings is found where it is, however deep: each declares BASE_NAME, so each is a kind in use
    const every = await repo();
    await put(every, "src/a.ts", "export const a = process.env.BASE_NAME;\n");
    await put(every, "api/.env.example", "BASE_NAME=\n");
    await put(every, "deploy/docker-compose.prod.yml", "services:\n  a:\n    environment:\n      BASE_NAME: x\n");
    await put(every, "api/Dockerfile", "FROM node\nENV BASE_NAME=1\n");
    await put(every, ".github/workflows/ci.yml", "env:\n  BASE_NAME: x\njobs: {}\n");
    await put(every, "infra/k8s/app.yaml", "kind: Deployment\nspec:\n  env:\n    - name: BASE_NAME\n      value: x\n");
    await put(every, "apps/web/fly.toml", '[env]\n  BASE_NAME = "1"\n');
    await put(every, "docs/setup.md", "Set BASE_NAME first.\n");
    git(every, "add", "-A");
    git(every, "commit", "-q", "-m", "base");
    git(every, "checkout", "-q", "-b", "work");
    await put(every, "src/a.ts", "export const a = process.env.BASE_NAME;\nexport const b = process.env.BRAND_NEW;\n");
    const all = await S.readEnvs(every, { fresh: true });
    assert.deepEqual(all.kinds, ["example", "compose", "docker", "ci", "k8s", "deploy", "docs"]);
    assert.deepEqual(all.added.map((a) => [a.name, a.where.map((w) => w.has)]), [["BRAND_NEW", [false, false, false, false, false, false, false]]]);
    assert.equal(E.verdictLine(all), "1 new setting, 1 missing from .env.example");
    assert.match(E.envsTellText(all), /- Add BRAND_NEW to \.env\.example, the compose file, the Dockerfile, the CI config, the Kubernetes manifests and the deploy config, and say in the README what it is for\./);

    // A destructuring over several lines, at the fork and now: a member that goes is no longer read, one that comes is new
    const multi = await repo();
    await put(multi, "src/m.ts", "const {\n  KEEP_ONE,\n  DROP_ONE,\n} = process.env;\nexport { KEEP_ONE, DROP_ONE };\n");
    await put(multi, ".env.example", "KEEP_ONE=\nDROP_ONE=\n");
    git(multi, "add", "-A");
    git(multi, "commit", "-q", "-m", "base");
    git(multi, "checkout", "-q", "-b", "work");
    await put(multi, "src/m.ts", "const {\n  KEEP_ONE,\n  NEW_MULTI = 3,\n} = process.env;\nexport { KEEP_ONE, NEW_MULTI };\n");
    const spans = await S.readEnvs(multi, { fresh: true });
    assert.deepEqual(spans.added.map((a) => [a.name, a.need, a.first]), [["NEW_MULTI", "default", { path: "src/m.ts", line: 3 }]]);
    assert.deepEqual(spans.gone, [{ name: "DROP_ONE", still: ["example"] }]);
    assert.equal(E.envsShipText(spans), "New settings: NEW_MULTI (not in .env.example). No longer read: DROP_ONE (still in .env.example)");

    // Only docs or config changed: nothing to read, so nothing is searched
    const docs = await repo();
    await put(docs, "src/a.ts", "export const a = process.env.DOC_ONE;\n");
    await put(docs, ".env.example", "DOC_ONE=\n");
    git(docs, "add", "-A");
    git(docs, "commit", "-q", "-m", "base");
    git(docs, "checkout", "-q", "-b", "work");
    await put(docs, "README.md", "Hello\n");
    const docCalls = [];
    const quiet = await S.readEnvs(docs, { fresh: true, run: (cwd, args, opts) => (docCalls.push(args[0]), realRun(cwd, args, opts)) });
    assert.deepEqual([quiet.added, quiet.gone], [[], []]);
    assert.ok(!docCalls.includes("grep"), "no search when no code changed");

    // A search that comes back too big: what it had is used, it is said so, and nothing is called "no longer read" from it
    const noisy = await repo();
    await put(noisy, "src/a.ts", "export const a = process.env.WAS_HERE;\n");
    await put(noisy, ".env.example", "WAS_HERE=\n");
    git(noisy, "add", "-A");
    git(noisy, "commit", "-q", "-m", "base");
    git(noisy, "checkout", "-q", "-b", "work");
    await put(noisy, "src/a.ts", "export const a = process.env.NOW_HERE;\n");
    const cut = await S.readEnvs(noisy, {
      fresh: true,
      run: async (cwd, args, opts) => {
        if (args[0] !== "grep" || !args.includes("--untracked")) return realRun(cwd, args, opts);
        const out = await realRun(cwd, args, opts);
        throw Object.assign(new Error("stdout maxBuffer length exceeded"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", stdout: out });
      },
    });
    assert.equal(cut.partial, true);
    assert.deepEqual(cut.added.map((a) => a.name), ["NOW_HERE"]);
    assert.deepEqual(cut.gone, [], "a search that didn't finish can't say something is no longer read");
    assert.equal((await S.readEnvs(noisy, { fresh: true })).gone.length, 1, "finished, it can");

    // The calls the Changes tab makes: the card's read honours the setting, and "Tell the agent" goes once for each list
    const handlers = new Map();
    let localOn = true;
    const wire = S.registerEnvs({ handle: (rpc, fn) => handlers.set(rpc.name, fn) }, { values: async () => ({ envsLocalNames: localOn }) });
    assert.deepEqual([...handlers.keys()].sort(), ["faro.envs.read", "faro.envs.tell"]);
    const card = await handlers.get("faro.envs.read")({ cwd: dir });
    assert.equal(card.added.find((a) => a.name === "PY_NEW").local, "set", "the setting is on: your .env has PY_NEW");
    C.envsRead.output.parse(card);
    const cardOn = await handlers.get("faro.envs.read")({ cwd: small, fresh: true });
    assert.equal(cardOn.added[0].local, null);
    localOn = false;
    const off = await handlers.get("faro.envs.read")({ cwd: dir });
    assert.ok(off.added.some((a) => a.name === "PY_NEW"));
    assert.deepEqual(off.added.map((a) => a.local).filter(Boolean), [], "off: nothing is said about your .env");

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
    const tell = handlers.get("faro.envs.tell");
    const lead = fake("lead", "idle");
    assert.deepEqual(await tell({ cwd: small, agentId: "lead" }, { paseo }), { ok: true, queued: false, message: "Sent to the agent." });
    assert.equal(lead.sent.length, 1);
    assert.match(lead.sent[0], /^This change reads environment variables that this repository doesn't declare everywhere/);
    assert.match(lead.sent[0], /- Add FRESH_ONE to \.env\.example\./);
    assert.match(lead.sent[0], /Put placeholder values in example files, never real ones\.$/);
    assert.ok(typeof lead.meta["faro.envs.told"] === "string");
    assert.deepEqual(await tell({ cwd: small, agentId: "lead" }, { paseo }), { ok: true, queued: false, message: "The agent already has this list." });
    assert.equal(lead.sent.length, 1);
    // A new list is sent again, and a working agent gets it at the end of its turn
    await put(small, "app.py", 'import os\nx = os.environ["OLD_ONE"]\ny = os.getenv("FRESH_ONE")\nz = os.getenv("ANOTHER_ONE")\n');
    assert.equal((await tell({ cwd: small, agentId: "lead" }, { paseo })).message, "Sent to the agent.");
    assert.equal(lead.sent.length, 2);
    const working = fake("busy", "running");
    const queued = await tell({ cwd: small, agentId: "busy" }, { paseo });
    assert.deepEqual([queued.ok, queued.queued, queued.message], [true, true, "Queued for when the turn ends."]);
    assert.equal(working.sent.length, 0);
    assert.equal((await tell({ cwd: small, agentId: "gone" }, { paseo })).message, "That agent is gone.");
    // Nothing to say when nothing is missing
    await put(small, ".env.example", "OLD_ONE=\nFRESH_ONE=\nANOTHER_ONE=\n");
    fake("calm", "idle");
    assert.deepEqual(await tell({ cwd: small, agentId: "calm" }, { paseo }), { ok: false, message: "Nothing to send: no setting is missing and none is left over.", queued: false });
    assert.equal(typeof wire.dispose, "function");
  } finally {
    for (const dir of made) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

console.log("envs: ok");
