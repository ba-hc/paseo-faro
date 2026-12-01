import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const H = await load("/client/halftone.ts");
const near = (a, b, msg, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);

// 1. Dot size: brightness by night, ink by day.
{
  assert.equal(H.inkLevel(0.3, false), 0.3, "dark mode: the dot follows brightness");
  assert.equal(H.inkLevel(1, true), 0, "light mode: white paper takes no ink");
  assert.equal(H.inkLevel(0, true), 1, "light mode: black is full ink (1.3, capped)");
  near(H.inkLevel(0.5, true), Math.pow(0.5, 0.7) * 1.3, "light mode: ink is pow(1 - L, .7) × 1.3");
  assert.equal(H.inkLevel(1.0000001, true), 0, "a luminance a hair over 1 is still no ink, not NaN");

  const cell = 7;
  near(H.dotRadius({ luminance: 0, light: false, cell }), 3.5 * 0.07, "a black cell at night keeps a pinprick");
  near(H.dotRadius({ luminance: 1, light: false, cell }), 3.5 * 0.87, "a white cell at night");
  near(H.dotRadius({ luminance: 1, light: true, cell }), 3.5 * 0.07, "a white cell by day is the pinprick");
  assert.equal(H.dotRadius({ luminance: 1, light: false, cell, beam: 1, lift: 1 }), 3.5, "never past half the cell");
  assert.equal(H.dotRadius({ luminance: 0.6, light: false, cell, shrink: 0 }), 0, "a ripple front takes the dot away");
  assert.ok(
    H.dotRadius({ luminance: 0.6, light: false, cell, calm: H.calmFactor(0.6, 0.46) }) < H.dotRadius({ luminance: 0.6, light: false, cell }),
    "calmer under the Home column",
  );
  assert.ok(H.dotRadius({ luminance: 0.2, light: false, cell, lift: H.cursorLift(0, 0) }) > H.dotRadius({ luminance: 0.2, light: false, cell }), "the cursor lifts");
  console.log("ok: dot size per mode");
}

// 2. The beam, the calm zone, the cursor.
{
  near(H.beamAngle(0), -0.35, "the beam starts just above the horizontal");
  near(H.beamAngle(H.STILL_CLOCK), 2.05 * 0.4 - 0.35, "the still beam");
  assert.ok(H.beamAngle(H.STILL_CLOCK) > 0 && H.beamAngle(H.STILL_CLOCK) < Math.PI / 2, "it rests pointing down and right, into the window");
  near(H.beamAngle(H.BEAM_PERIOD_S) - H.beamAngle(0), Math.PI * 2, "one period is one full turn");
  assert.equal(H.beamClock(123456, true), H.STILL_CLOCK, "reduced motion: the clock stands still");
  near(H.beamClock(H.BEAM_PERIOD_S * 1000 * 3 + 500, false), 0.5, "the clock wraps every turn", 1e-9);
  assert.ok(H.beamClock(1e12, false) < H.BEAM_PERIOD_S, "a week-long session stays in range");

  near(H.calmFactor(0.6, 0.46), 0.58, "the calm zone's centre, under the Home column");
  assert.ok(H.calmFactor(0, 0) > 0.99 && H.calmFactor(1, 1) > 0.99, "corners are untouched");
  assert.ok(H.calmFactor(0.7, 0.46) > H.calmFactor(0.6, 0.56), "it falls off faster sideways (a column, not a circle)");

  assert.equal(H.cursorLift(0, 0), 1);
  near(H.cursorLift(150, 0), Math.exp(-0.5), "a 150px gaussian");
  assert.ok(H.cursorLift(600, 0) < 0.001, "far away, nothing");
  console.log("ok: beam, calm zone, cursor");
}

