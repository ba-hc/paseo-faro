import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const P = await load("/shared/pins.ts");
const S = await load("/server/pins.ts");

const pin = (id, frame, x, y, extra = {}) => ({ id, frame, x, y, text: `note ${id}`, ...extra });

test("shapeOf: a tap is a point, a real drag is an area, a sliver is a point", () => {
  assert.deepEqual(P.shapeOf(0.5, 0.5, 0.5, 0.5, 800, 500), { x: 0.5, y: 0.5 });
  // Moved 3 px: still a tap.
  assert.deepEqual(P.shapeOf(0.2, 0.2, 0.2 + 3 / 800, 0.2, 800, 500), { x: 0.2, y: 0.2 });
  const a = P.shapeOf(0.6, 0.7, 0.2, 0.3, 800, 500);
  assert.equal(a.x, 0.2);
  assert.equal(a.y, 0.3);
  assert.ok(Math.abs(a.w - 0.4) < 1e-9 && Math.abs(a.h - 0.4) < 1e-9);
  // Dragged along one edge only: 4 px tall is not a frame.
  assert.deepEqual(P.shapeOf(0.1, 0.1, 0.5, 0.1 + 4 / 500, 800, 500), { x: 0.1, y: 0.1 });
  // A drag past the edge stops at the edge.
  const b = P.shapeOf(0.9, 0.9, 1.4, 1.4, 800, 500);
  assert.ok(b.x === 0.9 && Math.abs(b.w - 0.1) < 1e-9);
});

test("fitRect letterboxes a contain-fitted picture", () => {
  assert.deepEqual(P.fitRect(800, 500, 1280, 800), { left: 0, top: 0, width: 800, height: 500 });
  const tall = P.fitRect(800, 500, 500, 1000);
  assert.equal(tall.height, 500);
  assert.equal(tall.width, 250);
  assert.equal(tall.left, 275);
  const wide = P.fitRect(800, 500, 1600, 400);
  assert.equal(wide.width, 800);
  assert.equal(wide.height, 200);
  assert.equal(wide.top, 150);
  // Unknown size: the box itself.
  assert.deepEqual(P.fitRect(300, 200, 0, 0), { left: 0, top: 0, width: 300, height: 200 });
});

test("pngSize reads the header of a data URL, and nothing else", () => {
  const png = S.encodePng({ width: 321, height: 123, rgba: new Uint8Array(321 * 123 * 4) });
  assert.deepEqual(P.pngSize(`data:image/png;base64,${png.toString("base64")}`), { w: 321, h: 123 });
  assert.deepEqual(P.pngSize(png.toString("base64")), { w: 321, h: 123 });
  assert.equal(P.pngSize("data:image/png;base64,AAAA"), null);
  assert.equal(P.pngSize(null), null);
  assert.equal(P.pngSize("data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ"), null);
});

test("moving and nudging keep a pin, and an area, inside the picture", () => {
  const p = pin("a", "after", 0.5, 0.5);
  assert.deepEqual(P.moveTo(p, -1, 2), { ...p, x: 0, y: 1 });
  const area = pin("b", "after", 0.5, 0.5, { w: 0.3, h: 0.2 });
  const m = P.moveTo(area, 0.9, 0.9);
  assert.ok(Math.abs(m.x - 0.7) < 1e-9 && Math.abs(m.y - 0.8) < 1e-9);
  assert.ok(Math.abs(P.nudge(p, 1, 0).x - 0.51) < 1e-9);
  assert.ok(Math.abs(P.nudge(p, 0, -1, true).y - 0.45) < 1e-9);
  assert.equal(P.moveTo(p, Number.NaN, 0.2).x, 0.5);
});

test("removing pins can be undone to the same places", () => {
  const pins = [pin("a", "before", 0.1, 0.1), pin("b", "after", 0.2, 0.2), pin("c", "after", 0.3, 0.3), pin("d", "live", 0.4, 0.4)];
  const { pins: left, removed } = P.removePins(pins, ["b", "d"]);
  assert.deepEqual(left.map((p) => p.id), ["a", "c"]);
  assert.deepEqual(removed.map((r) => r.index), [1, 3]);
  assert.deepEqual(P.restorePins(left, removed).map((p) => p.id), ["a", "b", "c", "d"]);
  // Restoring twice adds nothing.
  assert.equal(P.restorePins(P.restorePins(left, removed), removed).length, 4);
  // Restored to their old positions in the list, whatever was added since.
  const added = [...left, pin("e", "after", 0.5, 0.5)];
  assert.deepEqual(P.restorePins(added, removed).map((p) => p.id), ["a", "b", "c", "d", "e"]);
});

