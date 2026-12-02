import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const S = await load("/shared/size.ts");
const K = await load("/shared/size-contracts.ts");
const { parseProjectConfig } = await load("/server/project.ts");
const { configCommands } = await load("/server/check.ts");
const { ES_SIZE } = await load("/client/i18n/size.ts");

const at = (path, gzip, raw = gzip * 3) => ({ path, raw, gzip });

// ── Names without the hash ──
{
  // What each bundler writes, with the hash taken out and the rest left as it was.
  const names = {
    "app.3f2a1b9c.js": "app.[hash].js",
    "index-DkS9a_3x.js": "index-[hash].js",
    "chunks/pages/_app-abc123.js": "chunks/pages/_app-[hash].js",
    "main.9a8b7c6d5e4f3a2b1c0d.css": "main.[hash].css",
    "assets/index-BNnbvVhB.js": "assets/index-[hash].js",
    "assets/index-BH-v3Ofj.js": "assets/index-[hash].js",
    "assets/index-4-5wzcDs.css": "assets/index-[hash].css",
    "assets/vendor-chart-Bx7Yq1aA.js": "assets/vendor-chart-[hash].js",
    "assets/ProductList-DkS9a3xQ.js": "assets/ProductList-[hash].js",
    "assets/index-legacy-BDwCExpU.js": "assets/index-legacy-[hash].js",
    "chunk-5PXXN4GX.js": "chunk-[hash].js",
    "chunk-2XNSLEAK.js": "chunk-[hash].js",
    "main-ABCD1234.js": "main-[hash].js",
    "polyfills-FFHMD2TL.js": "polyfills-[hash].js",
    "static/chunks/main-4f3e2d1c0b9a8f7e.js": "static/chunks/main-[hash].js",
    "static/chunks/webpack-9c0c0c0c0c0c0c0c.js": "static/chunks/webpack-[hash].js",
    "static/chunks/framework-fb7c4c1ff5ac66ef.js": "static/chunks/framework-[hash].js",
    "static/chunks/pages/[...slug]-8ae5f7c3b2a1d4e6.js": "static/chunks/pages/[...slug]-[hash].js",
    "static/chunks/1234-abcdef0123456789.js": "static/chunks/1234-[hash].js",
    "static/css/ab12cd34ef56.css": "static/css/[hash].css",
    "static/media/logo.1a2b3c4d.svg": "static/media/logo.[hash].svg",
    "static/js/main.5f361e03.chunk.js": "static/js/main.[hash].chunk.js",
    "static/js/2.5f361e03.chunk.js": "static/js/2.[hash].chunk.js",
    "static/media/logo.6ce24c58023cc2f8fd88fe9d219db6c6.svg": "static/media/logo.[hash].svg",
    "_app/immutable/entry/start.Dk3p4g1a.js": "_app/immutable/entry/start.[hash].js",
    "_app/immutable/nodes/0.DkS9a_3x.js": "_app/immutable/nodes/0.[hash].js",
    "_app/immutable/chunks/DkS9a3xQ.js": "_app/immutable/chunks/[hash].js",
    "414.cd8a9c0e1d2b3a4f.js": "414.[hash].js",
    "vendors~main.abc12345.chunk.js": "vendors~main.[hash].chunk.js",
    "workbox-8f3c1d2a.js": "workbox-[hash].js",
    "assets\\index-DkS9a_3x.js": "assets/index-[hash].js",
    // Next's build id is a folder of its own.
    "static/AbCdEfGhIjKlMnOpQrStU/_buildManifest.js": "static/[hash]/_buildManifest.js",
    "static/AbCdEfGhIjKlMnOpQrStU/_ssgManifest.js": "static/[hash]/_ssgManifest.js",
  };
  for (const [name, want] of Object.entries(names)) assert.equal(S.normalizeName(name), want, name);
  // The same file in two builds gets one name; a different file doesn't.
  assert.equal(S.normalizeName("assets/index-DkS9a_3x.js"), S.normalizeName("assets/index-Zq1_Lm4k.js"));
  assert.notEqual(S.normalizeName("assets/index-DkS9a_3x.js"), S.normalizeName("assets/main-DkS9a_3x.js"));

  // Real words, numbers and sizes are not hashes.
  const same = [
    "index-module.js",
    "vendor-chart.js",
    "polyfills.js",
    "react-dom.production.min.js",
    "jquery-3.7.1.min.js",
    "bootstrap.bundle.min.js",
    "app.legacy.js",
    "legacy-polyfills.js",
    "service-worker.js",
    "main-app.js",
    "registerSW.js",
    "chart.umd.js",
    "d3.v7.min.js",
    "robots.txt",
    "manifest.webmanifest",
    "asset-manifest.json",
    "vite.svg",
    "favicon-32x32.png",
    "apple-touch-icon-180x180.png",
    "hero-1920x1080.jpg",
    "logo192.png",
    "logo@2x.png",
    "fa-solid-900.woff2",
    "Inter-Regular.woff2",
    "Inter-SemiBold.woff2",
    "components-ChartBar.js",
    "Settings.js",
    "GitHub.svg",
    "logo-GitHub.svg",
    "app-es2015.js",
    "main-es5.js",
    "sha256.js",
    "base64.js",
    "data.20240915.json",
    "IMG_20240915_123456.jpg",
    "facade.js",
    "decade-1.js",
    "THIRD-PARTY-LICENSES.txt",
    "3rdpartylicenses.txt",
    "x86_64.wasm",
    "dist/server/index.js",
    "README",
    ".htaccess",
    "",
  ];
  for (const name of same) assert.equal(S.normalizeName(name), name, name || "(empty)");
  // A hash of 6 to 32 characters, no fewer and no more.
  assert.equal(S.normalizeName("a-1f2e3.js"), "a-1f2e3.js", "5 characters");
  assert.equal(S.normalizeName("a-1f2e3d.js"), "a-[hash].js", "6 characters");
  assert.equal(S.normalizeName(`a-${"1f2e".repeat(8)}.js`), "a-[hash].js", "32 characters");
  assert.equal(S.normalizeName(`a-${"1f2e".repeat(9)}.js`), `a-${"1f2e".repeat(9)}.js`, "36 characters");
  // Only the name of the file: a folder that looks like a hash stays.
  assert.equal(S.normalizeName("3f2a1b9c/app.js"), "3f2a1b9c/app.js");
  // As a person reads it.
  assert.equal(S.shownName("assets/index-[hash].js"), "assets/index.js");
  assert.equal(S.shownName("app.[hash].js"), "app.js");
  assert.equal(S.shownName("static/css/[hash].css"), "static/css/[hash].css", "a name that is only a hash keeps it");
  assert.equal(S.shownName("vendor-chart.js"), "vendor-chart.js");
}

// ── Kinds, and what counts ──
{
  const kinds = { "a.js": "js", "a.mjs": "js", "a.cjs": "js", "a.css": "css", "a.html": "html", "a.htm": "html", "a.wasm": "wasm", "a.woff2": "fonts", "a.ttf": "fonts", "a.png": "images", "a.svg": "images", "a.webp": "images", "a.map": "maps", "a.js.map": "maps", "a.json": "other", "a.txt": "other", noext: "other", ".htaccess": "other", "a.JS": "js", "dir\\a.CSS": "css", "a.constructor": "other" };
  for (const [name, kind] of Object.entries(kinds)) assert.equal(S.kindOf(name), kind, name);
  assert.deepEqual(S.SIZE_KINDS, ["js", "css", "html", "wasm", "fonts", "images", "maps", "other"]);
  assert.deepEqual([S.isCompressed("a.png"), S.isCompressed("a.woff2"), S.isCompressed("a.svg"), S.isCompressed("a.js")], [true, true, false, false]);

  for (const never of ["app.js.map", "assets/app.css.map", "app.js.LICENSE.txt", "vendor.js.licenses.txt", "3rdpartylicenses.txt", ".next/server/app.js", ".next/cache/webpack/x.pack", ".next/BUILD_ID", ".next/build-manifest.json", ".svelte-kit/output/server/index.js", ".output/server/index.mjs", ".vercel/output/functions/x.js", "frontend/.next/server/pages/index.js"]) {
    assert.equal(S.counted(never), false, never);
  }
  for (const yes of ["app.js", "dist/index.html", ".next/static/chunks/main-4f3e2d1c0b9a8f7e.js", ".next/static", ".next", ".next/static/css/a.css", ".svelte-kit/output/client/_app/x.js", "server.js", "static/server/page.html", "assets/license.svg", "LICENSE.txt"]) {
    assert.equal(S.counted(yes), true, yes);
  }
  // A folder is asked the same way, to know whether to walk it.
  assert.deepEqual([S.counted(".next/cache"), S.counted(".next/server"), S.counted(".next/static")], [false, false, true]);
  // A `server` folder beside a client one is the server's half of the build.
  assert.deepEqual([S.serverSibling(["client", "server"]), S.serverSibling(["browser", "server"]), S.serverSibling(["public", "server"]), S.serverSibling(["server"]), S.serverSibling(["server", "docs"]), S.serverSibling(["client"])], [true, true, true, false, false, false]);

  // Maps, licenses and a gzip copy beside the file it is a copy of are left out.
  const kept = S.countable([at("app.js", 10), at("app.js.map", 99), at("app.js.LICENSE.txt", 1), at("app.js.gz", 4), at("app.js.br", 3), at("lone.js.gz", 4), at("style.css", 5), at(".next/server/x.js", 50), at(".next/static/a.js", 6)]).map((f) => f.path);
  assert.deepEqual(kept, ["app.js", "lone.js.gz", "style.css", ".next/static/a.js"]);
}