// 3. Timing: the frame budget, the bloom, the changes, the canvas.
{
  assert.equal(H.frameDue(1016.7, 1000), false, "60Hz: every other frame");
  assert.equal(H.frameDue(1033.4, 1000), true);
  assert.equal(H.frameDue(1025, 1000), false, "120Hz: every fourth frame");
  assert.equal(H.frameDue(1033.3, 1000), true);
  assert.equal(H.frameDue(5000, 0), true, "back from hidden: draw at once");

  assert.equal(H.bloomProgress(0), 0);
  near(H.bloomProgress(900), 0.875, "cubic ease-out over 1800ms");
  assert.equal(H.bloomProgress(1800), 1);
  assert.equal(H.bloomProgress(99999), 1);

  assert.equal(H.blendProgress(650, true), 0.5, "the ripple's front moves at a steady speed over 1300ms");
  assert.equal(H.blendProgress(300, false), 0.5, "a blend over 600ms, eased");
  near(H.blendProgress(150, false), 0.15625, "eased in");
  assert.equal(H.blendProgress(-5, false), 0, "a frame stamped just before the change");

  assert.equal(H.rippleFront(0, 0), 0, "nothing before it starts");
  assert.equal(H.rippleFront(1, 1), 1, "everywhere after");
  assert.ok(H.rippleFront(0.5, 0.1) > H.rippleFront(0.5, 0.8), "near the click first");

  assert.equal(H.canvasScale(3), 2, "density capped at 2");
  assert.equal(H.canvasScale(1.5), 1.5);
  assert.equal(H.canvasScale(undefined), 1);
  assert.equal(H.canvasScale(0), 1);
  assert.equal(H.cellSize(1), 7);
  assert.equal(H.cellSize(2), 14);
  assert.equal(H.cellSize(1.25), 9, "whole device pixels");

  assert.equal(H.shouldAnimate({ reducedMotion: false, hidden: false }), true);
  assert.equal(H.shouldAnimate({ reducedMotion: true, hidden: false }), false, "a still frame");
  assert.equal(H.shouldAnimate({ reducedMotion: false, hidden: true }), false, "paused while hidden");
  console.log("ok: frame budget, bloom, changes, density");
}

