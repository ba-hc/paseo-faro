// 1.26 A1: the setup wizard. The pure model (shared/onboarding.ts), the three settings it adds and their
// backward compatibility, and the static rule that the model stays pure (no node:, server/ or client/ imports).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const read = (p) => readFile(root + p, "utf8");

const O = await load("/shared/onboarding.ts");
const C = await load("/shared/contracts.ts");

const defaults = () => C.faroSettings.schema.parse({});

// ── Settings ──────────────────────────────────────────────────────────────────────────────────

test("faroSettings: the three new fields default so settings from before 1.26 still parse", () => {
  const fresh = defaults();
  assert.equal(fresh.onboarded, false);
  assert.equal(fresh.genUi, true);
  assert.equal(fresh.chatCompact, true);
  // A store written by Faro 1.11 (and 1.25) has none of them.
  const old = C.faroSettings.schema.parse({ autoResume: true, autoHandoff: "subagents", routeSpend: "cheap", density: "quiet" });
  assert.equal(old.onboarded, false);
  assert.equal(old.genUi, true);
  assert.equal(old.chatCompact, true);
  assert.equal(old.density, "quiet");
  // A wrong type is still refused, not coerced.
  assert.equal(C.faroSettings.schema.safeParse({ onboarded: "yes" }).success, false);
  // Explicit values round-trip.
  const set = C.faroSettings.schema.parse({ onboarded: true, genUi: false, chatCompact: false });
  assert.deepEqual([set.onboarded, set.genUi, set.chatCompact], [true, false, false]);
});

// ── Steps ─────────────────────────────────────────────────────────────────────────────────────

test("four steps in order, and moving clamps at both ends", () => {
  assert.deepEqual([...O.ONBOARDING_STEPS], ["look", "router", "workflow", "ready"]);
  assert.equal(O.stepAt("look", -1), "look");
  assert.equal(O.stepAt("look", 1), "router");
  assert.equal(O.stepAt("workflow", 1), "ready");
  assert.equal(O.stepAt("ready", 1), "ready");
  assert.equal(O.isStep("router"), true);
  assert.equal(O.isStep("nope"), false);
  assert.equal(O.isStep(undefined), false);
});

// ── Presets ───────────────────────────────────────────────────────────────────────────────────

test("presetRoutingValues: each preset's spend, strategy, crew and cascade posture", () => {
  const b = O.presetRoutingValues("balanced");
  assert.deepEqual([b.routeStrategy, b.routeSpend, b.routeReserve, b.crew, b.cascade], ["balanced", "cheap", 10, "orchestrator", "balanced"]);
  const s = O.presetRoutingValues("saver");
  assert.deepEqual([s.routeStrategy, s.routeSpend, s.autoHandoff, s.cascade], ["saver", "cheap", "all", "fast-first"]);
  assert.ok(s.routeReserve > b.routeReserve, "saver keeps a wider reserve");
  const f = O.presetRoutingValues("free");
  assert.equal(f.routeSpend, "free");
  assert.equal(f.cascade, "fast-first");
  const q = O.presetRoutingValues("frontier");
  assert.equal(q.routeStrategy, "quality");
  assert.equal(q.cascade, "frontier-first");
  // No preset lifts the OpenCode cap to "any": that stays a choice made by hand.
  for (const p of O.ROUTING_PRESETS) assert.notEqual(O.presetRoutingValues(p).routeSpend, "any", p);
  // Every preset's values are valid settings.
  for (const p of O.ROUTING_PRESETS) {
    const { crew, cascade, ...settings } = O.presetRoutingValues(p);
    assert.ok(C.faroSettings.schema.safeParse(settings).success, p);
    assert.ok(["solo", "orchestrator", "auto"].includes(crew));
    assert.ok(["fast-first", "balanced", "frontier-first"].includes(cascade));
  }
});

