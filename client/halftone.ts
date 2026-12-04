/**
 * The "Dots" backdrop: the theme's painting redrawn as a halftone on one full-screen WebGL quad,
 * swept by a lighthouse beam that turns from the sidebar logo. Each 7px cell samples the painting
 * once and draws a dot whose size follows its brightness (dark mode) or its ink (light mode). The
 * cursor lifts the dots under it, the Home column stays calm, the dots bloom out from the lamp on
 * first light, and a new painting blends in, or ripples out from the click that chose it.
 *
 * Web only and self-contained: one fixed <canvas> behind Paseo's UI, exactly where the painting on
 * <html> shows, so it covers the painting while it runs and uncovers it when it stops.
 * Ported from the prototype's mock4/fx.js; the numbers below are its numbers.
 */
import { Platform } from "react-native";

// ── What web.ts sees ─────────────────────────────────────────────────────────────────────────────

export type HalftoneOptions = {
  /** The painting, as a data: URL. Empty, or one that fails to load, gives soft fields of the accent. */
  image: string;
  light: boolean;
  /** The theme's accent (CSS hex). Only the fallback fields use it: a painting brings its own colour. */
  accent: string;
  /** One still frame: the beam rests, nothing swells or blooms, changes land at once. */
  reducedMotion: boolean;
  /** Where the beam turns from, in CSS px (the sidebar logo's centre). */
  logo?: { x: number; y: number } | null;
  /**
   * Hold the frame on screen: the beam stops where it is, the cursor lifts nothing, a change lands at
   * once, and nothing is drawn until something changes. False again, the beam carries on from there.
   * For when nobody sees it move: another screen's frosted pane over it, the window in the background,
   * an idle minute (each moving frame also makes the browser blur every pane over it again).
   */
  paused?: boolean;
};

export type Halftone = {
  /** Change any option. A new painting (or palette) blends in over 600ms, or ripples if ripple() came first. */
  update(o: Partial<HalftoneOptions>): void;
  /** The next change spreads from this point (CSS px) over 1.3s. With no change following, the dots ripple anyway. */
  ripple(x: number, y: number): void;
  /** Fades out (at once with reduced motion), then removes the canvas. Everything else stops now. Safe twice. */
  stop(): void;
};

// ── The numbers, and the maths the shader runs per cell ─────────────────────────────────────────
// The fragment shader is built from these constants, and the functions below run the same sums on
// the CPU, so tests/halftone.test.mjs can pin the look without a GPU.

/** One dot per 7 CSS px square, at any pixel density. */
export const CELL_CSS_PX = 7;
/** Past 2x the dots get no sharper, only the GPU bill bigger. */
export const MAX_SCALE = 2;
/** ~30 fps: the beam turns slowly, and a backdrop shouldn't cost what the app does. */
export const FRAME_BUDGET_MS = 32;
export const BLOOM_MS = 1800;
export const RIPPLE_MS = 1300;
export const BLEND_MS = 600;
export const FADE_MS = 900;
/** The cursor lifts the dots under it: a gaussian of this sigma, in CSS px. */
export const LIFT_RADIUS_PX = 150;
/** The painting is sampled small and a little soft, so each cell reads an average colour, not a pixel. */
export const SAMPLE = { width: 320, height: 200, blurPx: 0.6 } as const;
export const BACKGROUND = { dark: [0.035, 0.035, 0.05], light: [0.955, 0.94, 0.92] } as const;
/** The beam's warm light. */
export const LAMP = [1, 0.93, 0.82] as const;
/** Under the Home column (its centre, as a fraction of the viewport) dots shrink to 58%, so its text reads. */
export const CALM = { x: 0.6, y: 0.46, stretch: 1.5, depth: 0.42, spread: 0.07 } as const;
/** The beam turns clockwise at .4 rad/s, a full turn every ~15.7s. */
export const BEAM = { speed: 0.4, offset: -0.35 } as const;
export const BEAM_PERIOD_S = (Math.PI * 2) / BEAM.speed;
/** The beam's clock when nothing may move: it rests pointing down and right, into the window. */
export const STILL_CLOCK = 2.05;
/** Where the sidebar logo sits when web.ts doesn't say: the prototype's logo centre, top-left of the sidebar. */
export const DEFAULT_LOGO = { x: 32, y: 38 } as const;

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

/** How much of its cell a dot wants: brightness by night; by day, ink (dark paint gets big dots). */
export function inkLevel(luminance: number, light: boolean): number {
  if (!light) return luminance;
  return Math.min(1, Math.pow(Math.max(0, 1 - luminance), 0.7) * 1.3);
}

export type DotInputs = {
  luminance: number;
  light: boolean;
  /** The cell's size, device px. */
  cell: number;
  /** calmFactor() at the cell; 1 away from the Home column. */
  calm?: number;
  /** 0..1, how much of the beam falls on the cell. */
  beam?: number;
  /** cursorLift() at the cell. */
  lift?: number;
  /** 0..1, the slow swell. */
  wave?: number;
  /** 0..1: a passing ripple front shrinks dots to nothing. */
  shrink?: number;
};

