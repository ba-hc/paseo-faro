/**
 * Faro 1.17 A, "Build size": what a change adds to what users download. Agents add dependencies and
 * code that quietly make a web app heavier, and no test says so. On your tap Faro builds the old code
 * and your files, each in a throwaway copy, and compares what the two builds wrote, file by file,
 * gzipped the way a browser downloads it. Pure functions shared by the daemon and the client: nothing
 * here runs git, a shell or a model (server/size.ts does the running).
 *
 * A file at the same path in both builds is the same file. The others are paired across the two builds
 * by a name with the hash taken out (`app.3f2a1b9c.js` and `app.9c0e41ab.js` are one file; Vite's
 * `index-DkS9a_3x.js`, Next's `_app-abc123.js` and webpack's `main.<contenthash>.css` too). A name is
 * only changed where a hash is plainly one: 6 to 32 characters of base16, or 8 of base64url or base32,
 * after a separator, which look like one and not like a word (`polyfills`, `vendor-chart` and
 * `index-module` are left alone). A last word that could be a hash and that no rule was sure of still
 * pairs files that are the same but for it. When several files end up with the same name they are
 * paired by size.
 *
 * Source maps, license files and server-only output (for Next only `.next/static` counts, never
 * `.next/server` or `.next/cache`) are never counted. A size says "KB" for 1,000 bytes, the way Vite,
 * Next and the browser's own tools do.
 */

// ── Kinds ──────────────────────────────────────────────────────────────────────────────────────

export type SizeKind = "js" | "css" | "html" | "wasm" | "fonts" | "images" | "maps" | "other";
/** In the order a bar chart lists them. `maps` is here to be named: a map is never counted. */
export const SIZE_KINDS: readonly SizeKind[] = ["js", "css", "html", "wasm", "fonts", "images", "maps", "other"];

const KIND_OF_EXT = new Map<string, SizeKind>([
  ["js", "js"],
  ["mjs", "js"],
  ["cjs", "js"],
  ["css", "css"],
  ["html", "html"],
  ["htm", "html"],
  ["wasm", "wasm"],
  ["woff", "fonts"],
  ["woff2", "fonts"],
  ["ttf", "fonts"],
  ["otf", "fonts"],
  ["eot", "fonts"],
  ["png", "images"],
  ["jpg", "images"],
  ["jpeg", "images"],
  ["gif", "images"],
  ["webp", "images"],
  ["avif", "images"],
  ["svg", "images"],
  ["ico", "images"],
  ["bmp", "images"],
  ["map", "maps"],
]);

/** What a browser is sent without a second compression: images and fonts that are compressed already, and archives. */
const COMPRESSED = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "woff", "woff2", "mp3", "mp4", "webm", "ogg", "zip", "gz", "br", "zst"]);

const slashes = (p: string): string => p.replace(/\\/g, "/");

/** The extension of the last part of a path, lower case, or "". A leading dot (`.htaccess`) is a name, not an extension. */
function extOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function kindOf(path: string): SizeKind {
  return KIND_OF_EXT.get(extOf(slashes(path))) ?? "other";
}

/** Whether a server sends this file as it is: its gzip size is its size. */
export const isCompressed = (path: string): boolean => COMPRESSED.has(extOf(slashes(path)));

// ── What counts ────────────────────────────────────────────────────────────────────────────────

/** `app.js.LICENSE.txt` and `vendor.js.licenses.txt` (what minifiers write next to a script), and Angular's `3rdpartylicenses.txt`. */
const LICENSE_FILE = /(?:\.licen[cs]es?(?:\.txt)?|(?:^|\/)3rdpartylicenses\.txt)$/i;

/** Output that runs on a server and is never sent to a browser: beside the client's own folders for the frameworks that write it there. */
const SERVER_ONLY: ReadonlyArray<readonly string[]> = [[".svelte-kit", "output", "server"], [".output", "server"], [".vercel", "output", "functions"]];

function serverOnly(path: string): boolean {
  const parts = path.split("/");
  // Next keeps its server build and its cache beside `static`: only `.next/static` is what users download.
  const next = parts.indexOf(".next");
  if (next >= 0 && next + 1 < parts.length && parts[next + 1] !== "static") return true;
  return SERVER_ONLY.some((rule) => {
    const at = parts.indexOf(rule[0]!);
    return at >= 0 && rule.every((part, i) => parts[at + i] === part);
  });
}

