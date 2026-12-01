import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const I = await load("/shared/interrupt.ts");

// 1. A new line and a lone `&` start a command; redirects don't.
{
  assert.deepEqual(I.commandParts("npm run build\nnpm publish"), ["npm run build", "npm publish"]);
  assert.deepEqual(I.commandParts("npm run build\r\nnpm publish"), ["npm run build", "npm publish"]);
  assert.deepEqual(I.commandParts("npm run build & npm publish"), ["npm run build", "npm publish"]);
  assert.deepEqual(I.commandParts("npm run a && npm run b"), ["npm run a", "npm run b"]);
  assert.deepEqual(I.commandParts("npm test 2>&1"), ["npm test 2>&1"], "2>&1 is a redirect");
  assert.deepEqual(I.commandParts("npm test &> out.log"), ["npm test &> out.log"], "&> is a redirect");
  assert.equal(I.spansLines("npm run build\n"), false, "a trailing new line is one line");
  assert.equal(I.spansLines("npm run build\nnpm publish"), true);
}

// 2. A broad rule never covers a chain, however it is joined; no rule covers several lines.
{
  assert.ok(!I.ruleCovers("npm run *", "npm run build\nnpm publish"), "a new line chains");
  assert.ok(!I.ruleCovers("npm run *", "npm run build\r\ngit push origin main"), "so does CRLF");
  assert.ok(!I.ruleCovers("npm run *", "npm run build & npm publish"), "a lone & chains");
  assert.ok(!I.ruleCovers("npm run build npm publish", "npm run build\nnpm publish"), "an exact rule is one line");
  assert.ok(I.ruleCovers("npm run *", "npm run build"));
  assert.ok(I.ruleCovers("npm run build", "npm run build\n"), "a trailing new line is still the same command");
  assert.ok(!I.ruleCovers("npm run *", "npm run build\nrm -rf ~"), "nor anything destructive");
  assert.equal(I.broadPattern("npm run build & npm publish"), null, "no broad rule offered for a chain");
  assert.equal(I.broadPattern("npm run build\nnpm publish"), null);
}

// 3. Reads are only reads when every line reads.
{
  assert.equal(I.classifyCommand("ls\nnpm publish").risk, "write");
  assert.equal(I.classifyCommand("ls & npm publish").risk, "write");
  assert.equal(I.classifyCommand("ls\ncat package.json").risk, "read");
  assert.equal(I.classifyCommand("npm run build & rm -rf ~").risk, "destructive");
}
