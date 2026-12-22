# Rescore

Windows desktop and Android apps that search a local IMDb-linked catalogue and rank titles from the user's ratings. An npm-workspaces monorepo:

- `@rescore/core` in `packages/core`: wire schemas (zod) and the shared domain: movie mapping, Discover filters and query, languages, age ratings, ranking, the IMDb CSV parser. TypeScript source with no build step; consumers compile it.
- `@rescore/api` in `apps/api` (Express and SQLite).
- `rescore` in `apps/desktop` (Electron). electron-vite bundles the core into main, preload and renderer.
- `@rescore/android` in `apps/android` (Kotlin and Compose, Gradle). `scripts/android.ts` runs Gradle for npm. To try a change on a device, use `npm run android:debug`: it installs and launches Rescore Debug (`app.rescore.debug`), which sits beside the user's release app. It installs on the user's phone whenever one is connected, and on an emulator only when none is, so set `ANDROID_SERIAL` to your emulator.

## Rename

The product, npm packages, Windows service (`RescoreCatalogue`, display name Rescore API), and user-data folder (`%APPDATA%\Rescore`) are Rescore. New code, paths, and user-facing strings use Rescore. Theme tokens stay `--imd-*`.

`README.md`, `apps/api/README.md`, and `docs/cataloguing.md` still say IMDBrain. Identifiers stay `catalog` (`catalog.sqlite`, `CatalogDatabase`); the service docs say catalogue in prose.

Names and browsing readiness follow the code. Browsing starts once IMDb titles are ready. Cast, directors, and TMDb hydration continue in the background.

## Boundary

The API is the only process that downloads IMDb dumps or calls TMDb. TMDb keys stay in gitignored `apps/api/src/tmdb-keys.local.ts`.

Catalogue search, ingest, schema, and HTTP live in the API. Taste ranking (`packages/core/src/ranking.ts`) runs in the desktop main process after that query, and in a Kotlin port (`Ranking.kt`) on Android.

The API's JSON is defined once, in `packages/core/src/wire.ts`. The API imports only types from the core (lint enforces it), because its packaged runtime does not include the core.

Android never hand-copies the core. `npm run generate-kotlin -w packages/core` writes `apps/android/.../generated/` (wire classes, Discover tables, ranking tunables) and the ranking parity fixture. Run it after changing wire schemas, filters, languages, age ratings or the ranker; `packages/core/src/android/android.test.ts` fails until the generated files match, and the Android `RankingParityTest` checks the Kotlin ranker against the fixture.

Other machines reach the API only through the paired-device listener (`RESCORE_REMOTE_PORT`), which admits per-device keys and cannot pair devices. A new device gets its key there by password (`POST /v1/sign-in`, password set on the server (`rescore-server` skill)). Desktop Settings pairs other PCs and can switch to a remote catalogue API. The Android app connects only to a server over HTTPS, with its password, and shows nothing but its connection screen until then; its PC connections are deprecated.

The renderer reaches the catalogue through `window.api`. The main process is the only desktop side that calls the catalogue HTTP API. Desktop-only types used by main, preload, and renderer live in `apps/desktop/src/shared`; anything Android also needs belongs in the core.

Library rows live in the catalogue database. Each change takes a sync revision, and clients catch up with `GET /v1/sync` (`docs/cataloguing.md`, Sync); a library write that names when the user made it (`editedAt`) loses to a newer edit with `409`. Settings and search history live in the Electron store (`rescore.json`). `rescore.json` may still hold library rows from before the move; `AppStore` writes them back unchanged and nothing reads them.

A packaged build uses the one Windows catalogue service. A localhost development session may spawn the API from `apps/desktop/src/main/catalog-runtime.ts`.

API and core modules are ESM and import with `.js` specifiers. Desktop modules do not. Tests are `node:test`, colocated as `*.test.ts`, and run with the workspace `test` script.

## Checks

Run `npm run lint`, `npm run typecheck` and `npm test` before calling a change done, and `npm run format` on what you changed. Lint allows zero warnings; the tests cover every workspace, the Android unit tests through Gradle included (needs Android Studio's JDK or `JAVA_HOME`, and SDK Platform 37.1). Lint and `apps/api/src/catalog/query-plans.test.ts` guard against defects earlier reviews fixed; fix the code rather than silencing a guard.

Read `docs/code-conventions.md` before changing caches, async flows, polling, SQL on `titles`, React effects or UI copy. It lists the defects reviews kept finding and the helpers to reuse.

## Reach

- Service start, browsing during TMDb hydration, and recovery: `docs/background-service.md`
- Administrative service commands, storage, and maintainer verification: `docs/background-service-maintenance.md`
- How to run the app and build the catalogue: `README.md` and `apps/api/README.md`
- Hosting the catalogue on a Linux server (`deploy/server/`): `docs/server-deployment.md`. Deploying to it or checking on it: the `rescore-server` skill
- Android build, pairing and what is shared with desktop: `apps/android/README.md`
- Recurring defects, their rules and the helpers to reuse: `docs/code-conventions.md`
- A finished change record under `docs/superpowers/`: open it when the task names that change
