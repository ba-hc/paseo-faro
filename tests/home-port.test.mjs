import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const F = await load("/client/home/fx.ts");
const K = await load("/client/home/constants.ts");
const { FARO_THEMES } = await load("/client/themes.ts");
const near = (a, b, msg, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);

// 1. The headline's decode: glyphs only, spaces kept, letters settle left to right, done at 1.
{
  const text = "What are we working on?";
  let i = 0;
  const seq = () => [0.1, 0.5, 0.9][i++ % 3];
  const start = F.scrambleFrame(text, 0, seq);
  assert.equal(start.length, text.length, "same length, so the line never reflows");
  for (let j = 0; j < text.length; j++) {
    if (text[j] === " ") assert.equal(start[j], " ", "spaces never scramble: the words keep their shape");
    else assert.ok(F.SCRAMBLE_GLYPHS.includes(start[j]), `at 0 every letter is a glyph (${start[j]})`);
  }
  assert.equal(F.scrambleFrame(text, 1), text, "at the end it's the text");
  assert.equal(F.scrambleFrame(text, 7), text, "past the end too");
  const mid = F.scrambleFrame(text, 0.6, () => 0);
  const settled = [...mid].findIndex((ch, j) => ch !== text[j]);
  assert.ok(settled > 0, "by 60 % the first letters have settled");
  assert.ok([...mid.slice(settled)].some((ch, j) => ch !== text[settled + j]), "and the last ones haven't");
  assert.equal(F.scrambleFrame(text, 0.99, () => 0), text, "the last letter lands before the clock runs out");
  assert.equal(F.scrambleFrame("", 0.5), "", "an empty headline stays empty");
  assert.equal(F.SCRAMBLE_MS, 560);
}

// 2. The Dock magnify: full at the pointer, nothing past the radius, smooth in between.
{
  const top = F.magnify(0);
  near(top.scale, F.MAGNIFY_MAX, "under the pointer the dot is at its biggest");
  near(top.margin, 3.2, "and pushes each neighbour 3.2 px away");
  assert.deepEqual(F.magnify(F.MAGNIFY_RADIUS), { scale: 1, margin: 0 }, "at the radius it's back to rest");
  assert.deepEqual(F.magnify(-500), { scale: 1, margin: 0 }, "far away, nothing");
  near(F.magnify(-20).scale, F.magnify(20).scale, "the swell is symmetric");
  near(F.magnify(32).scale, 1 + 0.5 * (F.MAGNIFY_MAX - 1), "halfway out, half the swell (smoothstep at .5)");
  let last = Infinity;
  for (let d = 0; d <= F.MAGNIFY_RADIUS; d += 4) {
    const s = F.magnify(d).scale;
    assert.ok(s <= last + 1e-12, `the swell only falls with distance (${d})`);
    last = s;
  }
}

// 3. Where the column starts and how the pieces rise.
{
  assert.equal(F.homeTop(1000, false), 240, "a quarter of a tall window");
  assert.equal(F.homeTop(300, false), 120, "never closer than 120 px");
  assert.equal(F.homeTop(812, true), 81, "a phone starts higher");
  assert.equal(F.homeTop(200, true), 40, "but never under 40 px");
  const boot = [0, 1, 2, 3, 4, 5].map((i) => F.riseOf(true, i));
  assert.deepEqual(boot[0], { delay: 60, duration: 900, distance: 12, blur: 8 }, "the first Home: .9 s from 12 px, out of focus");
  assert.ok(boot.every((r, i) => i === 0 || r.delay > boot[i - 1].delay), "one piece after another");
  const back = F.riseOf(false, 2);
  assert.ok(back.duration < 500 && back.distance < 12 && back.delay < boot[2].delay, "later visits: a quick, small lift");
  assert.equal(F.narrowSize(44), 32, "a narrow pane's headline is about three quarters");
}

// 4. The backdrop's dim steps.
{
  assert.deepEqual([...F.DIM_STEPS], [0, 0.08, 0.2, 0.4, 0.6]);
  assert.equal(F.nearestDim(0.08), 0.08, "a step shows as itself");
  assert.equal(F.nearestDim(0.3), 0.2, "a value set elsewhere shows on its nearest step (ties go low)");
  assert.equal(F.nearestDim(0.33), 0.4);
  assert.equal(F.nearestDim(0.8), 0.6, "past the last step: the last step");
  assert.equal(F.nearestDim(Number.NaN), 0.08, "nonsense: the default step");
}

// 5. An agent in this checkout.
{
  assert.ok(F.insideRoot("/home/me/app", "/home/me/app"), "the root itself");
  assert.ok(F.insideRoot("/home/me/app/web", "/home/me/app/"), "a folder inside, trailing slash or not");
  assert.ok(F.insideRoot("C:\\work\\app\\src", "C:/work/app"), "Windows slashes");
  assert.ok(!F.insideRoot("/home/me/app-2", "/home/me/app"), "a sibling with the same prefix isn't inside");
  assert.ok(!F.insideRoot("/home/me/app", ""), "no project: nobody is inside");
}

// 6. Home's modes, headlines and placeholders.
{
  assert.deepEqual(K.MODES.map((m) => m.key), ["chat", "solo", "project", "hive", "swarm", "council"], "six tabs: Single agent and Orchestrator since 1.24; a new project lives in the where-picker");
  assert.ok(K.MODES.every((m) => m.icon && m.label && m.hint), "each tab has an icon, a label and a hint");
  assert.equal(K.tabOf("new"), "project", "a new project shows under Project");
  assert.equal(K.tabOf("council"), "council");
  assert.deepEqual(
    Object.fromEntries(Object.entries(K.HEADLINES).map(([k, v]) => [k, v.title])),
    { chat: "What's on your mind?", solo: "What are we working on?", project: "What are we orchestrating?", new: "What are we building?", swarm: "Who does it best?", hive: "What should the swarm build?", council: "What should we decide?" },
    "the prototype's headlines",
  );
  for (const mode of ["chat", "solo", "project", "new", "swarm", "hive", "council"]) assert.ok(K.PLACEHOLDERS[mode], `a placeholder for ${mode}`);
  assert.ok(K.PLACEHOLDERS.project.includes("{project}"), "Project's names the project");
  assert.deepEqual(Object.keys(K.KIND_PHRASE).sort(), ["build", "debug", "explore", "plan", "quick", "review", "ui"], "a phrase for every task kind");
  assert.equal(K.heroInk(false).color, "#FFFFFF", "white headline on a dark painting");
  assert.equal(K.heroInk(true).color, "#1B1B1D", "ink on a light one");
}

// 7. The display faces: size and em tracking per preset, as the prototype sets them.
{
  const faces = new Map(FARO_THEMES.map((t) => [t.display.family + "|" + t.display.weight, t.display]));
  assert.ok(faces.size >= 2, "the themes use more than one face");
  for (const d of FARO_THEMES.map((t) => t.display)) {
    assert.ok(d.size >= 40 && d.size <= 60, `a headline size (${d.size})`);
    assert.ok(d.em < 0 && d.em > -0.06, `tracking in em, tight (${d.em})`);
  }
  const serif = FARO_THEMES.map((t) => t.display).find((d) => d.italic);
  if (serif) assert.deepEqual([serif.size, serif.weight, serif.em], [56, "400", -0.015], "Instrument Serif italic 56 / 400 / −.015em");
}

console.log("home-port: ok");
