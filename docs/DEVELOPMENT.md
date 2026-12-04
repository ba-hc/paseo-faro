# Developing Faro

How to build, test and release Faro from a checkout. Why it is built this way: [Architecture](ARCHITECTURE.md).

## Build and test

```bash
npm ci
npm run build        # client/faro.bundle.js and server/faro.bundle.js
npm run typecheck
npm test             # every tests/*.test.mjs with node --test, against the TypeScript sources
```

Run `npm run build` after every change: `tests/bundle.test.mjs` fails when a committed bundle doesn't match the source. Build from a real `npm ci` in this folder, not from a `node_modules` linked from another checkout, since the bundle test compares against what CI builds.

Point a daemon at your checkout and reload after edits:

```bash
paseo plugin install /absolute/path/to/paseo-faro
npm run build -- --watch   # rebuilds on every save
paseo plugin reload faro
```

The theme table, `client/themes-data.ts`, is generated: change `scripts/gen_themes.py` and run `python scripts/gen_themes.py client/themes-data.ts`.

A few suites work with real git repositories, worktrees and child processes, and time what they do. On a slow or busy machine one can time out: run it again on its own before you look for a bug, `node --no-warnings --import ./tests/register.mjs --test tests/<name>.test.mjs`.

A rule that can be checked belongs in a test (`tests/arch-lint.test.mjs` for structure), not in these docs.

## Releasing

1. Bump `version` in `package.json` and `package-lock.json`, and add the version's section at the top of [CHANGELOG.md](../CHANGELOG.md).
2. `npm run build`, `npm run typecheck` and `npm test`.
3. Open a pull request into `main`. Once CI passes on both systems, squash-merge it.
4. Tag the merge commit `vX.Y.Z` (annotated, "Faro X.Y.Z") and push the tag.
5. Publish a GitHub release "Faro X.Y.Z" from the tag, marked Latest, with that version's changelog section as its notes.
6. Update each daemon as in [Running Faro → Update](OPERATIONS.md#update).