/** A dot's radius in device px, never more than half its cell. The shader runs the same sum per cell. */
export function dotRadius(d: DotInputs): number {
  const own = (0.07 + Math.pow(inkLevel(d.luminance, d.light), 0.85) * 0.8) * (d.calm ?? 1);
  const sum = own + (d.beam ?? 0) * 0.62 + (d.lift ?? 0) * 0.34 + (d.wave ?? 0) * 0.05;
  return d.cell * 0.5 * clamp01(sum) * (d.shrink ?? 1);
}

/** Where the beam points at a clock reading, in radians (0 is right, growing clockwise on screen). */
export function beamAngle(clock: number): number {
  return clock * BEAM.speed + BEAM.offset;
}

/** The beam's clock in seconds, wrapped every full turn so float precision never drifts over a long session. */
export function beamClock(nowMs: number, still: boolean): number {
  return still ? STILL_CLOCK : (nowMs / 1000) % BEAM_PERIOD_S;
}

/** 1 away from the Home column, down to .58 at its centre. u, v: the cell as a fraction of the viewport. */
export function calmFactor(u: number, v: number): number {
  const qx = (u - CALM.x) * CALM.stretch;
  const qy = v - CALM.y;
  return 1 - CALM.depth * Math.exp(-(qx * qx + qy * qy) / CALM.spread);
}

/** How much the cursor lifts a dot dx, dy CSS px away from it: 1 right under it. */
export function cursorLift(dx: number, dy: number): number {
  return Math.exp(-(dx * dx + dy * dy) / (2 * LIFT_RADIUS_PX * LIFT_RADIUS_PX));
}

/** True when a frame should draw: animation frames come at 60-144Hz, the dots at ~30 fps. */
export function frameDue(now: number, last: number, budget: number = FRAME_BUDGET_MS): boolean {
  return now - last > budget;
}

/** First light, 0..1, eased out (cubic): fast from the lamp, settling at the edges. */
export function bloomProgress(elapsedMs: number): number {
  const t = clamp01(elapsedMs / BLOOM_MS);
  return 1 - (1 - t) * (1 - t) * (1 - t);
}

/** A change's progress, 0..1. A ripple's front moves at a steady speed; a blend eases in and out. */
export function blendProgress(elapsedMs: number, ripple: boolean): number {
  if (ripple) return clamp01(elapsedMs / RIPPLE_MS);
  const t = clamp01(elapsedMs / BLEND_MS);
  return t * t * (3 - 2 * t);
}

/**
 * How far a ripple has got at a cell `distance` from where it started (in viewport heights / 1.9):
 * 0 before the front, .5 on it (the dots vanish there), 1 once it has passed.
 */
export function rippleFront(progress: number, distance: number): number {
  return clamp01(progress * 1.75 - distance * 0.75);
}

/** Device pixels per CSS pixel for the canvas: the screen's, capped at 2. */
export function canvasScale(devicePixelRatio: number | undefined): number {
  return Math.min(MAX_SCALE, devicePixelRatio && devicePixelRatio > 0 ? devicePixelRatio : 1);
}

/** One cell in device px, whole so the grid never shimmers. */
export function cellSize(scale: number): number {
  return Math.max(2, Math.round(CELL_CSS_PX * scale));
}

/** True when the dots keep moving; otherwise they draw one still frame whenever something changes. */
export function shouldAnimate(o: { reducedMotion: boolean; hidden: boolean }): boolean {
  return !o.reducedMotion && !o.hidden;
}

// ── The shader ───────────────────────────────────────────────────────────────────────────────────

/** A GLSL float literal (it needs the decimal point). */
const glf = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n));
const glVec3 = (c: readonly number[]): string => `vec3(${c.map(glf).join(", ")})`;

const VERTEX_SHADER = "attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }";

/**
 * Every pixel works out its cell's centre and draws its share of that cell's dot, so the whole
 * halftone is one draw call. All pixels of a cell agree, because everything is computed from the
 * centre `c`, never from the pixel itself (except the dot's edge).
 */
export const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D A, B;   // the painting before and after a change (the same one when nothing changes)
uniform float ASPA, ASPB; // their aspect ratios, width / height
uniform vec2 R;           // the canvas, device px
uniform vec2 M;           // the cursor, device px
uniform vec2 O;           // where a ripple starts, as a fraction of the viewport
uniform vec2 PV;          // the beam's pivot (the logo), device px
uniform float T;          // the beam's clock, s
uniform float CELL;       // one cell, device px
uniform float SC;         // device px per CSS px
uniform float TR;         // how far the change has gone, 0..1
uniform float RW;         // 1: the change ripples out from O; 0: it blends everywhere at once
uniform float DK0, DK1;   // dark (1) or light (0), before and after the change
uniform float GR;         // first light, eased, 0..1

const vec3 LAMP = ${glVec3(LAMP)};
const vec3 BG_DARK = ${glVec3(BACKGROUND.dark)};
const vec3 BG_LIGHT = ${glVec3(BACKGROUND.light)};

