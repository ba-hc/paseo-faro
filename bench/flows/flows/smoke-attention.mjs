/**
 * Smoke: getting your attention. Presence reaches the daemon.
 */
import { blankMeta, done, scoreSmoke } from "../fixtures/smoke/shared.mjs";

export default {
  id: "smoke-attention",
  title: "Getting your attention",
  kind: "smoke",
  limitS: 600,
  items: [
    { id: "status-button", title: "The status button", expect: { focused: true, away: true } },
  ],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item, prep) {
    const meta = blankMeta(item);
    try {
      if (item.id === "status-button") {
        const on = await ctx.rpc("faro.presence", { client: "smoke-bench", focused: true, busy: false });
        const away = await ctx.rpc("faro.presence", { client: "smoke-bench", focused: false });
        meta.focused = on.ok === true;
        meta.away = away.ok === true;
        meta.note = "a window reported focus and then leaving";
      }
    } catch (error) {
      meta.note = error instanceof Error ? error.message : String(error);
    }
    return done(meta);
  },

  score(item, result) {
    return scoreSmoke(item, result);
  },

  rpcSamples: {
    "faro.presence": { client: "smoke-bench", focused: true, busy: false },
  },
};
