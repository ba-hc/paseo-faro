// Faro 1.24 gates: the deterministic UI audit, and lessons promoted to House Checks. (The fast diff-hunk mutation gate went with the lab.)
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const Visual = await load("/server/visual.ts");
const House = await load("/server/house.ts");
const SharedHouse = await load("/shared/house.ts");
const MemoryWire = await load("/server/memory-wire.ts");

// ── suggestHouseRuleFromNotes ──
{
  const S = House.suggestHouseRuleFromNotes;
  // One note is not a pattern.
  assert.equal(S([{ id: "a", kind: "review", text: "Don't call `console.log` in src: it leaks to the user's terminal." }]), null);
  assert.equal(S([]), null);

  // Two notes sharing a symbol: a candidate, deterministic.
  const notes = [
    { id: "n1", kind: "review", text: "Review: never leave `console.log` in shipped code.", files: ["src/ui/a.ts"] },
    { id: "n2", kind: "failure", text: "The build broke because console.log was left in a hot path.", files: ["src/ui/b.ts", "src/ui/a.ts"] },
    { id: "n3", kind: "review", text: "Prefer small functions.", files: ["src/x.ts"] },
  ];
  const c = S(notes);
  assert.ok(c, "two notes about console.log are enough");
  assert.equal(c.count, 2);
  assert.deepEqual(c.notes, ["n1", "n2"]);
  assert.equal(c.pattern, "\\bconsole\\.log\\b");
  assert.equal(c.name, "Avoid console.log");
  assert.match(c.id, /^house-console-log-[0-9a-f]{6}$/);
  assert.deepEqual(c.files, ["src/ui/a.ts", "src/ui/b.ts"]);
  assert.match(c.reason, /^2 notes: /);
  assert.deepEqual(c.check.paths, ["src/ui/**"]);
  assert.equal(c.check.pattern, c.pattern);
  assert.ok(SharedHouse.checkPattern(c.pattern).ok, "the pattern passes the House guard");
  assert.ok(new RegExp(c.pattern).test("  console.log(x)"));
  assert.ok(!new RegExp(c.pattern).test("myconsole.logger"));
  assert.deepEqual(S(notes), c, "the same notes give the same candidate");
  // The candidate goes into .faro/config.json as it is.
  const edit = SharedHouse.addToConfig("{}", { rule: c.reason, check: c.check });
  assert.equal(edit.ok, true);
  assert.equal(JSON.parse(edit.text).checks[0].pattern, c.pattern);

  // Deduplicated: by pattern and by id.
  assert.equal(S(notes, [{ pattern: c.pattern }]), null);
  assert.equal(S(notes, [{ id: c.id }]), null);
  assert.ok(S(notes, [{ id: "other", pattern: "\\bfoo\\b" }]));

  // A note that is not a lesson (a turn with no failure words) doesn't count.
  assert.equal(S([{ kind: "turn", text: "Added console.log support to the logger." }, { kind: "turn", text: "Documented console.log." }]), null);
  // Without a kind, lesson words make it one.
  assert.ok(S([{ text: "Avoid `JSON.parse` on user input without a try." }, { text: "It crashed: JSON.parse threw on an empty body." }]));

  // What to use isn't what to avoid.
  const use = S([
    { kind: "review", text: "Use `log()` instead of `print()`." },
    { kind: "review", text: "Use `log()`, not `print()`, in the server." },
  ]);
  assert.equal(use?.pattern, "\\bprint\\(");

  // A regex the notes give is taken as is, when it is safe.
  const re = S([
    { kind: "review", text: "Avoid pattern /TODO\\(\\w+\\)/ in committed code." },
    { kind: "lesson", text: "Again a `/TODO\\(\\w+\\)/` slipped through review." },
  ]);
  assert.equal(re?.pattern, "TODO\\(\\w+\\)");
  assert.equal(re?.count, 2);

  // Unsafe or invalid patterns are refused, and nothing else is shared: no candidate.
  assert.equal(S([
    { kind: "review", text: "Avoid pattern /(a+)+$/ everywhere." },
    { kind: "review", text: "Again `/(a+)+$/` showed up." },
  ]), null, "a nested repeat (ReDoS) is refused");
  assert.equal(S([
    { kind: "review", text: "Avoid pattern /([a-z/ in names." },
    { kind: "review", text: "Avoid pattern /([a-z/ again." },
  ]), null, "an invalid regex is refused");
  assert.equal(S([
    { kind: "review", text: "Never write `/x*/` checks." },
    { kind: "review", text: "Again `/x*/`." },
  ]), null, "a pattern matching an empty line is refused");
  // A refused pattern doesn't hide a safe one the notes also share.
  const both = S([
    { kind: "review", text: "Avoid pattern /(a+)+$/ and `eval()`." },
    { kind: "review", text: "Again `/(a+)+$/` and eval() in the parser." },
  ]);
  assert.equal(both?.pattern, "\\beval\\(");
  // Bad input never throws.
  assert.equal(S([null, { text: 5 }, { text: "" }]), null);
  // Unsafe file paths are dropped.
  const paths = S([
    { kind: "review", text: "No `process.exit` in libraries.", files: ["../outside.ts", "C:/abs.ts", "lib/a.ts"] },
    { kind: "review", text: "process.exit again.", files: ["lib/b.ts"] },
  ]);
  assert.deepEqual(paths?.files, ["lib/a.ts", "lib/b.ts"]);

  // The memory helper reads records of one project.
  const rec = (id, kind, said, project = "p", files = []) => ({ v: 1, id, kind, project, cwd: "/x", agentId: "a", title: "", ask: "", said, next: "", files, at: "2026-12-04T00:00:00Z" });
  const fromMemory = MemoryWire.houseRuleFromMemory(
    [rec("1", "note", "Never use `moment()` for dates."), rec("2", "rule", "Do not use moment() in new code."), rec("3", "note", "Avoid `moment()`.", "other"), rec("4", "decision", "moment() is banned.")],
    [],
    "p",
  );
  assert.equal(fromMemory?.count, 2);
  assert.deepEqual(fromMemory?.notes, ["1", "2"]);
}

