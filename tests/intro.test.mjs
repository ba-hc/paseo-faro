import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const L = await load("/client/lighthouse.ts");
const near = (a, b, msg, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);

// 1. The intro's clock, as the prototype's rAF loop (fx.js intro): 920ms beats, letters from .06
//    .11 apart over .62, tagline words from .70 .08 apart over .45, lit at 1.05, gone at 2.05.
{
  assert.equal(L.INTRO.beatMs, 920);
  assert.deepEqual(L.letterSpan(0), [0.06, 0.06 + 0.62]);
  near(L.letterSpan(3)[0], 0.06 + 3 * 0.11, "the last letter starts .33 later");
  near(L.wordSpan(2)[1], 0.7 + 2 * 0.08 + 0.45, "a tagline word's end");
  assert.equal(L.introRunMs(), Math.round(2.05 * 920), "it leaves on its own after 1.9s");
  assert.equal(L.introLitMs(), Math.round(1.05 * 920));
  assert.ok(L.letterSpan(L.WORD.length - 1)[1] < L.INTRO.lit, "every letter has landed before the word lights up");
  assert.ok(L.wordSpan(0)[0] < L.letterSpan(L.WORD.length - 1)[1], "the tagline starts while the last letter still settles");
  assert.ok(L.wordSpan(3)[1] < L.INTRO.end, "a four-word tagline has landed before the intro leaves");
  assert.ok(L.introRunMs() + L.INTRO.exitMs < 3000, "brief: under three seconds from first frame to last");
  assert.ok(L.INTRO.skipExitMs < L.INTRO.exitMs / 2, "a skip hands the app back faster than the natural exit");
  assert.ok(L.INTRO.stillMs + L.INTRO.stillExitMs < L.introRunMs() + L.INTRO.exitMs, "the reduced-motion still frame is shorter than the full intro");
  assert.equal(L.WORD, "faro");
  console.log("ok: intro clock");
}

// 2. Ease-out-expo, sampled for the native driver.
{
  assert.equal(L.easeOutExpo(-1), 0);
  assert.equal(L.easeOutExpo(0), 0);
  assert.equal(L.easeOutExpo(1), 1);
  assert.equal(L.easeOutExpo(2), 1);
  near(L.easeOutExpo(0.5), 1 - Math.pow(2, -5), "halfway");
  const span = L.letterSpan(1);
  const { inputRange, outputRange } = L.easedRange(span);
  assert.equal(inputRange.length, 21);
  assert.equal(outputRange.length, 21);
  near(inputRange[0], span[0], "starts at the span's start");
  near(inputRange.at(-1), span[1], "ends at the span's end");
  assert.equal(outputRange[0], 0);
  assert.equal(outputRange.at(-1), 1, "lands exactly, no 0.999 left over");
  for (let i = 1; i < inputRange.length; i++) {
    assert.ok(inputRange[i] > inputRange[i - 1], "the input climbs (Animated requires it)");
    assert.ok(outputRange[i] >= outputRange[i - 1], "the curve never goes back");
  }
  // Each straight piece of the sampled curve stays close to the real one, midway between samples.
  for (let k = 0; k < 20; k++) {
    const t = (k + 0.5) / 20;
    const linear = (outputRange[k] + outputRange[k + 1]) / 2;
    assert.ok(Math.abs(linear - L.easeOutExpo(t)) < 0.03, `sample ${k} is close to the curve`);
  }
  console.log("ok: eased ranges");
}

// 3. Skipping: every key skips; only a key that would act on the hidden page is spent on it.
{
  for (const key of ["a", "K", " ", "Enter", "Escape", "Tab", "ArrowDown", "Backspace"]) assert.equal(L.introSwallows({ key, mod: false }), true, `${key} is spent on the skip`);
  for (const key of ["k", "n", ","]) assert.equal(L.introSwallows({ key, mod: true }), false, `⌘/Ctrl ${key} still reaches the app`);
  for (const key of ["F5", "F12", "Shift", "Meta", "Control", "Alt", "CapsLock"]) assert.equal(L.introSwallows({ key, mod: false }), false, `${key} goes through`);
  console.log("ok: skip keys");
}

// 4. Once a session, and only as the app opens.
{
  const a = {};
  const b = {};
  const ledger = { bornAt: 1_000, owner: null };
  assert.equal(L.mayPlayIntro(ledger, a, 1_200), true, "a fresh session plays it");
  assert.equal(ledger.owner, null, "asking doesn't claim");
  assert.equal(L.claimIntro(ledger, a, 1_200), true);
  assert.equal(ledger.owner, a);
  assert.equal(L.claimIntro(ledger, a, 1_300), true, "the same intro remounted (StrictMode) keeps playing");
  assert.equal(L.claimIntro(ledger, b, 1_300), false, "a second copy of Faro (another host) doesn't play it again");
  assert.equal(L.claimIntro(ledger, {}, 9e12), false, "nor anything later in the session");

  const late = { bornAt: 1_000, owner: null };
  assert.equal(L.claimIntro(late, a, 1_000 + L.LAUNCH_WINDOW_MS), true, "settings that load within the window still get it");
  const later = { bornAt: 1_000, owner: null };
  assert.equal(L.claimIntro(later, a, 1_001 + L.LAUNCH_WINDOW_MS), false, "mounted after the app is in use (intro turned on mid-session): no intro");
  assert.equal(later.owner, null);

  // The ledger is one per window: a second copy of the module (another host, a plugin reload) shares it.
  const first = L.introLedger();
  const copy = await import(pathToFileURL(root + "/client/lighthouse.ts").href + "?copy=2");
  assert.equal(copy.introLedger(), first, "every copy of Faro reads the same ledger");
  assert.equal(copy.introLedger(Date.now() + 99_999).bornAt, first.bornAt, "a later copy doesn't move the session's start");
  console.log("ok: once a session");
}