test("presetFromValues reads today's settings back to the closest preset", () => {
  assert.equal(O.presetFromValues({ routeStrategy: "balanced", routeSpend: "cheap" }), "balanced");
  assert.equal(O.presetFromValues({ routeStrategy: "saver", routeSpend: "cheap" }), "saver");
  assert.equal(O.presetFromValues({ routeStrategy: "quality", routeSpend: "any" }), "frontier");
  assert.equal(O.presetFromValues({ routeStrategy: "quality", routeSpend: "free" }), "free");
});

// ── Draft and patch ───────────────────────────────────────────────────────────────────────────

test("defaultOnboardingDraft starts from today's settings, so a re-run changes nothing by itself", () => {
  const values = { ...defaults(), approveForMe: true, quiet: true, autoChecks: true, density: "zen", digestQuiet: false };
  const d = O.defaultOnboardingDraft(values, { language: "es", motion: "reduced", themeFamily: "aurora", appearance: "dark" });
  assert.equal(d.language, "es");
  assert.equal(d.motion, "reduced");
  assert.equal(d.themeFamily, "aurora");
  assert.equal(d.appearance, "dark");
  assert.equal(d.approval, "approve");
  assert.equal(d.attention, "quiet");
  assert.equal(d.density, "zen");
  assert.equal(d.autoChecks, true);
  assert.equal(d.quietNights, false);
  // With nothing loaded it still gives a whole draft.
  const empty = O.defaultOnboardingDraft(null, null);
  assert.equal(empty.preset, "balanced");
  assert.equal(empty.appearance, "auto");
  assert.equal(empty.motion, "smooth");
  assert.equal(empty.chatCompact, true);
  assert.equal(empty.genUi, true);
  // Applied to the defaults, the patch keeps every routing and notice setting a fresh install has.
  const fresh = defaults();
  const patch = O.onboardingPatch(O.defaultOnboardingDraft(fresh, {})).settings;
  for (const key of ["routeStrategy", "routeSpend", "routeReserve", "density", "approveForMe", "quiet", "notifyDone", "digestQuiet", "autoResume", "outage", "autoChecks", "notifyPace", "genUi", "chatCompact"]) {
    assert.deepEqual(patch[key], fresh[key], key);
  }
});

test("onboardingPatch: clean patches for each store, with onboarded true", () => {
  const draft = {
    ...O.defaultOnboardingDraft(defaults(), {}),
    themeFamily: "duna",
    appearance: "dark",
    chatCompact: false,
    genUi: false,
    motion: "reduced",
    language: "es",
    crew: "solo",
    approval: "approve",
    attention: "needs-you",
    watchdog: true,
  };
  const p = O.onboardingPatch(O.applyPreset(draft, "saver"));
  assert.equal(p.settings.onboarded, true);
  assert.equal(p.settings.chatCompact, false);
  assert.equal(p.settings.genUi, false);
  assert.equal(p.settings.pushLanguage, "es");
  assert.equal(p.settings.routeStrategy, "saver");
  assert.equal(p.settings.approveForMe, true);
  assert.equal(p.settings.notifyDone, false);
  assert.equal(p.settings.notifyNeedsYou, true);
  assert.equal(p.settings.autoResume, true);
  assert.equal(p.settings.outage, "retry");
  assert.deepEqual(p.device, { language: "es" });
  assert.deepEqual(p.attention, { motion: "reduced" });
  assert.deepEqual(p.theme, { family: "duna", appearance: "dark" });
  // applyPreset moved the crew to the preset's own; picking solo afterwards wins.
  assert.equal(p.homeMode, "project");
  assert.equal(O.onboardingPatch({ ...draft, crew: "solo" }).homeMode, "solo");
  // The settings patch is a valid faroSettings value on its own and only names known keys.
  const parsed = C.faroSettings.schema.parse(p.settings);
  for (const [k, v] of Object.entries(p.settings)) assert.deepEqual(parsed[k], v, k);
  // A spend cap chosen by hand survives the patch.
  assert.equal(O.onboardingPatch({ ...draft, routeSpend: "any" }).settings.routeSpend, "any");
  // Quiet: only urgent notices.
  const quiet = O.onboardingPatch({ ...draft, attention: "quiet" }).settings;
  assert.deepEqual([quiet.quiet, quiet.notifyDone], [true, false]);
  // No theme chosen: the theme is left alone.
  assert.equal(O.onboardingPatch({ ...draft, themeFamily: null }).theme, null);
});

