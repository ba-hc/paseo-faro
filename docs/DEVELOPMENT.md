# Developing Faro

How to build, test and release Faro from a checkout. How the pieces fit together is in [Architecture](ARCHITECTURE.md).

## Build and test

```bash
npm install          # esbuild, Shiki, uFuzzy and the types
npm run build        # client/faro.bundle.js and server/faro.bundle.js, from client/main.tsx and server/main.ts
npm run typecheck
npm test             # 120 suites with node --test, against the TypeScript sources
```

Paseo builds a plugin from its folder every time the daemon starts or reloads it, and it checks every import of every file on the way: with Faro's ~600 files that took 27 s on Windows. So Faro ships prebuilt. `index.client.tsx` and `index.server.ts` only re-export the two bundles, and Paseo's check sees a handful of imports. `scripts/build.mjs` uses Paseo's own esbuild version and settings. The bundles are committed, and `tests/bundle.test.mjs` fails when one doesn't match the source, so run `npm run build` after every change.

Point a daemon at your checkout and reload after edits:

```bash
paseo plugin install /absolute/path/to/paseo-faro
npm run build -- --watch   # rebuilds on every save
paseo plugin reload faro
```

The theme table, `client/themes-data.ts`, is generated: change `scripts/gen_themes.py` and run `python scripts/gen_themes.py client/themes-data.ts`.

Client rules that keep it working on phones: React Native primitives only, every colour from the theme, DOM code only in `client/web.ts` behind `Platform.OS === "web"`.

## Tests

`npm test` runs every `tests/*.test.mjs` suite with `node --test`, straight against the TypeScript sources. CI runs the typecheck and the suites on Ubuntu and Windows for every pull request (`.github/workflows/ci.yml`).

- `tests/bundle.test.mjs` rebuilds both bundles and fails when a committed one doesn't match the source. Run `npm run build` before you commit.
- A few suites work with real git repositories, worktrees and child processes, and time what they do. On a slow or busy machine one can time out. Run it again on its own before you look for a bug: `node --no-warnings --import ./tests/register.mjs --test tests/<name>.test.mjs`.
- Build bundles from a real `npm ci` in this folder, not from a `node_modules` linked from another checkout: the bundle test compares against what CI builds.

## Releasing

1. Bump `version` in `package.json` and `package-lock.json`, and add the version's section at the top of [CHANGELOG.md](../CHANGELOG.md).
2. `npm run build`, `npm run typecheck` and `npm test`.
3. Open a pull request into `main`. Once CI passes on both systems, squash-merge it.
4. Tag the merge commit `vX.Y.Z` (annotated, "Faro X.Y.Z") and push the tag.
5. Publish a GitHub release "Faro X.Y.Z" from the tag, marked Latest, with that version's changelog section as its notes.
6. Update each daemon as in [Running Faro → Update](OPERATIONS.md#update).
