# Formal invariants of `shared/*`

This table lists the laws `shared/*` relies on and how each one is proved. Every row names the test in
`tests/invariants-formal.test.mjs` that checks it. The older suite `tests/inv-shared.test.mjs` (rows 1–103) still
covers the per-module laws it lists. This file adds the cross-cutting families: totality, idempotence, bounds,
DAG soundness, security non-bypass, symmetry, and linear time.

**Proof methods**

- **Exhaustive (bound)**: every value of a finite domain was enumerated. The claim is a proof within that bound.
- **Property N**: a seeded property over N generated inputs, with shrinking. Seeds are fixed, so CI is
  deterministic. The suite also passed 6 extra seeds at 5× the runs while it was being written.
- **CE fixed**: a counterexample was found here and fixed in `shared/*`. Its exact input is a permanent
  regression test.
- **Open**: a counterexample whose fix lies outside `shared/*`, or would break a test that pins the old
  behaviour. It is kept as a `todo` test.

Notation: `f∘f = f` means idempotent. `⊑` means pointwise inclusion. `ws` means whitespace. `NUMS` is
{NaN, ±∞, −0, 0, ±1, 0.5, 1.5, 2⁵³, ±MAX_VALUE, MIN_VALUE}. `NASTY` is 40 adversarial strings: empty, lone
surrogates, RTL and zero-width marks, U+2028, combining marks, ZWJ emoji, `__proto__`/`constructor`/`toString`/
`valueOf`, path escapes, conflict markers, shell substitutions, and 5 KB runs.

## F1 Totality & crash-freedom

| # | Invariant | Module | Formal statement | Proof method |
|---|---|---|---|---|
| F1.1 | String functions are total | 58 functions across plan, router, prices, redact, util, path, token-pack, interrupt, taint, house, recap, compress, problems, affected, twice, mutate, safety, conflicts, memory | ∀ s ∈ NASTY ∪ Fuzz: f(s) returns (no throw) | Exhaustive NASTY × 58; Property 150 × 58 |
| F1.2 | Numeric arguments are total; schedulers terminate | hive, track, plan, dag, queue, util | ∀ n ∈ NUMS: `escalationsAllowed(n)` ∈ ℕ; `planBatches(S, n)` partitions S; `rollingSchedule` / `barrierSchedule` halt; `moveItem` is a permutation | Exhaustive NUMS; **CE fixed** (`planBatches(S, NaN)` looped forever; a NaN duration never ended `rollingSchedule`) |
| F1.3 | Metadata readers ignore prototype keys | queue, approve, recap, taint, track, memguard | ∀ JSON metadata with `__proto__`/`constructor` keys: the readers return well-typed values and `Object.prototype` is unchanged | Exhaustive 7 payloads × 6 keys; **CE fixed** (`cleanHashes({"__proto__":h})` returned `{}`, not `undefined`) |

## F2 Idempotence

| # | Invariant | Module | Formal statement | Proof method |
|---|---|---|---|---|
| F2.1a | `planPath` | plan | planPath∘planPath = planPath | Exhaustive NASTY + Property 800; **CE fixed**: `"r /"` → `"r "` → `"r"` |
| F2.1b | `normPath`, `toSlash`, `squash` | path, util | f∘f = f | Exhaustive NASTY + Property 800 each |
| F2.1c | `redactSecrets` | redact | redact∘redact = redact | Exhaustive NASTY + Property 800; **CE fixed**: `TOKEN=""{..` → `TOKEN=[redacted]{..` → `TOKEN=[redacted]`. The same shape leaked `live_x` from `API_KEY="sk"live_x` |
| F2.1d | `rulePattern` (exact form) | interrupt | f∘f = f | Exhaustive NASTY + Property 800 |
| F2.1e | `clipText` (40, 120) | memory | clip∘clip = clip ∧ \|clip(s)\| ≤ max | Exhaustive NASTY + Property 800; **CE fixed**: `"secret:\r"×8` (the next redaction ate the "…"), and `x⁷⁴-aws:Z⁴⁵!` (the cut left exactly the 40 characters of an AWS secret) |
| F2.1f | `cleanGlobs` | router | cleanGlobs∘cleanGlobs = cleanGlobs; output trimmed, non-empty, ≤ 200 characters, ≤ 16 entries | Property 500 |
| F2.2 | `tickTask` | plan | tick∘tick = tick; only line ℓ changes, byte for byte, with mixed CRLF/LF | Property 800 |
| F2.3 | `cleanRecord` | memory | cleanRecord∘cleanRecord = cleanRecord (records are re-cleaned on every read) | Property 600; **CE fixed**: a file `a¹⁹⁹ b` was cut to `a¹⁹⁹ ` and lost its trailing space on the next read |
| F2.4 | House note round trip (exercises the private `cleanPath`) | house | parseStore(noteLine(cleanNote(x))).path = cleanNote(x).path, and the same for note and excerpt | Property 600; **CE fixed**: a 300-character cut ending in `/` was cleaned away on read-back |