// ── deterministicUiAudit ──
{
  const A = Visual.deterministicUiAudit;
  // URL validation: only http(s), no credentials.
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "ftp://x", "not a url", "", "http://user:pw@localhost/", "http://localhost/\nx"]) {
    const r = await A(bad, { runner: async () => assert.fail("never opened") });
    assert.equal(r.skipped, true, bad);
    assert.equal(r.ok, false);
    assert.match(r.reason, /^Refused/);
  }
  for (const good of ["http://localhost:3000/", "http://127.0.0.1:5173/form", "https://example.com/"]) assert.ok(Visual.safeAuditUrl(good), good);

  // Playwright absent: skipped, never thrown.
  const absent = await A("http://localhost:3000/", { load: () => Promise.reject(new Error("Cannot find package 'playwright'")) });
  assert.deepEqual(absent, { skipped: true, ok: false, reason: "Playwright isn't installed.", viewports: [] });
  // A browser that can't be launched: skipped too.
  const noBrowser = await A("http://localhost:3000/", { load: async () => ({ chromium: { launch: async () => { throw new Error("Executable doesn't exist at /ms-playwright/chromium"); } } }) });
  assert.equal(noBrowser.skipped, true);
  assert.match(noBrowser.reason, /No browser/);
  // And the real loader, in this repository (Playwright isn't a dependency), skips rather than throws.
  const real = await A("http://127.0.0.1:9/");
  assert.equal(typeof real.skipped, "boolean");

  // A synthetic page that is clean at both default sizes.
  const seen = [];
  const clean = { consoleErrors: 0, pageErrors: 0, overflowPx: 0, unlabeledInputs: 0, brokenAriaInvalid: 0 };
  const pass = await A("http://localhost:3000/", { runner: async (url, v) => (seen.push([url, v.width, v.height]), clean) });
  assert.deepEqual(pass, { skipped: false, ok: true, viewports: [{ width: 375, height: 812, ...clean }, { width: 1280, height: 800, ...clean }] });
  assert.deepEqual(seen, [["http://localhost:3000/", 375, 812], ["http://localhost:3000/", 1280, 800]]);

  // Each failure is caught at the size it happens.
  const fail = await A("http://localhost:3000/", {
    viewports: [{ width: 375, height: 812 }, { width: 1280, height: 800 }],
    runner: async (_u, v) => (v.width === 375 ? { ...clean, overflowPx: 42, unlabeledInputs: 1 } : { ...clean, consoleErrors: 2, brokenAriaInvalid: 1 }),
  });
  assert.equal(fail.ok, false);
  assert.deepEqual(fail.viewports.map((v) => [v.overflowPx, v.unlabeledInputs, v.consoleErrors, v.brokenAriaInvalid]), [[42, 1, 0, 0], [0, 0, 2, 1]]);
  // A page that doesn't open counts as a page error, not a crash.
  const down = await A("http://localhost:3000/", { viewports: [{ width: 800, height: 600 }], runner: async () => { throw new Error("net::ERR_CONNECTION_REFUSED"); } });
  assert.deepEqual([down.skipped, down.ok, down.viewports[0].pageErrors], [false, false, 1]);

  // The in-page checks, on a small fake DOM.
  const el = (tagName, attrs = {}, extra = {}) => ({ tagName, id: attrs.id ?? "", textContent: extra.text ?? "", getAttribute: (n) => attrs[n] ?? null, getClientRects: () => ({ length: extra.hidden ? 0 : 1 }), closest: (s) => (s === "label" && extra.inLabel ? {} : null), labels: null });
  const fakeDoc = (els, scrollWidth) => ({
    documentElement: { scrollWidth },
    getElementById: (id) => els.find((e) => e.id === id) ?? null,
    querySelectorAll: (sel) => {
      if (sel === "input, select, textarea") return els.filter((e) => ["INPUT", "SELECT", "TEXTAREA"].includes(e.tagName));
      if (sel === '[aria-invalid="true"]') return els.filter((e) => e.getAttribute("aria-invalid") === "true");
      const m = /^label\[for="(.*)"\]$/.exec(sel);
      if (m) return els.filter((e) => e.tagName === "LABEL" && e.getAttribute("for") === m[1]);
      return [];
    },
  });
  const good = [
    el("LABEL", { for: "email" }, { text: "Email" }),
    el("INPUT", { id: "email", type: "email", "aria-invalid": "true", "aria-describedby": "email-err" }),
    el("P", { id: "email-err" }, { text: "Enter a valid email" }),
    el("INPUT", { type: "text", "aria-label": "Search" }),
    el("INPUT", { type: "checkbox" }, { inLabel: true }),
    el("SPAN", { id: "lbl" }, { text: "City" }),
    el("SELECT", { "aria-labelledby": "lbl" }),
    el("INPUT", { type: "hidden" }),
    el("INPUT", { type: "submit" }),
    el("TEXTAREA", {}, { hidden: true }),
  ];
  assert.deepEqual(Visual.domAudit(fakeDoc(good, 375), { innerWidth: 375 }), { overflowPx: 0, unlabeledInputs: 0, brokenAriaInvalid: 0 });
  const bad = [
    el("INPUT", { type: "text" }),
    el("TEXTAREA", { "aria-label": "  " }),
    el("SELECT", { "aria-labelledby": "missing" }),
    el("INPUT", { type: "text", "aria-label": "Name", "aria-invalid": "true" }),
    el("INPUT", { type: "text", "aria-label": "Zip", "aria-invalid": "true", "aria-describedby": "nowhere" }),
    el("INPUT", { type: "text", "aria-label": "Age", "aria-invalid": "true", "aria-describedby": "empty" }),
    el("P", { id: "empty" }, { text: "   " }),
  ];
  assert.deepEqual(Visual.domAudit(fakeDoc(bad, 420), { innerWidth: 375 }), { overflowPx: 45, unlabeledInputs: 3, brokenAriaInvalid: 3 });
  // Its source runs on its own, as the browser gets it.
  const standalone = new Function("document", "window", `return (${Visual.domAudit.toString()})(document, window);`);
  assert.deepEqual(standalone(fakeDoc(bad, 420), { innerWidth: 375 }), { overflowPx: 45, unlabeledInputs: 3, brokenAriaInvalid: 3 });
}

console.log("gates-promotion: ok");
