import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { tidyName } = await load("/client/logic.ts");

// 1. A date or build stamp at the end of a model's name is dropped: the picker shows the model, not the build.
{
  assert.equal(tidyName("Claude Sonnet 4.5 20250929"), "Claude Sonnet 4.5");
  assert.equal(tidyName("claude-3-5-sonnet-20241022"), "claude-3-5-sonnet");
  assert.equal(tidyName("gpt-6.1-2026-08-01"), "gpt-6.1");
  assert.equal(tidyName("GPT 6.1 2026-08-01"), "GPT 6.1");
  assert.equal(tidyName("  Kimi K3 0905  "), "Kimi K3");
}

// 2. Version numbers that are part of the name stay.
{
  assert.equal(tidyName("GPT-4o"), "GPT-4o");
  assert.equal(tidyName("gpt-5"), "gpt-5");
  assert.equal(tidyName("o3"), "o3");
  assert.equal(tidyName("Gemini 3.5 Pro"), "Gemini 3.5 Pro");
  assert.equal(tidyName("Qwen3 Coder 30B"), "Qwen3 Coder 30B");
}

// 3. A name that is only a stamp is kept rather than emptied.
{
  assert.equal(tidyName("20250929"), "20250929");
  assert.equal(tidyName("  "), "");
}
console.log("v1.10: ok");
