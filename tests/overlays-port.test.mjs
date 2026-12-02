import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const O = await import(pathToFileURL(root + "/client/overlays.ts").href);

// Overlays (1.12 port, K1, K6, K7): popovers stay in the window, tooltips wait 480ms (40ms when
// moving on), toasts stack newest in front, at most three.

test("a tooltip waits 480ms at rest and 40ms right after another one hid", () => {
  assert.equal(O.tipDelay(10_000, 0), 480, "no tip yet");
  assert.equal(O.tipDelay(10_000, 9_700), 40, "moving on within 600ms");
  assert.equal(O.tipDelay(10_000, 9_400), 480, "past 600ms it rests again");
});

test("a tooltip sits 7px under its control, centred, and over it when there's no room below", () => {
  const win = { width: 1000, height: 800 };
  const under = O.placeTip({ left: 100, top: 100, bottom: 130, width: 40 }, { w: 80, h: 28 }, win);
  assert.deepEqual(under, { left: 80, top: 137, below: true });
  const over = O.placeTip({ left: 100, top: 760, bottom: 790, width: 40 }, { w: 80, h: 28 }, win);
  assert.equal(over.below, false);
  assert.equal(over.top, 760 - 7 - 28);
  // Against the window's edge it slides in, keeping 8px clear.
  assert.equal(O.placeTip({ left: 0, top: 100, bottom: 130, width: 20 }, { w: 200, h: 28 }, win).left, 8);
  assert.equal(O.placeTip({ left: 990, top: 100, bottom: 130, width: 10 }, { w: 200, h: 28 }, win).left, 1000 - 200 - 8);
});

test("a popover opens 6px under its anchor, or over it when there's more room above", () => {
  const win = { width: 1200, height: 800 };
  const down = O.placePopover({ x: 100, y: 100, w: 120, h: 30 }, win, { width: 340, maxHeight: 560, align: "start" });
  assert.equal(down.from, "top");
  assert.equal(down.top, 136);
  assert.equal(down.left, 100);
  assert.equal(down.maxHeight, 560);
  const up = O.placePopover({ x: 100, y: 700, w: 120, h: 30 }, win, { width: 340, maxHeight: 560, align: "start" });
  assert.equal(up.from, "bottom");
  assert.equal(up.bottom, 800 - 700 + 6);
  assert.equal(up.maxHeight, 560, "capped by its own max");
  assert.equal(O.placePopover({ x: 100, y: 700, w: 120, h: 30 }, win, { width: 340, maxHeight: 900, align: "start" }).maxHeight, 700 - 6 - 8, "else by the room above");
  // Lined up by its right edge with the anchor's.
  const end = O.placePopover({ x: 600, y: 100, w: 120, h: 30 }, win, { width: 340, maxHeight: 560, align: "end" });
  assert.equal(end.left + end.width, 720);
});

test("a popover never leaves the window, however tight", () => {
  for (const height of [240, 420, 800]) {
    for (const width of [320, 900]) {
      for (let y = 0; y <= height - 30; y += 23) {
        for (const x of [0, width / 2, width - 40]) {
          const f = O.placePopover({ x, y, w: 40, h: 30 }, { width, height }, { width: 440, maxHeight: 560, align: "start" });
          const top = f.top ?? height - f.bottom - f.maxHeight;
          const bottom = f.top !== undefined ? f.top + f.maxHeight : height - f.bottom;
          assert.ok(f.left >= 8 && f.left + f.width <= width - 8 + 1e-9, `x inside at ${x},${y} in ${width}x${height}`);
          assert.ok(top >= 8 - 1e-9 && bottom <= height - 8 + 1e-9, `y inside at ${x},${y} in ${width}x${height}: ${top}..${bottom}`);
          assert.ok(f.maxHeight >= Math.min(180, height - 16), "keeps a usable height");
        }
      }
    }
  }
});

test("toasts stack newest in front: the ones behind smaller, peeking out 11px each", () => {
  const [a, b, c] = O.stackSlots([84, 70, 96], false, "bottom");
  assert.deepEqual(a, { y: 0, scale: 1, opacity: 1, z: 3 });
  assert.equal(b.y, -(84 - 70 + 11));
  assert.equal(b.scale, 0.95);
  assert.equal(c.y, -(84 - 96 + 22));
  assert.ok(Math.abs(c.scale - 0.9) < 1e-9);
  assert.ok(a.z > b.z && b.z > c.z, "newest on top");
  // Hanging from the top, they peek out below instead.
  assert.equal(O.stackSlots([84, 70], false, "top")[1].y, 84 - 70 + 11);
  // Past three, a card hides behind the rest.
  assert.equal(O.stackSlots([84, 84, 84, 84], false)[3].opacity, 0);
});

test("pointed at, the stack fans out with 8px between cards at full size", () => {
  const slots = O.stackSlots([84, 70, 96], true, "bottom");
  assert.deepEqual(
    slots.map((s) => [s.y, s.scale]),
    [
      [0, 1],
      [-(84 + 8), 1],
      [-(84 + 8 + 70 + 8), 1],
    ],
  );
  assert.deepEqual(O.stackSlots([], true), []);
});

test("at most three toasts wait; a fourth sends the oldest", () => {
  let stack = [];
  const sent = [];
  for (const n of [1, 2, 3, 4, 5]) {
    const r = O.admit(stack, n);
    stack = r.stack;
    sent.push(...r.over);
  }
  assert.deepEqual(stack, [5, 4, 3]);
  assert.deepEqual(sent, [1, 2]);
  assert.equal(O.TOAST_MAX, 3);
});

test("a held clock keeps what was left; a running one counts down to zero", () => {
  assert.equal(O.timeLeft(5_000, null, 99_999), 5_000);
  assert.equal(O.timeLeft(5_000, 1_000, 3_000), 3_000);
  assert.equal(O.timeLeft(5_000, 1_000, 9_000), 0);
});