// ── Pairing and the diff ──
{
  const old = [at("assets/index-DkS9a_3x.js", 100), at("assets/vendor-BNnbvVhB.js", 400), at("assets/style-1a2b3c4d.css", 50), at("assets/gone-ABCD1234.js", 30), at("logo.png", 10), at("assets/index.js.map", 999)];
  const now = [at("assets/index-Zq1_Lm4k.js", 140), at("assets/vendor-XyzAbCd1.js", 400), at("assets/style-9f8e7d6c.css", 45), at("assets/vendor-chart-Bx7Yq1aA.js", 61), at("logo.png", 10), at(".next/server/x.js", 500)];
  const d = S.diffBuilds(old, now);
  // The same file across builds, whatever its hash.
  assert.deepEqual(
    d.changes.map((c) => [S.shownName(c.name), c.status, c.delta]),
    [
      ["assets/vendor-chart.js", "added", 61],
      ["assets/index.js", "grown", 40],
      ["assets/style.css", "shrunk", -5],
      ["assets/gone.js", "removed", -30],
    ].sort((a, b) => Math.abs(b[2]) - Math.abs(a[2])),
    "biggest change first; an unchanged file is not a change, and neither is a map or a server file",
  );
  assert.deepEqual(d.counts, { grown: 1, shrunk: 1, added: 1, removed: 1, same: 2 });
  assert.deepEqual([d.old.files, d.old.gzip, d.now.files, d.now.gzip], [5, 590, 5, 656]);
  assert.deepEqual(d.kinds.map((k) => [k.kind, k.old.gzip, k.now.gzip]), [["js", 530, 601], ["css", 50, 45], ["images", 10, 10]], "per kind, the biggest first");
  const grown = d.changes.find((c) => c.status === "grown");
  assert.deepEqual([grown.old, grown.now, grown.kind, grown.name], [{ raw: 300, gzip: 100 }, { raw: 420, gzip: 140 }, "js", "assets/index-[hash].js"]);
  assert.deepEqual(d.changes.find((c) => c.status === "added").old, null);
  assert.deepEqual(d.changes.find((c) => c.status === "removed").now, null);

  // Two builds with nothing in common, and with nothing at all.
  assert.deepEqual(S.diffBuilds([], []).changes, []);
  assert.deepEqual(S.diffBuilds([at("a.js", 5)], []).counts, { grown: 0, shrunk: 0, added: 0, removed: 1, same: 0 });
  // A file that costs the same to download isn't a change, whatever it holds.
  assert.deepEqual(S.diffBuilds([{ path: "a-1f2e3d4c.js", raw: 90, gzip: 30 }], [{ path: "a-9a8b7c6d.js", raw: 120, gzip: 30 }]).changes, []);

  // Files that end up with the same name are paired by size order, not by luck.
  const many = S.diffBuilds([at("static/css/ab12cd34ef56.css", 10), at("static/css/0f1e2d3c4b5a.css", 200), at("static/css/5a4b3c2d1e0f.css", 50)], [at("static/css/aabbccddee11.css", 52), at("static/css/1122334455ff.css", 11), at("static/css/99887766554a.css", 210)]);
  assert.deepEqual(many.changes.map((c) => [c.old.gzip, c.now.gzip]).sort((a, b) => a[0] - b[0]), [[10, 11], [50, 52], [200, 210]], "smallest with smallest, largest with largest");
  // One more file in the new build: the one that fits nothing is the new one.
  const extra = S.diffBuilds([at("c/ab12cd34ef56.js", 10), at("c/0f1e2d3c4b5a.js", 100)], [at("c/aabbccddee11.js", 10), at("c/1122334455ff.js", 101), at("c/99887766554a.js", 500)]);
  assert.deepEqual(extra.changes.map((c) => [c.status, c.old?.gzip ?? null, c.now?.gzip ?? null]), [["added", null, 500], ["grown", 100, 101]]);
  assert.deepEqual(extra.counts, { grown: 1, shrunk: 0, added: 1, removed: 0, same: 1 });
  // A very large group is paired too, from the largest down.
  const big = Array.from({ length: 1200 }, (_, i) => at(`g/ab12${(i + 0x1000).toString(16)}.js`, i + 1));
  const bigger = S.diffBuilds(big, big.map((f, i) => at(`g/cd34${(i + 0x2000).toString(16)}.js`, f.gzip + 1)));
  assert.deepEqual([bigger.counts.grown, bigger.counts.same, bigger.changes.every((c) => c.delta === 1)], [1200, 0, true]);

  // A file at the same path in both builds is the same file, whatever its name looks like; a hash no rule is sure of
  // still pairs files that are the same but for their last word, and a plain word never does.
  const loose = S.diffBuilds(
    [at("assets/index-mrOuoJtl.js", 100), at("assets/chunk-JQZQXNMR.js", 40), at("assets/Settings.js", 7), at("assets/index-legacy.js", 30), at("assets/data.20240915.json", 5)],
    [at("assets/index-syJwHxxd.js", 130), at("assets/chunk-ABCDEFGH.js", 38), at("assets/Settings.js", 7), at("assets/index-modern.js", 30), at("assets/data.20240916.json", 6)],
  );
  assert.deepEqual(
    loose.changes.map((c) => [c.name, c.status, c.delta]),
    [
      ["assets/index-[hash].js", "grown", 30],
      ["assets/index-modern.js", "added", 30],
      ["assets/index-legacy.js", "removed", -30],
      ["assets/chunk-[hash].js", "shrunk", -2],
      ["assets/data.[hash].json", "grown", 1],
    ].sort((p, q) => Math.abs(q[2]) - Math.abs(p[2]) || (p[0] < q[0] ? -1 : 1)),
  );
  assert.deepEqual(loose.counts, { grown: 2, shrunk: 1, added: 1, removed: 1, same: 1 });
  assert.deepEqual([S.looseName("assets/index-mrOuoJtl.js"), S.looseName("a/b.AyslVycm.chunk.js"), S.looseName("index-legacy.js"), S.looseName("Settings.js"), S.looseName("x-abc.js"), S.looseName("logo.js")], ["assets/index-[hash].js", "a/b.[hash].chunk.js", null, "[hash].js", null, null]);

  // For Next, only `.next/static` is what users download, never `.next/server` or `.next/cache`.
  const next = S.diffBuilds(
    [at(".next/static/chunks/main-4f3e2d1c0b9a8f7e.js", 100), at(".next/static/AbCdEfGhIjKlMnOpQrStU/_buildManifest.js", 2), at(".next/server/pages/index.js", 9000), at(".next/cache/webpack/client-production/0.pack", 90000), at(".next/BUILD_ID", 1)],
    [at(".next/static/chunks/main-0a1b2c3d4e5f6a7b.js", 130), at(".next/static/ZyXwVuTsRqPoNmLkJiHgF/_buildManifest.js", 2), at(".next/server/pages/index.js", 12000), at(".next/cache/webpack/client-production/0.pack", 99999), at(".next/BUILD_ID", 1)],
  );
  assert.deepEqual([next.old.gzip, next.now.gzip, next.old.files, next.now.files], [102, 132, 2, 2]);
  assert.deepEqual(next.changes.map((c) => [c.name, c.delta]), [[".next/static/chunks/main-[hash].js", 30]]);
}