/**
 * Whether a file or folder of the output is counted: never a source map, a license file or server-only
 * output. The path is relative to the folder the build ran in, with `/` or `\`. A folder path says
 * whether it is worth walking at all.
 */
export function counted(path: string): boolean {
  const p = slashes(path);
  return extOf(p) !== "map" && !LICENSE_FILE.test(p) && !serverOnly(p);
}

/**
 * Next to `client` (or `browser`, `public`, `static`), a `server` folder is the server's half of one build
 * (Remix, Astro and Angular with server rendering, Nuxt): it is never counted.
 */
export const serverSibling = (names: readonly string[]): boolean => names.includes("server") && ["client", "browser", "public", "static"].some((n) => names.includes(n));

/** A file a build wrote, measured. `path` is relative to the folder the build ran in, with `/`. */
export type Built = { path: string; raw: number; gzip: number };

const PRECOMPRESSED = /\.(?:gz|br|zst)$/i;

/** The files that count: no maps or licenses or server output, and no `app.js.gz` next to the `app.js` it is a copy of. */
export function countable(files: readonly Built[]): Built[] {
  const have = new Set(files.map((f) => slashes(f.path)));
  return files.filter((f) => {
    const p = slashes(f.path);
    return counted(p) && !(PRECOMPRESSED.test(p) && have.has(p.replace(PRECOMPRESSED, "")));
  });
}

// ── Names without the hash ─────────────────────────────────────────────────────────────────────

const HASH = "[hash]";
const SEPARATORS = new Set([".", "-", "_"]);

/**
 * Whether a piece of a file name is a hash and not a word. Base16 needs a digit and a letter (a date is
 * not a hash, and neither is `facade`). Anything else needs to look random: mixed case, or digits among
 * the letters, and not a word with a number (`sha256`, `es2015`, `base64`), a size (`1920x1080`) or a
 * version (`v2beta1`). Only Rollup and Vite put `-` or `_` inside a hash, and theirs have 8 characters.
 */
function looksHashed(s: string): boolean {
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(s)) return false;
  const inner = /[-_]/.test(s);
  const digits = (s.match(/\d/g) ?? []).length;
  const upper = (s.match(/[A-Z]/g) ?? []).length;
  const lower = (s.match(/[a-z]/g) ?? []).length;
  if (/^[0-9a-f]+$/i.test(s)) return digits > 0 && digits < s.length;
  // The rest is base64url or base32 and always 8 characters (Rollup, Vite, SvelteKit, Parcel, esbuild): a longer one is a name.
  if (s.length !== 8) return false;
  // Theirs have capitals, which `a-1f2e3d` doesn't, and a digit or two capitals and a small letter, which `Ab-Cd-Ef` doesn't.
  if (inner) return upper > 0 && (digits > 0 || (upper >= 2 && lower >= 1));
  // esbuild (and so Angular's builder): chunk-5PXXN4GX, polyfills-FFHMD2TL. Capitals alone could be a word (LICENSES): they are paired by `looseName`.
  if (/^[A-Z0-9]{8}$/.test(s) && !/^\d+$/.test(s)) return /\d/.test(s);
  if (/^(?:[a-z]+|[A-Z][a-z]+|[A-Z]+)\d+$/.test(s) || /^\d+(?:[a-z]+|[A-Z][a-z]+|[A-Z]+)$/.test(s) || /^\d+x\d+$/i.test(s) || /^v\d+[a-z]*\d*$/.test(s)) return false;
  // Letters only: the 8 characters of Rollup's hash, with enough capitals that it isn't a camel-case word.
  if (digits === 0) return s.length === 8 && upper >= 3 && lower >= 1;
  if (upper > 0 && lower > 0) return true;
  return digits >= 2;
}

