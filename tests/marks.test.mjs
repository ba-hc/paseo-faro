import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findSvgIconProblem } from "@getpaseo/plugin";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { MARK_IDS, MARKS, markOf, markSvg, faroLogoSvg, logoOptics } = await load("/client/logos.ts");
const { vendorOf } = await load("/shared/router.ts");

// Every reference to a gradient points at an id in the same drawing.
function refsResolve(svg) {
  const ids = new Set([...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  return [...svg.matchAll(/url\(#([^)]+)\)/g)].every((m) => ids.has(m[1]));
}

// 1. The 13 marks of the prototype, each passing Paseo's own check for inline icons in every way
//    Faro draws it: a colour mark in its colours, any mark in one ink, a React id as uid.
{
  assert.deepEqual(MARK_IDS.toSorted(), ["anthropic", "claude", "codex", "deepseek", "gemini", "grok", "kimi", "minimax", "mistral", "openai", "opencode", "qwen", "zhipu"]);
  for (const id of MARK_IDS) {
    for (const solid of [false, true]) {
      for (const color of ["#FFFFFF", "rgba(20, 20, 24, 0.86)", "hsl(220 10% 40%)"]) {
        const svg = markSvg(id, { color, size: 15, uid: "«r1a»", solid });
        assert.equal(findSvgIconProblem(svg), null, `${id} solid=${solid} ${color}: ${findSvgIconProblem(svg)}`);
        assert.ok(!/<style|paint-order|lg-/.test(svg), `${id}: no styles, paint-order or prototype ids`);
        assert.ok(refsResolve(svg), `${id}: every url(#…) resolves`);
        assert.ok(svg.includes('width="15"') && svg.includes('viewBox="0 0 24 24"'), `${id}: sized`);
      }
    }
  }
}

// 2. One-colour marks take the ink; colour marks keep theirs, and drop them all when solid.
{
  const ink = "#123456";
  for (const id of MARK_IDS) {
    const own = markSvg(id, { color: ink });
    const solid = markSvg(id, { color: ink, solid: true });
    assert.ok(own.includes(`fill="${ink}"`), `${id}: the ink is there`);
    const fills = (s) => [...s.matchAll(/\sfill="([^"]+)"/g)].map((m) => m[1]).filter((f) => f !== ink);
    if (MARKS[id].mono) {
      assert.deepEqual(fills(own), [], `${id}: mono has no colour of its own`);
    } else {
      assert.ok(fills(own).length > 0, `${id}: colour mark keeps its colours`);
      assert.deepEqual(fills(solid), [], `${id}: solid is one ink`);
      assert.ok(!solid.includes("<defs>"), `${id}: solid needs no gradients`);
    }
  }
  assert.ok(markSvg("claude", { color: ink }).includes('fill="#D97757"'), "Claude stays Claude's orange");
  // Codex's white plate would be a solid square in one ink.
  assert.ok(markSvg("codex", { color: ink }).includes('fill="#fff"'));
  assert.ok(!markSvg("codex", { color: ink, solid: true }).includes("M19.503 0H4.496"));
  // Gemini's star once in one ink, not four times.
  assert.equal(markSvg("gemini", { color: ink, solid: true }).match(/<path/g).length, 1);
}

// 3. A colour that could break out of its attribute never reaches the SVG.
{
  for (const color of ['red" onload="x', "url(javascript:alert(1))", "</g><script>", "#fff;x:y"]) {
    const svg = markSvg("openai", { color });
    assert.equal(findSvgIconProblem(svg), null, color);
    assert.ok(svg.includes('fill="currentColor"') && !svg.includes(color), color);
  }
}

// 4. Two drawings of a gradient mark don't share ids (on web they share one document).
{
  const a = markSvg("gemini", { color: "#fff", uid: "a" });
  const b = markSvg("gemini", { color: "#fff", uid: "b" });
  const ids = (s) => [...s.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids(a).length, 3);
  assert.deepEqual(ids(a).filter((x) => ids(b).includes(x)), []);
}

// 5. Vendors and providers map the way the prototype does; gateways go by the model id.
{
  const cases = [
    [["anthropic"], "claude"],
    [["claude"], "claude"],
    [["claude-orq"], "claude"],
    [["openai"], "openai"],
    [["codex"], "codex"],
    [["codex-lean"], "codex"],
    [["codex:work"], "codex"],
    [["google"], "gemini"],
    [["antigravity"], "gemini"],
    [["deepseek"], "deepseek"],
    [["opencode"], "opencode"],
    [["opencode-go"], "opencode"],
    [["opencode", "opencode-go/kimi-k3"], "kimi"],
    [["opencode", "opencode-go/glm-5.1"], "zhipu"],
    [["opencode", "zen/qwen4-coder"], "qwen"],
    [["opencode", "zen/grok-code-fast"], "grok"],
    [["opencode", "zen/minimax-m3-free"], "minimax"],
    [["opencode", "zen/devstral-2"], "mistral"],
    [["opencode", "big-pickle"], "opencode"],
    [["pi", "qwen3-coder"], "qwen"],
    [["other", "moonshotai/kimi-k2"], "kimi"],
    [["xai"], "grok"],
    [["moonshot"], "kimi"],
    [["zai"], "zhipu"],
    [["alibaba"], "qwen"],
    [["mistral"], "mistral"],
    [["minimax"], "minimax"],
    // A first-party vendor keeps its mark whatever the model says.
    [["anthropic", "kimi-k3"], "claude"],
    [["github"], null],
    [["other"], null],
    [["pi"], null],
    [[""], null],
    [[undefined], null],
  ];
  for (const [[vendor, model], want] of cases) assert.equal(markOf(vendor, model), want, `${vendor} ${model ?? ""}`);
  // Through the router, as the picker derives a lane's vendor.
  const lane = (provider, model) => markOf(vendorOf(provider, model), model);
  assert.equal(lane("claude", "claude-opus-5-5"), "claude");
  assert.equal(lane("codex", "gpt-6-astra"), "openai");
  assert.equal(lane("opencode", "opencode-go/deepseek-v4.1-flash"), "deepseek");
  assert.equal(lane("opencode", "opencode-go/kimi-k3"), "kimi");
  assert.equal(lane("opencode", "anthropic/claude-sonnet-5-5"), "claude");
}

// 6. Faro's logo: three optical sizes, four layers, each a valid icon with its own ids.
{
  assert.deepEqual([16, 20, 21, 29, 30, 64].map((s) => logoOptics(s).lamp), [14.4, 14.4, 13.2, 13.2, 11.6, 11.6]);
  assert.deepEqual([20, 24, 40].map((s) => logoOptics(s).beam), [4.6, 4, 2.4]);
  const drawings = new Set();
  for (const size of [16, 20, 22, 28, 30, 48]) {
    for (const layer of ["whole", "tile", "beam", "lamp"]) {
      const svg = faroLogoSvg(size, layer, "«r2»");
      assert.equal(findSvgIconProblem(svg), null, `${size} ${layer}: ${findSvgIconProblem(svg)}`);
      assert.ok(refsResolve(svg), `${size} ${layer}: refs resolve`);
      assert.ok(!svg.includes("paint-order"), "the lamp's ring is drawn, not paint-order");
      if (layer === "whole") drawings.add(svg.replace(/width="\d+" height="\d+"/, ""));
    }
  }
  assert.equal(drawings.size, 3, "one drawing per optical size");
  const whole = faroLogoSvg(22);
  assert.ok(whole.includes('rx="15"') && whole.includes("#2b2b2f") && whole.includes("#121214") && whole.includes("#1e1e21") && whole.includes('stroke-opacity=".14"'));
  // The layers add up to the whole: only the beam is in the beam layer, only the lamp in the lamp's.
  assert.ok(faroLogoSvg(22, "beam").includes("M5 32H59") && !faroLogoSvg(22, "beam").includes("rotate(45"));
  assert.ok(faroLogoSvg(22, "lamp").includes("rotate(45") && !faroLogoSvg(22, "lamp").includes("M5 32H59"));
  assert.notEqual(faroLogoSvg(22, "whole", "a"), faroLogoSvg(22, "whole", "b"));
}

console.log(`marks: ${MARK_IDS.length} marks and the logo pass Paseo's icon check`);
