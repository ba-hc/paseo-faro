import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");
const { paceAlerts, PaceWatch } = await import(pathToFileURL(root + "/server/pace.ts").href);

const now = Date.parse("2026-11-28T12:00:00Z");
const hours = (h) => new Date(now + h * 3600_000).toISOString();
// A 5-hour window, 1 hour in, 70 % used: empties well before the reset.
const q = (remainingPct, resetsIn, status = "available") => ({
  sourceId: "claude:max",
  label: "Claude Max",
  status,
  problem: null,
  plan: "max",
  windows: [{ id: "5h", label: "5-hour", remainingPct, resetsAt: hours(resetsIn), runsOutAt: null, durationSeconds: 5 * 3600 }],
});

const burning = paceAlerts([q(30, 4)], now);
assert.equal(burning.length, 1);
assert.match(burning[0].title, /Claude Max runs out early/);
assert.match(burning[0].body, /30% left/);
assert.equal(paceAlerts([q(80, 4)], now).length, 0, "over half left: no alert yet");
assert.equal(paceAlerts([q(60, 1)], now).length, 0, "on pace");
assert.equal(paceAlerts([q(30, 4, "error")], now).length, 0, "only live sources");

const watch = new PaceWatch();
assert.equal(watch.pending([q(30, 4)], now).length, 1);
assert.equal(watch.pending([q(25, 4)], now + 600_000).length, 0, "once per reset");
console.log("ok: pace alerts");