/** Where the hash starts in the part of a file name before its extension, or -1 when there is none. */
function hashStart(stem: string): number {
  const region = stem.lastIndexOf(".") + 1;
  const n = stem.length;
  // Rollup and Vite: exactly 8 characters after a separator (or all of it), which may hold a `-` or a `_`.
  const eight = n - 8;
  if (eight >= region && (eight === 0 || SEPARATORS.has(stem[eight - 1]!)) && looksHashed(stem.slice(eight))) return eight;
  // Everything else: the last word.
  let k = n;
  while (k > region && !SEPARATORS.has(stem[k - 1]!)) k--;
  const word = stem.slice(k);
  return word.length >= 6 && word.length <= 32 && looksHashed(word) ? k : -1;
}

/** `main.abc12345.chunk.js`: the extension, and the `.chunk` or `.min` before it that comes after the hash. */
const EXTENSION = /^(.*?)((?:\.(?:chunk|min))*\.[A-Za-z0-9]{1,12})$/;
/** Next's build id is a folder of its own: `static/<id>/_buildManifest.js`. */
const BUILD_ID = /(^|\/)static\/[^/]+\/(_buildManifest|_ssgManifest|_middlewareManifest)\.js$/;

/**
 * A path with the hash of its file name taken out: `assets/index-DkS9a_3x.js` is `assets/index-[hash].js`.
 * Folders are left as they are, apart from Next's build id.
 */
export function normalizeName(path: string): string {
  const p = slashes(path);
  const cut = p.lastIndexOf("/") + 1;
  const dir = p.slice(0, cut);
  const file = p.slice(cut);
  const m = EXTENSION.exec(file);
  const stem = m ? m[1]! : file;
  const tail = m ? m[2]! : "";
  const at = hashStart(stem);
  const name = `${at >= 0 ? `${stem.slice(0, at)}${HASH}` : stem}${tail}`;
  return `${dir}${name}`.replace(BUILD_ID, (_all, lead: string, manifest: string) => `${lead}static/${HASH}/${manifest}.js`);
}

/**
 * The name with its last word taken for a hash, when that word could be one that `normalizeName` wasn't
 * sure of (Rollup's 8 letters with two capitals read as a camel-case word): 6 to 32 letters and digits
 * with a capital or a digit in them. It is only used to pair files that nothing else paired.
 */
export function looseName(path: string): string | null {
  const p = slashes(path);
  const cut = p.lastIndexOf("/") + 1;
  const file = p.slice(cut);
  const m = EXTENSION.exec(file);
  const stem = m ? m[1]! : file;
  const region = stem.lastIndexOf(".") + 1;
  let k = stem.length;
  while (k > region && !SEPARATORS.has(stem[k - 1]!)) k--;
  const word = stem.slice(k);
  if (!/^[A-Za-z0-9]{6,32}$/.test(word) || !/[A-Z0-9]/.test(word)) return null;
  return `${p.slice(0, cut)}${stem.slice(0, k)}${HASH}${m ? m[2]! : ""}`;
}

/** A name as a person reads it: `index-[hash].js` is `index.js`. A hash that is the whole name stays, so `[hash].css` isn't `.css`. */
export function shownName(name: string): string {
  return name.replace(/[-._]\[hash\]/g, "");
}

// ── Comparing two builds ───────────────────────────────────────────────────────────────────────

export type Sized = { raw: number; gzip: number };
export type Sum = { files: number; raw: number; gzip: number };
export type ChangeStatus = "grown" | "shrunk" | "added" | "removed";
/** One file that differs between the builds. `delta` is in gzip bytes: negative when it got smaller or went away. */
export type Change = { name: string; kind: SizeKind; status: ChangeStatus; old: Sized | null; now: Sized | null; delta: number };
export type KindSum = { kind: SizeKind; old: Sum; now: Sum };
export type SizeDiff = {
  old: Sum;
  now: Sum;
  /** The kinds either build has files of, the biggest first. */
  kinds: KindSum[];
  /** Every file that differs, the biggest change first. */
  changes: Change[];
  counts: { grown: number; shrunk: number; added: number; removed: number; same: number };
};

type Item = { path: string; raw: number; gzip: number };

const bySize = (a: Item, b: Item): number => a.gzip - b.gzip || a.raw - b.raw || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

const itemsOf = (files: readonly Built[]): Item[] => files.map((f) => ({ path: slashes(f.path), raw: f.raw, gzip: f.gzip }));