// 4. The shader is built from the same numbers, with nothing left unfilled.
{
  const fs = H.FRAGMENT_SHADER;
  assert.ok(!/\$\{|undefined|NaN/.test(fs), "every constant filled in");
  assert.ok(fs.includes("vec3(1.0, 0.93, 0.82)"), "the lamp");
  assert.ok(fs.includes("vec3(0.035, 0.035, 0.05)") && fs.includes("vec3(0.955, 0.94, 0.92)"), "both backgrounds");
  assert.ok(fs.includes("45000.0"), "the cursor's 150px gaussian");
  assert.ok(fs.includes("vec2(0.6, 0.46)"), "the calm zone");
  assert.ok(!/pow\(\(/.test(fs), "no pow() of a value that can go negative");
  console.log("ok: shader constants");
}

// 5. Off the web (no DOM here): a handle that does nothing.
{
  const h = H.startHalftone({ image: "data:image/png;base64,AA", light: false, accent: "#e07a5f", reducedMotion: false });
  h.update({ light: true });
  h.ripple(10, 10);
  h.stop();
  h.stop();
  console.log("ok: no DOM, no-op handle");
}

// ── A fake browser: just enough page, window and WebGL for the lifecycle ────────────────────────

function fakeBrowser({ webgl = true, reducedMotion = false } = {}) {
  const calls = [];
  const uniforms = {};
  const body = [];
  const events = () => {
    const map = new Map();
    return {
      map,
      addEventListener(type, fn) { map.set(type, [...(map.get(type) ?? []), fn]); },
      removeEventListener(type, fn) { map.set(type, (map.get(type) ?? []).filter((f) => f !== fn)); },
    };
  };
  const live = (e) => [...e.map.values()].reduce((n, fns) => n + fns.length, 0);
  const fire = (e, type, arg) => { for (const fn of e.map.get(type) ?? []) fn(arg); };
  const gl = new Proxy({}, {
    get(_, name) {
      if (typeof name !== "string" || name === "then") return undefined;
      if (/^[A-Z0-9_]+$/.test(name)) return name === "TEXTURE0" ? 0x84c0 : 1;
      return (...args) => {
        calls.push(name);
        if (name.startsWith("create")) return { made: name };
        if (name === "getShaderParameter" || name === "getProgramParameter") return true;
        if (name === "getAttribLocation") return 0;
        if (name === "getUniformLocation") return { name: args[1] };
        if (name === "isContextLost") return false;
        if (name === "getExtension") return { loseContext: () => calls.push("loseContext") };
        if (name.startsWith("uniform")) uniforms[args[0]?.name] = args.slice(1);
        return undefined;
      };
    },
  });
  const ctx2d = () => ({ filter: "", fillStyle: "", fillRect() {}, drawImage() {}, createRadialGradient: () => ({ addColorStop() {} }) });
  const canvases = [];
  const makeCanvas = () => {
    const ev = events();
    const canvas = {
      id: "",
      width: 300,
      height: 150,
      style: {},
      attrs: {},
      ev,
      setAttribute(k, v) { this.attrs[k] = v; },
      getContext(kind) { return kind === "2d" ? ctx2d() : webgl ? gl : null; },
      addEventListener: ev.addEventListener,
      removeEventListener: ev.removeEventListener,
      remove() { const i = body.indexOf(this); if (i >= 0) body.splice(i, 1); },
    };
    canvases.push(canvas);
    return canvas;
  };
  const docEv = events();
  const winEv = events();
  const mediaEv = events();
  let rafs = new Map();
  let nextRaf = 1;
  // One clock for the frames and for performance.now(), which the module reads for its changes.
  let clock = 1000;
  performance.now = () => clock;
  globalThis.document = {
    hidden: false,
    body: { appendChild: (c) => body.push(c) },
    createElement: makeCanvas,
    addEventListener: docEv.addEventListener,
    removeEventListener: docEv.removeEventListener,
  };
  globalThis.window = { innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2, addEventListener: winEv.addEventListener, removeEventListener: winEv.removeEventListener };
  globalThis.requestAnimationFrame = (fn) => { const id = nextRaf++; rafs.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (id) => rafs.delete(id);
  globalThis.matchMedia = (q) => ({ matches: q.includes("reduced-motion") ? reducedMotion : false, addEventListener: mediaEv.addEventListener, removeEventListener: mediaEv.removeEventListener });
  globalThis.Image = class {
    naturalWidth = 1600;
    naturalHeight = 900;
    set src(v) { queueMicrotask(() => (v.includes("broken") ? this.onerror?.() : this.onload?.())); }
  };
  return {
    calls,
    uniforms,
    body,
    canvases,
    docEv,
    winEv,
    count: (name) => calls.filter((c) => c === name).length,
    /** Moves the clock to `now` and runs the animation frames waiting. */
    tick(now) { clock = now; const due = [...rafs.values()]; rafs.clear(); for (const fn of due) fn(now); return due.length; },
    pending: () => rafs.size,
    listeners: () => live(winEv) + live(docEv) + live(mediaEv),
    fire,
  };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const base = { light: false, accent: "#e07a5f", reducedMotion: false };

// 6. No WebGL: nothing on the page, nothing listening, the painting stays.
{
  const b = fakeBrowser({ webgl: false });
  const h = H.startHalftone({ ...base, image: "data:image/png;base64,NOGL" });
  assert.equal(b.body.length, 0, "no canvas left behind");
  assert.equal(b.listeners(), 0, "no listeners");
  h.update({ light: true });
  h.ripple(1, 1);
  h.stop();
  console.log("ok: no WebGL, quiet no-op");
}

// 7. The whole life: a canvas behind the UI, one upload per painting, ~30 fps, a clean stop.
{
  const b = fakeBrowser();
  const h = H.startHalftone({ ...base, image: "data:image/png;base64,ONE" });
  assert.equal(b.body.length, 1, "one canvas on the page");
  const canvas = b.body[0];
  assert.equal(canvas.id, H.HALFTONE_CANVAS_ID);
  assert.equal(canvas.attrs["aria-hidden"], "true");
  assert.deepEqual(
    [canvas.style.position, canvas.style.inset, canvas.style.zIndex, canvas.style.pointerEvents, canvas.style.opacity],
    ["fixed", "0", "-1", "none", "0"],
    "fixed, full screen, behind everything, never in the way, hidden until the painting is in",
  );
  assert.match(canvas.style.transition, /opacity 900ms/, "fades in over .9s");
  assert.deepEqual([canvas.width, canvas.height], [2560, 1600], "device pixels");
  assert.equal(b.winEv.map.get("pointermove")?.length, 1, "the cursor is tracked");
  assert.equal(b.count("drawArrays"), 0, "nothing drawn before the painting");

  await settle();
  assert.equal(b.count("texImage2D"), 1, "the painting uploaded once");
  assert.equal(canvas.style.opacity, "1", "then the canvas fades in");
  const first = b.count("drawArrays");
  assert.equal(first, 1, "first light draws at once");
  assert.ok(b.uniforms.GR[0] < 0.01, "the bloom starts from the lamp");
  assert.deepEqual(b.uniforms.CELL, [14], "7px cells at 2x");

  b.tick(1000);
  b.tick(1016.7);
  b.tick(1033.4);
  b.tick(1050.1);
  b.tick(1066.8);
  assert.equal(b.count("drawArrays") - first, 3, "five 60Hz frames, every other one drawn");
  assert.equal(b.pending(), 1, "the loop keeps going");

  b.fire(b.winEv, "pointermove", { clientX: 100, clientY: 50 });
  b.tick(1200);
  assert.deepEqual(b.uniforms.M, [200, 100], "the cursor, in device pixels");

  h.update({ light: true });
  b.tick(1300);
  assert.deepEqual([b.uniforms.DK0[0], b.uniforms.DK1[0], b.uniforms.RW[0]], [1, 0, 0], "the palette blends from dark to light");
  assert.equal(b.count("texImage2D"), 1, "a palette change uploads nothing");

  h.update({ image: "data:image/png;base64,TWO" });
  await settle();
  assert.equal(b.count("texImage2D"), 2, "a new painting: one upload");
  h.update({ image: "data:image/png;base64,ONE" });
  assert.equal(b.count("texImage2D"), 3, "back to a sampled painting: no decode, still one upload");

  document.hidden = true;
  b.tick(2000);
  assert.equal(b.pending(), 0, "hidden: the loop stops");
  document.hidden = false;
  b.fire(b.docEv, "visibilitychange");
  assert.equal(b.pending(), 1, "visible again: it wakes");

  const draws = b.count("drawArrays");
  h.stop();
  assert.equal(b.listeners(), 0, "every listener gone");
  assert.equal(b.pending(), 0, "the loop cancelled");
  assert.equal(b.count("deleteTexture"), 2, "both textures freed");
  assert.equal(b.count("deleteProgram"), 1);
  assert.equal(b.count("deleteBuffer"), 1);
  assert.equal(canvas.style.opacity, "0", "the canvas fades out");
  h.update({ image: "data:image/png;base64,THREE", light: false });
  h.ripple(5, 5);
  await settle();
  assert.equal(b.count("drawArrays"), draws, "a stopped halftone draws nothing");
  h.stop();
  assert.equal(b.body.length, 0, "a second stop removes the canvas at once");
  assert.equal(b.count("loseContext"), 1, "and gives the context back");
  h.stop();
  console.log("ok: lifecycle, uploads, frame budget, stop");
}

// 8. Ripples: from the click, whichever of ripple() and update() comes first.
{
  const b = fakeBrowser();
  const h = H.startHalftone({ ...base, image: "data:image/png;base64,ONE" });
  await settle();
  h.ripple(640, 400);
  h.update({ image: "data:image/png;base64,RIPPLE" });
  await settle();
  b.tick(1100);
  assert.deepEqual([b.uniforms.RW[0], ...b.uniforms.O], [1, 0.5, 0.5], "ripple() then update(): the change ripples from the click");
  b.tick(1650);
  assert.equal(b.uniforms.TR[0], 0.5, "over 1.3s");

  b.tick(3000);
  assert.equal(b.uniforms.RW[0], 0, "done: back to plain frames");
  h.update({ light: true });
  h.ripple(0, 800);
  b.tick(3100);
  assert.deepEqual([b.uniforms.RW[0], ...b.uniforms.O], [1, 0, 1], "update() then ripple(): it still ripples");
  assert.deepEqual([b.uniforms.DK0[0], b.uniforms.DK1[0]], [1, 0], "and carries the palette");
  h.stop();
  h.stop();
  console.log("ok: ripples");
}

// 9. Reduced motion: still frames only, changes land at once, stop removes at once.
{
  const b = fakeBrowser();
  const h = H.startHalftone({ ...base, reducedMotion: true, image: "data:image/png;base64,ONE" });
  await settle();
  assert.equal(b.uniforms.T[0], H.STILL_CLOCK, "the beam rests");
  assert.equal(b.uniforms.GR[0], 1, "no bloom");
  b.tick(1000);
  assert.equal(b.pending(), 0, "no loop");
  h.update({ light: true });
  b.tick(1100);
  assert.deepEqual([b.uniforms.TR[0], b.uniforms.DK0[0], b.uniforms.DK1[0]], [1, 0, 0], "the palette switches at once");
  assert.equal(b.pending(), 0, "and the frame stays still");
  b.fire(b.winEv, "pointermove", { clientX: 10, clientY: 10 });
  assert.equal(b.pending(), 1, "the cursor still lifts the dots: one frame per move");
  b.tick(1200);
  assert.equal(b.pending(), 0);
  h.stop();
  assert.equal(b.body.length, 0, "removed at once");
  console.log("ok: reduced motion");
}

// 10. A lost context, a painting that won't load, and one backdrop per window.
{
  const b = fakeBrowser();
  const h = H.startHalftone({ ...base, image: "data:image/png;base64,broken" });
  await settle();
  assert.equal(b.count("texImage2D"), 1, "a broken painting falls back to the accent's fields");
  b.fire(b.body[0].ev, "webglcontextlost");
  assert.equal(b.body.length, 0, "context lost: no canvas left");
  assert.equal(b.listeners(), 0, "and nothing listening");
  h.update({ light: true });
  h.stop();

  const c = fakeBrowser();
  const one = H.startHalftone({ ...base, image: "data:image/png;base64,ONE" });
  const two = H.startHalftone({ ...base, image: "data:image/png;base64,ONE" });
  assert.equal(c.winEv.map.get("pointermove")?.length, 1, "a second start replaces the first");
  one.stop();
  assert.equal(c.winEv.map.get("pointermove")?.length, 1, "and the old handle can't stop the new one");
  two.stop();
  two.stop();
  assert.equal(c.body.length, 0);
  console.log("ok: context loss, broken painting, one per window");
}

console.log("halftone: all passed");
