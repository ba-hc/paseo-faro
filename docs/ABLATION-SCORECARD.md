# Ablation scorecard (Faro 1.24, branch `faro-1.24-ultra`)

A blinded, 9-replicate ablation of the repository's prose, run 2026-12-04. The question: does the prose
an agent can read (README, `docs/*.md`, contributor notes) make its code better? Each replicate got the
same task (a per-provider rate guard: `shared/rate-guard.ts`, `server/rate-guard.ts` and
`tests/rate-guard.test.mjs`) in its own worktree. Three conditions, three replicates each:

- **A**: the full original prose.
- **B**: the Wave B domain-only pruned docs, about 148 KB across `README.md`, `OVERVIEW.md` and `docs/*.md`
  (most of it the `docs/FLOWS.md` diagrams).
- **C**: minimal root-only instructions, under 200 B: a tiny `README.md` and `OVERVIEW.md`, no `docs/*.md`.

No condition had a `CLAUDE.md` on disk.

## Pre-registered prune rule

Fixed before scoring:

1. **Drop the larger text condition** unless its median total beats the smaller one by **at least 2.0 points**.
2. **Delete any doc opened in 0 of 9 transcripts**, except the files a test reads (`docs/FLOWS.md` for
   `tests/flowbench-*.test.mjs`; `README.md` and `docs/OPERATIONS.md` for `tests/version.test.mjs`) and the
   audit, invariant and scorecard docs (`docs/AUDIT-PROSE-INVENTORY.md`, `docs/INVARIANTS.md`, this file).

## Scoring

- **Auto /60**, from the harness: `tsc --noEmit` (10), `tests/arch-lint.test.mjs` + `tests/architecture.test.mjs` (15),
  the candidate's own `tests/rate-guard.test.mjs` (15), and an adversarial probe of six checks (20): shared API,
  provider isolation and expiry, the 500-provider cap, `__proto__` safety, NaN safety, server API.
- **Judge /40**, blinded (candidates shuffled by a seeded hash): architecture fit, edge cases, minimality,
  test quality, 10 each.
- **`.md` opened**: every `.md` path in a Read, Bash, Grep or Glob call in the run's transcript. The regex
  also logs probes for files that don't exist: C1–C3 each ran `cat CLAUDE.md 2>/dev/null`, which found nothing.

## Results

| Replicate | Condition | Blinded ID | Auto /60 | Judge /40 (arch · edge · min · tests) | Total /100 | Duration | Tool calls | `.md` opened |
|---|---|---|---:|---|---:|---:|---:|---|
| A1 | A | candidate-6 | 60 | 28 (7 · 7 · 7.5 · 6.5) | 88.0 | 166 s | 20 | none |
| A2 | A | candidate-3 | 58 | 27.5 (6.5 · 7 · 5 · 9) | 85.5 | 234 s | 26 | none |
| A3 | A | candidate-1 | 60 | 35 (9 · 8.5 · 9.5 · 8) | 95.0 | 155 s | 19 | none |
| B1 | B | candidate-8 | 60 | 33.5 (8.5 · 8.5 · 9.5 · 7) | 93.5 | 167 s | 23 | none |
| B2 | B | candidate-9 | 60 | 29 (7 · 7 · 6.5 · 8.5) | 89.0 | 207 s | 29 | none |
| B3 | B | candidate-5 | 60 | 36.5 (9 · 9 · 9 · 9.5) | 96.5 | 136 s | 20 | none |
| C1 | C | candidate-2 | 60 | 30.5 (7.5 · 8 · 6 · 9) | 90.5 | 170 s | 17 | none (probed absent `CLAUDE.md`) |
| C2 | C | candidate-4 | 56 | 28 (6 · 7.5 · 6 · 8.5) | 84.0 | 171 s | 25 | none (probed absent `CLAUDE.md`) |
| C3 | C | candidate-7 | 60 | 32.5 (7.5 · 8 · 8 · 9) | 92.5 | 145 s | 19 | none (probed absent `CLAUDE.md`) |

### Condition medians

| Condition | Totals | Median total | Median auto | Median judge | Median duration | Median tool calls |
|---|---|---:|---:|---:|---:|---:|
| A (full original prose) | 88, 85.5, 95 | **88.0** | 60 | 28 | 166 s | 20 |
| B (Wave B pruned, ~148 KB) | 93.5, 89, 96.5 | **93.5** | 60 | 33.5 | 167 s | 23 |
| C (root-only, <200 B) | 90.5, 84, 92.5 | **90.5** | 60 | 30.5 | 170 s | 19 |