/**
 * What files that are not at the same path in both builds are grouped by: the name with its hash taken
 * out when a rule is sure there is one, else with the last word taken for one when it could be (Rollup's
 * 8 letters with two capitals read as a camel-case word to a rule), else the path itself, which pairs it with nothing.
 */
function pairKey(path: string): string {
  const name = normalizeName(path);
  return name.includes(HASH) ? name : (looseName(path) ?? name);
}

/** Up to this many pairs of equal names are matched by the least cost; more are matched from the largest down. */
const ALIGN_LIMIT = 1_000_000;
/** What leaving a file unpaired costs, against pairing it: a file that grew to 7 times its size or more is cheaper left as one gone and one new. */
const UNPAIRED = 4;

/** How far apart two sizes are, as a ratio: a file of 100 and one of 101 are close, 10 and 101 are not. */
const apart = (a: number, b: number): number => Math.log((a + 1) / (b + 1)) ** 2;

/**
 * Pairs the files of two builds that have the same name, in size order, keeping the order: the pairing
 * with the least total cost, where files of similar size cost little to pair and a file with no partner
 * costs a fixed amount. So when a build has one more file than the other, the one that goes unpaired is
 * the one that fits nothing, and a file never pairs with one that is many times its size.
 */
function align(a: readonly Item[], b: readonly Item[]): Array<[Item | null, Item | null]> {
  if (!a.length) return b.map((x): [Item | null, Item | null] => [null, x]);
  if (!b.length) return a.map((x): [Item | null, Item | null] => [x, null]);
  if (a.length * b.length > ALIGN_LIMIT) {
    const out: Array<[Item | null, Item | null]> = [];
    let i = a.length - 1;
    let j = b.length - 1;
    while (i >= 0 && j >= 0) out.push([a[i--]!, b[j--]!]);
    while (i >= 0) out.push([a[i--]!, null]);
    while (j >= 0) out.push([null, b[j--]!]);
    return out;
  }
  const n = a.length;
  const m = b.length;
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  // What the best pairing of the first i and the first j did last: 0 paired them, 1 left the old one out, 2 left the new one out.
  const move = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  for (let i = 1; i <= n; i++) {
    cost[i]![0] = i * UNPAIRED;
    move[i]![0] = 1;
  }
  for (let j = 1; j <= m; j++) {
    cost[0]![j] = j * UNPAIRED;
    move[0]![j] = 2;
  }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const pair = cost[i - 1]![j - 1]! + apart(a[i - 1]!.gzip, b[j - 1]!.gzip);
      const drop = cost[i - 1]![j]! + UNPAIRED;
      const add = cost[i]![j - 1]! + UNPAIRED;
      const best = Math.min(pair, drop, add);
      cost[i]![j] = best;
      move[i]![j] = best === pair ? 0 : best === drop ? 1 : 2;
    }
  }
  const out: Array<[Item | null, Item | null]> = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const step = move[i]![j]!;
    if (step === 0) out.push([a[--i]!, b[--j]!]);
    else if (step === 1) out.push([a[--i]!, null]);
    else out.push([null, b[--j]!]);
  }
  return out.reverse();
}

const empty = (): Sum => ({ files: 0, raw: 0, gzip: 0 });

function sums(files: readonly Built[]): { total: Sum; kinds: Map<SizeKind, Sum> } {
  const total = empty();
  const kinds = new Map<SizeKind, Sum>();
  for (const f of files) {
    const kind = kindOf(f.path);
    const sum = kinds.get(kind) ?? empty();
    kinds.set(kind, sum);
    for (const s of [total, sum]) {
      s.files++;
      s.raw += f.raw;
      s.gzip += f.gzip;
    }
  }
  return { total, kinds };
}

/**
 * What changed between two builds' files: totals and totals per kind, and every file that differs,
 * paired by the name with its hash taken out. Maps, license files and server-only output are left out of
 * both sides, so the totals are what a browser would download.
 */
