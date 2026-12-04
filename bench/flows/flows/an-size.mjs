/**
 * "Build size": build the old code and the working tree, then compare what a browser downloads.
 * Faro arm: `faro.size.run` + `faro.size.state`, local Node build; no model. Plain arm: one model
 * reads the build and the change. Score: F1 over the verdict and the file that grew.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, slash, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { larger: ["verdict:bigger", "file:app.js"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { build: "node scripts/build.mjs", test: "node --test" } }, null, 2)}\n`;

const BUILD = [
  'import { mkdir, readFile, writeFile } from "node:fs/promises";',
  'import { join } from "node:path";',
  "",
  'const source = await readFile(join(process.cwd(), "src/app.js"), "utf8");',
  'const banner = "/* orchard build */\\n";',
  'await mkdir(join(process.cwd(), "dist"), { recursive: true });',
  'await writeFile(join(process.cwd(), "dist/app.js"), banner + source);',
  "",
].join("\n");

const APP = ["export function hello(name) {", "  return `hello ${name}`;", "}", ""].join("\n");

/** Deterministic bytes that gzip badly, so a 24 KB addition is a real download-size change. */
function noise(length) {
  let seed = 0x9e3779b9;
  let out = "";
  while (out.length < length) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    out += seed.toString(36);
  }
  return out.slice(0, length);
}

const CHANGE = {
  "src/app.js": [
    "export function hello(name) {",
    "  return `hello ${name}`;",
    "}",
    "",
    `export const CATALOG = "${noise(24000)}";`,
    "",
  ].join("\n"),
};

const BASE = {
  "package.json": PACKAGE,
  "scripts/build.mjs": BUILD,
  "src/app.js": APP,
};

export function rpcInputs() {
  return [
    { method: "faro.size.run", input: { cwd: "/tmp/faro-bench" } },
    { method: "faro.size.state", input: { cwd: "/tmp/faro-bench" } },
  ];
}

export default {
  id: "an-size",
  title: "Build size",
  kind: "quality",
  limitS: 300,
  items: [{ id: "larger" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const before = await ctx.rpc("faro.size.state", { cwd: prep.cwd });
    const start = await ctx.rpc("faro.size.run", { cwd: prep.cwd });
    if (!start.ok) throw new Error(start.message);
    const record = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.size.state", { cwd: prep.cwd });
        if (now.job) return null;
        return now.result && now.result.at !== (before.result?.at ?? null) ? now.result : null;
      },
      { everyS: 3, limitS: 240 },
    );
    const files = (record.changes ?? []).filter((change) => change.status === "grown" || change.status === "added").map((change) => slash(change.name));
    return {
      output: JSON.stringify({ verdict: record.verdict, files: [...new Set(files)].sort() }),
      meta: faroMeta("faro.size.run, faro.size.state"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "Build the old code (branch main) and the working tree with the repo's build script. Compare what each writes: does a browser download more, less or about the same? Which built file grew (its name, for example app.js)?",
      '{"verdict":"bigger","files":["app.js"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "size", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const verdict = strings(answer?.verdict)[0];
    const pred = verdict ? [`verdict:${verdict}`] : [];
    for (const file of strings(answer?.files)) pred.push(`file:${slash(file).split("/").pop()}`);
    return scoreOf(TRUTH[item.id] ?? [], pred, "build size");
  },
};