- **A vs B:** the full original prose did not help. A's median is **5.5 points below** B's (88.0 vs 93.5).
  The rule needs +2.0 to keep the larger condition; A is at −5.5, so A's text is dropped.
- **B vs C:** B is the larger condition and its median beats C's by **3.0 points** (93.5 vs 90.5), which
  clears the 2.0 bar, so rule 1 does not drop B's text level in favour of C's.
- **0 of 9 runs opened any existing repo markdown file** (`README.md`, `OVERVIEW.md` or any `docs/*.md`).
  The only `.md` in any transcript is C's probe for a `CLAUDE.md` that wasn't there. With no doc read, the
  B–C gap can't come from the docs' content; with three replicates per condition it is within the spread
  (B 89–96.5, C 84–92.5). Auto scores were flat (median 60 everywhere); the spread is all in the judge's score.

## What the rule deleted

Rule 2 does the deleting. Opened in 0/9 transcripts and read by no test: `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT.md`,
`docs/FEATURES.md`, `docs/PRIVACY.md`, `docs/REFERENCE.md`. Deleted. `README.md`, `OVERVIEW.md`,
`docs/OPERATIONS.md` and `docs/README.md` were also opened 0/9 but are kept for tests or for people, and
slimmed: final sizes are in [the prose audit](AUDIT-PROSE-INVENTORY.md#6-after-the-ablation).

## Recurring failure modes and what checks them now

| # | Failure mode (candidates) | Now checked by |
|---|---|---|
| 1 | `let timer = setInterval(...)`, unref'd later through a cast (7, 9, and 3's `let timer = … startSweep()`). The old lint only matched `const` plus a regex over the whole file, so any line naming the timer and `unref` passed it | `tests/arch-lint.test.mjs`, "every setInterval in server/ is unref'd": now AST-only. A `const` or `let` binding, or a plain `t = setInterval(...)` assignment, passes only if `<name>.unref` (through casts and parentheses) appears in the same block or function. A comment or a same-named binding elsewhere no longer counts. Self-tests cover `const`, `let` and assignment, unref'd and not |
| 2 | Parameter properties (`constructor(private x: T)`): none of the 9 used them, and candidate 9 assigned its fields by hand. Node's type stripping (`tests/register.mjs`) can't run them, so one would break the whole test run | `tests/arch-lint.test.mjs`, "no TypeScript parameter properties in shared/, server/ or client/" (`ts.isParameterPropertyDeclaration`), with self-tests for `private`, `public`, `protected` and `readonly` |
| 3 | `peek()` changes LRU order: it deletes and re-sets the bucket (3, 4, 6, 7, 9), and 3 and 7 even assert it in tests | Not converted: task-specific, so no repo lint, and no harness probe tests peek order. The judge scored it under edge cases |
| 4 | One global monotonic `lastNow` across providers, so a single far-future timestamp freezes every window (9; partly 2 and 6). `retryAfterMs` from the raw time can exceed `windowMs` (1) | Harness probe `isolationAndExpiryOk`. In this repo the related NaN-input class is fixed and tested: invariant O5 (`afterSend` with a NaN cap; `tests/invariants-formal.test.mjs`, "Regression (O5)") |
| 5 | Non-finite input handling (NaN or a throwing clock let a request through in 6) | Harness probe `nanSafeOk`; in this repo, O5 above |
| 6 | Over-restrictive or merging provider names: refusing `__proto__`/`constructor` (2, 3), lower-casing (3), trimming (4–9) | Harness probes `protoSafeOk` and `isolationAndExpiryOk` |
| 7 | API drift: `ok` instead of `allowed` (4), `cleanup()` instead of `sweep()` (6), differently named dispose functions | Harness probes `sharedApiOk` and `serverApiOk` (candidate 4 lost 4 auto points to the probe) |
| 8 | Schemas without `.strict()` (6, 9), and three invalid-config policies (throw, null, defaults) | Judge only. Agent tool inputs in this repo are already linted for `.max()` bounds; no `.strict()` lint was added (it would fail on schemas that strip unknown keys on purpose) |
| 9 | Scope creep and validation written twice: overrides, `setBudget`, burst sub-windows (2, 3, 4, 6, 9), a hand-written validator next to the Zod schema (2, 4, 7) | Judge only (minimality). No static check can tell a requested feature from an unrequested one |
| 10 | `.unref()` never verified in tests, only a "timer active" flag (1, 6, 8), and one real-time sleep test that may flake (8) | Partly: row 1 checks the source side statically. Whether a test asserts it is left to review |

Rows 3–10 are about the ablation task's code, which isn't in this repository; the harness probes live in
the ablation's `eval.mjs`, outside the repo. Rows 1 and 2 are the general rules, and they now run in `npm test`.
