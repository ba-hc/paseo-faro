// A tiny smoke flow for the runner itself. It is skipped by default (its id starts with `_`) and
// only runs with `--flows _example`. It checks the ctx plumbing, not a Faro feature.
export default {
  id: "_example",
  title: "Starting work",
  kind: "smoke",
  limitS: 120,
  items: [{ id: "hello", marker: "BENCH-OK" }],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id) };
  },

  async faro(ctx, item, prep) {
    await ctx.writeFile(prep.cwd, "hello.txt", item.marker);
    return { output: await ctx.readFile(prep.cwd, "hello.txt") };
  },

  score(item, result) {
    const output = String(result?.output ?? "");
    const pass = output.includes(item.marker);
    return { pass, details: pass ? `found ${item.marker}` : `missing ${item.marker}` };
  },

  // Exercised by `run.mjs --dry`; parses the input with the real zod contract without a daemon.
  async dry(ctx) {
    await ctx.rpc("faro.bench.state", { cwd: "." });
  },
};
