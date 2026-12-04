/**
 * The Spanish interface pack the daemon serves. It is built once, lazily: the bundled daemon
 * carries the table gzipped and base64'd (scripts/build.mjs defines `__FARO_ES_PACK_B64__`), and a
 * daemon run from source reads the maps in `client/i18n/*.ts` directly. The version is a short
 * hash of the merged table, so the client can keep a pack it already has and swap it when it changes.
 */
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { sourceStrings } from "../client/i18n/pack";
import type { I18nPack } from "../shared/i18n-contract";

/** Set by scripts/build.mjs in the bundled daemon; absent when the server runs from source. */
declare const __FARO_ES_PACK_B64__: string | undefined;
const BUNDLED = typeof __FARO_ES_PACK_B64__ === "string";
const PACKED = BUNDLED ? (__FARO_ES_PACK_B64__ as string) : "";

let cached: I18nPack | null = null;
let cachedBase64: string | null = null;

/** A short, stable content hash: the client caches a pack by this, not by the whole table. */
function versionOf(strings: Readonly<Record<string, string>>): string {
  return createHash("sha256").update(JSON.stringify(strings)).digest("hex").slice(0, 12);
}

/** Reads the gzipped, base64'd pack the bundle carries. Corrupt data throws instead of half-loading. */
export function decodeEsPack(value: string): I18nPack {
  const parsed = JSON.parse(gunzipSync(Buffer.from(value, "base64")).toString("utf8")) as Partial<I18nPack> | null;
  if (!parsed || parsed.lang !== "es" || typeof parsed.version !== "string" || !parsed.strings || typeof parsed.strings !== "object" || Array.isArray(parsed.strings)) {
    throw new Error("The Spanish interface pack is not a string table.");
  }
  for (const text of Object.values(parsed.strings)) {
    if (typeof text !== "string") throw new Error("The Spanish interface pack has a non-string entry.");
  }
  return { lang: "es", version: parsed.version, strings: parsed.strings as Record<string, string> };
}

/** The pack as it travels and as it is cached: read from the define, or built from the maps once. */
export function esPack(): I18nPack {
  if (cached) return cached;
  if (BUNDLED) return (cached = decodeEsPack(PACKED));
  const strings = sourceStrings();
  return (cached = { lang: "es", version: versionOf(strings), strings });
}

/** The pack as gzipped JSON (tests, and scripts/build.mjs when it writes the define). */
export function esPackBuffer(): Buffer {
  const buf = gzipSync(Buffer.from(JSON.stringify(esPack()), "utf8"), { level: 9 });
  buf[9] = 3; // gzip OS byte: pin to Unix so the bundle is byte-identical on every host
  return buf;
}

/** The pack as it enters the bundle: gzipped, then base64. */
export function esPackBase64(): string {
  return (cachedBase64 ??= esPackBuffer().toString("base64"));
}
