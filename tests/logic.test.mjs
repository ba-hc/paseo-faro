import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const { submitBlocker, enterSends, firstPlaceholder, rowBucket, recentProjects } = await import(pathToFileURL(root + "/client/logic.ts").href);

const base = { mode: "chat", busy: false, prompt: "Fix it", slug: "", hasProject: true, auto: true, routePick: true, manual: false, routedCount: 3, arenaPicked: 0, routeLoading: false };

// 1. Why Start is off, in the order the user would fix it.
assert.equal(submitBlocker(base), null);
assert.equal(submitBlocker({ ...base, prompt: "  " }), "Write a task");
assert.equal(submitBlocker({ ...base, mode: "new" }), "Name the project");
assert.equal(submitBlocker({ ...base, mode: "new", slug: "app" }), null);
assert.equal(submitBlocker({ ...base, mode: "project", hasProject: false }), "Pick a project");
assert.equal(submitBlocker({ ...base, mode: "council", routedCount: 1 }), "Needs 2+ available models");
assert.equal(submitBlocker({ ...base, mode: "council", routeLoading: true, routedCount: 0 }), "Finding models…");
assert.equal(submitBlocker({ ...base, mode: "council", prompt: "ok" }), "Describe the decision");
assert.equal(submitBlocker({ ...base, mode: "swarm", arenaPicked: 1 }), "Pick 2+ models");
assert.equal(submitBlocker({ ...base, mode: "swarm", arenaPicked: 2 }), null);
assert.equal(submitBlocker({ ...base, mode: "swarm", arenaPicked: 0, routedCount: 1 }), "Needs 2+ available models");
assert.equal(submitBlocker({ ...base, auto: false, manual: false }), "Pick a model");
assert.equal(submitBlocker({ ...base, routePick: false }), "No model available");
assert.equal(submitBlocker({ ...base, busy: true }), "Starting…");
console.log("ok: submit blockers");

// 2. Enter: sends on web, never on a phone, never mid-composition.
assert.equal(enterSends({ key: "Enter" }, "web"), true);
assert.equal(enterSends({ key: "Enter", shiftKey: true }, "web"), false);
assert.equal(enterSends({ key: "Enter", isComposing: true }, "web"), false);
assert.equal(enterSends({ key: "Enter", keyCode: 229 }, "web"), false);
assert.equal(enterSends({ key: "Enter" }, "ios"), false);
assert.equal(enterSends({ key: "a" }, "web"), false);
console.log("ok: enter");

// 3. Starters select their first placeholder.
assert.deepEqual(firstPlaceholder("Bug: <symptom>.\n\nMore <x>"), { start: 5, end: 14 });
assert.equal(firstPlaceholder("No placeholder"), null);
console.log("ok: placeholders");

// 4. Row bucket and recent projects.
assert.equal(rowBucket({ indicator: "idle" }, true), "needs");
assert.equal(rowBucket({ indicator: "running" }, true), "running");
assert.equal(rowBucket({ indicator: "idle" }, false), "rest");
const ps = Array.from({ length: 10 }, (_, i) => ({ projectId: `p${i}` }));
assert.deepEqual(recentProjects(ps, null, 3).map((p) => p.projectId), ["p0", "p1", "p2"]);
assert.deepEqual(recentProjects(ps, "p8", 3).map((p) => p.projectId), ["p0", "p1", "p8"], "the selected project stays in view");
console.log("logic: all passed");

// Native shadows from CSS box-shadow lists.
{
  const { nativeShadow } = await import(pathToFileURL(root + "/client/logic.ts").href);
  assert.deepEqual(nativeShadow("none"), {});
  assert.deepEqual(nativeShadow(undefined), {});
  const glassy = nativeShadow("inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 0 0 1px rgba(22, 26, 34, 0.06), 0 8px 24px -12px rgba(0, 0, 0, 0.2)");
  assert.equal(glassy.borderWidth, 1);
  assert.equal(glassy.borderColor, "rgba(22, 26, 34, 0.06)");
  assert.equal(glassy.shadowColor, "rgba(0, 0, 0, 0.2)");
  assert.equal(glassy.shadowRadius, 12);
  assert.deepEqual(glassy.shadowOffset, { width: 0, height: 8 });
  assert.deepEqual(nativeShadow("0 0 0 2px #ff0000"), { borderWidth: 2, borderColor: "#ff0000" });
  assert.equal(nativeShadow("0 1px 3px rgba(0, 0, 0, 0.1), 0 0 0 0.5px rgba(0, 0, 0, 0.04)").borderWidth, 0.5);
  console.log("ok: native shadows");
}

// Preset names and duplicates.
{
  const { presetName, samePreset } = await import(pathToFileURL(root + "/client/logic.ts").href);
  const base = { mode: "chat", choice: null, arenaIds: [], councilSize: 3, debate: false, isolate: false, planFirst: false };
  const name = (p) => presetName(p, (ch) => (ch.kind === "lane" ? ch.key.split("/").pop() : "Profile X"));
  assert.equal(name({ ...base, mode: "swarm", arenaIds: ["a", "b", "c"] }), "Arena · 3 models");
  assert.equal(name({ ...base, mode: "swarm" }), "Arena · Auto");
  assert.equal(name({ ...base, mode: "council", councilSize: 4, debate: true }), "Council · 4 · always rebut");
  assert.equal(name({ ...base, mode: "project", choice: { kind: "lane", key: "claude/opus" }, isolate: true, planFirst: true }), "Orchestrator · opus · worktree · plan first");
  assert.equal(name({ ...base, mode: "solo", choice: { kind: "lane", key: "claude/opus" } }), "Single agent · opus");
  assert.equal(name({ ...base, choice: { kind: "auto" } }), "Chat · Auto");
  assert.equal(samePreset(base, { ...base }), true);
  assert.equal(samePreset(base, { ...base, planFirst: true }), false);
  assert.equal(samePreset({ ...base, choice: { kind: "lane", key: "a", effort: "high" } }, { ...base, choice: { kind: "lane", key: "a", effort: "low" } }), false);
  console.log("ok: presets");
}

// Projects from workspaces fill in for hosts without project records.
{
  const { mergeProjects, projectKey, projectFromKey } = await import(pathToFileURL(root + "/client/logic.ts").href);
  const key = projectKey({ projectId: "p1", projectRootPath: "/home/u/serafin", projectKind: "git" });
  assert.deepEqual(projectFromKey(key, null), { projectId: "p1", projectRootPath: "/home/u/serafin", projectKind: "git", projectDisplayName: "serafin" });
  assert.equal(projectFromKey(key, "Serafin").projectDisplayName, "Serafin");
  assert.equal(projectFromKey("not json", "x"), null);
  const winKey = JSON.stringify(["p2", String.raw`C:\Users\u\Work\app`, "git"]);
  assert.equal(projectFromKey(winKey, null).projectDisplayName, "app", "Windows paths split on backslashes");
  const listed = [{ projectId: "p1", projectDisplayName: "One", projectRootPath: "/a" }];
  const merged = mergeProjects(listed, [{ projectId: "p1", projectDisplayName: "Dup", projectRootPath: "/a" }, { projectId: "p2", projectDisplayName: "Two", projectRootPath: "/b" }]);
  assert.deepEqual(merged.map((p) => p.projectDisplayName), ["One", "Two"]);
  assert.equal(mergeProjects([], []).length, 0);
  console.log("ok: workspace projects");
}