export function diffBuilds(before: readonly Built[], after: readonly Built[]): SizeDiff {
  const a = countable(before);
  const b = countable(after);
  const x = sums(a);
  const y = sums(b);
  const kinds: KindSum[] = [...new Set([...x.kinds.keys(), ...y.kinds.keys()])]
    .map((kind) => ({ kind, old: x.kinds.get(kind) ?? empty(), now: y.kinds.get(kind) ?? empty() }))
    .sort((p, q) => Math.max(q.old.gzip, q.now.gzip) - Math.max(p.old.gzip, p.now.gzip) || SIZE_KINDS.indexOf(p.kind) - SIZE_KINDS.indexOf(q.kind));
  const changes: Change[] = [];
  const counts = { grown: 0, shrunk: 0, added: 0, removed: 0, same: 0 };
  type Pair = { name: string; o: Item | null; n: Item | null };
  const pairs: Pair[] = [];
  // A file at the same path in both builds is the same file, whatever its hash looks like.
  const olds = itemsOf(a);
  const news = itemsOf(b);
  const there = new Map(news.map((n) => [n.path, n]));
  const left = { old: new Map<string, Item[]>(), now: new Map<string, Item[]>() };
  const taken = new Set<Item>();
  for (const o of olds) {
    const n = there.get(o.path);
    if (n) {
      pairs.push({ name: normalizeName(o.path), o, n });
      taken.add(n);
    } else left.old.set(pairKey(o.path), [...(left.old.get(pairKey(o.path)) ?? []), o]);
  }
  for (const n of news) if (!taken.has(n)) left.now.set(pairKey(n.path), [...(left.now.get(pairKey(n.path)) ?? []), n]);
  // The rest, by name with the hash taken out, in size order.
  for (const name of new Set([...left.old.keys(), ...left.now.keys()])) {
    for (const [o, n] of align((left.old.get(name) ?? []).sort(bySize), (left.now.get(name) ?? []).sort(bySize))) pairs.push({ name, o, n });
  }
  for (const { name, o, n } of pairs) {
    const kind = kindOf(name);
    const old = o ? { raw: o.raw, gzip: o.gzip } : null;
    const now = n ? { raw: n.raw, gzip: n.gzip } : null;
    const delta = (now?.gzip ?? 0) - (old?.gzip ?? 0);
    // A file whose download size didn't change isn't a change, however its hash did.
    if (old && now && delta === 0) {
      counts.same++;
      continue;
    }
    const status: ChangeStatus = !old ? "added" : !now ? "removed" : delta > 0 ? "grown" : "shrunk";
    counts[status]++;
    changes.push({ name, kind, status, old, now, delta });
  }
  changes.sort((p, q) => Math.abs(q.delta) - Math.abs(p.delta) || (p.name < q.name ? -1 : p.name > q.name ? 1 : 0));
  return { old: x.total, now: y.total, kinds, changes, counts };
}

// ── The verdict ────────────────────────────────────────────────────────────────────────────────

export type SizeVerdict = "same" | "bigger" | "smaller" | "unknown";

/** "About the same": a change of less than 1 % and less than 2 KB gzipped. */
export const SAME_PERCENT = 1;
export const SAME_BYTES = 2000;

/** Only the two builds' totals decide it; "unknown" is for a run that couldn't make one of them. */
export function sizeVerdict(old: Pick<Sum, "gzip">, now: Pick<Sum, "gzip">): "same" | "bigger" | "smaller" {
  const delta = now.gzip - old.gzip;
  if (delta === 0) return "same";
  if (Math.abs(delta) < SAME_BYTES && Math.abs(delta) * 100 < old.gzip * SAME_PERCENT) return "same";
  return delta > 0 ? "bigger" : "smaller";
}

/** The English of each verdict: a tag, and the title of a result. */
export const sizeTitles = { same: "About the same", bigger: "Bigger", smaller: "Smaller", unknown: "Couldn't compare" } as const;

