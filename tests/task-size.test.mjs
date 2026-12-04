// The checks track is skipped for small specs: the 1.23 DeepSeek bench lost time and money with it on
// every spec of at most 1.5 KB and won on every one of 1.9 KB or more.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const { SMALL_SPEC_BYTES, namedSpecFiles, smallSpec, specBytes } = await load("/server/task-size.ts");
const { CHECKS_SKIPPED, REVIEW_SKIPPED, checksSkippedFor, skipChecksTrack } = await load("/server/fleet.ts");

const KATA = "Complete the task described in TASK.md in this directory. Work autonomously until it is completely done: nobody will answer questions. Finish with a short summary of what you did.";
const dir = await mkdtemp(join(tmpdir(), "faro-size-"));
const outside = await mkdtemp(join(tmpdir(), "faro-size-out-"));
try {
  // The bench's small bug-fix katas (1,095 to 1,541 bytes of TASK.md) skip it; the smallest big one (1,919) keeps it.
  for (const [bytes, small] of [[1095, true], [1541, true], [SMALL_SPEC_BYTES, true], [1919, false], [14222, false]]) {
    await writeFile(join(dir, "TASK.md"), "x".repeat(bytes));
    assert.equal(specBytes(KATA, dir), bytes, `TASK.md of ${bytes} bytes is the whole spec`);
    assert.equal(smallSpec(KATA, dir), small, `TASK.md of ${bytes} bytes`);
  }

  // Several named files add up, in any quoting; nested paths inside the folder count.
  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(join(dir, "TASK.md"), "x".repeat(1000));
  await writeFile(join(dir, "docs", "DESIGN.md"), "y".repeat(1000));
  const both = "Build what `TASK.md` asks, following (docs/DESIGN.md).";
  assert.equal(namedSpecFiles(both, dir).length, 2);
  assert.equal(specBytes(both, dir), 2000);
  assert.equal(smallSpec(both, dir), false);

  // A request that names no file in its folder is its own spec.
  assert.equal(specBytes("Add a --verbose flag to the CLI.", dir), 32);
  assert.equal(smallSpec("Add a --verbose flag to the CLI.", dir), true);
  assert.equal(smallSpec("a".repeat(SMALL_SPEC_BYTES + 1), dir), false);
  assert.equal(specBytes("Follow MISSING.md exactly.", dir), Buffer.byteLength("Follow MISSING.md exactly."));
  assert.equal(smallSpec("Fix it.", null), true);

  // Never a file outside the folder, by a relative or an absolute path.
  await writeFile(join(outside, "SECRET.md"), "z".repeat(50_000));
  const escape = `Read ../${outside.split(/[\\/]/).pop()}/SECRET.md and ${join(outside, "SECRET.md")}.`;
  assert.deepEqual(namedSpecFiles(escape, dir), []);
  assert.equal(specBytes(escape, dir), Buffer.byteLength(escape));

  // A skipped lead is told why, so it writes its own tests instead of delegating a second writer.
  assert.equal(checksSkippedFor("lead-small"), false);
  skipChecksTrack("lead-small");
  assert.equal(checksSkippedFor("lead-small"), true);
  assert.match(CHECKS_SKIPPED, /spec is small/);
  assert.match(CHECKS_SKIPPED, /don't delegate them/);
  assert.match(CHECKS_SKIPPED, /Skip the review delegate/);
  assert.match(REVIEW_SKIPPED, /no review delegate/);
  console.log("ok: task size");
} finally {
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
}