// ── The verdict, and the words ──
{
  const v = (oldGzip, nowGzip) => S.sizeVerdict({ gzip: oldGzip }, { gzip: nowGzip });
  // About the same: less than 1 % and less than 2 KB gzipped, both.
  assert.equal(v(100_000, 100_000), "same");
  assert.equal(v(100_000, 100_999), "same", "0.999 %");
  assert.equal(v(100_000, 101_000), "bigger", "1 % exactly is a change");
  assert.equal(v(100_000, 99_001), "same");
  assert.equal(v(100_000, 99_000), "smaller");
  assert.equal(v(10_000_000, 10_001_999), "same", "under 2 KB and far under 1 %");
  assert.equal(v(10_000_000, 10_002_000), "bigger", "2 KB exactly is a change");
  assert.equal(v(10_000_000, 9_998_001), "same");
  assert.equal(v(10_000_000, 9_997_000), "smaller");
  assert.equal(v(1_000, 1_900), "bigger", "under 2 KB but 90 %");
  assert.equal(v(0, 5), "bigger");
  assert.equal(v(5, 0), "smaller");
  assert.equal(v(0, 0), "same");
  assert.deepEqual(S.sizeTitles, { same: "About the same", bigger: "Bigger", smaller: "Smaller", unknown: "Couldn't compare" });

  // Sizes: 1 KB is 1,000 bytes, like Vite, Next and the browser's tools.
  assert.deepEqual([0, 7, 840, 999, 1000, 1234, 9949, 9960, 10_000, 42_000, 42_499, 61_000, 999_400, 999_500, 1_000_000, 1_440_000, 15_000_000, 250_000_000].map(S.bytesWords), ["0 B", "7 B", "840 B", "999 B", "1 KB", "1.2 KB", "9.9 KB", "10 KB", "10 KB", "42 KB", "42 KB", "61 KB", "999 KB", "1 MB", "1 MB", "1.4 MB", "15 MB", "250 MB"]);
  assert.deepEqual([42_000, -12_000, 0, 840, -1_500_000].map(S.deltaWords), ["+42 KB", "-12 KB", "0 B", "+840 B", "-1.5 MB"]);
  assert.deepEqual([S.percentWords(42_000, 1_400_000), S.percentWords(-5_000, 100_000), S.percentWords(1, 100_000), S.percentWords(0, 100), S.percentWords(1_500, 100_000), S.percentWords(50_000, 100_000), S.percentWords(300_000, 100_000)], ["+3 %", "-5 %", "0 %", "0 %", "+1.5 %", "+50 %", "+300 %"]);
  assert.equal(S.sizeWords(1_400_000, 1_442_000), "+42 KB gzipped (+3 %)");
  assert.equal(S.sizeWords(100_000, 88_000), "-12 KB gzipped (-12 %)");
  assert.equal(S.sizeWords(0, 5000), "+5 KB gzipped");

  // The files in a sentence.
  const grownFile = { name: "assets/app.[hash].js", kind: "js", status: "grown", old: { raw: 1, gzip: 82_000 }, now: { raw: 2, gzip: 120_000 }, delta: 38_000 };
  const addedJs = { name: "assets/vendor-chart-[hash].js", kind: "js", status: "added", old: null, now: { raw: 9, gzip: 61_000 }, delta: 61_000 };
  const addedPng = { name: "hero.[hash].png", kind: "images", status: "added", old: null, now: { raw: 9, gzip: 8_000 }, delta: 8_000 };
  const gone = { name: "old-[hash].css", kind: "css", status: "removed", old: { raw: 9, gzip: 12_000 }, now: null, delta: -12_000 };
  assert.deepEqual([grownFile, addedJs, addedPng, gone].map(S.changeWords), ["assets/app.js +38 KB", "a new chunk assets/vendor-chart.js 61 KB", "a new file hero.png 8 KB", "old.css removed (-12 KB)"]);
  const rec = { verdict: "bigger", why: S.sizeWhy.bigger, old: { gzip: 1_400_000 }, now: { gzip: 1_442_000 }, changes: [addedJs, grownFile, addedPng, gone] };
  assert.equal(S.sizeSummary(rec), "Build size: +42 KB gzipped (+3 %): a new chunk assets/vendor-chart.js 61 KB, assets/app.js +38 KB, a new file hero.png 8 KB.");
  assert.equal(S.sizeSummary({ ...rec, verdict: "same", old: { gzip: 100_000 }, now: { gzip: 100_400 } }), "Build size: about the same, +400 B gzipped (+0.4 %).");
  assert.equal(S.sizeSummary({ ...rec, verdict: "unknown", why: S.sizeWhy.nowFailed }), "Couldn't compare the build size: The build failed on your files.");
  assert.equal(S.sizeSummary({ verdict: "smaller", why: "", old: { gzip: 100_000 }, now: { gzip: 90_000 }, changes: [] }), "Build size: -10 KB gzipped (-10 %).");

  // Tell the agent: only for a build that got bigger, with the files that grew.
  const tellIn = { ...rec, command: "pnpm build", base: "abc123def456", dirs: ["dist"], changesTotal: 4 };
  const text = S.sizeTell(tellIn);
  assert.match(text, /`pnpm build` twice, in throwaway copies: on the old code \(where the branch forked, abc123def456\) and on your files/);
  assert.match(text, /in dist, gzipped the way a browser downloads it\. The change makes the download bigger: \+42 KB gzipped \(\+3 %\), from 1\.4 MB to 1\.4 MB\./);
  assert.match(text, /^assets\/vendor-chart\.js: new, 61 KB$/m);
  assert.match(text, /^assets\/app\.js: 82 KB -> 120 KB \(\+38 KB\)$/m);
  assert.match(text, /^hero\.png: new, 8 KB$/m);
  assert.doesNotMatch(text, /old\.css/, "what went away isn't what grew");
  assert.match(text, /a whole library imported for one function, a dynamic import that is missing/);
  assert.match(text, /a large asset inlined/);
  assert.equal(S.sizeTell({ ...tellIn, verdict: "same" }), null);
  assert.equal(S.sizeTell({ ...tellIn, verdict: "smaller" }), null);
  assert.equal(S.sizeTell({ ...tellIn, verdict: "unknown" }), null);
  assert.equal(S.sizeTell({ ...tellIn, changes: [gone] }), null, "bigger with nothing that grew has nothing to say");
  const lots = S.sizeTell({ ...tellIn, changes: Array.from({ length: 25 }, (_, i) => ({ ...grownFile, name: `f${i}-[hash].js` })) });
  assert.equal((lots.match(/^f\d+\.js: /gm) ?? []).length, 20);
  assert.match(lots, /5 more files grew, not listed\./);
}

// ── The config key ──
{
  const parse = (size) => parseProjectConfig(JSON.stringify({ size }));
  assert.deepEqual(parse({ command: "pnpm build", dirs: ["dist"] }).size, { command: "pnpm build", dirs: ["dist"] });
  assert.deepEqual(parse({ command: "pnpm build" }).size, { command: "pnpm build", dirs: [] }, "no folders: Faro finds them");
  assert.deepEqual(parse({ command: "npm run build", dirs: [".next/static", "./public/build/", "build\\client", "dist"] }).size.dirs, [".next/static", "public/build", "build/client", "dist"]);
  assert.deepEqual(parse({ command: "x", dirs: ["dist", "./dist/", "dist"] }).size.dirs, ["dist"], "the same folder once");
  assert.deepEqual(parse({ command: "x", dirs: [] }).size.dirs, []);
  assert.equal(parseProjectConfig("{}").size, null);
  assert.equal(parseProjectConfig(JSON.stringify({ size: "pnpm build" })).size, null);
  assert.equal(parseProjectConfig(JSON.stringify({ size: [1] })).size, null);
  // A command that isn't one safe line is refused, whole.
  for (const command of ["pnpm build\npnpm deploy", "pnpm `whoami`", "x".repeat(401), "pnpm\u0007build"]) {
    const c = parse({ command, dirs: ["dist"] });
    assert.equal(c.size, null, command.slice(0, 20));
    assert.ok(c.refused.includes("size.command"), "named");
  }
  assert.equal(parse({ dirs: ["dist"] }).size, null, "no command, no size");
  // Folders that leave the repo, or are many, or aren't folders, are refused, not mended.
  for (const dirs of [["../out"], ["/etc"], ["C:\\out"], ["dist", "../x"], ["a/../../b"], ["."], [""], [3], ["node_modules/x"], [".git"], ["x".repeat(201)], ["a", "b", "c", "d", "e"], "dist", { a: 1 }, ["dist\0x"]]) {
    const c = parse({ command: "pnpm build", dirs });
    assert.equal(c.size, null, JSON.stringify(dirs));
    assert.ok(c.refused.includes("size.dirs"), `named: ${JSON.stringify(dirs)}`);
  }
  assert.equal(parse({ command: "pnpm build", dirs: ["a", "b", "c", "d"] }).size.dirs.length, 4, "four is fine");
  assert.equal(S.MAX_SIZE_DIRS, 4);
  assert.deepEqual([S.sizeDir("dist"), S.sizeDir(" ./build/static/ "), S.sizeDir("a//b"), S.sizeDir("a/./b"), S.sizeDir("")], ["dist", "build/static", "a/b", null, null]);
  // The trust card lists it with everything else that would run.
  const cmds = configCommands(parse({ command: "pnpm build", dirs: ["dist", "build/client"] }));
  assert.ok(cmds.includes("size: pnpm build (reads dist, build/client)"), cmds.join("|"));
  assert.ok(configCommands(parse({ command: "pnpm build" })).includes("size: pnpm build (reads the folder the build writes)"));
  assert.deepEqual(configCommands(parseProjectConfig("{}")), []);
}