/** Every sentence the lab says about why, so a translation can be checked against them. */
export const sizeWhy = {
  same: "The files the build writes add up to about the same download.",
  bigger: "The files the build writes add up to a bigger download than before this change.",
  smaller: "The files the build writes add up to a smaller download than before this change.",
  noChanges: "Nothing changed since the branch forked, so the build is the same.",
  oldFailed: "The build failed on the old code, so there is nothing to compare with.",
  nowFailed: "The build failed on your files.",
  oldSlow: "The build ran past 5 minutes on the old code.",
  nowSlow: "The build ran past 5 minutes on your files.",
  oldNone: "The build on the old code wrote no files Faro could count. To say where it writes them, set size.dirs in .faro/config.json.",
  nowNone: "The build on your files wrote no files Faro could count. To say where it writes them, set size.dirs in .faro/config.json.",
  oldTooBig: "The build on the old code wrote more than 5,000 files or 200 MB, which is more than Faro compares.",
  nowTooBig: "The build on your files wrote more than 5,000 files or 200 MB, which is more than Faro compares.",
  differentDirs: "The two builds wrote to different folders, so they can't be compared.",
  tooMany: "Too many files changed to copy into a throwaway folder.",
  noMain: "There is no main branch to compare with here.",
  noBuild: "Faro found no build command here. Add size to .faro/config.json.",
  untrusted: "This repo's .faro files aren't trusted yet. Trust them on the repo's card first.",
  badConfig: "The size setting in .faro/config.json isn't valid, so Faro won't build anything. The command must be one line, and dirs at most 4 folders inside the repo.",
  noCopy: "Faro couldn't make a copy of the repo.",
} as const;

/** The note under a result when files over 20 MB were left out of the sizes. */
export const SKIPPED_NOTE = "Files over 20 MB aren't measured, so they are left out of both sizes.";
export const ROUGH_NOTE = "A rough guide: it depends on what else this computer was doing, and on what the tools had cached.";

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

const trimZero = (s: string): string => s.replace(/\.0$/, "");

/** `840 B`, `42 KB`, `4.2 KB`, `1.4 MB`: 1 KB is 1,000 bytes, the way Vite, Next and the browser's tools say it. */
export function bytesWords(n: number): string {
  const a = Math.round(Math.abs(n));
  if (a < 1000) return `${a} B`;
  const kb = a / 1000;
  if (kb < 999.5) return `${kb < 10 ? trimZero(kb.toFixed(1)) : Math.round(kb)} KB`;
  const mb = a / 1_000_000;
  return `${mb < 100 ? trimZero(mb.toFixed(1)) : Math.round(mb)} MB`;
}

/** `+42 KB`, `-12 KB`, `0 B`. */
export const deltaWords = (n: number): string => (n > 0 ? `+${bytesWords(n)}` : n < 0 ? `-${bytesWords(-n)}` : "0 B");

/** `+3 %`, `-0.4 %`, `0 %`: a tenth of a percent below 10, whole above. */
export function percentWords(delta: number, base: number): string {
  const p = base > 0 ? (delta / base) * 100 : 0;
  const a = Math.abs(p);
  const text = a < 10 ? trimZero((Math.round(a * 10) / 10).toFixed(1)) : String(Math.round(a));
  return text === "0" ? "0 %" : `${p > 0 ? "+" : "-"}${text} %`;
}

/** The change in words: `+42 KB gzipped (+3 %)`. */
export function sizeWords(oldGzip: number, nowGzip: number): string {
  const delta = nowGzip - oldGzip;
  return oldGzip > 0 ? `${deltaWords(delta)} gzipped (${percentWords(delta, oldGzip)})` : `${deltaWords(delta)} gzipped`;
}

/** What a sentence needs of a changed file: a stored one has the rest, too. */
export type ChangeLike = Pick<Change, "name" | "kind" | "status" | "now" | "delta"> & { old?: Sized | null };

const NEW_KIND: Partial<Record<SizeKind, string>> = { js: "a new chunk", css: "a new stylesheet" };

/** One file in a sentence: `app.js +38 KB`, `a new chunk vendor-chart.js 61 KB`, `old.js removed (-12 KB)`. */
export function changeWords(c: ChangeLike): string {
  const name = shownName(c.name);
  if (c.status === "added") return `${NEW_KIND[c.kind] ?? "a new file"} ${name} ${bytesWords(c.now?.gzip ?? c.delta)}`;
  if (c.status === "removed") return `${name} removed (${deltaWords(c.delta)})`;
  return `${name} ${deltaWords(c.delta)}`;
}

const SUMMARY_FILES = 3;

export type SizeSummaryInput = {
  verdict: SizeVerdict;
  why: string;
  old: Pick<Sum, "gzip">;
  now: Pick<Sum, "gzip">;
  changes: readonly ChangeLike[];
};

