// 1.12 B: the two sounds (1.17) and their quiet rules (1.18): the WAV a phone plays, the timed mute
// and the one function that decides whether a sound plays.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const s = await load("/client/sound.ts");

const NAMES = ["chime", "knock", "bell", "drop"];

test("each sound renders to a small, valid 16-bit mono WAV", () => {
  for (const name of NAMES) {
    const wav = s.renderWav(name);
    const text = (at, n) => String.fromCharCode(...wav.slice(at, at + n));
    assert.equal(text(0, 4), "RIFF");
    assert.equal(text(8, 4), "WAVE");
    assert.equal(text(12, 4), "fmt ");
    assert.equal(text(36, 4), "data");
    const view = new DataView(wav.buffer);
    assert.equal(view.getUint16(20, true), 1, "PCM");
    assert.equal(view.getUint16(22, true), 1, "mono");
    assert.equal(view.getUint16(34, true), 16, "16-bit");
    assert.equal(view.getUint32(4, true), wav.length - 8, "RIFF size");
    assert.equal(view.getUint32(40, true), wav.length - 44, "data size");
    const secs = (wav.length - 44) / 2 / view.getUint32(24, true);
    assert.ok(Math.abs(secs - s.lengthOf(name)) < 0.001, `${name} lasts ${secs}s`);
    assert.ok(wav.length < 70_000, `${name} stays small (${wav.length} bytes)`);
  }
});

test("a sound is loud enough to hear and never clips", () => {
  for (const name of NAMES) {
    const samples = s.renderSamples(name);
    let peak = 0;
    let energy = 0;
    for (const x of samples) {
      peak = Math.max(peak, Math.abs(x));
      energy += x * x;
    }
    assert.ok(peak > 0.35 && peak <= 0.4001, `${name} peaks at ${peak}`);
    assert.ok(energy > 1, `${name} has body`);
    assert.ok(Math.abs(samples[samples.length - 1]) < 0.01, `${name} ends in silence, so it doesn't click`);
  }
});

test("rendering is deterministic, and the sounds differ from one another", () => {
  assert.deepEqual(s.renderWav("bell"), s.renderWav("bell"));
  assert.notDeepEqual(s.renderWav("chime"), s.renderWav("knock"));
  assert.notDeepEqual(s.renderWav("bell"), s.renderWav("drop"));
  // "Needs you" and "finished" sound different by design: the four are all distinct lengths.
  assert.equal(new Set(NAMES.map((n) => s.lengthOf(n).toFixed(2))).size, 4);
});

test("base64 matches Node's own, for every padding length", () => {
  for (const n of [0, 1, 2, 3, 4, 5, 100, 1001]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
    assert.equal(s.toBase64(bytes), Buffer.from(bytes).toString("base64"), `${n} bytes`);
  }
  const b64 = s.wavBase64("knock");
  assert.equal(b64, Buffer.from(s.renderWav("knock")).toString("base64"));
  assert.equal(s.wavBase64("knock"), b64, "rendered once");
});

test("a timed mute lasts an hour, two, or until 8:00", () => {
  const at = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min).getTime();
  const now = at(2026, 12, 1, 22, 30);
  assert.equal(s.muteEnd("off", now), 0);
  assert.equal(s.muteEnd("1h", now), now + 3_600_000);
  assert.equal(s.muteEnd("2h", now), now + 7_200_000);
  assert.equal(s.muteEnd("morning", now), at(2026, 12, 2, 8), "tonight's 22:30 ends tomorrow at 8");
  assert.equal(s.muteEnd("morning", at(2026, 12, 1, 3, 0)), at(2026, 12, 1, 8), "before 8 it ends this morning");
  assert.equal(s.muteEnd("morning", at(2026, 12, 1, 8, 0)), at(2026, 12, 2, 8), "at 8:00 sharp it is already over");
});

test("a mute that ran out reads as off", () => {
  const now = 1_000_000;
  assert.equal(s.muteNow("1h", now + 5, now), "1h");
  assert.equal(s.muteNow("1h", now, now), "off");
  assert.equal(s.muteNow("1h", now - 1, now), "off");
  assert.equal(s.muteNow("off", now + 5_000, now), "off");
  assert.equal(s.clockTime(new Date(2026, 11, 1, 8, 5).getTime()), "8:05");
});