## F3 Monotonicity & bounds

| # | Invariant | Module | Formal statement | Proof method |
|---|---|---|---|---|
| F3.1 | `estimateTokens` is monotone | token-pack | Fixed kind, well-formed UTF-16: t(sⁿ) ≤ t(sⁿ⁺¹) and t(a) ≤ t(a+b); t ∈ ℕ; t("") = 0 | Property 300 + 600 per kind; ill-formed UTF-16 (lone surrogates) 400 per kind. **CE fixed** (O2): completing `"[\ud800"` to `"[𐀀"` lowered the count |
| F3.2 | `escalationsAllowed` | hive | total ∈ ℕ: 0 ≤ x ≤ total, monotone, x ≥ 1 if total ≥ 1. Every real total ≥ 0: x ∈ ℕ and 0 ≤ x ≤ total; f(t) = 0 for t < 1 | Exhaustive 0..2000; Property 500 (reals ≥ 1) + 500 (reals ≥ 0); **CE fixed** (O3): f(0.5) was 1 |
| F3.3 | `SwarmBudget` (server, read-only) | server/swarm/budget | tokens and usd never decrease; stopped is absorbing; remaining ≥ 0; tokens ≥ max ⇒ stopped; a NaN, negative or ∞ limit means no limit | Property 600 over adversarial costs |
| F3.4 | Bandit nudges are bounded | track | ∀ outcomes and options: nudge ∈ ℝ (finite) and \|nudge\| ≤ clamp(maxNudge, 0, 2); rate ∈ [0,1] | Property 500; **CE fixed**: one lane with `durationMs: 1e308` turned every nudge into NaN. So did `maxNudge: NaN`, `halfLifeDays: 0`, and `minSamples: 0` with `explore` |
| F3.5 | The router's track points | router | ∀ nudge ∈ {NaN, ±∞, ±1e9, …}: the track part ∈ [−2, 2], every score is finite, and the ranking is sorted | Exhaustive 7 × 7 kinds; **CE fixed** (a NaN nudge reached the score and broke the sort) |
| F3.6 | The spend lattice | prices | allows(c, free) ⇒ allows(c, cheap) ⇒ allows(c, any); plan and free pass every policy; paid passes only `any` | Exhaustive 4 classes × 3 policies |
| F3.7 | The Rule of Two taint lattice | taint | legs(addLegs(h, x)) ⊒ legs(h), with first reasons kept; adding again is a no-op; full stays full; `third` ⇒ all three legs, \|legs\| = 2, third ∈ adds | Exhaustive 2³ × 2³; Property 400 sequences |

## F4 DAG soundness (`dag.ts`, `plan.wavesOf`, `plan.needsCycle`)

Here `i → d` means that i needs d. `buildDag` drops self-loops. `needsCycle` counts them.

| # | Invariant | Formal statement | Proof method |
|---|---|---|---|
| F4.1 | Acyclic graphs | order is a permutation; ∀ u → v: pos(u) < pos(v) ∧ wave(u) < wave(v); `topoOrder` = order | **Exhaustive: every digraph on n ≤ 4 nodes, self-loops included (66 067 graphs, 8 903 acyclic)** |
| F4.1 | Cyclic graphs | `cycle` is a genuine closed walk of needs edges; `topoOrder` throws `DagCycleError`; i ∈ order ⇔ i reaches no cycle node | Same enumeration |
| F4.1 | `needsCycle` | i ∈ needsCycle ⇔ i reaches itself, self-loops included | Same enumeration |
| F4.1 | Weights | `criticalWeights` are finite and ≥ 1; waves ∈ [1, n] | Same enumeration |
| F4.2 | Up to 12 nodes | every law above, with duplicates and junk needs (−1, 12, 99, 0.5, NaN, ∞, −0) | Property 1500, plus chain, diamond, complete, ring, ring-with-tail and self-only shapes on 12 nodes; **CE fixed**: `wavesOf([{needs:[0.5]}])` and `needsCycle([{needs:[NaN]}])` threw a TypeError |
| F4.3 | Schedulers | planBatches partitions the steps into non-empty batches for any cap; `rollingSchedule` halts, with start = null ⇔ end = null | Property 500 |