/**
 * One line for "Checked by Faro": the change and its top files, or why Faro couldn't compare. The
 * caller says whether it is about the files as they are now (the record's `tree`).
 */
export function sizeSummary(r: SizeSummaryInput): string {
  if (r.verdict === "unknown") return `Couldn't compare the build size: ${r.why}`;
  const words = sizeWords(r.old.gzip, r.now.gzip);
  if (r.verdict === "same") return `Build size: about the same, ${words}.`;
  const top = r.changes.slice(0, SUMMARY_FILES).map(changeWords).join(", ");
  return `Build size: ${words}${top ? `: ${top}` : ""}.`;
}

export type SizeTellInput = SizeSummaryInput & {
  command: string;
  base: string;
  dirs: readonly string[];
  /** How many files changed in all (more than `changes` holds when it was cut). */
  changesTotal: number;
};

const TELL_FILES = 20;

/**
 * What "Tell the agent" sends: how much bigger the download is and which files grew, and a request to
 * check whether the growth is needed. Null unless the build got bigger.
 */
export function sizeTell(r: SizeTellInput): string | null {
  if (r.verdict !== "bigger") return null;
  const grew = r.changes.filter((c) => c.delta > 0);
  if (!grew.length) return null;
  const lines = grew.slice(0, TELL_FILES).map((c) => {
    const name = shownName(c.name);
    if (c.status === "added") return `${name}: new, ${bytesWords(c.now?.gzip ?? c.delta)}`;
    return `${name}: ${bytesWords(c.old?.gzip ?? 0)} -> ${bytesWords(c.now?.gzip ?? 0)} (${deltaWords(c.delta)})`;
  });
  const rest = grew.length - lines.length;
  return [
    `Faro built your project with \`${r.command}\` twice, in throwaway copies: on the old code (where the branch forked, ${r.base}) and on your files as they are now. It compared what the builds wrote${r.dirs.length ? ` in ${r.dirs.join(", ")}` : ""}, gzipped the way a browser downloads it. The change makes the download bigger: ${sizeWords(r.old.gzip, r.now.gzip)}, from ${bytesWords(r.old.gzip)} to ${bytesWords(r.now.gzip)}.`,
    "",
    "```text",
    ...lines,
    "```",
    rest > 0 ? `${rest} more file${rest === 1 ? "" : "s"} grew, not listed.` : "",
    "",
    "Check whether this growth is needed. Look for a whole library imported for one function, a dynamic import that is missing (code that only one page uses, loaded for every page) and a large asset inlined into a script or a stylesheet. If it is needed, say why in a line. If it isn't, fix it, build again and tell me the new size.",
  ]
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n");
}

// ── Finding the build in the repo's own files ──────────────────────────────────────────────────

/** The most folders a build's output is read from. */
export const MAX_SIZE_DIRS = 4;
/** Where a build writes when nothing says: the first of these the build wrote into. */
export const AUTO_DIRS: readonly string[] = ["dist", "build", "out"];

/** `size` in the trusted `.faro/config.json`: the command that builds, and the folders it writes (none: Faro finds them). */
export type SizeConfig = { command: string; dirs: string[] };

/** What Compare builds would run here. `exact`: read these folders and no others. */
export type SizeSetup = { command: string; dirs: string[]; exact: boolean; source: string };

/**
 * A folder of a build's output as the config names it: relative, inside the repo, `/` only and neither
 * `.git` nor `node_modules`. Null for anything else: a folder that leaves the repo isn't mended into another.
 */