test("numbering follows the order the pins were dropped, across frames", () => {
  const pins = [pin("a", "after", 0.1, 0.1), pin("b", "before", 0.2, 0.2), pin("c", "after", 0.3, 0.3)];
  assert.deepEqual(P.numbered(pins).map((p) => `${p.n}${p.frame[0]}`), ["1a", "2b", "3a"]);
  assert.deepEqual(P.framesOf(pins), ["before", "after"]);
  assert.deepEqual(P.pinsOn(pins, ["after"]).map((p) => p.id), ["a", "c"]);
});

test("withText trims, ignores an empty note and leaves other pins alone", () => {
  const pins = [pin("a", "after", 0.1, 0.1), pin("b", "after", 0.2, 0.2)];
  assert.equal(P.withText(pins, "a", "  Make it   bigger \n").find((p) => p.id === "a").text, "Make it bigger");
  assert.equal(P.withText(pins, "a", "   ").find((p) => p.id === "a").text, "note a");
  assert.equal(P.withText(pins, "a", "x").find((p) => p.id === "b").text, "note b");
});

test("readPins keeps valid pins and drops damaged ones without throwing", () => {
  assert.deepEqual(P.readPins(undefined), []);
  assert.deepEqual(P.readPins("nope"), []);
  const out = P.readPins([
    { id: "a", frame: "after", x: 0.2, y: 0.3, text: "ok" },
    { id: "a", frame: "after", x: 0.9, y: 0.9, text: "dup" },
    { id: "b", frame: "side", x: 0.2, y: 0.3, text: "bad frame" },
    { id: "c", frame: "before", x: 3, y: -2, text: "far", w: 0.8, h: 0.9 },
    null,
    { frame: "after", x: 1, y: 1 },
  ]);
  assert.deepEqual(out.map((p) => p.id), ["a", "c"]);
  // Clamped into the picture, and the area cut to fit.
  assert.equal(out[1].x, 1);
  assert.equal(out[1].y, 0);
  assert.equal(out[1].w, 0);
  assert.equal(out[1].h, 0.9);
  assert.equal(P.readPins(Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, frame: "after", x: 0.1, y: 0.1, text: "" }))).length, P.MAX_PINS);
});

test("newPinId never repeats an id on the card", () => {
  const first = P.newPinId([], 100);
  assert.notEqual(P.newPinId([{ id: first }], 100), first);
});

test("pinsText says where each pin is, in percent and in pixels, and what to change", () => {
  const pins = [pin("a", "after", 0.5, 0.25, { text: "Make the button larger" }), pin("b", "before", 0.1, 0.2, { w: 0.2, h: 0.1, text: "This used to be centred" })];
  const text = P.pinsText(pins, { id: "ab12", sizes: { after: { w: 1280, h: 800 } }, attached: ["before", "after"] });
  assert.match(text, /^Look at these 2 pins\./);
  assert.match(text, /\.faro\/shots\/ab12-before\.png, \.faro\/shots\/ab12-after\.png/);
  assert.match(text, /marked pictures are attached/);
  assert.match(text, /Pin 1 on After, 50% across and 25% down \(x 640, y 200 px\):\n {2}Make the button larger/);
  assert.match(text, /Pin 2 on Before, an area 20% wide and 10% tall, its top-left corner 10% across and 20% down:\n {2}This used to be centred/);
  assert.match(text, /Fix what each pin points at/);
  assert.match(P.pinsText([pins[0]], { id: "x", note: "Fix this one" }), /^Fix this one\n/);
  assert.match(P.pinsText([pins[0]], { id: "x" }), /^Look at this pin\./);
  assert.match(P.pinsText([pins[0]], { id: "x" }), /Open the file to see the page/);
  assert.equal(P.pinsLabel(pins), "2 pins on Before, After");
  assert.equal(P.pinsLabel([pins[0]]), "1 pin on After");
});

// ── PNG ───────────────────────────────────────────────────────────────────────────────────────

