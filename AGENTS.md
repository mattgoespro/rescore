# Rescore

Windows desktop app that searches a local IMDb-linked catalogue and ranks titles from the user's ratings. Two workspaces: `@rescore/api` in `apps/api` (Express and SQLite) and `rescore` in `apps/desktop` (Electron). `apps/android` is a Kotlin and Compose client of the same API, built with Gradle, not npm (`apps/android/README.md`).

## Rename

The product, npm packages, Windows service (`RescoreCatalogue`, display name Rescore API), and user-data folder (`%APPDATA%\Rescore`) are Rescore. New code, paths, and user-facing strings use Rescore. Theme tokens stay `--imd-*`.

`README.md`, `apps/api/README.md`, and `docs/cataloguing.md` still say IMDBrain. Identifiers stay `catalog` (`catalog.sqlite`, `CatalogDatabase`); the service docs say catalogue in prose.

Names and browsing readiness follow the code. Browsing starts once IMDb titles are ready. Cast, directors, and TMDb hydration continue in the background.

## Boundary

The API is the only process that downloads IMDb dumps or calls TMDb. TMDb keys stay in gitignored `apps/api/src/tmdb-keys.local.ts`.

Catalogue search, ingest, schema, and HTTP live in the API. Taste ranking runs in the desktop main process after that query (`apps/desktop/src/main/ranking.ts`). Android runs a Kotlin port (`Ranking.kt`). After changing ranking, languages, age ratings or default filters, run `npm run export:android --workspace=rescore`; `android-export.test.ts` fails until the Android copies match, and the Android `RankingParityTest` checks the port against the exported fixture.

Other machines reach the API only through the paired-device listener (`RESCORE_REMOTE_PORT`), which admits per-device keys and cannot pair devices. Desktop Settings pairs devices and can switch to a remote catalogue API.

The renderer reaches the catalogue through `window.api`. The main process is the only desktop side that calls the catalogue HTTP API. Types used by main, preload, and renderer live in `apps/desktop/src/shared`.

Library rows live in the catalogue database. Settings and search history live in the Electron store (`rescore.json`). `rescore.json` may still hold library rows from before the move; `AppStore` writes them back unchanged and nothing reads them.

A packaged build uses the one Windows catalogue service. A localhost development session may spawn the API from `apps/desktop/src/main/catalog-runtime.ts`.

API modules are ESM and import with `.js` specifiers. Desktop modules do not. Tests are `node:test`, colocated as `*.test.ts`, and run with the workspace `test` script.

## Checks

Run `npm run check` before calling a change done. It runs lint with zero warnings, the format check, typechecks and tests. Lint and `apps/api/src/catalog/query-plans.test.ts` guard against defects earlier reviews fixed; fix the code rather than silencing a guard.

Read `docs/code-conventions.md` before changing caches, async flows, polling, SQL on `titles`, React effects or UI copy. It lists the defects reviews kept finding and the helpers to reuse.

## Reach

- Service start, browsing during TMDb hydration, and recovery: `docs/background-service.md`
- Administrative service commands, storage, and maintainer verification: `docs/background-service-maintenance.md`
- How to run the app and build the catalogue: `README.md` and `apps/api/README.md`
- Recurring defects, their rules and the helpers to reuse: `docs/code-conventions.md`
- A finished change record under `docs/superpowers/`: open it when the task names that change
