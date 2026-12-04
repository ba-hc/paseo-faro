/**
 * "Does it start?": start the app from a throwaway copy on a free port.
 * Faro arm: `faro.boot.run` + `faro.boot.state`, a local Node server; no model. Plain arm: one model
 * reads the change and says whether it starts (and whether the base started). Score: F1 over the
 * verdict units.
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = {
  starts: ["verdict:starts"],
  broken: ["verdict:no-start", "base:starts"],
};

const START_PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { start: "node server.mjs", test: "node --test" } }, null, 2)}\n`;

const SERVER = [
  'import { createServer } from "node:http";',
  "",
  "const port = Number(process.env.PORT) || 3000;",
  "",
  "createServer((req, res) => {",
  '  res.writeHead(200, { "content-type": "text/plain" });',
  '  res.end("ok");',
  '}).listen(port, "127.0.0.1");',
  "",
].join("\n");

const STARTS_CHANGE = SERVER.replace('res.end("ok");', 'res.end("ready");');

const BROKEN_CHANGE = [
  'import { createServer } from "node:http";',
  "",
  "const token = process.env.APP_TOKEN;",
  "if (!token) {",
  '  console.error("APP_TOKEN is not set");',
  "  process.exit(1);",
  "}",
  "",
  "const port = Number(process.env.PORT) || 3000;",
  "",
  "createServer((req, res) => {",
  '  res.writeHead(200, { "content-type": "text/plain" });',
  '  res.end("ok");',
  '}).listen(port, "127.0.0.1");',
  "",
].join("\n");

const SEEDS = {
  starts: {
    base: { "package.json": START_PACKAGE, "server.mjs": SERVER },
    change: { "server.mjs": STARTS_CHANGE },
  },
  broken: {
    base: { "package.json": START_PACKAGE, "server.mjs": SERVER },
    change: { "server.mjs": BROKEN_CHANGE },
  },
};

export function rpcInputs() {
  return [
    { method: "faro.boot.run", input: { cwd: "/tmp/faro-bench" } },
    { method: "faro.boot.state", input: { cwd: "/tmp/faro-bench" } },
  ];
}

export default {
  id: "an-boot",
  title: "Does it start?",
  kind: "quality",
  limitS: 420,
  items: [{ id: "starts" }, { id: "broken" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, SEEDS[item.id]) };
  },

  async faro(ctx, item, prep) {
    const before = await ctx.rpc("faro.boot.state", { cwd: prep.cwd });
    const start = await ctx.rpc("faro.boot.run", { cwd: prep.cwd });
    if (!start.ok) throw new Error(start.message);
    const record = await ctx.poll(
      async () => {
        const now = await ctx.rpc("faro.boot.state", { cwd: prep.cwd });
        if (now.job) return null;
        return now.result && now.result.at !== (before.result?.at ?? null) ? now.result : null;
      },
      { everyS: 3, limitS: 300 },
    );
    return {
      output: JSON.stringify({ verdict: record.verdict, base: record.base?.verdict ?? "not-tried" }),
      meta: faroMeta("faro.boot.run, faro.boot.state"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The working tree changes how the app starts (package.json's start script runs server.mjs). Does it still start, and would it have started at the branch base (main)? Answer verdict starts|page-fails|no-start|inconclusive, and base starts|page-fails|no-start|not-tried.",
      '{"verdict":"starts","base":"starts"}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "boot", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const verdict = strings(answer?.verdict)[0];
    const pred = verdict ? [`verdict:${verdict}`] : [];
    const want = TRUTH[item.id] ?? [];
    if (want.some((unit) => unit.startsWith("base:"))) {
      const base = strings(answer?.base)[0];
      if (base) pred.push(`base:${base}`);
    }
    return scoreOf(want, pred, "boot verdicts");
  },
};