// ── Finding the build in the repo's own files ──
{
  const pkg = (o) => JSON.stringify(o);
  const d = (f) => S.detectSize(f);
  // One build script, through the lockfile's package manager.
  assert.deepEqual(d({ packageJson: pkg({ scripts: { build: "vite build" }, devDependencies: { vite: "^5" } }), lockfiles: ["pnpm-lock.yaml"] }), { command: "pnpm build", dirs: ["dist"], exact: false, source: "package.json: build script (Vite)" });
  assert.equal(d({ packageJson: pkg({ scripts: { build: "x" } }) }).command, "npm run build");
  assert.equal(d({ packageJson: pkg({ scripts: { build: "x" } }), lockfiles: ["yarn.lock"] }).command, "yarn build");
  assert.equal(d({ packageJson: pkg({ scripts: { build: "x" } }), lockfiles: ["bun.lockb"] }).command, "bun run build");
  assert.equal(d({ packageJson: pkg({ scripts: { build: "x" }, packageManager: "pnpm@9.1.0" }) }).command, "pnpm build", "what package.json declares beats the lockfile");
  assert.equal(d({ packageJson: pkg({ scripts: { build: "x" }, packageManager: "yarn@4" }), lockfiles: ["pnpm-lock.yaml"] }).command, "yarn build");
  // The folders each framework writes, the one that sits on another first.
  const fw = (deps, files = []) => d({ packageJson: pkg({ scripts: { build: "x" }, dependencies: deps }), files });
  assert.deepEqual(fw({ next: "14", react: "18" }).dirs, [".next/static"]);
  assert.deepEqual(fw({ "react-scripts": "5" }).dirs, ["build/static"]);
  assert.deepEqual(fw({ astro: "4", vite: "5" }).dirs, ["dist"]);
  assert.deepEqual(fw({ "@sveltejs/kit": "2", vite: "5" }).dirs, [".svelte-kit/output/client"]);
  assert.deepEqual(fw({ "@angular/cli": "17" }).dirs, ["dist"]);
  assert.deepEqual(fw({ "@remix-run/react": "2", vite: "5" }).dirs, ["build/client", "public/build"]);
  assert.deepEqual(fw({ vite: "5" }).dirs, ["dist"]);
  assert.deepEqual(fw({ next: "14" }).source, "package.json: build script (Next.js)");
  // From a config file, too; in devDependencies as well.
  assert.deepEqual(fw({}, ["next.config.mjs", "package.json"]).dirs, [".next/static"]);
  assert.deepEqual(fw({}, ["angular.json"]).dirs, ["dist"]);
  assert.deepEqual(d({ packageJson: pkg({ scripts: { build: "x" }, devDependencies: { astro: "4" } }) }).dirs, ["dist"]);
  // Any other project: the build's own folder is found after it ran.
  assert.deepEqual(d({ packageJson: pkg({ scripts: { build: "webpack" } }) }), { command: "npm run build", dirs: [], exact: false, source: "package.json: build script" });
  assert.deepEqual(S.AUTO_DIRS, ["dist", "build", "out"]);
  // Nothing else is guessed.
  assert.equal(d({}), null);
  assert.equal(d({ packageJson: "not json" }), null);
  assert.equal(d({ packageJson: "[]" }), null);
  assert.equal(d({ packageJson: pkg({ scripts: { dev: "vite" } }) }), null);
  assert.equal(d({ packageJson: pkg({ scripts: { build: "" } }) }), null);
  assert.equal(d({ packageJson: pkg({ scripts: { build: 3 } }) }), null);
  assert.equal(d({ packageJson: pkg({ scripts: { build: "exit 1" } }) }), null);
  assert.equal(d({ packageJson: pkg({ scripts: { build: "tsc --watch" } }) }), null, "a build that watches never ends");
  assert.equal(d({ packageJson: pkg({ scripts: { build: "tsc --noEmit" } }) }).command, "npm run build");
}

// ── Contracts ──
{
  assert.deepEqual([K.sizeState.name, K.sizeRun.name, K.sizeStop.name, K.sizeTell.name], ["faro.size.state", "faro.size.run", "faro.size.stop", "faro.size.tell"]);
  assert.equal(K.sizeRun.input.safeParse({ cwd: "/r" }).success, true);
  const sent = K.sizeRun.input.parse({ cwd: "/r", command: "rm -rf /", dirs: ["/"] });
  assert.equal("command" in sent || "dirs" in sent, false, "a command and folders are never taken from a client");
  assert.equal(K.sizeTell.input.safeParse({ cwd: "/r", agentId: "A" }).success, true);
  assert.equal(K.sizeTell.input.safeParse({ cwd: "/r" }).success, false);
  const sum = { files: 3, raw: 300, gzip: 100 };
  const rec = { at: "2026-12-01T10:00:00.000Z", base: "abc123def456", command: "pnpm build", source: "package.json: build script", dirs: ["dist"], verdict: "bigger", why: S.sizeWhy.bigger, old: sum, now: { ...sum, gzip: 140 }, kinds: [{ kind: "js", old: sum, now: sum }], changes: [], changesTotal: 0, counts: { grown: 1, shrunk: 0, added: 0, removed: 0 }, skipped: 0, secs: { old: 40, now: 48 }, failedOn: null, tail: "", tree: null, canTell: true };
  assert.equal(K.sizeRecord.safeParse(rec).success, true);
  assert.equal(K.sizeRecord.safeParse({ ...rec, verdict: "huge" }).success, false);
  assert.equal(K.sizeRecord.safeParse({ ...rec, dirs: Array.from({ length: 5 }, () => "d") }).success, false, "at most 4 folders");
  assert.equal(K.sizeRecord.safeParse({ ...rec, changes: Array.from({ length: 41 }, () => ({ name: "a", kind: "js", status: "grown", old: { raw: 1, gzip: 1 }, now: { raw: 2, gzip: 2 }, delta: 1 })) }).success, false, "at most 40 files");
  assert.equal(K.sizeRecord.safeParse({ ...rec, secs: { old: null, now: null } }).success, true, "a build that wasn't run has no time");
  assert.equal(K.sizeRecord.safeParse({ ...rec, failedOn: "both" }).success, false);
}

// ── Spanish for every sentence it says ──
{
  const sentences = new Set([...Object.values(S.sizeWhy), ...Object.values(S.sizeTitles), S.SKIPPED_NOTE, S.ROUGH_NOTE]);
  const server = await readFile(join(root, "server", "size.ts"), "utf8");
  for (const m of server.matchAll(/message: "([^"$]+)"/g)) sentences.add(m[1]);
  const { LabGate } = await load("/server/lab.ts");
  const gate = new LabGate(2);
  gate.acquire("/a");
  sentences.add(gate.acquire("/a"));
  gate.acquire("/b");
  sentences.add(gate.acquire("/c"));
  const missing = [...sentences].filter((x) => x && !(x in ES_SIZE));
  assert.deepEqual(missing, [], "sentences with no Spanish");
  assert.ok(sentences.size > 28, `${sentences.size} sentences checked`);
  for (const [en, es] of Object.entries(ES_SIZE)) assert.deepEqual((es.match(/\{\w+\}/g) ?? []).sort(), (en.match(/\{\w+\}/g) ?? []).sort(), en);
  // The client's own strings are in it, too: every t("…") of client/size.tsx.
  const client = await readFile(join(root, "client", "size.tsx"), "utf8");
  const own = [...client.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.ok(own.length > 30, `${own.length} strings in the client`);
  assert.deepEqual(own.filter((x) => !(x in ES_SIZE)), [], "client strings with no Spanish");
}

// ── On a real repository ──
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  console.log("size: git not installed, git sections skipped");
  process.exit(0);
}

const Lab = await load("/server/lab.ts");
const Run = await load("/server/lab-run.ts");
const Size = await load("/server/size.ts");
const { baseRef } = await load("/server/hardchecks.ts");
const { trustRepo } = await load("/server/trust.ts");