const base = {
  choice: "chime",
  now: 100_000,
  settleUntil: 0,
  muteUntil: 0,
  focused: false,
  soundFocused: false,
  soundHere: true,
  here: false,
  night: false,
  lastTone: 0,
  spacingMs: 12_000,
};
const verdict = (patch) => s.soundVerdict({ ...base, ...patch });

test("a sound plays when Paseo is away and nothing says otherwise", () => {
  assert.equal(verdict({}), "play");
});

test("Off silences that kind, whatever else is true", () => {
  assert.equal(verdict({ choice: "off" }), "off");
  assert.equal(verdict({ choice: "off", muteUntil: 1e9 }), "off");
});

test("the store filling in after mount is absorbed", () => {
  assert.equal(verdict({ settleUntil: 100_001 }), "settling");
  assert.equal(verdict({ settleUntil: 100_000 }), "play");
});

test("a timed mute holds every sound until it ends", () => {
  assert.equal(verdict({ muteUntil: 100_001 }), "muted");
  assert.equal(verdict({ muteUntil: 100_000 }), "play");
});

test("while Paseo has focus nothing plays unless asked", () => {
  assert.equal(verdict({ focused: true }), "focused");
  assert.equal(verdict({ focused: true, soundFocused: true }), "play");
});

test("focused, the thread you are in stays quiet", () => {
  assert.equal(verdict({ focused: true, soundFocused: true, here: true }), "here");
  assert.equal(verdict({ focused: true, soundFocused: true, here: false }), "play", "another thread still speaks");
  assert.equal(verdict({ focused: true, soundFocused: true, here: true, soundHere: false }), "play", "unless you turned that off");
  assert.equal(verdict({ focused: false, here: true }), "play", "away from the window you are not in it");
});

test("night and the 12 second spacing hold the rest back", () => {
  assert.equal(verdict({ night: true }), "night");
  assert.equal(verdict({ lastTone: 90_000 }), "spaced");
  assert.equal(verdict({ lastTone: 88_000 }), "play", "exactly 12 s later");
  assert.equal(verdict({ lastTone: 99_000, spacingMs: 1_500 }), "spaced");
  assert.equal(verdict({ lastTone: 98_000, spacingMs: 1_500 }), "play");
});

test("the reasons come in a fixed order", () => {
  const everything = { choice: "chime", settleUntil: 200_000, muteUntil: 200_000, focused: true, here: true, night: true, lastTone: 99_999 };
  assert.equal(verdict(everything), "settling");
  assert.equal(verdict({ ...everything, settleUntil: 0 }), "muted");
  assert.equal(verdict({ ...everything, settleUntil: 0, muteUntil: 0 }), "focused");
  assert.equal(verdict({ ...everything, settleUntil: 0, muteUntil: 0, soundFocused: true }), "here");
  assert.equal(verdict({ ...everything, settleUntil: 0, muteUntil: 0, soundFocused: true, here: false }), "night");
  assert.equal(verdict({ ...everything, settleUntil: 0, muteUntil: 0, soundFocused: true, here: false, night: false }), "spaced");
});

test("only keys that just appeared, and count, are news", () => {
  const first = s.newKeys(new Set(), ["a", "b"]);
  assert.deepEqual(first.added, ["a", "b"]);
  const second = s.newKeys(first.next, ["a", "b", "c"]);
  assert.deepEqual(second.added, ["c"]);
  assert.deepEqual([...second.next], ["a", "b", "c"]);
  // A key that doesn't count now is remembered, so it isn't news when it starts to count.
  const quiet = s.newKeys(new Set(), ["x", "y"], (k) => k === "y");
  assert.deepEqual(quiet.added, ["y"]);
  assert.deepEqual(s.newKeys(quiet.next, ["x", "y"], () => true).added, []);
  // Gone, then back: news again.
  assert.deepEqual(s.newKeys(s.newKeys(second.next, ["a"]).next, ["a", "b"]).added, ["b"]);
});
