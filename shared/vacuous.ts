/**
 * "Vacuously true" (2.0): a check that exits 0 because there was nothing to run. A misconfigured
 * glob, a filter that matched nothing or deleted test files all end green, and every gate that
 * trusts the exit code (swarm steps and merges, Auto-Run, Arena) would call the work verified.
 *
 * `vacuousRun` reads what the test runner itself said. Pure, so the daemon and the tests share it.
 * It is conservative on purpose: a clear zero from a runner, summed over the whole output (a
 * monorepo where one package ran 0 tests and another 5 is not vacuous), and never a guess from a
 * missing summary: a check that is not a test runner (lint, tsc, a build) says none of this.
 */
import { stripAnsi } from "./clean";
import { namesOwnFile } from "./strikes";

/** What one runner's summary says: it counted nothing (`zero`, with why), or it ran something. */
type Look = { zero?: string; some?: boolean };

const total = (text: string, re: RegExp): { sum: number; seen: number } => {
  let sum = 0;
  let seen = 0;
  for (const m of text.matchAll(re)) {
    sum += Number(m[1]);
    seen += 1;
  }
  return { sum, seen };
};

/** node:test: `ℹ tests 5` (spec reporter, U+2139) or `# tests 5` (TAP), once per run; summed over packages. */
function nodeTest(text: string): Look {
  const { sum, seen } = total(text, /^[ \t]*(?:ℹ|#)[ \t]+tests[ \t]+(\d+)[ \t]*$/gm);
  if (!seen) return {};
  return sum === 0 ? { zero: "node:test counted 0 tests" } : { some: true };
}

/**
 * Jest and Vitest print their own sentence when nothing matched, and a summary line when something
 * ran (`Tests: 5 passed, 5 total`, `Test Files  1 passed (1)`). Those exit 0 with nothing found only
 * when the project asked for it (`--passWithNoTests`): the repo still has test files, so it is flagged.
 */
function jestVitest(text: string): Look {
  const ran = /^[ \t]*Test(?:s| Files| Suites):?[ \t]+.*?\b[1-9]\d*[ \t]+(?:passed|failed|total|skipped|todo)\b/m.test(text);
  if (ran) return { some: true };
  if (/\bNo tests found\b/.test(text)) return { zero: "Jest found no tests" };
  if (/\bNo test files found\b/.test(text)) return { zero: "Vitest found no test files" };
  return {};
}

/**
 * pytest: `no tests ran` / `collected 0 items`, and a `-k` that deselected everything
 * (`collected 5 items / 5 deselected / 0 selected`), unless anything was selected or ran.
 */
function pytest(text: string): Look {
  const got = /\bcollected ([1-9]\d*) items?(?: \/ (\d+) deselected)?(?: \/ (\d+) selected)?/.exec(text);
  const selected = got ? (got[3] !== undefined ? Number(got[3]) : Number(got[1]) - Number(got[2] ?? 0)) : 0;
  if (selected > 0 || /\b[1-9]\d* (?:passed|failed|skipped|xfailed|xpassed|errors?)\b/.test(text)) return { some: true };
  if (got) return { zero: "pytest deselected every test" };
  if (/\bno tests ran\b/i.test(text) || /\bcollected 0 items\b/.test(text)) return { zero: "pytest collected no tests" };
  return {};
}

/**
 * A positive count in a runner's own words that none of the readers here knows: bun's `40 pass` and
 * `Ran 40 tests`, unittest's `Ran 40 tests`. Something ran, so a stray `ℹ tests 0` from another
 * runner in the same output (a chain of two commands) must not make the whole output vacuous.
 */
function otherRunner(text: string): Look {
  return /^[ \t]*[1-9]\d*[ \t]+(?:pass|fail)\b/m.test(text) || /^[ \t]*Ran [1-9]\d* tests?\b/m.test(text) ? { some: true } : {};
}

/** cargo prints `running 0 tests` for every target without tests, so only the sum over all targets matters. */
function cargo(text: string): Look {
  const { sum, seen } = total(text, /^[ \t]*running (\d+) tests?\b/gm);
  if (!seen) return {};
  return sum === 0 ? { zero: "cargo ran 0 tests" } : { some: true };
}

/** mocha: `0 passing` with nothing passing, failing or pending anywhere in the output. */
function mocha(text: string): Look {
  if (/^[ \t]*[1-9]\d* (?:passing|failing|pending)\b/m.test(text)) return { some: true };
  return /^[ \t]*0 passing\b/m.test(text) && !/\bfailing\b/.test(text) ? { zero: "mocha reported 0 passing" } : {};
}

/**
 * go test: every package line is `[no test files]` (or `ok … [no tests to run]`, a `-run` that matched
 * nothing) and none is a plain `ok` or a `--- PASS`.
 */
function goTest(text: string): Look {
  if (/^ok[ \t]+(?!.*\[no tests to run\])\S/m.test(text) || /^[ \t]*--- PASS\b/m.test(text)) return { some: true };
  return /^\?[ \t]+.*\[no test files\]|^ok[ \t]+.*\[no tests to run\]/m.test(text) ? { zero: "go test found no test files" } : {};
}

/** The shell or the package runner could not start what the command names: the command's own fault, wherever the words show. */
const PROGRAM_BROKE =
  /command not found|is not recognized as an internal or external command|could not determine executable|executable file not found|Missing script|^sh: \d+: [^\n:]+: not found$/im;
/** What a "not there" message is about, in group 1: a test file the runner could not open, a module it could not resolve. */
const MISSING_FILE = [
  /\bCannot find module ['"]([^'"\n]+)['"]/g,
  /\bCould not find ['"]([^'"\n]+)['"]/g,
  /no such file or directory[,:]?[ \t]*(?:\w+[ \t]+)?['"]([^'"\n]+)['"]/gi,
  /can't open file ['"]([^'"\n]+)['"]/g,
  /ERROR: (?:file or directory )?not found:[ \t]*(\S+)/g,
];
/** A test that ran and failed on an assertion, or a compiler diagnostic: whatever else the output says, the code is what failed. */
const TEST_FAILED = /\bAssertionError\b|\bexpect\(received\)|^E[ \t]+assert\b|\bassertion\b.*\bfailed\b|^--- FAIL:|\btest result: FAILED\b|\berror TS\d+:/im;

/** The path-like words of a command (`tests/a.test.mjs`, `--config=jest.config.js`, a pytest `tests/a.py::test_x`): the files it names, as typed. */
function commandFiles(command: string): string[] {
  const words = command.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  return words
    .map((w) => w.replace(/^["']|["']$/g, "").replace(/^--?[\w-]+=/, "").replace(/::.*$/, ""))
    .filter((w) => !w.startsWith("-") && !/\s/.test(w) && /[\\/]|\.\w+$/.test(w))
    .map((w) => w.replace(/[\\/]+$/, ""));
}

/** A SyntaxError in one of `files`: node prints the broken file's `path:line` just above it (or names it on the line), and prints it for no other kind of failure. */
function syntaxErrorIn(text: string, files: readonly string[]): boolean {
  const lines = text.split("\n");
  return lines.some((line, i) => {
    if (!/\bSyntaxError: /.test(line)) return false;
    const header = lines.slice(Math.max(0, i - 5), i).reverse().find((l) => /^[ \t]*\S.*:\d+(?::\d+)?[ \t]*$/.test(l));
    return namesOwnFile(`${header ?? ""}\n${line}`, files);
  });
}

/**
 * Whether a run that exited non-zero failed because the command itself was broken, not because the code
 * under test is: it ran no tests (`vacuousRun`), or it names a program or npm script that isn't there. A
 * missing file or module and a SyntaxError count only when they are one of the files `command` names (the
 * test file typed with a typo): the same words from the code under test (it threw ENOENT, lost a module, has
 * a SyntaxError in `src/`) are the bug the repro shows. Any assertion failure in the output means a test
 * ran and failed, so the failure is the code's.
 */
export function commandBroke(output: string, command: string): boolean {
  const text = stripAnsi(output).replace(/\r\n?/g, "\n");
  if (TEST_FAILED.test(text)) return false;
  if (vacuousRun(text) !== null || PROGRAM_BROKE.test(text)) return true;
  const files = commandFiles(command);
  if (!files.length) return false;
  return MISSING_FILE.some((re) => [...text.matchAll(re)].some((m) => namesOwnFile(m[1]!, files))) || syntaxErrorIn(text, files);
}

/**
 * Why `output` shows a run that tested nothing, or null. Null whenever any runner in it ran at
 * least one test, and whenever no runner said anything clear (so a lint, a typecheck or a runner
 * this does not know is never called vacuous).
 */
export function vacuousRun(output: string): string | null {
  const text = stripAnsi(output).replace(/\r\n?/g, "\n");
  const looks = [nodeTest(text), jestVitest(text), pytest(text), cargo(text), mocha(text), goTest(text), otherRunner(text)];
  if (looks.some((l) => l.some)) return null;
  return looks.find((l) => l.zero)?.zero ?? null;
}