const made = [];
const tmp = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
const put = async (repo, rel, body) => {
  await mkdir(join(repo, rel, ".."), { recursive: true });
  await writeFile(join(repo, rel), body);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 90_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const lines = async (file) => {
  try {
    return (await readFile(file, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const labCopies = async (repo) => {
  const out = [];
  for (const name of await readdir(tmpdir())) {
    if (!/^faro-lab-[0-9a-f]{12}\.json$/.test(name)) continue;
    try {
      if (JSON.parse(await readFile(join(tmpdir(), name), "utf8")).repo.toLowerCase().replace(/\\/g, "/") === repo.toLowerCase().replace(/\\/g, "/")) out.push(name);
    } catch {
      // Another run's manifest, gone as we read it.
    }
  }
  return out;
};
/** What a user would notice if the run touched their repo. */
const fingerprint = (repo) => ({ head: git(repo, "rev-parse", "HEAD"), status: git(repo, "status", "--porcelain=v1", "-uall"), staged: git(repo, "ls-files", "-s"), diff: git(repo, "diff"), stash: git(repo, "stash", "list"), worktrees: git(repo, "worktree", "list"), refs: git(repo, "for-each-ref") });

/** What the "build" writes: `size` characters from a chain of hashes, so the same seed and size are the same file. */
const gen = (seed, size) => {
  const { createHash } = require("crypto");
  let out = "";
  let h = seed;
  while (out.length < size) {
    h = createHash("sha256").update(h).digest("hex");
    out += h;
  }
  return out.slice(0, size);
};
/**
 * The project's "build": a node script that logs where and with what environment it ran, then writes
 * `dist/app.<hash>.js` from `src/size.txt` and `src/seed.txt`, `dist/vendor-chart.<hash>.js` when `src/chart.txt` is
 * there, an HTML file, a source map and a license file (never counted). `src/size.txt` that isn't a number fails it,
 * and `src/hang.txt` makes it wait for ever. `src/link.txt` leaves a link to the folder it names inside dist.
 */
const BUILD = `
const fs = require("fs");
const gen = ${gen.toString()};
const sha = (s) => require("crypto").createHash("sha1").update(s).digest("hex").slice(0, 8);
const read = (f, d = "") => { try { return fs.readFileSync(f, "utf8").trim(); } catch { return d; } };
if (process.env.SIZE_LOG) fs.appendFileSync(process.env.SIZE_LOG, JSON.stringify({ cwd: process.cwd(), pid: process.pid, env: { NODE_ENV: process.env.NODE_ENV, CI: process.env.CI, NEXT_TELEMETRY_DISABLED: process.env.NEXT_TELEMETRY_DISABLED } }) + "\\n");
if (fs.existsSync("src/hang.txt")) { setInterval(() => {}, 1000); }
else {
  const n = Number(read("src/size.txt", "0"));
  if (!Number.isFinite(n) || n <= 0) { console.error("Error: bad size in src/size.txt: " + read("src/size.txt")); process.exit(1); }
  fs.mkdirSync("dist", { recursive: true });
  const emit = (name, seed, size) => { const body = gen(seed, size); fs.writeFileSync("dist/" + name + "." + sha(body) + ".js", body); };
  emit("app", read("src/seed.txt", "a"), n);
  if (fs.existsSync("src/chart.txt")) emit("vendor-chart", "chart", Number(read("src/chart.txt")));
  fs.writeFileSync("dist/index.html", "<!doctype html><title>t</title>");
  fs.writeFileSync("dist/app.js.map", "x".repeat(60000));
  fs.writeFileSync("dist/app.js.LICENSE.txt", "MIT");
  if (fs.existsSync("src/link.txt")) { try { fs.symlinkSync(read("src/link.txt"), "dist/link", process.platform === "win32" ? "junction" : "dir"); } catch {} }
}
`;

/** A repo with the build and `files` committed on `main`, then a `feature` branch with one unrelated commit. */
async function makeRepo(files = {}, { feature = true } = {}) {
  const repo = await tmp("faro-size-");
  git(repo, "init", "-q", "-b", "main");
  await put(repo, "build.js", BUILD);
  await put(repo, "src/size.txt", "20000");
  await put(repo, "src/seed.txt", "a");
  // A dist the repo carries, which the build doesn't write: it isn't part of what the build wrote.
  await put(repo, "dist/committed.js", "x".repeat(30000));
  for (const [rel, body] of Object.entries(files)) await put(repo, rel, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  if (feature) {
    git(repo, "checkout", "-q", "-b", "feature");
    await put(repo, "NOTES.md", "notes\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "notes");
  }
  return repo;
}
const setupOf = (over = {}) => ({ command: "node build.js", dirs: ["dist"], exact: true, ...over });
const logOf = async () => join(await tmp("faro-size-log-"), "builds.jsonl");
async function go(repo, over = {}, ctx = {}) {
  const log = await logOf();
  process.env.SIZE_LOG = log;
  const base = await baseRef(repo);
  assert.ok(base, "a base");
  const core = await Size.sizeWith({ cwd: repo, base, setup: setupOf(over), ...ctx }).catch((e) => ({ threw: e }));
  return { core, log, base };
}
const names = (core) => core.changes.map((c) => [S.shownName(c.name), c.status]);
const sections = [];

// The walk: what counts, never through a link, and the limits.
{
  const dir = await tmp("faro-size-walk-");
  await put(dir, "out/index.html", "<p>hi</p>");
  await put(dir, "out/a.js", "a".repeat(5000));
  await put(dir, "out/app.js.map", "m".repeat(5000));
  await put(dir, "out/img/logo.png", "p".repeat(3000));
  await put(dir, "out/.next/server/x.js", "s");
  await put(dir, "out/.next/cache/x.pack", "c");
  await put(dir, "out/.next/static/chunks/main.js", "n");
  await put(dir, "out/client/c.js", "c");
  await put(dir, "out/server/s.js", "s");
  await put(dir, "outside/big.js", "o".repeat(9000));
  const listed = await Size.listFiles(dir, "out");
  assert.deepEqual(listed.files.map((f) => f.path), [".next/static/chunks/main.js", "a.js", "client/c.js", "img/logo.png", "index.html"], "no map, no server output, no server folder beside a client one; in name order");
  assert.equal(listed.capped, false);
  assert.deepEqual(listed.files.map((f) => f.size), [1, 5000, 1, 3000, 9]);
  assert.deepEqual((await Size.listFiles(dir, "nothing")).files, [], "a folder that isn't there");
  assert.deepEqual((await Size.listFiles(dir, "out/a.js")).files, [], "a file isn't a folder");

  // The limits: more files or bytes than allowed is said, not added up.
  assert.equal((await Size.listFiles(dir, "out", { caps: { files: 3, bytes: 1e9, file: 1e9 } })).capped, true);
  assert.equal((await Size.listFiles(dir, "out", { caps: { files: 5, bytes: 1e9, file: 1e9 } })).capped, false, "exactly the limit is fine");
  assert.equal((await Size.listFiles(dir, "out", { caps: { files: 99, bytes: 8000, file: 1e9 } })).capped, true);
  assert.deepEqual([Size.CAPS.files, Size.CAPS.bytes, Size.CAPS.file], [5000, 200 * 1024 * 1024, 20 * 1024 * 1024]);
  // The limit is shared between folders, as it is for one build.
  const budget = { files: 0, bytes: 0 };
  assert.equal((await Size.listFiles(dir, "out", { caps: { files: 6, bytes: 1e9, file: 1e9 }, budget })).capped, false);
  assert.equal((await Size.listFiles(dir, "out", { caps: { files: 6, bytes: 1e9, file: 1e9 }, budget })).capped, true);

  // Each file: its size, and its size gzipped as a browser is sent it, at level 9.
  const files = (await Size.listFiles(dir, "out")).files;
  const m = await Size.measureFiles(dir, "out", files);
  const by = Object.fromEntries(m.built.map((f) => [f.path, f]));
  assert.deepEqual(by["a.js"], { path: "a.js", raw: 5000, gzip: gzipSync(Buffer.from("a".repeat(5000)), { level: 9 }).length });
  assert.ok(by["a.js"].gzip < 100, "text compresses");
  assert.deepEqual([by["img/logo.png"].raw, by["img/logo.png"].gzip], [3000, 3000], "a png is sent as it is");
  assert.ok(by["index.html"].gzip <= by["index.html"].raw, "a file never costs more by being compressed");
  // A file over the limit isn't measured, and says so; the folder goes in front of the path when asked.
  const capped = await Size.measureFiles(dir, "out", files, { caps: { files: 99, bytes: 1e9, file: 4000 }, prefix: true });
  assert.deepEqual([capped.skipped, capped.built.map((f) => f.path)], [1, ["out/.next/static/chunks/main.js", "out/client/c.js", "out/img/logo.png", "out/index.html"]]);
  // A Stop in the middle of a walk.
  await assert.rejects(() => Size.listFiles(dir, "out", { halt: () => { throw new Run.Stopped(); } }), (e) => e instanceof Run.Stopped);

  // A link in the output, or on the way to it, is never followed.
  try {
    await symlink(join(dir, "outside"), join(dir, "out", "link"), process.platform === "win32" ? "junction" : "dir");
    await symlink(join(dir, "out"), join(dir, "via"), process.platform === "win32" ? "junction" : "dir");
    assert.equal((await Size.listFiles(dir, "out")).files.some((f) => f.path.startsWith("link")), false, "the link in the output isn't followed");
    assert.deepEqual((await Size.listFiles(dir, "via")).files, [], "a link on the way is no way in");
    assert.deepEqual((await Size.listFiles(dir, "via/img")).files, [], "nor deeper down");
  } catch (e) {
    if (!/EPERM|EACCES|operation not permitted/i.test(String(e))) throw e;
    console.log("size: links not allowed here, link section skipped");
  }
}

// Grown, the same and smaller, on a dirty folder: the old code is where the branch forked, "your files" are the folder as it is.
{
  const repo = await makeRepo();
  // An edit that isn't committed and a file git doesn't know yet: both are in "your files".
  await put(repo, "src/size.txt", "40000");
  await put(repo, "src/chart.txt", "30000");
  const before = fingerprint(repo);
  const { core, log, base } = await go(repo);
  assert.equal(core.threw, undefined, String(core.threw?.stack));
  assert.deepEqual([core.verdict, core.why, core.base, core.dirs, core.failedOn, core.tail], ["bigger", S.sizeWhy.bigger, base.slice(0, 12), ["dist"], null, ""]);
  // What the old and the new build wrote, gzipped at level 9, and what a build writes that a browser doesn't get isn't in.
  const gz = (seed, size) => gzipSync(Buffer.from(gen(seed, size)), { level: 9 }).length;
  const page = "<!doctype html><title>t</title>";
  // A file never costs more to send by being compressed: a page this small is sent as it is.
  const html = Math.min(page.length, gzipSync(Buffer.from(page), { level: 9 }).length);
  assert.equal(html, page.length);
  assert.deepEqual([core.old.files, core.old.raw, core.old.gzip], [2, 20000 + 31, gz("a", 20000) + html], "app.js and index.html; not the map, the license or the dist the repo carries");
  assert.deepEqual([core.now.files, core.now.raw, core.now.gzip], [3, 40000 + 30000 + 31, gz("a", 40000) + gz("chart", 30000) + html]);
  assert.deepEqual(names(core), [["vendor-chart.js", "added"], ["app.js", "grown"]]);
  assert.deepEqual(core.changes.map((c) => c.delta), [gz("chart", 30000), gz("a", 40000) - gz("a", 20000)].sort((a, b) => b - a));
  assert.deepEqual(core.counts, { grown: 1, shrunk: 0, added: 1, removed: 0 });
  assert.deepEqual(core.kinds.map((k) => k.kind), ["js", "html"]);
  assert.equal(core.changes[0].kind, "js");
  assert.equal(core.skipped, 0);
  // How long each took, in whole seconds, at least one.
  assert.ok(Number.isInteger(core.secs.old) && core.secs.old >= 1 && Number.isInteger(core.secs.now) && core.secs.now >= 1, JSON.stringify(core.secs));
  assert.equal(core.tree, await Lab.treeOf(repo), "the id of the files it ran on");
  // Two builds, each in a copy of its own, with the environment a production build wants.
  const ran = await lines(log);
  assert.equal(ran.length, 2);
  assert.ok(ran.every((r) => /faro-lab-[0-9a-f]{12}/.test(r.cwd.replace(/\\/g, "/"))), "in copies");
  assert.notEqual(ran[0].cwd, ran[1].cwd);
  assert.ok(ran.every((r) => r.env.NODE_ENV === "production" && r.env.CI === "1" && r.env.NEXT_TELEMETRY_DISABLED === "1"), JSON.stringify(ran[0].env));
  // Your folder is as you left it, and the copies are gone.
  assert.deepEqual(fingerprint(repo), before, "your folder is as you left it");
  assert.deepEqual(await readdir(join(repo, "dist")), ["committed.js"], "nothing was built in your folder");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(core)), core, "plain JSON");

  // The same size with other content: about the same.
  await put(repo, "src/size.txt", "20000");
  await put(repo, "src/seed.txt", "b");
  await rm(join(repo, "src", "chart.txt"));
  const same = (await go(repo)).core;
  assert.deepEqual([same.verdict, same.why, same.failedOn], ["same", S.sizeWhy.same, null]);
  assert.ok(Math.abs(same.now.gzip - same.old.gzip) < 2000, `${same.old.gzip} → ${same.now.gzip}`);

  // Smaller.
  await put(repo, "src/size.txt", "8000");
  const smaller = (await go(repo)).core;
  assert.deepEqual([smaller.verdict, smaller.why], ["smaller", S.sizeWhy.smaller]);
  assert.deepEqual(names(smaller), [["app.js", "shrunk"]]);
  assert.ok(smaller.changes[0].delta < 0 && smaller.now.gzip < smaller.old.gzip);

  // Smaller by a file that went away.
  await put(repo, "src/size.txt", "20000");
  await put(repo, "src/seed.txt", "a");
  git(repo, "checkout", "-q", "main");
  await put(repo, "src/chart.txt", "30000");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main grows a chart");
  git(repo, "checkout", "-q", "-b", "no-chart");
  git(repo, "rm", "-q", "src/chart.txt");
  git(repo, "commit", "-q", "-m", "no chart");
  const gone = (await go(repo)).core;
  assert.deepEqual([gone.verdict, names(gone)], ["smaller", [["vendor-chart.js", "removed"]]]);
  assert.deepEqual(gone.counts, { grown: 0, shrunk: 0, added: 0, removed: 1 });
  assert.equal((await labCopies(repo)).length, 0);
  sections.push(Promise.resolve());
}

// Nothing changed: nothing is built. A change that doesn't touch the build still builds twice, and says about the same.
{
  const repo = await makeRepo({}, { feature: false });
  const { core, log } = await go(repo);
  assert.deepEqual([core.verdict, core.why, core.old.files, core.now.files, core.secs, core.tree], ["same", S.sizeWhy.noChanges, 0, 0, { old: null, now: null }, await Lab.treeOf(repo)]);
  assert.equal((await lines(log)).length, 0, "no build ran");
  assert.equal((await labCopies(repo)).length, 0);
  git(repo, "checkout", "-q", "-b", "docs");
  await put(repo, "NOTES.md", "only notes\n");
  const docs = await go(repo);
  assert.deepEqual([docs.core.verdict, docs.core.why, docs.core.old.gzip === docs.core.now.gzip, docs.core.changes], ["same", S.sizeWhy.same, true, []]);
  assert.equal((await lines(docs.log)).length, 2);
}

// A build that fails on one side, or finds nothing, is "Couldn't compare", with what it printed.
{
  // Your files don't build: the old code did, so the old build ran and then yours.
  const repo = await makeRepo();
  await put(repo, "src/size.txt", "boom");
  const before = fingerprint(repo);
  const a = await go(repo);
  assert.deepEqual([a.core.verdict, a.core.why, a.core.failedOn, a.core.old.files, a.core.now.files], ["unknown", S.sizeWhy.nowFailed, "now", 0, 0]);
  assert.match(a.core.tail, /Error: bad size in src\/size\.txt: boom/);
  assert.doesNotMatch(a.core.tail, /faro-lab-/, "where Faro put the copy isn't what failed");
  assert.ok(a.core.secs.old >= 1 && a.core.secs.now >= 1);
  assert.equal(a.core.tree, await Lab.treeOf(repo));
  assert.equal((await lines(a.log)).length, 2);
  assert.deepEqual(fingerprint(repo), before);
  assert.equal((await labCopies(repo)).length, 0);

  // The old code doesn't build: yours isn't built at all, there would be nothing to compare it with.
  const old = await makeRepo({ "src/size.txt": "boom" }, { feature: false });
  git(old, "checkout", "-q", "-b", "feature");
  await put(old, "src/size.txt", "20000");
  const b = await go(old);
  assert.deepEqual([b.core.verdict, b.core.why, b.core.failedOn, b.core.secs.now, b.core.tree], ["unknown", S.sizeWhy.oldFailed, "old", null, null]);
  assert.match(b.core.tail, /bad size/);
  assert.equal((await lines(b.log)).length, 1, "only the old code was built");
  assert.equal((await labCopies(old)).length, 0);

  // A build that writes nothing where it was told to look, or nothing but maps and licenses.
  await put(repo, "src/size.txt", "20000");
  const d = await go(repo, { dirs: ["elsewhere"], exact: true });
  assert.deepEqual([d.core.verdict, d.core.why, d.core.failedOn, d.core.secs.now], ["unknown", S.sizeWhy.oldNone, "old", null], "the old build wrote nothing there, so yours isn't built");
  assert.equal((await lines(d.log)).length, 1);
  // Nothing but a map and a license: nothing a browser downloads.
  const maps = await makeRepo({ "mapsonly.js": `const fs = require("fs"); fs.mkdirSync("m", { recursive: true }); fs.writeFileSync("m/a.js.map", "x"); fs.writeFileSync("m/a.js.LICENSE.txt", "y");` });
  const e = await go(maps, { command: "node mapsonly.js", dirs: ["m"], exact: true });
  assert.deepEqual([e.core.verdict, e.core.why], ["unknown", S.sizeWhy.oldNone]);
  assert.equal((await labCopies(maps)).length, 0);
  assert.equal((await labCopies(repo)).length, 0);
}

// Which folders: the framework's when the build wrote there, else the first of dist, build or out it wrote into; a committed dist isn't the build's.
{
  const OTHER = `const fs = require("fs"); const n = Number(fs.readFileSync("src/size.txt", "utf8")); fs.mkdirSync("build/static", { recursive: true }); fs.mkdirSync("dist", { recursive: true }); fs.writeFileSync("build/static/a-" + n + ".js", "y".repeat(n)); fs.writeFileSync("dist/zzz.js", "not this one");`;
  const TWO = `const fs = require("fs"); const n = Number(fs.readFileSync("src/size.txt", "utf8")); for (const d of ["dist", "build/client"]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(d + "/x.js", "z".repeat(n)); }`;
  const repo = await makeRepo({ "other.js": OTHER, "two.js": TWO });
  await put(repo, "src/size.txt", "30000");
  // None named: dist is found (the repo's own dist/committed.js is not counted: the build never wrote it).
  const auto = (await go(repo, { dirs: [], exact: false })).core;
  assert.deepEqual([auto.verdict, auto.dirs, auto.old.files, auto.now.files], ["bigger", ["dist"], 2, 2]);
  // A framework's folder that the build didn't write: the build's own is found instead.
  const next = (await go(repo, { dirs: [".next/static"], exact: false })).core;
  assert.deepEqual([next.verdict, next.dirs], ["bigger", ["dist"]]);
  // The framework's folder when it is there: the dist the build also wrote is not the one that was named.
  const cra = (await go(repo, { command: "node other.js", dirs: ["build/static"], exact: false })).core;
  assert.deepEqual([cra.dirs, names(cra).sort()], [["build/static"], [["a-20000.js", "removed"], ["a-30000.js", "added"]]], JSON.stringify([cra.dirs, names(cra)]));
  // Several named folders: each one's name is in front of its files.
  const two = (await go(repo, { command: "node two.js", dirs: ["dist", "build/client"], exact: true })).core;
  assert.deepEqual([two.dirs, two.changes.map((c) => c.name).sort()], [["dist", "build/client"], ["build/client/x.js", "dist/x.js"]]);
  assert.equal((await labCopies(repo)).length, 0);
}

// A link the build leaves in its output isn't followed into your folder, or anywhere.
{
  const repo = await makeRepo();
  const outside = await tmp("faro-size-outside-");
  await put(outside, "huge.js", "h".repeat(70000));
  await put(repo, "src/link.txt", outside);
  await put(repo, "src/size.txt", "30000");
  const { core } = await go(repo);
  assert.equal(core.threw, undefined, String(core.threw?.stack));
  assert.ok(core.changes.every((c) => !/huge|link/.test(c.name)), JSON.stringify(names(core)));
  assert.equal(core.now.files, 2, "app.js and index.html, whatever the link leads to");
  assert.equal(await readFile(join(outside, "huge.js"), "utf8").then((s) => s.length), 70000, "what the link leads to is as it was");
  assert.equal((await labCopies(repo)).length, 0);
}

// A Stop kills the build in progress, removes the copy, and ends as Stopped; a timeout is "Couldn't compare".
{
  const repo = await makeRepo({ "src/hang.txt": "1" });
  const log = await logOf();
  process.env.SIZE_LOG = log;
  const base = await baseRef(repo);
  const ctl = new AbortController();
  const running = Size.sizeWith({ cwd: repo, base, setup: setupOf(), signal: ctl.signal });
  // The base differs from HEAD only by the notes commit, so the build runs on the old code first.
  await put(repo, "NOTES.md", "changed\n");
  const first = await waitFor("the build to start", async () => (await lines(log))[0]);
  ctl.abort();
  await assert.rejects(() => running, (e) => e instanceof Run.Stopped);
  await waitFor("the build to be gone", () => !alive(first.pid), 10_000);
  assert.equal((await lines(log)).length, 1, "the second build never started");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(git(repo, "worktree", "list").split(/\r?\n/).length, 1);
  // Stopped before it starts: nothing is made.
  const early = new AbortController();
  early.abort();
  await assert.rejects(() => Size.sizeWith({ cwd: repo, base, setup: setupOf(), signal: early.signal }), (e) => e instanceof Run.Stopped);
  assert.equal((await lines(log)).length, 1);
  await assert.rejects(() => Size.sizeWith({ cwd: repo, base, setup: setupOf(), stopped: () => true }), (e) => e instanceof Run.Stopped);

  // A build that runs past its time.
  const slowLog = await logOf();
  process.env.SIZE_LOG = slowLog;
  const slow = await Size.sizeWith({ cwd: repo, base, setup: setupOf(), timeoutMs: 1500 });
  assert.deepEqual([slow.verdict, slow.why, slow.failedOn, slow.tail, slow.secs.now], ["unknown", S.sizeWhy.oldSlow, "old", "", null]);
  assert.ok(slow.secs.old >= 1 && slow.secs.old < 30, String(slow.secs.old));
  const ranSlow = await lines(slowLog);
  assert.equal(ranSlow.length, 1);
  await waitFor("the build to be gone", () => !alive(ranSlow[0].pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(Size.BUILD_TIMEOUT_MS, 5 * 60_000);
}

// A hang in your files' build only (the old code builds): the old one is measured, yours times out.
{
  const repo = await makeRepo();
  await put(repo, "src/hang.txt", "1");
  const { core, log } = await go(repo, {}, { timeoutMs: 4000 });
  assert.deepEqual([core.verdict, core.why, core.failedOn, core.secs.now >= 1, core.secs.old >= 1], ["unknown", S.sizeWhy.nowSlow, "now", true, true]);
  const ran = await lines(log);
  assert.equal(ran.length, 2);
  for (const r of ran) await waitFor("the build to be gone", () => !alive(r.pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
}

await Promise.all(sections);
sections.length = 0;

// The daemon side: the command, trust, the job, the stored result, Tell the agent, Stop.
{
  const handlers = new Map();
  const server = { handle: (contract, fn) => handlers.set(contract.name, fn) };
  const call = (name, input, paseo) => handlers.get(name)(input, { paseo });
  const gate = new Lab.LabGate(2);
  const wire = Size.registerSize(server, { gate });
  for (const name of ["faro.size.state", "faro.size.run", "faro.size.stop", "faro.size.tell"]) assert.ok(handlers.has(name), name);

  const CONFIG = (command, more = {}) => JSON.stringify({ size: { command, dirs: ["dist"], ...more } });
  const repo = await makeRepo({ ".faro/config.json": CONFIG("node build.js") });
  const meta = {};
  const sent = [];
  let status = "idle";
  const paseo = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { id: "A", status, cwd: repo, metadata: meta } }),
        current: () => ({ id: "A", status, cwd: repo, metadata: meta }),
        setMetadata: async (patch) => {
          for (const [k, v] of Object.entries(JSON.parse(JSON.stringify(patch)))) {
            if (v === null) delete meta[k];
            else meta[k] = v;
          }
        },
        timeline: { append: async () => undefined },
        send: async (text) => sent.push(text),
      }),
    },
  };
  const idle = (dir) => waitFor("the job to end", async () => !(await call("faro.size.state", { cwd: dir }, paseo)).job);

  // Untrusted .faro files mean no command at all: a detected one would run something other than what the trust card shows.
  let state = await call("faro.size.state", { cwd: repo }, paseo);
  assert.deepEqual([state.setup, state.why, state.job, state.result], [null, S.sizeWhy.untrusted, null, null]);
  assert.deepEqual(await call("faro.size.run", { cwd: repo }, paseo), { ok: false, message: S.sizeWhy.untrusted });
  await trustRepo(repo);
  state = await call("faro.size.state", { cwd: repo }, paseo);
  assert.deepEqual(state.setup, { command: "node build.js", dirs: ["dist"], exact: true, source: ".faro/config.json → size" });
  assert.equal(state.why, null);
  assert.deepEqual(await call("faro.size.state", { cwd: "relative/dir" }, paseo).then((s) => [s.setup, s.job]), [null, null]);
  assert.deepEqual(await call("faro.size.run", { cwd: "relative/dir" }, paseo), { ok: false, message: "The folder must be an absolute path." });

  // A folder with nothing Faro knows says so; one with a build script shows it, with where it found it.
  const bare = await tmp("faro-size-bare-");
  git(bare, "init", "-q", "-b", "main");
  await put(bare, "a.js", "1;\n");
  state = await call("faro.size.state", { cwd: bare }, paseo);
  assert.deepEqual([state.setup, state.why], [null, S.sizeWhy.noBuild]);
  assert.deepEqual(await call("faro.size.run", { cwd: bare }, paseo), { ok: false, message: S.sizeWhy.noBuild });
  const vite = await tmp("faro-size-vite-");
  await put(vite, "package.json", JSON.stringify({ scripts: { build: "vite build" }, devDependencies: { vite: "5" } }));
  await put(vite, "pnpm-lock.yaml", "lockfileVersion: 9\n");
  state = await call("faro.size.state", { cwd: vite }, paseo);
  assert.deepEqual(state.setup, { command: "pnpm build", dirs: ["dist"], exact: false, source: "package.json: build script (Vite)" });
  // In a package of a monorepo the lockfile is at the top.
  const mono = await tmp("faro-size-mono-");
  git(mono, "init", "-q", "-b", "main");
  await put(mono, "pnpm-lock.yaml", "lockfileVersion: 9\n");
  await put(mono, "packages/web/package.json", JSON.stringify({ scripts: { build: "next build" }, dependencies: { next: "14" } }));
  assert.equal((await call("faro.size.state", { cwd: join(mono, "packages", "web") }, paseo)).setup.command, "pnpm build");
  // A size setting Faro refused means nothing runs, not the detected build instead.
  const refused = await tmp("faro-size-refused-");
  await put(refused, ".faro/config.json", CONFIG("pnpm build", { dirs: ["../out"] }));
  await put(refused, "package.json", JSON.stringify({ scripts: { build: "vite build" } }));
  await trustRepo(refused);
  state = await call("faro.size.state", { cwd: refused }, paseo);
  assert.deepEqual([state.setup, state.why], [null, S.sizeWhy.badConfig]);
  // A trusted config with no `size` leaves detection to the repo's own files.
  const trustedOther = await tmp("faro-size-other-");
  await put(trustedOther, ".faro/config.json", JSON.stringify({ rules: ["x"] }));
  await put(trustedOther, "package.json", JSON.stringify({ scripts: { build: "tsc" } }));
  await trustRepo(trustedOther);
  assert.equal((await call("faro.size.state", { cwd: trustedOther }, paseo)).setup.command, "npm run build");
  // No main branch to compare with.
  const lonely = await tmp("faro-size-lonely-");
  git(lonely, "init", "-q", "-b", "trunk");
  await put(lonely, ".faro/config.json", CONFIG("node build.js"));
  await put(lonely, "build.js", BUILD);
  git(lonely, "add", "-A");
  git(lonely, "commit", "-q", "-m", "base");
  await trustRepo(lonely);
  assert.deepEqual(await call("faro.size.run", { cwd: lonely }, paseo), { ok: false, message: S.sizeWhy.noMain });

  // Nothing to tell before there is a result.
  assert.deepEqual(await call("faro.size.tell", { cwd: repo, agentId: "A" }, paseo), { ok: false, message: "There is no result to send.", queued: false });

  // A run: one per folder, the step, the result, your folder as it was, the gate free again.
  await put(repo, "src/size.txt", "40000");
  await put(repo, "src/chart.txt", "30000");
  const before = fingerprint(repo);
  const log = await logOf();
  process.env.SIZE_LOG = log;
  const started = await call("faro.size.run", { cwd: repo }, paseo);
  assert.deepEqual(started, { ok: true, message: "Building your project twice, in throwaway copies. Your files aren't touched." });
  const second = await call("faro.size.run", { cwd: repo }, paseo);
  assert.deepEqual([second.ok, /already/.test(second.message)], [false, true], "one run per folder");
  state = await call("faro.size.state", { cwd: repo }, paseo);
  assert.ok(state.job?.startedAt);
  assert.ok(["copy-old", "build-old", "read-old", "copy-new", "build-new", "read-new"].includes(state.job.step.code), state.job.step.code);
  await idle(repo);
  state = await call("faro.size.state", { cwd: repo }, paseo);
  const r = state.result;
  assert.deepEqual([r.verdict, r.command, r.source, r.dirs, r.failedOn, r.canTell, r.counts], ["bigger", "node build.js", ".faro/config.json → size", ["dist"], null, true, { grown: 1, shrunk: 0, added: 1, removed: 0 }]);
  assert.deepEqual(r.changes.map((c) => c.name), ["vendor-chart.[hash].js", "app.[hash].js"]);
  assert.deepEqual(r.changes.map((c) => [S.shownName(c.name), c.status]), [["vendor-chart.js", "added"], ["app.js", "grown"]]);
  assert.equal(r.changesTotal, 2);
  assert.equal(r.tree, await Lab.treeOf(repo), "the id of the files it ran on, for a later look");
  assert.deepEqual(Size.latestSize(repo), r, "the last result for the folder");
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r, "plain JSON");
  assert.deepEqual(fingerprint(repo), before, "your folder is as you left it");
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal(gate.size, 0, "the lab's gate is free again");
  assert.equal(Size.latestSize(bare), null);
  // What Checked by Faro reads: the verdict as a line, and the id of the files it is about.
  assert.equal(S.sizeSummary(r), `Build size: ${S.sizeWords(r.old.gzip, r.now.gzip)}: ${S.changeWords(r.changes[0])}, ${S.changeWords(r.changes[1])}.`);
  assert.match(S.sizeSummary(r), /^Build size: \+\d+(\.\d)? KB gzipped \(\+\d+ %\): a new chunk vendor-chart\.js \d+ KB, app\.js \+\d+ KB\.$/);

  // Tell the agent: sent now when it is idle, queued behind a running turn, once.
  const told = await call("faro.size.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([told.ok, told.queued, told.message], [true, false, "Sent to the agent."]);
  assert.match(sent[0], /`node build\.js` twice/);
  assert.match(sent[0], /^vendor-chart\.js: new, \d+(\.\d)? KB$/m);
  assert.match(sent[0], /^app\.js: \d+(\.\d)? KB -> \d+(\.\d)? KB \(\+\d+(\.\d)? KB\)$/m);
  assert.match(sent[0], /Check whether this growth is needed/);
  status = "running";
  const queued = await call("faro.size.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([queued.ok, queued.queued], [true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  assert.equal(sent.length, 1, "nothing was sent into a running turn");
  const again = await call("faro.size.tell", { cwd: repo, agentId: "A" }, paseo);
  assert.deepEqual([again.ok, again.queued, /already queued/.test(again.message)], [true, true, true]);
  assert.equal(meta["faro.queue"].items.length, 1);
  status = "idle";
  assert.deepEqual(await call("faro.size.tell", { cwd: repo, agentId: "A" }, { agents: { ref: () => ({ refresh: async () => undefined, current: () => null, setMetadata: async () => undefined, timeline: { append: async () => undefined }, send: async () => undefined }) } }), { ok: false, message: "That agent is gone.", queued: false });

  // A result that got smaller has nothing to tell.
  await put(repo, "src/size.txt", "8000");
  await rm(join(repo, "src", "chart.txt"));
  assert.equal((await call("faro.size.run", { cwd: repo }, paseo)).ok, true);
  await idle(repo);
  const smaller = (await call("faro.size.state", { cwd: repo }, paseo)).result;
  assert.deepEqual([smaller.verdict, smaller.canTell], ["smaller", false]);
  assert.deepEqual(await call("faro.size.tell", { cwd: repo, agentId: "A" }, paseo), { ok: false, message: "This result has nothing to tell the agent.", queued: false });

  // A build that fails is an answer, in words, with what it printed.
  await put(repo, "src/size.txt", "boom");
  assert.equal((await call("faro.size.run", { cwd: repo }, paseo)).ok, true);
  await idle(repo);
  const failed = (await call("faro.size.state", { cwd: repo }, paseo)).result;
  assert.deepEqual([failed.verdict, failed.why, failed.failedOn, failed.canTell, failed.old.files], ["unknown", S.sizeWhy.nowFailed, "now", false, 0]);
  assert.match(failed.tail, /bad size/);
  assert.equal(S.sizeSummary(failed), "Couldn't compare the build size: The build failed on your files.");

  // Stop: the build in progress is killed, its copy removed, and the last result stands.
  assert.deepEqual(await call("faro.size.stop", { cwd: repo }, paseo), { ok: false, message: "Nothing is running here." });
  await put(repo, "src/hang.txt", "1");
  const hangLog = await logOf();
  process.env.SIZE_LOG = hangLog;
  const slow = await call("faro.size.run", { cwd: repo }, paseo);
  assert.equal(slow.ok, true);
  const pid = (await waitFor("the build to start", async () => (await lines(hangLog))[0])).pid;
  await waitFor("the step to be a build", async () => /^build-/.test((await call("faro.size.state", { cwd: repo }, paseo)).job?.step.code ?? ""));
  assert.deepEqual(await call("faro.size.stop", { cwd: repo }, paseo), { ok: true, message: "Stopping." });
  assert.equal((await call("faro.size.state", { cwd: repo }, paseo)).job?.stopping ?? true, true);
  await idle(repo);
  await waitFor("the build to be gone", () => !alive(pid), 10_000);
  assert.equal((await labCopies(repo)).length, 0);
  assert.equal((await call("faro.size.state", { cwd: repo }, paseo)).result.why, S.sizeWhy.nowFailed, "a stopped run leaves the last result alone");
  assert.equal(gate.size, 0);

  // The lab's gate is shared: a job in the same repository makes this one wait for its turn.
  const hold = gate.acquire(repo);
  assert.equal(typeof hold, "function");
  const refusedRun = await call("faro.size.run", { cwd: repo }, paseo);
  assert.deepEqual([refusedRun.ok, /already running/.test(refusedRun.message)], [false, true]);
  hold();

  // Dispose stops what is running.
  const hangLog2 = await logOf();
  process.env.SIZE_LOG = hangLog2;
  assert.equal((await call("faro.size.run", { cwd: repo }, paseo)).ok, true);
  const pid2 = (await waitFor("the build to start again", async () => (await lines(hangLog2))[0])).pid;
  wire.dispose();
  await waitFor("the build to be gone", () => !alive(pid2), 10_000);
  await waitFor("the gate to be free", () => gate.size === 0, 15_000);
  assert.deepEqual(await call("faro.size.run", { cwd: repo }, paseo), { ok: false, message: "Faro is restarting." });
  assert.equal((await labCopies(repo)).length, 0);
}

// Only the last result of each of 20 folders is kept.
{
  const { faroState } = await load("/server/state.ts");
  const rec = (n) => ({ at: `2026-12-01T10:${String(n).padStart(2, "0")}:00.000Z`, base: "abc", command: "pnpm build", source: "x", dirs: ["dist"], verdict: "same", why: S.sizeWhy.same, old: { files: 1, raw: 1, gzip: 1 }, now: { files: 1, raw: 1, gzip: 1 }, kinds: [], changes: [], changesTotal: 0, counts: { grown: 0, shrunk: 0, added: 0, removed: 0 }, skipped: 0, secs: { old: 1, now: 1 }, failedOn: null, tail: "", tree: null, canTell: false });
  for (let i = 0; i < 25; i++) Size.noteSize(`/folder/${i}`, rec(i));
  assert.equal(Object.keys(faroState.get("sizeResults")).length, 20);
  assert.equal(Size.latestSize("/folder/0"), null, "the oldest went");
  assert.equal(Size.latestSize("/folder/24").at, rec(24).at);
  Size.noteSize("/folder/24", { ...rec(24), verdict: "bigger" });
  assert.equal(Size.latestSize("/folder/24").verdict, "bigger", "one result per folder");
  assert.equal(Object.keys(faroState.get("sizeResults")).length, 20);
  faroState.set("sizeResults", { ...faroState.get("sizeResults"), "/folder/23": { nonsense: true } });
  assert.equal(Size.latestSize("/folder/23"), null, "a stored result that doesn't fit is none");
}

await Promise.all(made.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined)));
console.log("size: ok");