export function sizeDir(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const p = slashes(raw.trim()).replace(/\/{2,}/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (!p || p === "." || p.length > 200 || p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.includes("\0")) return null;
  const parts = p.split("/");
  if (parts.includes("..") || parts.includes(".") || [".git", "node_modules"].includes(parts[0]!.toLowerCase())) return null;
  return p;
}

/**
 * The `size` config: `command` is the command the caller already checked (project.ts's one-safe-line
 * rule), null when it failed. A `dirs` that isn't a list of at most 4 folders inside the repo is
 * refused whole and named in `refused`, never cut or mended.
 */
export function readSize(raw: Record<string, unknown>, command: string | null, refused: string[]): SizeConfig | null {
  if (!command) return null;
  const dirs: string[] = [];
  if (raw.dirs !== undefined && raw.dirs !== null) {
    if (!Array.isArray(raw.dirs) || raw.dirs.length > MAX_SIZE_DIRS) {
      refused.push("size.dirs");
      return null;
    }
    for (const entry of raw.dirs) {
      const dir = sizeDir(entry);
      if (!dir) {
        refused.push("size.dirs");
        return null;
      }
      if (!dirs.includes(dir)) dirs.push(dir);
    }
  }
  return { command, dirs };
}

export type SizeDetect = {
  /** The text of package.json. */
  packageJson?: string | null;
  /** The lockfiles the folder has, by name. */
  lockfiles?: readonly string[];
  /** The names of the files in the folder, for the frameworks that have a config file. */
  files?: readonly string[];
};

/** Frameworks in the order they are told apart (one that sits on another comes first), and where each writes what a browser gets. */
const FRAMEWORKS: ReadonlyArray<{ label: string; deps: readonly string[]; files?: RegExp; dirs: readonly string[] }> = [
  { label: "SvelteKit", deps: ["@sveltejs/kit"], dirs: [".svelte-kit/output/client"] },
  { label: "Next.js", deps: ["next"], files: /^next\.config\.[cm]?[jt]s$/, dirs: [".next/static"] },
  { label: "Astro", deps: ["astro"], files: /^astro\.config\.[cm]?[jt]s$/, dirs: ["dist"] },
  { label: "Remix", deps: ["@remix-run/dev", "@remix-run/react", "@remix-run/node", "@remix-run/serve", "@react-router/dev"], dirs: ["build/client", "public/build"] },
  { label: "Angular", deps: ["@angular/cli"], files: /^angular\.json$/, dirs: ["dist"] },
  { label: "Create React App", deps: ["react-scripts"], dirs: ["build/static"] },
  { label: "Vite", deps: ["vite"], files: /^vite\.config\.[cm]?[jt]s$/, dirs: ["dist"] },
];

/** A script that only fails or prints something: npm's placeholder and an empty one. */
const placeholder = (script: string): boolean => /no test specified/i.test(script) || /^\s*(?:echo\b[^&|;]*)?\s*$/.test(script) || /^\s*exit\s+\d+\s*$/.test(script);

/** The package manager a project uses: what package.json declares, else the lockfile, else npm. */
function managerOf(pkg: Record<string, unknown>, lockfiles: readonly string[]): string {
  const declared = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0]?.trim() : "";
  if (declared && ["pnpm", "yarn", "bun", "npm"].includes(declared)) return declared;
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm";
  if (lockfiles.includes("yarn.lock")) return "yarn";
  if (lockfiles.includes("bun.lock") || lockfiles.includes("bun.lockb")) return "bun";
  return "npm";
}

const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * How to build the project from the repo's own files: its package.json `build` script through the
 * lockfile's package manager. The folders come from the framework when it is one Faro knows; with
 * none, the build's own folder is found after it ran (`AUTO_DIRS`). A build that watches never ends:
 * it is not detected. Nothing else is guessed.
 */
export function detectSize(f: SizeDetect): SizeSetup | null {
  if (!f.packageJson) return null;
  let pkg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(f.packageJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    pkg = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const build = objectOf(pkg.scripts).build;
  if (typeof build !== "string" || placeholder(build) || /(?:^|\s)--watch(?:\s|=|$)/.test(build)) return null;
  const manager = managerOf(pkg, f.lockfiles ?? []);
  const command = manager === "pnpm" || manager === "yarn" ? `${manager} build` : `${manager} run build`;
  const deps = new Set([...Object.keys(objectOf(pkg.dependencies)), ...Object.keys(objectOf(pkg.devDependencies))]);
  const files = f.files ?? [];
  const found = FRAMEWORKS.find((fw) => fw.deps.some((d) => deps.has(d)) || (fw.files !== undefined && files.some((n) => fw.files!.test(n))));
  return { command, dirs: found ? [...found.dirs] : [], exact: false, source: found ? `package.json: build script (${found.label})` : "package.json: build script" };
}
