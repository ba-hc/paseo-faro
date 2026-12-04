/**
 * Draws numbered pins onto a screenshot, so the agent sees what the user pointed at. Paseo gives a
 * plugin no image library, so this reads and writes PNG with node:zlib alone. It handles what a
 * browser screenshot is (8-bit RGB or RGBA, not interlaced) and says "can't" for anything else,
 * and the caller then sends the plain picture with the pins described in words.
 */
import { deflateSync, inflateSync } from "node:zlib";
import { isArea, type Pin } from "../shared/pins";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Beyond this the picture is too large to unpack and redraw in a hook without stalling the daemon. */
const MAX_PIXELS = 16_000_000;

export type Raster = { width: number; height: number; rgba: Uint8Array };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** A PNG as RGBA pixels, or null when it is not an 8-bit RGB/RGBA PNG without interlacing. */
export function decodePng(buf: Buffer): Raster | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE)) return null;
  let width = 0;
  let height = 0;
  let depth = 0;
  let color = 0;
  let interlace = 1;
  const idat: Buffer[] = [];
  for (let pos = 8; pos + 12 <= buf.length; ) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) return null;
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR" && len >= 13) {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8]!;
      color = data[9]!;
      interlace = data[12]!;
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (depth !== 8 || (color !== 2 && color !== 6) || interlace !== 0 || !width || !height || width * height > MAX_PIXELS || !idat.length) return null;
  const ch = color === 6 ? 4 : 3;
  const stride = width * ch;
  const expected = (stride + 1) * height;
  let raw: Buffer;
  try {
    // MAX_PIXELS bounds what is decoded, but not what the stream inflates to: a tiny file can
    // expand to gigabytes. The row filter byte plus each pixel is exactly the expected size.
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
  } catch {
    return null;
  }
  if (raw.length < expected) return null;
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i]!;
      const left = i >= ch ? px[row + i - ch]! : 0;
      const up = y ? px[row - stride + i]! : 0;
      const upLeft = y && i >= ch ? px[row - stride + i - ch]! : 0;
      let v: number;
      switch (filter) {
        case 0:
          v = x;
          break;
        case 1:
          v = x + left;
          break;
        case 2:
          v = x + up;
          break;
        case 3:
          v = x + ((left + up) >> 1);
          break;
        case 4:
          v = x + paeth(left, up, upLeft);
          break;
        default:
          return null;
      }
      px[row + i] = v & 255;
    }
  }
  if (ch === 4) return { width, height, rgba: px };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < px.length; i += 3, j += 4) {
    rgba[j] = px[i]!;
    rgba[j + 1] = px[i + 1]!;
    rgba[j + 2] = px[i + 2]!;
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/** RGBA pixels as a PNG. */
export function encodePng(r: Raster): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(r.width, 0);
  header.writeUInt32BE(r.height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = r.width * 4;
  const raw = Buffer.alloc((stride + 1) * r.height);
  for (let y = 0; y < r.height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(r.rgba.buffer, r.rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

// ── Drawing ───────────────────────────────────────────────────────────────────────────────────

/** The pin colour: vivid enough to stand out on any page, in the pink-red people read as "here". */
const INK: readonly [number, number, number] = [255, 45, 85];
const WHITE: readonly [number, number, number] = [255, 255, 255];

/** 5 x 7 digits, one string per row. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  "0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "3": ["#####", "...#.", "..#..", "...#.", "....#", "#...#", ".###."],
  "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  "6": ["..##.", ".#...", "#....", "####.", "#...#", "#...#", ".###."],
  "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
  "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  "9": [".###.", "#...#", "#...#", ".####", "....#", "...#.", ".##.."],
};

function blend(r: Raster, x: number, y: number, c: readonly [number, number, number], a: number): void {
  if (a <= 0 || x < 0 || y < 0 || x >= r.width || y >= r.height) return;
  const i = (y * r.width + x) * 4;
  const px = r.rgba;
  px[i] = Math.round(px[i]! * (1 - a) + c[0] * a);
  px[i + 1] = Math.round(px[i + 1]! * (1 - a) + c[1] * a);
  px[i + 2] = Math.round(px[i + 2]! * (1 - a) + c[2] * a);
  px[i + 3] = 255;
}

function disc(r: Raster, cx: number, cy: number, radius: number, c: readonly [number, number, number]): void {
  const x0 = Math.floor(cx - radius - 1);
  const x1 = Math.ceil(cx + radius + 1);
  const y0 = Math.floor(cy - radius - 1);
  const y1 = Math.ceil(cy + radius + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      // Coverage by distance gives a soft edge without drawing at a larger size.
      blend(r, x, y, c, Math.max(0, Math.min(1, radius - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) + 0.5)));
    }
  }
}

function rect(r: Raster, x: number, y: number, w: number, h: number, c: readonly [number, number, number], a: number): void {
  for (let j = Math.max(0, y); j < Math.min(r.height, y + h); j++) for (let i = Math.max(0, x); i < Math.min(r.width, x + w); i++) blend(r, i, j, c, a);
}

function digits(r: Raster, text: string, cx: number, cy: number, k: number, c: readonly [number, number, number]): void {
  const gap = k;
  const width = text.length * 5 * k + (text.length - 1) * gap;
  let left = Math.round(cx - width / 2);
  const top = Math.round(cy - (7 * k) / 2);
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g) g.forEach((line, row) => [...line].forEach((on, col) => on === "#" && rect(r, left + col * k, top + row * k, k, k, c, 1)));
    left += 5 * k + gap;
  }
}

/** One pin: a white ring, the ink disc and its number. */
function dot(r: Raster, cx: number, cy: number, radius: number, n: number): void {
  const ring = Math.max(2, Math.round(radius / 7));
  disc(r, cx, cy, radius + ring, WHITE);
  disc(r, cx, cy, radius, INK);
  const text = String(n);
  // The digits fill about two thirds of the disc: a single one by height, two by their combined width.
  const k = Math.max(1, Math.floor(text.length > 1 ? (radius * 1.7) / 11 : (radius * 1.3) / 7));
  digits(r, text, cx, cy, k, WHITE);
}

/**
 * The picture with the pins drawn on it, each with the number it carries on the whole card: a disc where a
 * pin is, a framed area with its number on the corner. Null when the PNG isn't one this can read; the caller then sends it as it is.
 */
export function markPins(png: Buffer, pins: ReadonlyArray<Pin & { n: number }>): Buffer | null {
  const raster = decodePng(png);
  if (!raster) return null;
  const radius = Math.max(11, Math.round(Math.min(raster.width, raster.height * 1.6) * 0.0125));
  const line = Math.max(2, Math.round(radius / 5));
  for (const p of pins) {
    const x = Math.round(p.x * raster.width);
    const y = Math.round(p.y * raster.height);
    if (isArea(p)) {
      const w = Math.max(2, Math.round(p.w! * raster.width));
      const h = Math.max(2, Math.round(p.h! * raster.height));
      rect(raster, x, y, w, h, INK, 0.12);
      rect(raster, x, y, w, line, INK, 1);
      rect(raster, x, y + h - line, w, line, INK, 1);
      rect(raster, x, y, line, h, INK, 1);
      rect(raster, x + w - line, y, line, h, INK, 1);
    }
    dot(raster, x, y, radius, p.n);
  }
  return encodePng(raster);
}