## F5 Security non-bypass

| # | Invariant | Module | Formal statement | Proof method |
|---|---|---|---|---|
| F5.1 | Routing honours blocks, spend and scope | router | ∀ p ∈ ranked ∪ picks: ¬blocked(p) ∧ spendAllows(cost(p), policy) ∧ laneAllowed(p, scope), even when p is pinned, preferred, a workhorse, cheap or in an arena; \|picks\| ≤ max(1, count) | Property 700; **CE fixed**: `count: NaN` returned every lane |
| F5.2 | A broad Always rule never covers an operator | interrupt | ruleCovers("P *", c) ⇒ c contains none of `; & \| \` < > \r \n $(` | Property 1500 × 4 patterns; **CE fixed**: `npm run build &` (sent to the background), `… ;`, `… \|`, `… &&` were covered |
| F5.2 | An exact rule covers only its own command | interrupt | ruleCovers(p, c) ∧ p exact ⇒ rulePattern(c) = p; a destructive command is never covered | Property 800 + examples |
| F5.2 | Offered rules carry no operator | interrupt | broadPattern(c) = P * ⇒ P has none of `$ \` ( < > ; & \|` | Property 800; **CE fixed**: `npm run>out x` was offered `npm run>out *`, a rule that can never match |
| F5.3 | `realUnder` containment (server/trust, read-only) | server/trust | `..`, sibling prefix (`root-evil`), another root or drive, and a junction out of the root all give null; paths inside the root resolve | Exhaustive 7 out + 7 in, plus a real junction |
| F5.3 | `ownFilesOnly` containment | interrupt | `/repo/out-evil` ∉ own(`/repo/out`); paths and created folders are compared after folding `.`/`..` (a path that climbs above its start is never owned); `server/interrupt.ts` `abs()` resolves absolute paths too | Property 200 + P58 (`prop-1.0-1.11`, oracle folds `..`); **CE fixed** (O1): `ownFilesOnly(["/repo/tmp/x/../../src/a.ts"], {"/repo/tmp/x"})` was true |
| F5.4 | Redaction leaves no secret | redact, memory | ∀ known key shapes k in random text: k ∉ redact(text) ∧ k ∉ clipText(text) | Property 600 |

## F6 Symmetry & conservation

| # | Invariant | Module | Formal statement | Proof method |
|---|---|---|---|---|
| F6.1 | `markDiff` is symmetric and irreflexive | conflicts | markDiff(b,a) = swap(markDiff(a,b)); markDiff(a,a) = all false; the unmarked non-blank lines are the same sequence on both sides, ≤ LCS; blank lines are never marked | **Exhaustive: all 341² pairs of sequences of length ≤ 4 over {x, y, z, ""}**; **CE fixed**: `["x","y"]` vs `["y","x"]` highlighted different lines depending on which side git listed first |
| F6.2 | Region swapping | conflicts | swapRegion∘swapRegion = id; swapRegion(parse(a,b)) = parse(b,a) (diff3 base included); swapHunks is an involution | Property 600 |
| F6.3 | Symmetric relations | plan, util, house | overlapPaths, stepsClash, pairKey, jaccard and closeness are symmetric; jaccard ∈ [0,1]; jaccard(A,A) = 1 | Property 600 |
| F6.4 | Queue conservation | queue | \|q.items\| ≤ 3; \|next.items\| + [send ≠ null] = \|q.items\|; send = head; paused ⇒ nothing sent; moveItem is a permutation, and a non-integer or out-of-range index is a no-op | Property 600 + 600; **CE fixed**: `moveItem([a,b,c], NaN, 2)` moved `a` |
| F6.5 | Change hunks | hunks | hunks are numbered 1..k, from ≤ to, to₍ₖ₎ + 1 < from₍ₖ₊₁₎ (never touching); every add/del line is in exactly one hunk and context lines in none; keys are deterministic and slash-normalised; afterSend has ≤ cap keys | Property 800 + 400 |

