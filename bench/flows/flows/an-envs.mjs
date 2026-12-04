/**
 * "Settings the change needs": environment names the branch starts reading and stops reading.
 * Faro arm: `faro.envs.read`, git only; no model. Plain arm: one model reads the same diff and
 * declaration files. Score: F1 over `+NAME` (new) and `-NAME` (no longer read, still declared).
 */
import { faroMeta, jsonOf, plainMeta, plainPrompt, scoreOf, setupRepo, strings } from "../fixtures/analyzers/common.mjs";

const TRUTH = { config: ["+STRIPE_KEY", "+SENTRY_DSN", "-LEGACY_FLAG"] };

const PACKAGE = `${JSON.stringify({ name: "orchard", private: true, type: "module", scripts: { test: "node --test" } }, null, 2)}\n`;

const BASE = {
  "package.json": PACKAGE,
  ".env.example": ["PORT=3000", "LEGACY_FLAG=on", ""].join("\n"),
  "README.md": ["# Orchard", "", "Set PORT to change the port.", ""].join("\n"),
  "src/config.js": [
    "export const port = Number(process.env.PORT) || 3000;",
    'export const legacy = process.env.LEGACY_FLAG === "on";',
    'export const region = process.env.REGION || "eu";',
    "",
  ].join("\n"),
};

const CHANGE = {
  "src/config.js": [
    "export const port = Number(process.env.PORT) || 3000;",
    'export const region = process.env.REGION || "eu";',
    "",
  ].join("\n"),
  "src/app.js": [
    'import { port } from "./config.js";',
    "",
    "export const stripeKey = process.env.STRIPE_KEY;",
    'export const sentryDsn = process.env.SENTRY_DSN ?? "https://sentry.example";',
    "export const endpoint = `http://127.0.0.1:${port}`;",
    "",
  ].join("\n"),
};

export function rpcInputs() {
  return [{ method: "faro.envs.read", input: { cwd: "/tmp/faro-bench", fresh: true } }];
}

export default {
  id: "an-envs",
  title: "Settings the change needs",
  kind: "quality",
  limitS: 180,
  items: [{ id: "config" }],

  async setup(ctx, item) {
    return { cwd: await setupRepo(ctx, item, { base: BASE, change: CHANGE }) };
  },

  async faro(ctx, item, prep) {
    const view = await ctx.rpc("faro.envs.read", { cwd: prep.cwd, fresh: true });
    return {
      output: JSON.stringify({ added: (view.added ?? []).map((entry) => entry.name), gone: (view.gone ?? []).map((entry) => entry.name) }),
      meta: faroMeta("faro.envs.read"),
    };
  },

  async plain(ctx, item, prep) {
    const prompt = plainPrompt(
      "The branch starts or stops reading environment variables in src/. Compare the code at the branch base (main) with the working tree. List names that are newly read (`added`) and names no longer read but still written in a settings declaration file such as .env.example (`gone`). Names only.",
      '{"added":["NEW_SETTING"],"gone":["OLD_SETTING"]}',
    );
    const { text, ms } = await ctx.plainRun({ cwd: prep.cwd, title: "envs", prompt });
    return { output: text, meta: { ...plainMeta(), ms } };
  },

  score(item, result) {
    const answer = jsonOf(result?.output);
    const pred = [...strings(answer?.added).map((name) => `+${name}`), ...strings(answer?.gone).map((name) => `-${name}`)];
    return scoreOf(TRUTH[item.id] ?? [], pred, "settings");
  },
};