// Where viewport point p (0..1) lands on a painting of aspect ar shown "cover", as CSS shows it.
vec2 cover(vec2 p, float ar) {
  float sa = R.x / R.y;
  vec2 s = sa > ar ? vec2(1., ar / sa) : vec2(sa / ar, 1.);
  return (p - .5) * s + .5;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, R.y - gl_FragCoord.y); // top-left origin, like the page
  vec2 c = (floor(px / CELL) + .5) * CELL;              // this cell's centre: one sample per dot
  vec2 uv = c / R;

  // A change: a ripple front from O (the dots shrink to nothing as it passes and come back in the
  // new painting and palette), or an even blend.
  float d = length((uv - O) * vec2(R.x / R.y, 1.)) / 1.9;
  float k = mix(TR, clamp(TR * 1.75 - d * .75, 0., 1.), RW);
  float s = RW > .5 ? step(.5, k) : k;
  float shrink = RW > .5 ? abs(k * 2. - 1.) : 1.;
  vec3 col = mix(texture2D(A, cover(uv, ASPA)).rgb, texture2D(B, cover(uv, ASPB)).rgb, s);
  float dk = mix(DK0, DK1, s);
  float L = dot(col, vec3(.299, .587, .114));

  // The beam turns from the logo: narrow near it, wider and fainter toward the far edge.
  vec2 v = c - PV;
  float a = T * ${glf(BEAM.speed)} + (${glf(BEAM.offset)});
  float da = abs(mod(atan(v.y, v.x + .0001) - a + 3.14159265, 6.2831853) - 3.14159265);
  float dist = length(v) / max(R.x, R.y);
  float beam = exp(-da * da / (.006 + dist * .018)) * smoothstep(.015, .14, dist) * (1. - smoothstep(.85, 1.5, dist));

  // The cursor lifts the dots under it; a slow swell runs across the grid.
  vec2 mc = (c - M) / SC;
  float lift = exp(-dot(mc, mc) / ${glf(2 * LIFT_RADIUS_PX * LIFT_RADIUS_PX)});
  float wave = .5 + .5 * sin(T * 1.2 - (c.x * .005 + c.y * .0035) * 14. / CELL);

  // Calmer under the Home column, so its text reads.
  vec2 q = (uv - vec2(${glf(CALM.x)}, ${glf(CALM.y)})) * vec2(${glf(CALM.stretch)}, 1.);
  float calm = 1. - ${glf(CALM.depth)} * exp(-dot(q, q) / ${glf(CALM.spread)});

  // Dot size: brightness by night, ink by day (as inkLevel and dotRadius).
  float ink = mix(min(1., pow(max(1. - L, 0.), .7) * 1.3), L, dk);
  float r = CELL * .5 * clamp((.07 + pow(ink, .85) * .8) * calm + beam * .62 + lift * .34 + wave * .05, 0., 1.) * shrink;

  // First light: the dots bloom out from the lamp behind a bright front.
  float bloomed = clamp((GR * 1.5 - dist) / .24, 0., 1.);
  float f = (GR * 1.5 - dist - .06) / .05;
  float front = GR < 1. ? exp(-f * f) : 0.;
  r = min(CELL * .5, r * bloomed + CELL * .3 * front);

  float aa = 1. - smoothstep(r - .9, r + .3, length(px - c));
  vec3 dotDark = col * (.95 + lift * .7) * mix(.78, 1., calm) + beam * LAMP * .62 + lift * LAMP * .12;
  vec3 dotLight = mix(col * .74, col * .9, beam) - beam * .05;
  vec3 dotColour = mix(dotLight, dotDark, dk) + front * mix(vec3(-.12), LAMP * .45, dk);
  vec3 bg = mix(BG_LIGHT, BG_DARK, dk);
  vec3 base = mix(bg, col, mix(.16, .08, dk)) + beam * mix(vec3(-.015), LAMP * .05, dk);
  base = mix(bg, base, bloomed);
  gl_FragColor = vec4(mix(base, dotColour, aa), 1.);
}`;

// ── The browser, typed by hand ───────────────────────────────────────────────────────────────────
// The plugin typechecks without the DOM library on purpose (it also runs on native): these are only
// the members this module touches.

type GLObject = object;
interface GL {
  readonly VERTEX_SHADER: number;
  readonly FRAGMENT_SHADER: number;
  readonly COMPILE_STATUS: number;
  readonly LINK_STATUS: number;
  readonly ARRAY_BUFFER: number;
  readonly STATIC_DRAW: number;
  readonly FLOAT: number;
  readonly TEXTURE_2D: number;
  readonly TEXTURE0: number;
  readonly TEXTURE_MIN_FILTER: number;
  readonly TEXTURE_MAG_FILTER: number;
  readonly TEXTURE_WRAP_S: number;
  readonly TEXTURE_WRAP_T: number;
  readonly LINEAR: number;
  readonly CLAMP_TO_EDGE: number;
  readonly RGBA: number;
  readonly UNSIGNED_BYTE: number;
  readonly TRIANGLE_STRIP: number;
  createShader(type: number): GLObject | null;
  shaderSource(shader: GLObject, source: string): void;
  compileShader(shader: GLObject): void;
  getShaderParameter(shader: GLObject, name: number): unknown;
  getShaderInfoLog(shader: GLObject): string | null;
  deleteShader(shader: GLObject | null): void;
  createProgram(): GLObject | null;
  attachShader(program: GLObject, shader: GLObject): void;
  linkProgram(program: GLObject): void;
  getProgramParameter(program: GLObject, name: number): unknown;
  getProgramInfoLog(program: GLObject): string | null;
  useProgram(program: GLObject | null): void;
  deleteProgram(program: GLObject | null): void;
  createBuffer(): GLObject | null;
  bindBuffer(target: number, buffer: GLObject | null): void;
  bufferData(target: number, data: Float32Array, usage: number): void;
  deleteBuffer(buffer: GLObject | null): void;
  getAttribLocation(program: GLObject, name: string): number;
  enableVertexAttribArray(index: number): void;
  vertexAttribPointer(index: number, size: number, type: number, normalized: boolean, stride: number, offset: number): void;
  getUniformLocation(program: GLObject, name: string): GLObject | null;
  uniform1i(at: GLObject | null, x: number): void;
  uniform1f(at: GLObject | null, x: number): void;
  uniform2f(at: GLObject | null, x: number, y: number): void;
  createTexture(): GLObject | null;
  activeTexture(unit: number): void;
  bindTexture(target: number, texture: GLObject | null): void;
  texParameteri(target: number, name: number, value: number): void;
  texImage2D(target: number, level: number, internalFormat: number, format: number, type: number, source: HtCanvas): void;
  deleteTexture(texture: GLObject | null): void;
  viewport(x: number, y: number, width: number, height: number): void;
  drawArrays(mode: number, first: number, count: number): void;
  isContextLost(): boolean;
  getExtension(name: "WEBGL_lose_context"): { loseContext(): void } | null;
}
interface Gradient {
  addColorStop(offset: number, color: string): void;
}
interface Ctx2D {
  filter: string;
  fillStyle: string | Gradient;
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(image: HtImage, x: number, y: number, width: number, height: number): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): Gradient;
}
type ContextAttributes = Record<string, boolean | string>;
interface HtCanvas {
  id: string;
  width: number;
  height: number;
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  getContext(kind: "webgl", attributes: ContextAttributes): GL | null;
  getContext(kind: "2d"): Ctx2D | null;
  addEventListener(type: "webglcontextlost", listener: () => void): void;
  removeEventListener(type: "webglcontextlost", listener: () => void): void;
  remove(): void;
}
interface HtImage {
  onload: (() => void) | null;
  onerror: (() => void) | null;
  decoding: string;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
}
type HtPointer = { clientX: number; clientY: number; relatedTarget?: unknown };
type PointerListener = (e: HtPointer) => void;
type HtMediaQuery = {
  matches: boolean;
  addEventListener?(type: "change", listener: () => void): void;
  removeEventListener?(type: "change", listener: () => void): void;
};
declare const document: {
  hidden: boolean;
  body: { appendChild(node: HtCanvas): void };
  createElement(tag: "canvas"): HtCanvas;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};
declare const window: {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio?: number;
  addEventListener(type: "resize", listener: () => void): void;
  addEventListener(type: "pointermove" | "pointerout", listener: PointerListener, options: { passive: boolean }): void;
  removeEventListener(type: "resize", listener: () => void): void;
  removeEventListener(type: "pointermove" | "pointerout", listener: PointerListener): void;
};
declare const Image: new () => HtImage;
declare function requestAnimationFrame(callback: (now: number) => void): number;
declare function cancelAnimationFrame(id: number): void;
declare function matchMedia(query: string): HtMediaQuery;

const webReady = (): boolean =>
  Platform.OS === "web" &&
  typeof document !== "undefined" &&
  typeof window !== "undefined" &&
  typeof requestAnimationFrame === "function" &&
  typeof Image === "function";

// ── The GPU side ─────────────────────────────────────────────────────────────────────────────────

/**
 * Opaque and unsmoothed: the shader anti-aliases the dots itself. Low power: it's a backdrop. No
 * software rendering: a CPU drawing this full-screen 30 times a second costs more than the dots are
 * worth, so a machine without a usable GPU keeps the painting.
 */
const CONTEXT: ContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: false,
  preserveDrawingBuffer: false,
  powerPreference: "low-power",
  failIfMajorPerformanceCaveat: true,
};

const UNIFORMS = ["A", "B", "ASPA", "ASPB", "R", "M", "O", "PV", "T", "CELL", "SC", "TR", "RW", "DK0", "DK1", "GR"] as const;
type Uniforms = Record<(typeof UNIFORMS)[number], GLObject | null>;
type Gpu = { program: GLObject; buffer: GLObject | null; textures: [GLObject | null, GLObject | null]; u: Uniforms };

function compile(gl: GL, type: number, source: string): GLObject {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("no shader");
  try {
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
    return shader;
  } catch (error) {
    // A shader that failed to compile still holds a driver object until deleted.
    gl.deleteShader(shader);
    throw error;
  }
}

function link(gl: GL): GLObject {
  const program = gl.createProgram();
  if (!program) throw new Error("no program");
  let vertex: GLObject | null = null;
  let fragment: GLObject | null = null;
  try {
    vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    // A linked program keeps what it needs; the shader objects can go now (and on a failed link,
    // nothing keeps them either).
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
  }
  return program;
}

/** A texture for a 320×200 sample: no mipmaps and clamped, so any size works on WebGL 1. */
function makeTexture(gl: GL): GLObject {
  const texture = gl.createTexture();
  if (!texture) throw new Error("no texture");
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  }
}

function buildGpu(gl: GL): Gpu {
  const program = link(gl);
  let buffer: GLObject | null = null;
  const textures: [GLObject | null, GLObject | null] = [null, null];
  try {
    gl.useProgram(program);
    // One quad over the whole screen; the fragment shader does the rest.
    buffer = gl.createBuffer();
    if (!buffer) throw new Error("no buffer");
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, "p");
    if (at >= 0) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    }
    const u = {} as Uniforms;
    for (const name of UNIFORMS) u[name] = gl.getUniformLocation(program, name);
    // The painting before a change is always on unit 0, the one after on unit 1.
    gl.uniform1i(u.A, 0);
    gl.uniform1i(u.B, 1);
    textures[0] = makeTexture(gl);
    textures[1] = makeTexture(gl);
    return { program, buffer, textures, u };
  } catch (error) {
    // Nothing half-built may survive a failed setup: the canvas is never shown.
    gl.deleteTexture(textures[0]);
    gl.deleteTexture(textures[1]);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw error;
  }
}

function releaseGpu(gl: GL, gpu: Gpu): void {
  gl.deleteTexture(gpu.textures[0]);
  gl.deleteTexture(gpu.textures[1]);
  gl.deleteBuffer(gpu.buffer);
  gl.deleteProgram(gpu.program);
}

/** Browsers cap live WebGL contexts per page: give ours back now rather than at garbage collection. */
function loseContext(gl: GL): void {
  try {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    // Already lost.
  }
}

// ── The painting, sampled ────────────────────────────────────────────────────────────────────────

/** A painting shrunk to 320×200, ready to upload, and the shape of the original. */
type Sample = { canvas: HtCanvas; aspect: number; fields: boolean };

/**
 * The last few paintings sampled, by source, so flipping light and dark (or going back to the theme
 * you just left) doesn't decode the image again.
 */
const samples = new Map<string, Sample>();
const SAMPLES_KEPT = 4;

function remember(source: string, sample: Sample): void {
  samples.delete(source);
  samples.set(source, sample);
  for (const key of samples.keys()) {
    if (samples.size <= SAMPLES_KEPT) break;
    samples.delete(key);
  }
}

function sampleCanvas(): { canvas: HtCanvas; ctx: Ctx2D } | null {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE.width;
  canvas.height = SAMPLE.height;
  const ctx = canvas.getContext("2d");
  return ctx ? { canvas, ctx } : null;
}

/**
 * The whole image, stretched to 320×200: the shader knows its real aspect and covers the screen
 * with it the way CSS covers it with the painting, so dots and painting line up. Drawn a pixel
 * past each edge so the blur doesn't fade the border.
 */
function samplePainting(image: HtImage): Sample | null {
  const target = sampleCanvas();
  const w = image.naturalWidth;
  const h = image.naturalHeight;
  if (!target || !w || !h) return null;
  target.ctx.filter = `blur(${SAMPLE.blurPx}px)`;
  target.ctx.drawImage(image, -1, -1, SAMPLE.width + 2, SAMPLE.height + 2);
  return { canvas: target.canvas, aspect: w / h, fields: false };
}

/** "#rgb" or "#rrggbb" (any alpha ignored) at an opacity; anything else a neutral grey. */
function rgba(hex: string, alpha: number): string {
  const text = hex.trim();
  const short = /^#?([0-9a-f]{3})$/i.exec(text)?.[1];
  const long = /^#?([0-9a-f]{6})/i.exec(text)?.[1] ?? short?.replace(/./g, (ch) => ch + ch);
  const n = long ? parseInt(long, 16) : 0x8a8a8a;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** No painting (or one that won't load): soft fields of the accent, like the prototype's colour fields. */
function sampleFields(light: boolean, accent: string): Sample | null {
  const target = sampleCanvas();
  if (!target) return null;
  const { ctx } = target;
  ctx.filter = "none";
  ctx.fillStyle = light ? "#ece7df" : "#121216";
  ctx.fillRect(0, 0, SAMPLE.width, SAMPLE.height);
  const glow = (x: number, y: number, r: number, alpha: number) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(accent, alpha));
    g.addColorStop(1, rgba(accent, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, SAMPLE.width, SAMPLE.height);
  };
  glow(250, 50, 190, 0.85);
  glow(70, 170, 170, 0.55);
  glow(300, 190, 150, 0.35);
  return { canvas: target.canvas, aspect: SAMPLE.width / SAMPLE.height, fields: true };
}

/** The painting, sampled: from the cache, or decoded and shrunk (async). `done` gets null if nothing could be drawn. */
function loadSample(o: HalftoneOptions, done: (sample: Sample | null) => void): void {
  const fields = () => done(sampleFields(o.light, o.accent));
  if (!o.image) return fields();
  const cached = samples.get(o.image);
  if (cached) return done(cached);
  const source = o.image;
  const image = new Image();
  image.decoding = "async";
  image.onload = () => {
    const sample = samplePainting(image);
    if (!sample) return fields();
    remember(source, sample);
    done(sample);
  };
  image.onerror = fields;
  image.src = source;
}

// ── The backdrop ─────────────────────────────────────────────────────────────────────────────────

const NOOP: Halftone = { update() {}, ripple() {}, stop() {} };
/** One backdrop per window, even with one copy of Faro per connected host: a new one replaces the old. */
const LIVE = "__faroHalftone";
const registry = globalThis as unknown as Record<string, Halftone | undefined>;
export const HALFTONE_CANVAS_ID = "faro-halftone";
/** The cursor's spot when it's off the window: far enough that it lifts nothing. */
const OFF = -1e4;
/** update() can come just before ripple(): a blend younger than this becomes the ripple. */
const LATE_RIPPLE_MS = 150;
/** ripple() then update(): how long the ripple waits for its painting to load. */
const RIPPLE_WAITS_MS = 1500;
/** ripple() alone: if no change has come by then, the dots on screen ripple by themselves. */
const RIPPLE_ALONE_MS = 250;

type Change = { from: number; to: number; darkFrom: number; darkTo: number; start: number; ripple: boolean };

/**
 * Starts the Dots backdrop. Off the web, without WebGL, or if anything in setup fails, this returns
 * a handle whose methods do nothing and leaves no canvas behind: the painting simply stays.
 */
export function startHalftone(options: HalftoneOptions): Halftone {
  if (!webReady()) return NOOP;
  // A broken old handle must not stop the new backdrop from starting.
  try {
    registry[LIVE]?.stop();
  } catch {
    // Its canvas is replaced below or stays as the painting.
  }
  try {
    return create(options) ?? NOOP;
  } catch {
    return NOOP;
  }
}

/** A context and a compiled program, or null (and nothing left behind). */
function create(initial: HalftoneOptions): Halftone | null {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", CONTEXT);
  if (!gl) return null;
  if (gl.isContextLost()) {
    loseContext(gl);
    return null;
  }
  let gpu: Gpu;
  try {
    gpu = buildGpu(gl);
  } catch {
    loseContext(gl);
    return null;
  }
  return run(canvas, gl, gpu, initial);
}

/** The running backdrop: its state, its loop, its listeners, and the handle that drives them. */
function run(canvas: HtCanvas, gl: GL, gpu: Gpu, initial: HalftoneOptions): Halftone {
  const opts: HalftoneOptions = { ...initial, logo: initial.logo ?? null, paused: initial.paused === true };
  const motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  /** The OS setting wins over the caller's: someone who asked their system for less motion gets it. */
  const isStill = (): boolean => opts.reducedMotion || motionQuery?.matches === true;
  /** Nothing moves: still, or paused. */
  const isHeld = (): boolean => isStill() || opts.paused === true;
  // A pause stops the beam's clock: when it began, and the time paused before it.
  let heldAt = opts.paused ? performance.now() : -1;
  let heldFor = 0;
  const beamNow = (now: number): number => (heldAt >= 0 ? heldAt : now) - heldFor;

  // The canvas
  let pxPerCss = 1;
  let cell = CELL_CSS_PX;
  let watchedDpr = 0;
  let densityQuery: HtMediaQuery | null = null;
  // What's on screen. Texture slots 0 and 1 swap roles: a new painting goes into the one not on
  // screen, so a change uploads once and never copies the old one back.
  let shown = -1;
  const aspects = [SAMPLE.width / SAMPLE.height, SAMPLE.width / SAMPLE.height];
  let dark = opts.light ? 0 : 1;
  let fieldsShown = false;
  let change: Change | null = null;
  let bloomAt = -1;
  // Paintings on their way: only the latest request lands.
  let loads = 0;
  let loading = false;
  // Input
  let mouseX = OFF;
  let mouseY = OFF;
  let originX = 0.5;
  let originY = 0.95;
  let rippleAt = -1;
  let rippleTimer: ReturnType<typeof setTimeout> | undefined;
  // The loop
  let raf = 0;
  let last = 0;
  let stopped = false;
  let removed = false;
  let removeTimer: ReturnType<typeof setTimeout> | undefined;

  /** Draws one frame. Runs ~30 times a second while animating, so it allocates nothing. */
  function draw(now: number): void {
    if (shown < 0 || stopped || gl.isContextLost()) return;
    const still = isStill();
    let progress = 1;
    if (change) {
      progress = isHeld() ? 1 : blendProgress(now - change.start, change.ripple);
      if (progress >= 1) finishChange();
    }
    const from = change ? change.from : shown;
    const to = change ? change.to : shown;
    let bloom = 1;
    if (bloomAt >= 0 && !isHeld()) bloom = bloomProgress(now - bloomAt);
    if (bloom >= 1) bloomAt = -1;
    const logo = opts.logo ?? DEFAULT_LOGO;
    const u = gpu.u;
    gl.uniform2f(u.R, canvas.width, canvas.height);
    gl.uniform1f(u.ASPA, aspects[from]!);
    gl.uniform1f(u.ASPB, aspects[to]!);
    gl.uniform2f(u.M, mouseX * pxPerCss, mouseY * pxPerCss);
    gl.uniform2f(u.O, originX, originY);
    gl.uniform2f(u.PV, logo.x * pxPerCss, logo.y * pxPerCss);
    gl.uniform1f(u.T, beamClock(beamNow(now), still));
    gl.uniform1f(u.CELL, cell);
    gl.uniform1f(u.SC, pxPerCss);
    gl.uniform1f(u.TR, progress);
    gl.uniform1f(u.RW, change?.ripple ? 1 : 0);
    gl.uniform1f(u.DK0, change ? change.darkFrom : dark);
    gl.uniform1f(u.DK1, change ? change.darkTo : dark);
    gl.uniform1f(u.GR, bloom);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.textures[from as 0 | 1]);
    gl.activeTexture(gl.TEXTURE0 + 1);
    gl.bindTexture(gl.TEXTURE_2D, gpu.textures[to as 0 | 1]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /**
   * One animation frame. Moving: draw within the frame budget and ask for the next. Still: draw
   * once and wait for something to change. Hidden: stop; coming back wakes it.
   */
  function frame(now: number): void {
    raf = 0;
    if (stopped) return;
    // A lost context may not deliver its event in every browser: don't spin a frame loop on it.
    if (gl.isContextLost()) {
      teardown(true);
      return;
    }
    if (isHeld()) return draw(now);
    if (document.hidden) return;
    if (frameDue(now, last)) {
      last = now;
      draw(now);
    }
    raf = requestAnimationFrame(frame);
  }

  /** Starts the loop, or asks for the one still frame. Nothing until the first painting is in. */
  function schedule(): void {
    if (!stopped && !raf && shown >= 0) raf = requestAnimationFrame(frame);
  }

  /** Lands a change in progress at its end, so a newer one starts from where it was going. */
  function finishChange(): void {
    if (!change) return;
    shown = change.to;
    dark = change.darkTo;
    change = null;
  }

  /** A ripple() waiting for its change, if it's still fresh. */
  function takeRipple(now: number): boolean {
    const fresh = rippleAt >= 0 && now - rippleAt < RIPPLE_WAITS_MS;
    rippleAt = -1;
    clearTimeout(rippleTimer);
    return fresh;
  }

  /** Moves the screen to texture slot `to` in palette `darkTo`: a ripple if one is waiting, else a blend. */
  function startChange(to: number, darkTo: number): void {
    if (shown < 0) return;
    finishChange();
    const now = performance.now();
    const ripple = takeRipple(now);
    if (to === shown && darkTo === dark && !ripple) return;
    if (isHeld()) {
      shown = to;
      dark = darkTo;
    } else {
      change = { from: shown, to, darkFrom: dark, darkTo, start: now, ripple };
    }
    schedule();
  }

  /** The painting stays (or the one arriving lands first) and the palette moves to `darkTo`. */
  function changeInPlace(darkTo: number): void {
    finishChange();
    startChange(shown, darkTo);
  }

  /** The first painting is in: the canvas fades in over the painting and the dots bloom from the lamp. */
  function firstLight(slot: number): void {
    shown = slot;
    dark = opts.light ? 0 : 1;
    bloomAt = isHeld() ? -1 : performance.now();
    draw(performance.now());
    canvas.style.opacity = "1";
    schedule();
  }

  /** A sampled painting arrives: upload it once, into the slot not on screen, and change to it. */
  function land(sample: Sample | null): void {
    loading = false;
    if (!sample || stopped || gl.isContextLost()) return;
    finishChange();
    const slot = shown < 0 ? 0 : 1 - shown;
    try {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gpu.textures[slot as 0 | 1]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sample.canvas);
    } catch {
      // A cross-origin image can't go to the GPU: the accent's fields instead.
      if (!sample.fields && !stopped && !gl.isContextLost()) land(sampleFields(opts.light, opts.accent));
      return;
    }
    aspects[slot] = sample.aspect;
    fieldsShown = sample.fields;
    if (shown < 0) firstLight(slot);
    else startChange(slot, opts.light ? 0 : 1);
  }

  function showPainting(): void {
    const ticket = ++loads;
    loading = true;
    loadSample(opts, (sample) => {
      if (!stopped && ticket === loads) land(sample);
    });
  }

  /** Fits the canvas to the window at the screen's density (capped), and repaints at once: resizing clears it. */
  function resize(): void {
    if (stopped || gl.isContextLost()) return;
    const scale = canvasScale(window.devicePixelRatio);
    const cssWidth = Math.max(1, window.innerWidth);
    const width = Math.max(1, Math.round(cssWidth * scale));
    const height = Math.max(1, Math.round(Math.max(1, window.innerHeight) * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    gl.viewport(0, 0, width, height);
    pxPerCss = width / cssWidth;
    cell = cellSize(pxPerCss);
    watchDensity();
    draw(performance.now());
  }

  /** Dragging the window to a screen of another density fires no resize; a resolution query does. */
  function watchDensity(): void {
    const dpr = window.devicePixelRatio || 1;
    if (dpr === watchedDpr || typeof matchMedia !== "function") return;
    densityQuery?.removeEventListener?.("change", resize);
    watchedDpr = dpr;
    densityQuery = matchMedia(`(resolution: ${dpr}dppx)`);
    densityQuery.addEventListener?.("change", resize);
  }

  const onPointerMove: PointerListener = (e) => {
    mouseX = e.clientX;
    mouseY = e.clientY;
    // Moving, the loop picks it up. Still, the cursor lifts the dots all the same: one frame per move.
    // Paused, nothing: the dots are under a pane, or nobody is looking.
    if (isStill() && !opts.paused) schedule();
  };
  const onPointerOut: PointerListener = (e) => {
    if (e.relatedTarget) return; // still inside the window
    mouseX = OFF;
    mouseY = OFF;
    if (isStill() && !opts.paused) schedule();
  };
  const onVisibility = () => {
    if (!document.hidden) schedule();
  };
  const onMotionSetting = () => schedule();
  const onLost = () => teardown(true);

  function removeCanvas(): void {
    if (removed) return;
    removed = true;
    clearTimeout(removeTimer);
    canvas.remove();
    loseContext(gl);
  }

  /**
   * Stops everything now. The canvas fades out first, unless `now`, or this is the second call (it
   * cuts the fade short), or there's nothing to fade, or motion is reduced.
   */
  function teardown(now: boolean): void {
    const again = stopped;
    if (!stopped) {
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      clearTimeout(rippleTimer);
      loads++; // a painting still loading lands nowhere
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("visibilitychange", onVisibility);
      densityQuery?.removeEventListener?.("change", resize);
      motionQuery?.removeEventListener?.("change", onMotionSetting);
      canvas.removeEventListener("webglcontextlost", onLost);
      // The canvas keeps showing its last frame while it fades: the GPU objects can go now.
      try {
        releaseGpu(gl, gpu);
      } catch {
        // A lost context has already freed them.
      }
      if (registry[LIVE] === handle) delete registry[LIVE];
    }
    if (now || again || shown < 0 || isStill()) return removeCanvas();
    canvas.style.opacity = "0";
    removeTimer = setTimeout(removeCanvas, FADE_MS);
  }

  function update(o: Partial<HalftoneOptions>): void {
    if (stopped) return;
    const imageChanged = o.image !== undefined && o.image !== opts.image;
    const lightChanged = o.light !== undefined && o.light !== opts.light;
    const accentChanged = o.accent !== undefined && o.accent !== opts.accent;
    if (o.image !== undefined) opts.image = o.image;
    if (o.light !== undefined) opts.light = o.light;
    if (o.accent !== undefined) opts.accent = o.accent;
    if (o.reducedMotion !== undefined) opts.reducedMotion = o.reducedMotion;
    if ("logo" in o) opts.logo = o.logo ?? null;
    if (o.paused !== undefined && o.paused !== opts.paused) {
      const now = performance.now();
      if (o.paused) heldAt = now;
      else if (heldAt >= 0) {
        heldFor += now - heldAt;
        heldAt = -1;
      }
      opts.paused = o.paused;
    }
    if (isHeld()) {
      finishChange();
      bloomAt = -1;
    }
    // The fallback fields are drawn in the palette and the accent, so either redraws them.
    if (imageChanged || (fieldsShown && (lightChanged || accentChanged))) showPainting();
    // A painting on its way brings the new palette with it; otherwise the palette changes alone.
    else if (lightChanged && !loading) changeInPlace(opts.light ? 0 : 1);
    schedule();
  }

  function ripple(x: number, y: number): void {
    if (stopped || isHeld()) return;
    originX = x / Math.max(1, window.innerWidth);
    originY = y / Math.max(1, window.innerHeight);
    const now = performance.now();
    if (change && !change.ripple && now - change.start < LATE_RIPPLE_MS) {
      change.ripple = true;
      change.start = now;
      return;
    }
    rippleAt = now;
    clearTimeout(rippleTimer);
    rippleTimer = setTimeout(() => {
      if (rippleAt >= 0 && !loading && !stopped) changeInPlace(opts.light ? 0 : 1);
    }, RIPPLE_ALONE_MS);
  }

  const handle: Halftone = { update, ripple, stop: () => teardown(false) };

  canvas.id = HALFTONE_CANVAS_ID;
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, {
    position: "fixed",
    inset: "0",
    top: "0",
    left: "0",
    width: "100vw",
    height: "100vh",
    display: "block",
    zIndex: "-1",
    pointerEvents: "none",
    opacity: "0",
    transition: `opacity ${FADE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`,
  });
  canvas.addEventListener("webglcontextlost", onLost);
  document.body.appendChild(canvas);
  window.addEventListener("resize", resize);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerout", onPointerOut, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  motionQuery?.addEventListener?.("change", onMotionSetting);
  registry[LIVE] = handle;
  resize();
  showPainting();
  return handle;
}