## F7 Linear time on giant inputs

| # | Invariant | Formal statement | Proof method |
|---|---|---|---|
| F7.1 | No quadratic regex on 120 KB adversarial runs | each call < 1.5 s (now a few ms; 6–15 s before the fix) | **CE fixed** (found by fuzzing): `commandParts` (`\s*` around separators, on space runs), `redactSecrets` (unbounded URL scheme, on dotted runs), `cleanLines` (`/\s+$/` per line, on tab runs), `parseAny` (`^\s*[[{]`/m, on blank or `\r` runs), `twice.guessDialect` (`^\s*`/`:\s*$` across lines). Each rewrite was differential-tested against the original on 40 000–100 000 fuzzed inputs, with 0 differences |

## Counterexamples found outside `shared/*` (all fixed)

| # | Where | Counterexample | Why open | Suggested fix |
|---|---|---|---|---|
| O1 | **FIXED** in `server/interrupt.ts:84` (`abs` now resolves absolute paths) and `shared/interrupt.ts` (`ownFilesOnly` folds `.`/`..` via `foldPath`) | `ownFilesOnly(["/repo/tmp/x/../../src/a.ts"], {"/repo/tmp/x"})` was **true**: with "allow own files" on, an edit of `src/a.ts` was auto-allowed once the thread had created `tmp/x`. **Severity: high** | P58's oracle (`tests/prop-1.0-1.11.test.mjs`) asserted `/repo/out/..` is inside `/repo/out`; it now folds `..` too | Done. Regression test "Regression (O1)" in `tests/invariants-formal.test.mjs` |
| O2 | **FIXED** in `shared/token-pack.ts` (`isPunctCode`, `scan()`) and `native/faro-core/src/lib.rs` (`is_punct_code`, `scan()`), the same rule in both | `estimateTokens("[𐀀") < estimateTokens("[\ud800")`: a lone high surrogate counted as a one-letter word, the completed pair joined the punctuation run, so a streamed count could go down. Low severity | `server/faro-core.wasm` is prebuilt: rebuild it from `native/faro-core` so `tests/wasm-parity.test.mjs` (which samples lone surrogates) agrees with the JS scanner | Done. Every surrogate, paired or lone, is one punctuation symbol in both scanners. Regression test "F3.1 / Regression (O2)" in `tests/invariants-formal.test.mjs` and the Rust unit test `lone_surrogates_count_as_punctuation_and_completion_never_drops`. All 5 known counterexamples (O1–O5) are fixed |
| O3 | **FIXED** in `shared/hive.ts` `escalationsAllowed` | `escalationsAllowed(0.5)` was 1 > 0.5 | The pin in `tests/prop-1.20-1.23.test.mjs` was lifted: a total below 1 now gives 0, and a fractional total is floored first, so every integer 1..N gives the same count as before | Done. F3.2 in `tests/invariants-formal.test.mjs` and the 1.20 hive test in `tests/prop-1.20-1.23.test.mjs` check 0 ≤ x ≤ total for every real ≥ 0 |
| O4 | **FIXED** in `shared/router.ts` `matchesGlob` | A 3-star glob on a 60 KB key took 2–16 s (polynomial backtracking in the compiled RegExp) | — | Done. `matchesGlob` is now an iterative two-pointer wildcard matcher (`*`, `?`, case-insensitive, anchored) with no RegExp; blank globs, globs over 200 characters and globs with more than 3 stars match nothing. Regression test "Regression (O4)" in `tests/invariants-formal.test.mjs`: `matchesGlob("a"×60000 + "!", "*a*a*a*b")` is false in under 25 ms |
| O5 | **FIXED** in `shared/interrupt.ts` `parseWake` and `shared/hunks.ts` `afterSend` | `parseWake(t, new Date(NaN))` threw `RangeError` and now returns null; `afterSend(d, q, NaN)` kept every key and now falls back to the default cap of 200 (a non-finite cap does; a cap of 0 or less keeps nothing; a fractional cap floors) | The only caller (`client/panel.tsx:249`) uses the default cap | Done. Regression tests "Regression (O5)" and "Regression (O1)" in `tests/invariants-formal.test.mjs` |

`client/faro.bundle.js` and `server/faro.bundle.js` embed `shared/*`, so `tests/bundle.test.mjs` reports them out of
date until `npm run build` runs.
