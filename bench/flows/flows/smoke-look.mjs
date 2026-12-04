/**
 * Smoke: the Look section's server side. The theme's paintings load as data URLs, and the custom
 * wallpaper's read and cache key agree. Auto's runtime choice between Full and Lite is client-side;
 * this proves the paintings and wallpaper Look serves are there.
 */
import { blankMeta, done, scoreSmoke } from "../fixtures/smoke/shared.mjs";

export default {
  id: "smoke-look",
  title: "Look",
  kind: "smoke",
  limitS: 300,
  items: [{ id: "effects-auto", title: "Effects on Auto", expect: { sceneryLoaded: true, wallpaperReadable: true, keyMatches: true } }],

  async setup(ctx, item) {
    return { cwd: await ctx.workdir(item.id, "smoke/base") };
  },

  async faro(ctx, item) {
    const meta = blankMeta(item);
    try {
      const scenery = await ctx.rpc("faro.scenery", { key: "faro" });
      const wallpaper = await ctx.rpc("faro.wallpaper", {});
      const key = await ctx.rpc("faro.wallpaper-key", {});
      meta.sceneryLoaded = typeof scenery.dataUrl === "string" && scenery.dataUrl.startsWith("data:image/");
      meta.wallpaperReadable = wallpaper.error === null && wallpaper.opacity >= 0.02 && wallpaper.opacity <= 0.4;
      meta.keyMatches = (wallpaper.dataUrl === null) === (key.key === null);
      meta.note = `scenery ${meta.sceneryLoaded ? "loaded" : "missing"}; wallpaper opacity ${wallpaper.opacity}`;
    } catch (error) {
      meta.note = error instanceof Error ? error.message : String(error);
    }
    return done(meta);
  },

  score(item, result) {
    return scoreSmoke(item, result);
  },

  rpcSamples: {
    "faro.scenery": { key: "faro" },
    "faro.wallpaper": {},
    "faro.wallpaper-key": {},
  },
};
