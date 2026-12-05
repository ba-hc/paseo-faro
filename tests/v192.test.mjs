import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { billingOf, costsExtra, BILLING_BADGE, BILLING_HINT } = await load("/shared/billing.ts");

const lane = (provider, model, tier = "max", modelLabel = "") => ({ provider, model, modelLabel, tier });

// 1. Subscription CLIs bill the plan; their top tier draws on extra credits.
{
  assert.equal(billingOf(lane("claude", "claude-opus-5-5")), "plan");
  assert.equal(billingOf(lane("claude/work", "claude-sonnet-5-5", "std")), "plan", "a second Claude account is still a plan");
  assert.equal(billingOf(lane("claude", "claude-fable-5-2", "ultra")), "extra");
  assert.equal(billingOf(lane("codex", "gpt-6.1")), "plan");
  assert.equal(billingOf(lane("codex:team", "gpt-6.1-sol", "max")), "plan");
  assert.equal(billingOf(lane("copilot", "gpt-6.1")), "plan");
}

// 2. OpenCode splits by gateway: Go is a flat plan, Zen bills per token, anything else is unknown.
{
  assert.equal(billingOf(lane("opencode", "opencode-go/kimi-k3")), "go");
  assert.equal(billingOf(lane("opencode", "opencode/claude-sonnet-5-5")), "per-use");
  assert.equal(billingOf(lane("opencode", "OpenCode/gpt-6.1")), "per-use", "case doesn't hide Zen");
  assert.equal(billingOf(lane("opencode", "anthropic/claude-sonnet-5-5")), null, "your own key: Faro can't tell");
  assert.equal(billingOf(lane("opencode", "")), null);
}

// 3. A free build says so in its id or label, whatever the gateway; unknown providers stay unknown.
{
  assert.equal(billingOf(lane("opencode", "opencode/grok-code-free")), "free");
  assert.equal(billingOf(lane("opencode", "openrouter/minimax:free")), "free");
  assert.equal(billingOf(lane("opencode", "opencode/big-pickle", "std", "Big Pickle (Free)")), "free");
  assert.equal(billingOf(lane("opencode", "opencode/freeform-7b")), "per-use", "'free' must be a whole word");
  assert.equal(billingOf(lane("pi", "gpt-6.1")), null);
  assert.equal(billingOf(lane("somecli", "model-x")), null);
}

// 4. Only per-use and extra cost money on top; every kind has a badge and a hint, and no prices.
{
  assert.deepEqual(["plan", "go", "per-use", "extra", "free", null].map(costsExtra), [false, false, true, true, false, false]);
  for (const k of ["plan", "go", "per-use", "extra", "free"]) {
    assert.ok(BILLING_BADGE[k] && BILLING_HINT[k], k);
    assert.doesNotMatch(BILLING_BADGE[k] + BILLING_HINT[k], /[$€£]|\d/, `${k} names no figure`);
  }
}

console.log("v192: ok");