const solid = (w, h, [r, g, b, a = 255]) => {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([r, g, b, a], i * 4);
  return { width: w, height: h, rgba };
};
const at = (img, x, y) => [...img.rgba.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

test("a PNG survives a round trip", () => {
  const img = solid(37, 21, [10, 120, 240]);
  img.rgba.set([200, 1, 2, 255], (5 * 37 + 7) * 4);
  const back = S.decodePng(S.encodePng(img));
  assert.equal(back.width, 37);
  assert.equal(back.height, 21);
  assert.deepEqual(at(back, 7, 5), [200, 1, 2, 255]);
  assert.deepEqual(at(back, 0, 0), [10, 120, 240, 255]);
});

/** A PNG written with one filter type for every row, as other encoders do. */
function filtered(width, height, channels, filter, pixel) {
  const stride = width * channels;
  const rows = [];
  for (let y = 0; y < height; y++) rows.push(Array.from({ length: stride }, (_, i) => pixel(y, Math.floor(i / channels), i % channels)));
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const cur = rows[y][i];
      const left = i >= channels ? rows[y][i - channels] : 0;
      const up = y ? rows[y - 1][i] : 0;
      const ul = y && i >= channels ? rows[y - 1][i - channels] : 0;
      const p = left + up - ul;
      const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
      const paeth = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
      const pred = [0, left, up, (left + up) >> 1, paeth][filter];
      raw[y * (stride + 1) + 1 + i] = (cur - pred) & 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  return {
    png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]),
    rows,
  };
}

test("every PNG filter type decodes, for RGB and RGBA", () => {
  const pixel = (y, x, c) => (x * 13 + y * 29 + c * 71 + (x * y) % 17) & 255;
  for (const channels of [3, 4]) {
    for (const filter of [0, 1, 2, 3, 4]) {
      const { png, rows } = filtered(9, 7, channels, filter, pixel);
      const img = S.decodePng(png);
      assert.ok(img, `filter ${filter}, ${channels} channels`);
      for (let y = 0; y < 7; y++) {
        for (let x = 0; x < 9; x++) assert.deepEqual(at(img, x, y).slice(0, 3), [0, 1, 2].map((c) => rows[y][x * channels + c]), `f${filter} c${channels} ${x},${y}`);
      }
      if (channels === 3) assert.equal(at(img, 3, 3)[3], 255);
    }
  }
});

test("PNGs this can't read give null, so the plain picture is sent instead", () => {
  assert.equal(S.decodePng(Buffer.from("not a png at all, just some bytes of text here")), null);
  const { png } = filtered(4, 4, 3, 0, () => 0);
  // 16-bit depth.
  const sixteen = Buffer.from(png);
  sixteen[24] = 16;
  assert.equal(S.decodePng(sixteen), null);
  // Interlaced.
  const woven = Buffer.from(png);
  woven[28] = 1;
  assert.equal(S.decodePng(woven), null);
  // Palette.
  const palette = Buffer.from(png);
  palette[25] = 3;
  assert.equal(S.decodePng(palette), null);
  assert.equal(S.markPins(Buffer.from("junk"), []), null);
});

test("markPins draws a disc at each pin and an outline for an area, and leaves the rest alone", () => {
  const base = solid(400, 250, [20, 20, 20]);
  const out = S.markPins(S.encodePng(base), [
    { ...pin("a", "after", 0.25, 0.4, { text: "" }), n: 1 },
    { ...pin("b", "after", 0.6, 0.2, { w: 0.2, h: 0.3, text: "" }), n: 12 },
  ]);
  const img = S.decodePng(out);
  assert.equal(img.width, 400);
  assert.equal(img.height, 250);
  // Far from any pin: untouched.
  assert.deepEqual(at(img, 5, 245), [20, 20, 20, 255]);
  // The disc of pin 1 is ink-coloured away from the digit (its left edge, inside the ring).
  const [r, g, b] = at(img, 100 - 8, 100 - 5);
  assert.ok(r > 200 && g < 90 && b < 130, `ink expected, got ${[r, g, b]}`);
  // The ring is white just outside the disc.
  const ring = at(img, 111, 100);
  assert.ok(ring.slice(0, 3).every((v) => v > 200), `ring expected, got ${ring}`);
  // The area's top edge is drawn along its width, away from the number.
  const edge = at(img, 280, 50);
  assert.ok(edge[0] > 200 && edge[1] < 90, `outline expected, got ${edge}`);
  // Inside the area: a faint wash, not the base colour and not full ink.
  const wash = at(img, 300, 90);
  assert.ok(wash[0] > 20 && wash[0] < 100, `wash expected, got ${wash}`);
  // The digits are white pixels inside the disc.
  let white = 0;
  for (let y = 90; y < 110; y++) for (let x = 90; x < 110; x++) if (at(img, x, y).every((v) => v > 240)) white++;
  assert.ok(white > 12, "the digit is drawn");
});

test("markPins on an RGB screenshot gives an opaque RGBA picture", () => {
  const { png } = filtered(60, 40, 3, 4, () => 128);
  const out = S.decodePng(S.markPins(png, [{ ...pin("a", "before", 0.5, 0.5, { text: "" }), n: 3 }]));
  assert.equal(out.rgba.length, 60 * 40 * 4);
  assert.equal(at(out, 0, 0)[3], 255);
});