test("language, motion and theme helpers", () => {
  assert.deepEqual(O.languagePatch("es"), { device: { language: "es" }, settings: { pushLanguage: "es" } });
  assert.deepEqual(O.motionPatch("smooth"), { motion: "full" });
  assert.deepEqual(O.motionPatch("reduced"), { motion: "reduced" });
  assert.equal(O.resolveAppearance("auto", true), "dark");
  assert.equal(O.resolveAppearance("auto", false), "light");
  assert.equal(O.resolveAppearance("light", true), "light");
  const fams = [{ key: "duna", light: "duna", dark: "duna-dark" }];
  assert.equal(O.themePatch(fams, "duna", "dark", false), "duna-dark");
  assert.equal(O.themePatch(fams, "duna", "auto", false), "duna");
  assert.equal(O.themePatch(fams, "nope", "dark", false), null);
  assert.equal(O.themePatch(fams, null, "dark", false), null);
});

test("rungPrice: $0 Free, a per-million price, or Plan", () => {
  assert.equal(O.rungPrice(0), "$0 Free");
  assert.equal(O.rungPrice(0.42), "$0.42/1M");
  assert.equal(O.rungPrice(3), "$3.00/1M");
  assert.equal(O.rungPrice(null), "Plan");
  assert.equal(O.rungPrice(undefined), "Plan");
});

test("readinessSummary: chips from the doctor and the fleet, unknown when nothing reports", () => {
  const none = O.readinessSummary({});
  assert.deepEqual(none.chips.map((c) => c.id), ["providers", "native", "wasm", "memory", "commands"]);
  assert.equal(none.chips.find((c) => c.id === "native").state, "unknown");
  assert.equal(none.chips.find((c) => c.id === "memory").state, "unknown");
  assert.equal(none.ready, true);

  const good = O.readinessSummary({
    fleet: { providers: [{ enabled: true, status: "ready" }, { enabled: false, status: "ready" }, { enabled: true, status: "unavailable" }] },
    doctor: [
      { area: "Native sidecar", ok: true, detail: "faro-native 1.25" },
      { area: "WASM core", ok: true, warn: true, detail: "fallback to JS" },
      { area: "Memory", ok: true, detail: "142 MB RSS" },
    ],
  });
  const by = Object.fromEntries(good.chips.map((c) => [c.id, c]));
  assert.equal(by.providers.state, "ok");
  assert.equal(by.providers.detail, "1 ready");
  assert.equal(by.native.state, "ok");
  assert.equal(by.wasm.state, "warn");
  assert.equal(by.memory.state, "ok");
  assert.match(by.memory.detail, /142 MB \/ 200 MB/);
  assert.equal(good.issues, 1);

  const bad = O.readinessSummary({ fleet: { providers: [] }, memoryMb: 512 });
  assert.equal(bad.chips[0].state, "off");
  assert.equal(bad.chips.find((c) => c.id === "memory").state, "warn");
  assert.equal(bad.ready, false);
  assert.equal(O.megabytesIn("rss 88.5MB"), 88.5);
  assert.equal(O.megabytesIn("no figure"), null);
});

// ── Static rules ──────────────────────────────────────────────────────────────────────────────

test("shared/onboarding.ts is pure: no node:, server/ or client/ imports", async () => {
  const text = await read("/shared/onboarding.ts");
  const imports = [...text.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  for (const spec of imports) {
    assert.ok(!spec.startsWith("node:"), spec);
    assert.ok(!/(^|\/)server\//.test(spec) && !spec.startsWith("../server"), spec);
    assert.ok(!/(^|\/)client\//.test(spec) && !spec.startsWith("../client"), spec);
  }
  assert.ok(!/\brequire\(/.test(text));
});