// 5. The sweep: white, with the accent at 65% at its heart (color-mix(accent 65%, #fff)).
{
  assert.equal(L.towardWhite("#000000", 0.65), "rgb(89, 89, 89)");
  assert.equal(L.towardWhite("#FF0000", 1), "rgb(255, 0, 0)");
  assert.equal(L.towardWhite("not a colour", 0.65), "#FFFFFF", "an unreadable accent sweeps white");
  const g = L.sweepGradient("#4F8F16");
  assert.ok(g.startsWith("linear-gradient(100deg, #F4F1F8 0%"), g);
  assert.ok(g.includes(`${L.towardWhite("#4F8F16", 0.65)} 50%`), "the accent at the middle");
  console.log("ok: sweep");
}

// 6. The ASCII lighthouse matches the prototype's frames (fx.js lhFrame), with the beam's runs marked.
{
  const proto = (n) => {
    const f = n % 4,
      lamp = f === 3 ? "(o)" : "(@)";
    const beam = [`           ${lamp}<b>======--.</b>  `, `         <b>--</b>${lamp}<b>--</b>         `, `  <b>.--======</b>${lamp}           `, `           ${lamp}           `][f];
    const top = f === 1 ? "            *            " : "            .            ";
    const sea = Array.from({ length: 25 }, (_, i) => ((i + n) % 3 === 0 ? "~" : " ")).join("");
    return [top, beam, "           /#\\           ", "           |▓|           ", "           |░|           ", "           |▓|           ", "          /▓▓▓\\          ", sea].join("\n");
  };
  const marked = (n) => L.lighthouseFrame(n).map((line) => line.map((r) => (r.beam ? `<b>${r.text}</b>` : r.text)).join("")).join("\n");
  for (let n = 0; n < 30; n++) assert.equal(marked(n), proto(n), `frame ${n}`);

  for (let n = 0; n < L.ASCII_CYCLE; n++) {
    const lines = L.lighthouseText(n).split("\n");
    assert.equal(lines.length, 8, "eight rows");
    for (const line of lines) assert.equal([...line].length, 25, `frame ${n}: every row is 25 wide, so the tower stays centred`);
    const beams = L.lighthouseFrame(n).flatMap((line, row) => line.filter((r) => r.beam).map((r) => ({ row, text: r.text })));
    for (const b of beams) {
      assert.equal(b.row, 1, "only the lamp's row carries the beam");
      assert.match(b.text, /^[=.-]+$/, "the beam is light, not the lamp");
    }
  }
  assert.equal(L.lighthouseFrame(3).flat().some((r) => r.beam), false, "the fourth frame is dark");
  assert.equal(L.lighthouseText(-1), L.lighthouseText(11), "a negative frame wraps");
  assert.equal(L.lighthouseText(12_345_678), L.lighthouseText(12_345_678 % 12), "a long session stays in the cycle");
  assert.equal(L.ASCII_FRAME_MS, 420);
  console.log("ok: ascii lighthouse");
}

// 7. The component keeps the contract: any key, click, tap or Back skips; reduced motion is
//    respected; it covers the window from a Modal; no DOM code outside web.ts.
{
  const src = await readFile(root + "/client/intro.tsx", "utf8");
  assert.match(src, /installKeys\(/, "any key skips (web)");
  assert.match(src, /onPressIn=\{\(\) => leave\(true\)\}/, "a click or tap skips on press, not release");
  assert.match(src, /onRequestClose=\{\(\) => leave\(true\)\}/, "Android's Back and Escape skip");
  assert.match(src, /useReducedMotion\(\)/);
  assert.match(src, /<Modal/);
  assert.match(src, /claimIntro\(/, "it plays once a session");
  assert.match(src, /enabled: boolean/, "mounted always, switched by the setting, so its first render marks the app's first moment");
  assert.match(src, /if \(!enabled && phase === "play"\) leave\(true\)/, "turning the setting off lets it go rather than cutting it");
  assert.doesNotMatch(src, /\b(document|window|localStorage|navigator)\./, "no DOM globals in client code");
  const art = await readFile(root + "/client/art.tsx", "utf8");
  assert.match(art, /export function AsciiLighthouse/);
  assert.match(art, /reduce \|\| still \? STILL_BEACON : beacon/, "the lighthouse holds still with reduced motion");
  console.log("ok: intro contract");
}

console.log("intro: ok");
