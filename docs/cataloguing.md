# Cataloguing System Technical Specification

This document is an implementation contract for IMDBrain’s cataloguing system. An agent following it must reproduce the same behavior, constants, schemas, HTTP shapes, and search semantics. Operator-facing setup remains in the root `README.md` and `apps/api/README.md`; this spec does not replace those files.

**In scope:** SQLite catalogue, IMDb dump ingest, credits import, FTS/filter query, SQL hydration, TMDB poster/synopsis overlay, licensed overlay import, ratings sync, health/readiness, Electron catalog runtime, and Discover search over IPC/HTTP.

**Out of scope:** taste-ranking weights and modes, For You insight copy, IMDb ratings CSV library import UX, Settings chrome. Ranking appears only as a labeled post-query desktop step in the search sequence. Search history persistence lives in the desktop `userData` store, not in the catalogue API.

---

## 1. Purpose

The cataloguing system is the self-hosted title index that the desktop app searches. It downloads IMDb’s non-commercial datasets, keeps movies / TV series / mini-series in SQLite keyed by IMDb `tt` ids, and serves filtered, paginated title pages to Electron over a local HTTP API.

Library state (watched / watchlist / skipped, personal rating, note) lives in the **same** SQLite file because search filters and For You candidate selection depend on it. Public IMDb ratings and vote counts are refreshed from the daily ratings dump. TMDb hydrates posters, synopses, and age ratings; browsing starts once IMDb titles are ready; cast and directors fill in afterwards. Visible titles and opened details hydrate on demand while background hydration continues.

The catalogue is not a remote movie API. The desktop app never downloads IMDb dumps and never calls TMDB. It talks only to the catalog API.

---

## 2. System boundaries

Two npm workspace packages:

| Package         | Path           | Role                                                             |
| --------------- | -------------- | ---------------------------------------------------------------- |
| `@imdbrain/api` | `apps/api`     | Express catalog API: build, store, query, hydrate, enrich, serve |
| `imdbrain`      | `apps/desktop` | Electron app: spawn/adopt the API, IPC, Discover UI, DTO mapping |

Default API origin: `http://127.0.0.1:3847` (`DEFAULT_CATALOG_API_URL`, `PORT` default `3847`). CORS allows missing `Origin` or `http(s)://localhost|127.0.0.1(:port)`. JSON body limit is `15mb`. Zod failures return `400` `{ error: "Invalid request", details }`.

The desktop source (`catalogSource`) defaults to `remote`. Until a remote address and key are saved, or this PC is chosen, the catalogue runtime is not started (`needsCatalogConnection`).

With this PC chosen, packaged Windows builds require the Windows service and never spawn a fallback API. In source development, Electron spawns the API **only** when the configured URL host is `127.0.0.1` or `localhost`. Remote URLs must already be running. Spawn env:

- Dev: `IMDB_DATA_DIR = <apiRoot>/data`, `CATALOG_DB_PATH = <apiRoot>/data/catalog.sqlite`
- Packaged: `IMDB_DATA_DIR = <userData>/data`, `CATALOG_DB_PATH = <userData>/data/catalog.sqlite`
- `PORT` from the configured URL
- TMDb keys are compiled into the API from gitignored `apps/api/src/tmdb-keys.local.ts`. Electron removes inherited `TMDB_API_KEYS` and `TMDB_API_KEY` values when it spawns the API. A direct API launch can still override the baked keys with either environment variable.

Desktop `CatalogStatus.phase` values: `"starting" | "building" | "ready" | "error"`. API `CatalogPhase` values: `"idle" | "building" | "ready" | "error"`.

---

## 3. Feature composition

| Feature                 | Contract                                                                                                                           | Owner                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Local SQLite catalogue  | WAL, `busy_timeout=15000`, `foreign_keys=ON`, migrations                                                                           | `apps/api/src/catalog/schema.ts`, `database.ts`                           |
| IMDb dump ingest        | Parallel download of ratings + basics; keep movie/tv/miniseries, non-adult, rated, non-empty title; reconcile rather than wipe     | `apps/api/src/build/`, `apps/api/src/services/gzip-tsv.ts`                |
| Credits import          | Background after titles; skip when dump fingerprints match; max 4 directors, max 8 cast; `people(nconst)` + JOIN for display names | `apps/api/src/build/import-credits.ts`, `apps/api/src/build/types.ts`     |
| Ratings sync            | Daily `title.ratings.tsv.gz`; gzip streamed into diff-only SQLite UPDATE; no new titles; in-memory Map only during title ingest    | `apps/api/src/services/dataset.ts`, `ratings-store.ts`                    |
| IMDb rating sort        | `sort=rating` → `ORDER BY t.imdb_rating, t.imdb_votes, t.id`, matching the stars on each card                                      | `apps/api/src/catalog/query.ts`                                           |
| FTS5 search             | `titles_fts` on `title`, `original_title`, `id`; prefix AND; exact `tt` id bypasses FTS                                            | `apps/api/src/catalog/query.ts`                                           |
| SQL hydration           | Batch-load genres + people into `TitleDto`                                                                                         | `apps/api/src/catalog/hydrate.ts`                                         |
| TMDB media overlay      | `poster_url`, `synopsis`, and certification; `NULL` is pending and `""` is a durable miss; `/v1/media` disk cache                  | `apps/api/src/services/tmdb-posters.ts`, `apps/api/src/routes/media.ts`   |
| Licensed overlay        | `POST /v1/imports/catalog`, version `1`, max 50_000 titles, provider-neutral JSON                                                  | `apps/api/src/routes/v1.ts`, `CatalogDatabase.upsertTitles`               |
| Readiness               | Splash remains until titles are durable; credits and TMDb hydration continue behind browsing                                       | `apps/api/src/catalog/meta.ts`, `apps/api/src/services/ensure-catalog.ts` |
| Desktop catalog runtime | Spawn/adopt localhost API, poll `/health`, push `catalog:status`                                                                   | `apps/desktop/src/main/catalog-runtime.ts`                                |
| Work queues             | `catalogWorkQueue` (ratings), `mediaWorkQueue` (poster writes), `maintenanceWorkQueue` (`ANALYZE` after 60s idle)                  | `apps/api/src/catalog/work-queue.ts`                                      |

---

## 4. Canonical types and schema

### 4.1 Identity

Canonical title key is an IMDb id matching `/^tt\d+$/i`, stored and compared in **lowercase**.

### 4.2 `TitleDto` (API response)

```typescript
interface TitleDto {
  id: string;
  title: string;
  originalTitle: string | null;
  kind: string;
  year: number | null;
  runtimeMinutes: number | null;
  synopsis: string | null;
  posterUrl: string | null;
  imdbRating: number | null;
  imdbVotes: number | null;
  genres: string[];
  directors: string[];
  cast: string[];
}
```

`posterUrl` is `row.poster_url || null` (empty string becomes `null` in JSON). `synopsis` is the column as stored (empty string stays `""` if written). Directors and cast are display names, ordered by `position`. There are no `nm` ids in API responses.

```typescript
interface TitleListResponse {
  data: TitleDto[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

interface FacetsResponse {
  genres: Array<{ value: string; count: number }>;
  kinds: Array<{ value: string; count: number }>;
  years: { min: number | null; max: number | null };
}

type LibraryStatus = "watched" | "watchlist" | "skipped";

interface LibraryEntryDto {
  title: TitleDto;
  status: LibraryStatus;
  personalRating: number | null;
  note: string | null;
  updatedAt: string;
}

interface ImportStatusDto {
  id: string;
  kind: "catalog" | "ratings";
  status: "running" | "completed" | "failed";
  startedAt: string;
  finishedAt: string | null;
  importedTitles: number;
  message: string | null;
}

interface ForYouResponse {
  candidates: TitleDto[];
}
```

### 4.3 `TitleQuery` (internal query object after Zod)

```typescript
interface TitleQuery {
  page: number;
  pageSize: number;
  sort: "title" | "year" | "rating" | "votes" | "updatedAt";
  order: "asc" | "desc";
  query?: string;
  genre?: string;
  kind?: string;
  yearMin?: number;
  yearMax?: number;
  ratingMin?: number;
  votesMin?: number;
  hideWatched?: boolean;
  hideWatchlist?: boolean;
  hideMissingPoster?: boolean;
  hideMissingSynopsis?: boolean;
  genres?: string[];
  runtimeMin?: number;
  runtimeMax?: number;
  includeTotal?: boolean;
}
```

### 4.4 Title kinds (IMDb `titleType` → stored `kind`)

| IMDb `titleType` (case-insensitive) | Stored `kind` |
| ----------------------------------- | ------------- |
| `movie`                             | `movie`       |
| `tvSeries`                          | `tv`          |
| `tvMiniSeries`                      | `miniseries`  |
| anything else                       | **excluded**  |

### 4.5 Import filters (`importBasics`)

Keep a `title.basics` row only if all of:

1. Column 0 (`tconst`) is a non-empty IMDb value, lowercased.
2. `mapKind(titleType)` is non-null.
3. `isAdult` (column 4) is not `"1"`.
4. A ratings row exists in the in-memory ratings `Map` for that id (`parseRatingsTsv`, not SQLite staging).
5. Primary title (column 2) is non-empty (`imdbValue` rejects `""` and `\N`).

Year: integer 1870–3000, else `null`. Runtime: integer 1–2000, else `null`. Genres: comma-split, trimmed, unique, skip `\N`.

### 4.6 SQLite schema (migrations 1–9)

Pragmas on open: `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout=5000`. During empty-DB first insert (`beginBulkLoad`): `foreign_keys=OFF`, `synchronous=OFF`, `temp_store=MEMORY`, FTS insert/update/delete triggers dropped; `endBulkLoad` rebuilds `titles_fts` once (`delete-all` then `INSERT … SELECT`), restores triggers, `synchronous=NORMAL`, `foreign_keys=ON`. Incremental reconcile keeps FTS triggers on.

**`titles`**

| Column            | Type                            | Notes                                                  |
| ----------------- | ------------------------------- | ------------------------------------------------------ |
| `id`              | TEXT PK                         | lowercase `tt…`                                        |
| `title`           | TEXT NOT NULL                   |                                                        |
| `original_title`  | TEXT                            |                                                        |
| `kind`            | TEXT NOT NULL DEFAULT `'movie'` | `movie` \| `tv` \| `miniseries`                        |
| `year`            | INTEGER                         |                                                        |
| `runtime_minutes` | INTEGER                         |                                                        |
| `synopsis`        | TEXT                            | TMDB/licensed; `NULL` = pending, `''` = confirmed miss |
| `poster_url`      | TEXT                            | same NULL vs `''` rule                                 |
| `imdb_rating`     | REAL                            |                                                        |
| `imdb_votes`      | INTEGER                         |                                                        |
| `updated_at`      | TEXT NOT NULL                   |                                                        |

**`title_genres`:** `(title_id, genre)` PK, FK `titles(id)` ON DELETE CASCADE.

**`people`:** `nconst` TEXT PK, `name` TEXT NOT NULL. Licensed overlay names without an `nm` id use `personKey(name)` → `ex:{lowercase name}`.

**`title_people`:** `(title_id, nconst, role)` PK, `role` CHECK `('director','cast')`, `position` INTEGER NOT NULL, FK `titles(id)` ON DELETE CASCADE, FK `people(nconst)`. Migration 8 drops the old `(title_id, name, role)` table and clears `creditsReady` so credits refill nconsts.

**`library_entries`:** `title_id` PK FK, `status` CHECK `('watched','watchlist','skipped')`, `personal_rating`, `note`, `updated_at`, `rated_at`, `edited_at`, `watchlisted_at`. Gone titles CASCADE-delete library rows during reconcile.

**`catalog_meta`:** `(key, value)` key/value. Written keys include `builtAt`, `revision`, `source`, `titlesReady` (`"1"`), flags `buildInProgress`, `creditsReady`, `creditsInProgress`, dump fingerprints `titlesDumpFingerprint` / `creditsDumpFingerprint`, and `librarySkipRev` (incremented on library upsert/delete; count-cache invalidation).

**`title_reviews`:** `title_id` PK (no FK), `tmdb_id`, `tmdb_kind` (`movie` | `tv`), `tmdb_rating`, `tmdb_votes`, `total_reviews`, `reviews` (JSON `TitleReview[]`), `fetched_at`; index `title_reviews_fetched_idx(fetched_at)`. Written by `GET /v1/titles/:id/reviews`; each write prunes all but the 2,000 most recently fetched titles.

**`imports`:** import job rows.

**`ratings_staging`:** leftover table from migration 4; unused by ingest (ratings live in a JS `Map` during title import).

**`titles_fts`:** FTS5 virtual table, `content='titles'`, `content_rowid='rowid'`, columns `title`, `original_title`, `id`. INSERT/DELETE triggers keep it in sync. UPDATE trigger `titles_fts_au` fires **only** `WHEN old.title IS NOT new.title OR old.original_title IS NOT new.original_title OR old.id IS NOT new.id` (migration 7). Rating/poster/synopsis/vote updates must not rewrite FTS.

Indexes: `titles_title_idx(title COLLATE NOCASE)`, `titles_kind_votes_cover_idx(kind, imdb_votes DESC, year, imdb_rating, genre_mask)`, `titles_kind_rating_idx(kind, imdb_rating DESC, imdb_votes DESC, year)`, `titles_kind_year_idx(kind, year DESC, imdb_votes, imdb_rating)` (also the facets year range, two seeks per kind), `titles_votes_desc_idx(imdb_votes DESC, id)`, `titles_runtime_idx(kind, runtime_minutes)`, `title_genres_genre_idx(genre)`, `title_people_nconst_idx(nconst)`, and the partial `titles_tmdb_pending_idx` (titles TMDb hydration still owes) and `titles_tmdb_retry_idx` (blank poster or synopsis due a retry).

### 4.7 Rating order

Discover `sort=rating` uses `ORDER BY t.imdb_rating, t.imdb_votes, t.id` so the list matches the stars shown on each card. Migration 21 dropped the unused `bayesian_score` column and its index.

### 4.8 Constants

| Name                                 | Value                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `PORT`                               | `Number(process.env.PORT) \|\| 3847`                                                                          |
| `IMDB_DATASETS_BASE`                 | `https://datasets.imdbws.com`                                                                                 |
| `DATASET_URL`                        | `${IMDB_DATASETS_BASE}/title.ratings.tsv.gz`                                                                  |
| `DATA_DIR`                           | `process.env.IMDB_DATA_DIR ?? join(process.cwd(), "data")`                                                    |
| `CATALOG_DB_PATH`                    | `process.env.CATALOG_DB_PATH ?? join(DATA_DIR, "catalog.sqlite")`                                             |
| `POSTER_CACHE_DIR`                   | `process.env.POSTER_CACHE_DIR ?? join(DATA_DIR, "posters")`                                                   |
| `SYNC_INTERVAL_MS`                   | `24 * 60 * 60 * 1000`                                                                                         |
| `MAX_RATING_IDS`                     | `200`                                                                                                         |
| `TMDB_API_BASE`                      | `https://api.themoviedb.org/3`                                                                                |
| `TMDB_IMAGE_BASE`                    | `https://image.tmdb.org/t/p/w342`                                                                             |
| `TMDB_CONCURRENCY`                   | `max(1, floor(Number(process.env.TMDB_CONCURRENCY) \|\| 8))` per configured key                               |
| `TMDB_MAX_CONCURRENCY`               | `max(1, floor(Number(process.env.TMDB_MAX_CONCURRENCY) \|\| 32))` across all configured keys                  |
| `TMDB_REQUESTS_PER_SECOND`           | `max(0.1, Number(process.env.TMDB_REQUESTS_PER_SECOND) \|\| 40)` per configured key                           |
| `TMDB_POSTER_PAGE_SIZE`              | `max(50, Number(process.env.TMDB_POSTER_PAGE) \|\| 400)`                                                      |
| `MAX_DIRECTORS`                      | `4`                                                                                                           |
| `MAX_CAST`                           | `8`                                                                                                           |
| `TITLE_BATCH`                        | `10_000`                                                                                                      |
| Multi-row INSERT                     | 50 titles / 80 people values per statement                                                                    |
| `RATING_CHUNK`                       | `5000`                                                                                                        |
| Count cache                          | no TTL; key `{revision, librarySkipRev, condition, params, fts}`; invalidate on rebuild / library skip change |
| Facets cache TTL                     | `10 * 60 * 1000` ms                                                                                           |
| Media cache `Cache-Control`          | `public, max-age=604800, immutable`                                                                           |
| Gzip stream                          | `highWaterMark` / gunzip `chunkSize` `256 * 1024`                                                             |
| Gzip reuse min size                  | `64` bytes, magic `0x1f 0x8b`                                                                                 |
| JSON body limit                      | `15mb`                                                                                                        |
| Licensed import cap                  | `50_000` titles, `version: 1`                                                                                 |
| API list `pageSize` default          | `25` (max `100`; `limit` overrides `pageSize`)                                                                |
| Desktop discover `pageSize`          | `40`                                                                                                          |
| For You candidate `imdb_votes` floor | `5000` (`1000` for a liked director's titles)                                                                 |
| For You default/max                  | `80` / `120`                                                                                                  |
| Titles For You shows                 | `40` after scoring                                                                                            |
| Desktop HTTP retries                 | search: 2 / 4000 ms; health: 1 / 1000 ms; long: 4 / 20000 ms                                                  |

On-disk dump files under `DATA_DIR`:

- `title.ratings.tsv.gz` + `.meta.json`
- `title.basics.tsv.gz` + `.meta.json`
- `title.crew.tsv.gz`, `title.principals.tsv.gz`, `name.basics.tsv.gz` (+ meta)
- `catalog.sqlite` (+ WAL/SHM)
- `posters/` (proxied TMDB images)

---

## 5. Pipeline: fetch → process → hydrate → serve

“Hydrate” means two different things. Do not conflate them:

1. **SQL hydration** (`hydrateTitles`): after a title-row SELECT, batch-load `title_genres` and `title_people` JOIN `people` into `TitleDto` display names.
2. **TMDB media fill** (`findTitleMedia` / `updatePosterUrls`): write `poster_url` and `synopsis` onto existing title rows.

```mermaid
flowchart TD
  ensure["ensureCatalog"]
  dumps["HEAD dumps"]
  skip["skip titles if ETags unchanged"]
  ratingsMap["ratings gzip to Map"]
  reconcile["upsert changed titles + delete missing"]
  ftsFirst["first build: deferred FTS rebuild"]
  creditsSkip["skip credits if dump meta unchanged"]
  creditsScan["scan crew/principals; write credit diffs"]
  names["resolve unknown nconsts only"]
  ratingsDiff["ratings UPDATE where values changed"]
  tmdb["TMDb hydration: 40 requests per second, durable completion"]
  serve["GET /v1/titles"]

  ensure --> dumps
  dumps --> skip
  skip -->|"changed or empty"| ratingsMap
  skip -->|"unchanged"| creditsSkip
  ratingsMap --> reconcile
  reconcile --> ftsFirst
  ftsFirst --> creditsSkip
  creditsSkip -->|"changed"| creditsScan
  creditsScan --> names
  reconcile --> ratingsDiff
  ftsFirst --> tmdb
  serve --> tmdb
```

### 5.1 Stage table

| Stage            | Function                                                                      | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skip-if-usable   | `ensureCatalog` / `catalogIsUsable`                                           | If usable (`titleCount > 0` AND `builtAt` AND `isHealthy()`) **and** `force` is false, still call `buildCatalogTitles` so HEAD/ETag runs. Leftover `buildInProgress` is cleared. Credits start in the background either way.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Dump reuse       | `ensureGzipFile(..., force)`                                                  | HEAD probe; reuse local gzip if valid magic/size and ETag or Last-Modified or Content-Length match `{file}.meta.json`. `--force` / `POST /v1/catalog/rebuild` re-downloads (`force=true`) then **reconciles** (does not wipe). Incomplete `.tmp` files deleted on API start.                                                                                                                                                                                                                                                                                                                                                                                                     |
| Title dumps      | `downloadTitleDumps`                                                          | Parallel: `title.ratings.tsv.gz` and `title.basics.tsv.gz`. Progress reported into catalog status `download`. Fingerprint = ratings dump fingerprint + basics dump fingerprint (`etag` else `lastModified` else `size`).                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Unchanged titles | `runBuildTitles`                                                              | If not `force`, catalogue already has titles + `builtAt`, and stored `titlesDumpFingerprint` matches → return `{ unchanged: true }` without parsing. `ensureCatalog` then returns `null`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Ratings Map      | `parseRatingsTsv`                                                             | Stream ratings TSV into a JS `Map`. Used only for this ingest; dropped after `ingestTitles`. Daily `syncDataset` streams the gzip into SQLite and does not keep the Map.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Reconcile        | `ingestTitles` → `startTitleIngest` / `upsertTitleRows` / `finishTitleIngest` | Temp `ingest_seen`. Stream basics with §4.5 keep-filters. Rating from the Map. Batch `INSERT … ON CONFLICT(id) DO UPDATE SET … WHERE` title/kind/year/runtime/rating/votes differ. **Never** set `poster_url`/`synopsis` on conflict. Replace a title’s genre rows only when the genre list changed. `DELETE FROM titles WHERE id NOT IN ingest_seen` (FK CASCADE drops genres/people/library for gone ids). Create `ingest_seen` **after** `beginBulkLoad` (temp_store=MEMORY would drop a pre-existing TEMP table).                                                                                                                                                            |
| First insert     | empty DB                                                                      | `beginBulkLoad`: drop FTS triggers, `synchronous=OFF`, `temp_store=MEMORY`, multi-row INSERT. `endBulkLoad` rebuilds FTS once. Incremental runs keep triggers; FTS `WHEN` handles the small diff.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Meta             | `setCatalogMeta`                                                              | `builtAt` ISO now, `revision = builtAt`, `source = "imdb-noncommercial-datasets"`, `titlesReady=1`, store `titlesDumpFingerprint`. Clear `buildInProgress`. `queueAnalyze()` on the maintenance queue (250ms idle), not on the ratings/media queues.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Credits import   | `runBuildCredits`                                                             | Skip if `creditsReady && !creditsInProgress` **and** credits dump fingerprint matches. Else scan crew/principals as now. `startCreditsRebuild` does **not** `DELETE FROM title_people`. Keep `MAX_DIRECTORS` / `MAX_CAST`. Upsert `people` only for nconsts not already present; `importNames` skips `neededNames` already in `people`. Replace `title_people` per title only when the nconst list changed. Set `creditsReady` and `creditsDumpFingerprint`. `ANALYZE title_people` on the maintenance queue.                                                                                                                                                                    |
| TMDb hydration   | `startPosterEnrichment`                                                       | A non-blocking background pass sharing per-title jobs with on-demand hydration. One API process owns the catalogue and one in-memory coordinator assigns pending titles once to key-specific TMDb clients. Priority ids first, then `imdb_votes DESC` where poster, synopsis, or certification is `NULL`. Each configured key begins with a 40 requests/second budget and up to 8 in-flight calls; total workers are capped at 32. A `429` backs off only that key; a rejected key is disabled while healthy keys continue. A completed miss writes `""`; failed calls remain `NULL` and surface an error instead of looping forever. Poster writes go through `mediaWorkQueue`. |
| Ratings loop     | `syncDataset`                                                                 | On startup after ensure, then every `SYNC_INTERVAL_MS`. Re-download ratings if missing, stale (>24h mtime), or `POST /sync` `force`. If the file is present, not stale, and the store/catalog is already ready, **return without rewriting rows** (title ingest already wrote today’s ratings). `upsertRatingsFromFile` streams gzip and `UPDATE … WHERE imdb_rating IS NOT ? OR imdb_votes IS NOT ?` for ids that exist. `RatingsStore` does not keep the dump Map after persist; `POST /ratings` reads SQLite. Failed refresh keeps last good in-memory set if already ready.                                                                                                  |
| Work queues      | split                                                                         | `catalogWorkQueue`: chunked rating writes. `mediaWorkQueue`: queued poster updates. `maintenanceWorkQueue`: `ANALYZE` after 250ms idle.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Serve            | `listTitles`                                                                  | `buildWhere` + ORDER BY + LIMIT/OFFSET + `hydrateTitles` (JOIN `people` for names).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The desktop UI is usable once titles are durably complete (`catalogUsable`). Credits and the TMDb hydration pass continue while browsing; a forced rebuild reports unusable until its titles are reconciled.

Licensed overlay is a parallel ingest path, not part of the IMDb rebuild: `POST /v1/imports/catalog` upserts supplied metadata (replaces genres/people for those ids; people keys via `personKey`), then applies ratings for those ids from SQLite/`RatingsStore`. On `ON CONFLICT(id)`, the upsert updates title/kind/year/runtime/synopsis/poster/`updated_at` only — it does **not** overwrite `imdb_rating` or `imdb_votes`. New rows insert those rating columns as null, then `upsertRatings` fills them. Ratings remain IMDb-synced via `/sync` and the daily job.

---

## 6. Search end-to-end

```mermaid
sequenceDiagram
  participant UI as Discover
  participant Preload as window.api
  participant IPC as MainIpc
  participant Client as CatalogClient
  participant API as CatalogApi
  participant DB as SQLite

  UI->>UI: debounce 400ms requestId
  UI->>Preload: discover(filters)
  Preload->>IPC: invoke catalog:discover
  IPC->>Client: discover(filters)
  Client->>Client: genreIds to names via facets
  Client->>API: GET /v1/titles
  API->>API: listQuery Zod
  API->>DB: listTitles buildWhere
  DB->>DB: FTS or id plus filters
  DB->>DB: hydrateTitles
  DB-->>API: TitleListResponse
  API-->>Client: JSON
  Client->>Client: TitleDto to MovieSummary
  Client-->>IPC: PagedMovies
  Note over IPC: if sortBy is match and ratedCount is at least 3 re-rank in ranking.ts
  IPC-->>UI: PagedMovies
```

### 6.1 Renderer

`apps/desktop/src/renderer/src/views/Discover.tsx`:

- Filter changes (everything except paging) produce a `filterKey`; search fires after `SEARCH_DEBOUNCE_MS = 400`.
- Calls `window.api.discover({ ...filters, page })`.
- Stale responses dropped via incrementing `requestId`.
- Page 1 replaces results and opens the first title. Later pages append (infinite scroll).
- Page size is **not** set in the renderer; main hardcodes `40`.

App boot (`App.tsx`) blocks only when there is no usable catalogue (`isCatalogUiBlocked`: no `titlesReady` / `titleCount` while `starting`/`building`). A later launch with an existing SQLite catalogue stays interactive while dump HEAD checks run; `ensureCatalog` keeps `phase: "ready"` when the catalogue is already usable.

### 6.2 Default Discover filters

From `defaultFilters()`:

| Field                       | Default               |
| --------------------------- | --------------------- |
| `query`                     | `""`                  |
| `titleKind`                 | `"movie"`             |
| `genres`                    | `[]`                  |
| `yearMin`                   | `2000`                |
| `yearMax`                   | current calendar year |
| `ratingMin`                 | `7`                   |
| `voteCountMin`              | `1000`                |
| `hideWatched`               | `true`                |
| `hideWatchlist`             | `false`               |
| `hideMissingPoster`         | `false`               |
| `hideMissingSynopsis`       | `false`               |
| `sortBy`                    | `"match"`             |
| `page`                      | `1`                   |
| `runtimeMin` / `runtimeMax` | `null`                |

### 6.3 Wired vs unwired filters

| `DiscoverFilters` field                         | Sent to API? | Mapping                                                                                  |
| ----------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `query`                                         | yes          | `query` (omitted if empty)                                                               |
| `titleKind`                                     | yes          | `kind` (`movie` \| `tv` \| `miniseries`)                                                 |
| `genres` (numeric ids)                          | yes          | comma-separated **names** via `/v1/facets` + `genreId` hash                              |
| `yearMin` / `yearMax`                           | yes          | same names                                                                               |
| `ratingMin`                                     | yes          | omitted if `0`                                                                           |
| `voteCountMin`                                  | yes          | `votesMin`; omitted if `0`                                                               |
| `runtimeMin` / `runtimeMax`                     | yes          | omitted if null                                                                          |
| `hideWatched` / `hideWatchlist`                 | yes          | `"true"` only when true                                                                  |
| `hideMissingPoster` / `hideMissingSynopsis`     | yes          | `"true"` only when true; hides `''` (TMDb has none), keeps `NULL` (not hydrated)         |
| `sortBy`                                        | yes          | see sort map                                                                             |
| `page`                                          | yes          | `page`; `includeTotal` is `"false"` when `page > 1` else `"true"`                        |
| `withoutGenres`                                 | **no**       | unused                                                                                   |
| `ratingMax`                                     | **no**       | type default `10`; `matchesRatingFilters` exists but is not on the discover path         |
| `languages`                                     | yes          | `language`, alias codes added; matches the original language (TMDb position 0)           |
| `excludeLanguages`                              | yes          | `withoutLanguage`, alias codes added; drops a title when any language matches            |
| `ageRatings`                                    | yes          | `certification`; each MPA choice expands to its equivalents (`shared/certifications.ts`) |
| `cast` / `directors` / `keywords` / `providers` | **no**       | IPC stubs return `[]`                                                                    |

**Always-on catalogue rule (not a UI toggle):** search `WHERE` excludes skipped titles. The `NOT EXISTS (… status = 'skipped')` subquery is omitted when there are zero skipped library rows.

```sql
NOT EXISTS (
  SELECT 1 FROM library_entries skipped
  WHERE skipped.title_id = t.id AND skipped.status = 'skipped'
)
```

Genre filter semantics: `EXISTS (… g.genre IN (…))` — **OR** across selected genres.

### 6.4 Sort mapping (desktop `sortBy` → API)

| UI `sortBy`                 | API `sort` | API `order` |
| --------------------------- | ---------- | ----------- |
| `match`                     | `votes`    | `desc`      |
| `vote_average.desc`         | `rating`   | `desc`      |
| `vote_count.desc`           | `votes`    | `desc`      |
| `popularity.desc`           | `votes`    | `desc`      |
| `primary_release_date.desc` | `year`     | `desc`      |
| `primary_release_date.asc`  | `year`     | `asc`       |
| default                     | `title`    | `asc`       |

SQL sort columns:

| API `sort`  | SQL                                  |
| ----------- | ------------------------------------ |
| `title`     | `t.title COLLATE NOCASE`             |
| `year`      | `t.year`                             |
| `rating`    | `t.imdb_rating`, then `t.imdb_votes` |
| `votes`     | `t.imdb_votes`                       |
| `updatedAt` | `t.updated_at`                       |

Tie-breaker always: `t.id ASC`. Order is `ASC` only when `query.order` uppercases to `"ASC"`; anything else is `DESC`.

### 6.5 Query construction (`buildWhere`)

1. If `query` trimmed matches `/^tt\d+$/i` → `t.id = @id` (lowercased). **No FTS.**
2. Else tokenize: strip `"*():^,-`, split on whitespace, strip non-letter/number per Unicode, drop empty. If any tokens remain, FTS5 `MATCH` `token1* AND token2* AND …` and `JOIN titles_fts f ON f.rowid = t.rowid`.
3. Optional genre IN-list EXISTS, exact `kind`, range filters on `year`, `imdb_rating`, `imdb_votes`, `runtime_minutes`.
4. Exclude skipped when any skipped library rows exist.
5. Optional hide watched / hide watchlist via NOT EXISTS.

### 6.6 Pagination and totals

- Offset = `(page - 1) * pageSize`.
- Count cache: no TTL; keyed by `{ revision, librarySkipRev, condition, params, fts }`. Invalidate on title reconcile / FTS bulk end / library skip upsert or delete (not on a timer).
- `includeTotal !== false` (desktop page 1): run COUNT unless cache hit.
- `includeTotal === false` (desktop page > 1): use cache if present; on cache miss still COUNT once and store it. If a future change skips COUNT, a full page must estimate `total >= offset + rows.length + 1` so clients can request the next page.

### 6.7 DTO mapping (`TitleDto` → `MovieSummary`)

`genreId(name)`: FNV-like hash — start `7`, for each lowercased char `hash = (hash * 31 + charCode) >>> 0`. Same helper hashes director and cast names to numeric ids for UI chips. Not TMDB ids; must use this algorithm or chips will not round-trip.

- `id` → `imdbId` lowercased
- `kind` → `titleKind` / `mediaType` (`mini` → miniseries, `tv`/`series` → tv, else movie)
- `synopsis` → `overview`
- `posterUrl` → `posterPath` (renderer later rewrites TMDB URLs through `GET /v1/media?src=`)
- `imdbRating` / `imdbVotes` → `voteAverage` / `voteCount` (`0` if null)
- `year` → `releaseDate` `${year}-01-01` when year present

### 6.8 Post-query steps (desktop main)

After a successful discover:

1. Discover itself requests no media. The renderer's visible-media hook sends the IMDb ids on screen to `POST /v1/catalog/fill` (through `catalog:fillMedia`), which hydrates up to 40 of them ahead of background work and answers with what it found.
2. If `sortBy === "match"` **and** taste profile `ratedCount >= 3`, re-sort the **current page** with `scoreTitle` / `sortMovies("match")` in `packages/core/src/ranking.ts`. Library and genre facets for match-sort are cached in desktop main until a library upsert/remove/clear. Do not reimplement ranking here. If `ratedCount < 3`, return API vote-desc order unchanged.

Network-down (`CatalogError.status === 0`) on discover returns empty `{ page: 1, totalPages: 0, totalResults: 0, results: [] }` instead of throwing.

### 6.9 For You title pool (not ranking)

`GET /v1/for-you/pool` returns `TitlePool` (`wire.ts`): every title with `imdb_votes >= 5000`, most-voted first, with only what the taste models read. Genres and people are listed once and titles refer to them by position; 24,000 titles make about 1.8 MB gzipped. The service builds it 250 titles at a time, yielding in between, and replaces it every 6 hours and when credits become ready. A timer does that (`PackedTitlePool`), starting when the service starts, so requests get the last copy instead of waiting for a new one; only a pool from before the credits is not served. Its `ETag` answers an unchanged `If-None-Match` with `304`.

The service does not know who asks, so the pool holds watched and skipped titles too. Each app learns taste from its library and a sample of the pool, ranks every pool title that is not watched or skipped, and shows the best 40. Desktop main keeps the pool in memory; Android keeps it on disk, so For You also works offline. An API without the route (`404`) makes For You ask for a server update.

#### Older apps

`GET /v1/for-you?limit=&genre=&director=&decade=` (limit default 80, max 120) returns `{ candidates }` for apps from before the pool, which rank them themselves. Those apps send up to 3 genres, 5 director names and 3 decades that the user's ratings favour. Each hint repeats its parameter (`director` never splits on commas). Candidates are the union, without duplicates, of up to three pools, each excluding watched and skipped titles:

1. **Popular:** `imdb_votes >= 5000`, ordered by `imdb_votes DESC, id`, `LIMIT limit`.
2. **Taste** (with `genre` or `decade`): `imdb_votes >= 5000`, `genre_mask` matching any genre, `year` inside any decade, ordered by `imdb_rating DESC, id`, `LIMIT limit`. It names every kind and `INDEXED BY titles_kind_votes_cover_idx`, so each kind reads one index range and never the table (about 5 ms on a 480k-title catalogue).
3. **Directors** (with `director`): names resolve to `nconst` through the credits of watched library titles, since names are not unique; then their directed titles with `imdb_votes >= 1000`, ordered by `imdb_votes DESC, id`, `LIMIT ceil(limit / 2)`.

Then `hydrateTitles`.

---

## 7. HTTP and IPC contracts

### 7.1 HTTP

Base: `http://127.0.0.1:3847`. v1 mounted at `/v1`.

Two listeners serve the same routes. The loopback listener (`PORT`) takes the service token, or nothing for a development API, and is the only one with `/v1/devices` and `/internal/shutdown`. The network listener (`RESCORE_REMOTE_PORT`, default 3848, `0` turns it off; `RESCORE_REMOTE_HOST` picks the interface) opens once a device is paired or a password is set, and admits only `Authorization: Bearer rsk_…` device keys. Its one open route is `POST /v1/sign-in`, which takes `{ password, name }` and answers `201` with a new `{ device, key }`, `403` for a wrong password, `404` while none is set and `429` after 5 failures from an address (50 in total) in 15 minutes. The password is stored as a scrypt hash in `password.json` beside `clients.json`. Keys are stored as SHA-256 hashes in `clients.json` beside `catalog.sqlite` (`RESCORE_CLIENTS_FILE` overrides) and are read again when that file changes. Refused requests are logged.

| Method   | Path              | Status                      | Request              | Response                                                                       |
| -------- | ----------------- | --------------------------- | -------------------- | ------------------------------------------------------------------------------ |
| `GET`    | `/v1/devices`     | 200                         | —                    | `{ data: [{ id, name, createdAt }], remote: { port, listening, urls } }`       |
| `POST`   | `/v1/devices`     | 201 / 400 / 409             | `{ name }` 1–60      | `{ data: { device, key }, remote }`; the key is shown once; opens the listener |
| `DELETE` | `/v1/devices/:id` | 204 / 404                   | uuid                 | empty                                                                          |
| `POST`   | `/v1/sign-in`     | 201 / 400 / 403 / 404 / 429 | `{ password, name }` | `{ device, key }`; network listener only, needs no key                         |

**Sync.** Every library change takes the next revision (`catalog_meta.syncRevision`); triggers on `library_entries` stamp it and leave a row in `library_tombstones` for each removal, including entries a title's removal cascades away. `edited_at` is when the user made the edit: library `PUT` and `DELETE` (and `DELETE /v1/library`) take an optional `editedAt` (body, or query for deletes), default now, never later than now. An edit older than the entry's last edit, or than the title's removal, gets `409` with a `SyncConflict` body holding what the catalogue has. Clearing removes only entries edited no later than the clear. Tombstones older than 180 days are pruned at startup; a client behind the newest pruned one gets `reset`. Shapes are in `packages/core/src/wire.ts`.

**Watchlist date.** `watchlisted_at` is when a title joined the watchlist. The API sets it when an entry's status becomes `watchlist` and keeps it when the title is watched. `PUT` takes an optional `watchlistedAt` for what the API cannot know: undoing a removal, or a phone that went from watchlist to watched while offline. Entries from before the column got the date of their last edit.

| Method | Path                   | Status          | Request                               | Response                                                                                      |
| ------ | ---------------------- | --------------- | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET`  | `/v1/sync`             | 200 / 400       | `since` revision, default 0           | `SyncResponse`: `catalogId`, `revision`, `reset`, changed `library`, `deleted`, `preferences` |
| `GET`  | `/v1/sync/events`      | 200 SSE         | —                                     | `event: sync` with `{ revision }` on connect and after each burst of changes (250 ms)         |
| `GET`  | `/v1/preferences`      | 200             | —                                     | `{ data: PreferenceDto[] }`                                                                   |
| `PUT`  | `/v1/preferences/:key` | 200 / 400 / 409 | `{ value, editedAt? }`; `rankingMode` | `{ data: PreferenceDto }`                                                                     |

| Method   | Path                         | Status                | Request                                                                         | Response                                                                                                                                                                                                                                                                                                                                                           |
| -------- | ---------------------------- | --------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`    | `/health`                    | 200                   | —                                                                               | `HealthResponse` below                                                                                                                                                                                                                                                                                                                                             |
| `GET`    | `/v1/titles`                 | 200 / 400             | `listQuery`                                                                     | `TitleListResponse`                                                                                                                                                                                                                                                                                                                                                |
| `GET`    | `/v1/titles/:id`             | 200 / 404             | `tt` id                                                                         | `{ data: TitleDto }`; pending raw TMDb columns are hydrated before the response. Completed empty-string misses are not retried.                                                                                                                                                                                                                                    |
| `GET`    | `/v1/titles/:id/reviews`     | 200 / 404 / 502       | `tt` id                                                                         | `{ data: TitleReviews }`: TMDb score and votes, plus up to 60 user reviews newest first. Served from `title_reviews` while under 7 days old, else fetched from TMDb (`/find` once, then `/movie/{id}` or `/tv/{id}` with `append_to_response=reviews` and up to two more review pages). A failed refresh answers with the older copy; 502 only when there is none. |
| `GET`    | `/v1/facets`                 | 200                   | —                                                                               | `FacetsResponse`. Cached in memory until titles are inserted or deleted. Genres: `GROUP BY genre ORDER BY count DESC, genre`. Kinds: `GROUP BY kind ORDER BY count DESC, kind`. Years: `min(year)`, `max(year)`.                                                                                                                                                   |
| `GET`    | `/v1/for-you`                | 200                   | `limit` 1–120 default 80; optional `genre` (6), `director` (6), `decade` (5)    | `ForYouResponse`                                                                                                                                                                                                                                                                                                                                                   |
| `GET`    | `/v1/for-you/pool`           | 200 / 304             | —                                                                               | `TitlePool`, gzipped, with an `ETag` (§6.9)                                                                                                                                                                                                                                                                                                                        |
| `GET`    | `/v1/media?src=`             | 200 / 400 / 404 / 502 | https URL on `image.tmdb.org` \| `media.themoviedb.org` \| `www.themoviedb.org` | stream/pipe image bytes (`createReadStream` / `pipeline`), disk cache under `POSTER_CACHE_DIR/{size}/{sha1}{ext}`                                                                                                                                                                                                                                                  |
| `GET`    | `/v1/library`                | 200                   | optional `status`                                                               | `{ data: LibraryEntryDto[] }` newest `updated_at` first                                                                                                                                                                                                                                                                                                            |
| `PUT`    | `/v1/library/:id`            | 200 / 404             | `{ status, personalRating?, note? }`                                            | `{ data: LibraryEntryDto }`. If `status==="watched"` and `personalRating` is provided it must not be `null`.                                                                                                                                                                                                                                                       |
| `DELETE` | `/v1/library/:id`            | 204 / 404             | —                                                                               | empty                                                                                                                                                                                                                                                                                                                                                              |
| `POST`   | `/v1/catalog/rebuild`        | 202 / 409             | `{ force?: boolean }`                                                           | `{ ok: true, ...catalogStatus() }`. Always starts `ensureCatalog({ force: true })` if not already building. Then ratings sync **without** force (skip persist if the file is fresh) + poster enrichment.                                                                                                                                                           |
| `POST`   | `/v1/catalog/fill`           | 200                   | `{ ids }` (max 40)                                                              | `{ data: [{ id, synopsis, posterUrl, certification, hydrationComplete }] }`. Hydrates each id ahead of background work and waits for it.                                                                                                                                                                                                                           |
| `POST`   | `/v1/catalog/enrich-posters` | 202                   | optional `ids` (max 400)                                                        | `{ ok: true, running }`. Queues every listed id as background hydration and returns at once. Ids already hydrated are skipped. Not called by the desktop app.                                                                                                                                                                                                      |
| `POST`   | `/v1/imports/catalog`        | 201 / 400             | manifest below                                                                  | `{ data: ImportStatusDto }`. Completes synchronously. Duplicate ids rejected.                                                                                                                                                                                                                                                                                      |
| `GET`    | `/v1/imports/:id`            | 200 / 404             | UUID                                                                            | `{ data: ImportStatusDto }`                                                                                                                                                                                                                                                                                                                                        |
| `POST`   | `/ratings`                   | 200 / 400 / 503       | `{ ids: tt[] }` max 200                                                         | `{ syncedAt, ratings }` from `RatingsStore`                                                                                                                                                                                                                                                                                                                        |
| `POST`   | `/sync`                      | 200                   | —                                                                               | force ratings file refresh `{ ok, ready, syncedAt, titleCount }`                                                                                                                                                                                                                                                                                                   |

**`listQuery` (GET `/v1/titles`):**

| Param                                       | Constraint                                                           | Default                     |
| ------------------------------------------- | -------------------------------------------------------------------- | --------------------------- |
| `page`                                      | int 1–100000                                                         | 1                           |
| `pageSize`                                  | int 1–100                                                            | 25                          |
| `limit`                                     | int 1–100                                                            | overrides `pageSize` if set |
| `sort`                                      | `title\|year\|rating\|votes\|updatedAt`                              | `title`                     |
| `order`                                     | `asc\|desc`                                                          | `asc`                       |
| `query`                                     | trim, 1–200 chars                                                    | omitted                     |
| `genre`                                     | string or array, split commas, max 30 names × 60 chars               | → `genres`                  |
| `language`                                  | ISO codes, split commas, max 400; original language                  | → `languages`               |
| `withoutLanguage`                           | ISO codes, split commas, max 400; any title language                 | → `withoutLanguages`        |
| `certification`                             | age ratings, split commas, max 400; spaces, hyphens and case ignored | → `certifications`          |
| `kind`                                      | 1–40 chars                                                           | omitted                     |
| `yearMin` / `yearMax`                       | int 1870–3000; min ≤ max                                             | omitted                     |
| `ratingMin`                                 | 0–10                                                                 | omitted                     |
| `votesMin`                                  | 0–2_000_000_000                                                      | omitted                     |
| `runtimeMin` / `runtimeMax`                 | 1–2000                                                               | omitted                     |
| `hideWatched` / `hideWatchlist`             | `"true"` / `"false"`                                                 | omitted                     |
| `hideMissingPoster` / `hideMissingSynopsis` | `"true"` / `"false"`; drop only `''` media                           | omitted                     |
| `includeTotal`                              | `"true"` / `"false"`                                                 | true                        |

**HealthResponse:**

```typescript
{
  ok: true,
  ready: titleCount > 0 && !building && phase !== "error",
  building: phase === "building",
  catalogPhase: "idle" | "building" | "ready" | "error",
  catalogMessage: string,
  catalogError: string | null,
  catalogDownload: {
    file: string,
    fileIndex: number,
    fileCount: number,
    receivedBytes: number,
    totalBytes: number | null
  } | null,
  syncedAt: string | null,
  titleCount: number,
  ratingsCount: number,
  catalogBuiltAt: string | null,
  catalogRevision: string | null,
  titlesReady: boolean,
  creditsReady: boolean,
  serverWarnings: Array<{ code: string, message: string }>
}
```

`titlesReady` = `titleCount > 0 && Boolean(builtAt)`. `creditsReady` = meta flag `creditsReady=1` **or** any `title_people` row exists.

`serverWarnings` (`apps/api/src/services/server-warnings.ts`) lists failures that leave the API answering, re-read at most once a minute, and is empty when all is well:

- `backup-stale`: no `library-*.sql.gz` in `<data>/backups` newer than 2 days. Only when that folder exists, so the PC's service never reports it.
- `disk-low`: the data folder's disk is over 85% full.
- `unexpected-restarts`: under systemd (`INVOCATION_ID`), a start in the last 24 hours that found the previous run's `<data>/running` marker, which a graceful shutdown removes. The times are kept in `<data>/unexpected-restarts.json`.

**Licensed manifest:**

```json
{
  "version": 1,
  "titles": [
    {
      "id": "tt0111161",
      "title": "The Shawshank Redemption",
      "kind": "movie",
      "year": 1994,
      "runtimeMinutes": 142,
      "genres": ["Drama"],
      "directors": ["Frank Darabont"],
      "cast": ["Tim Robbins", "Morgan Freeman"]
    }
  ]
}
```

Optional per title: `originalTitle`, `synopsis`, `posterUrl` (URL). Upsert replaces metadata/genres/cast/directors for each id; does not delete unspecified titles. IMDb ratings applied from `RatingsStore` after upsert (`imdbRating`/`imdbVotes` on the upsert SQL are written null then filled from the store).

### 7.2 Desktop IPC (cataloguing)

Invoke (renderer → main):

| Channel                  | Preload                | Handler                                          |
| ------------------------ | ---------------------- | ------------------------------------------------ |
| `catalog:configured`     | `configured()`         | `GET /health` → `ready`                          |
| `catalog:status`         | `catalogStatus()`      | runtime snapshot                                 |
| `catalog:retry`          | `retryCatalog()`       | restart bootstrap                                |
| `catalog:rebuild`        | `rebuildCatalog()`     | `POST /v1/catalog/rebuild` `{ force: true }`     |
| `catalog:genres`         | `genres()`             | `GET /v1/facets` → `{ id: genreId(name), name }` |
| `catalog:discover`       | `discover(filters)`    | section 6                                        |
| `catalog:title`          | `movie(id)`            | `GET /v1/titles/:id`                             |
| `catalog:reviews`        | `reviews(id)`          | `GET /v1/titles/:id/reviews`                     |
| `catalog:providers`      | `providers()`          | **stub `[]`**                                    |
| `catalog:searchKeywords` | `searchKeywords()`     | **stub `[]`**                                    |
| `library:list`           | `listLibrary()`        | `GET /v1/library`                                |
| `library:upsert`         | `upsertLibrary()`      | `PUT /v1/library/:id`                            |
| `library:remove`         | `removeLibrary()`      | `DELETE /v1/library/:id`                         |
| `imdb:authStatus`        | `imdbAuthStatus()`     | stored IMDb email; whether a password is saved   |
| `imdb:setCredentials`    | `setImdbCredentials()` | main-process IMDb email/password store           |
| `imdb:importWatched`     | `importImdbWatched()`  | scrape Check-ins, `PUT` watched, no score        |
| `catalog:signIn`         | `signIn()`             | `POST /v1/sign-in` on a remote catalogue         |
| `devices:list`           | `devices.list()`       | `GET /v1/devices` on this PC's catalogue         |
| `devices:pair`           | `devices.pair()`       | `POST /v1/devices`                               |
| `devices:revoke`         | `devices.revoke()`     | `DELETE /v1/devices/:id`                         |

Push (main → renderer): `catalog:status` with `CatalogStatus`; `library:changed` with `LibraryEntry[]` after another device changes the library. Desktop main follows `GET /v1/sync/events` while the catalogue is online, local or remote (`library-sync.ts`), refetches the library once per new revision, and pushes it only when it differs from what the renderer last received. The ranking mode is shared through `rankingMode` in `/v1/preferences`: on each new revision and after a change in Settings, desktop compares its choice (`rankingModeEditedAt`) with the catalogue's, adopts the newer one (pushing `settings:changed`) or sends its own; an API without the route (404) leaves the local choice. Theme, accent and Discover filters stay per device. Desktop library writes send `editedAt`; a 409 leaves the newer edit in place and the write returns the current library.

Runtime poll: `POLL_MS = 250`, start timeout `30_000`. Rebuild 409 is treated as already in progress, not an error.

### 7.3 CLI (catalogue)

| Command                           | Effect                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `npm run dev -w apps/api`                 | API with `tsx watch`                                                                                                           |
| `npm run clients -w @rescore/api` | `password [off]`, `list`, `add <name>`, `revoke <name or id>` device keys in the data directory; for an API no desktop manages |
| `npm test`                        | `@imdbrain/api` tests including `catalog.test.ts`                                                                              |

### TMDb multi-key operation

TMDb v3 keys are baked into the API build from gitignored
`apps/api/src/tmdb-keys.local.ts`. Changing that file requires rebuilding or
restarting the API. A restart does not remove the SQLite catalogue, so
committed media stays complete and uncommitted titles resume as pending.

Only one API process may own a catalogue. It coordinates all configured keys
through one pending-title queue and serializes SQLite writes. Do not run
a second API against the same database while the desktop
API is hydrating it.

---

## 8. Invariants and parity checklist

Behavioral tests in `apps/api/src/catalog/catalog.test.ts` plus live query/build rules. A parity implementation must satisfy all of these.

1. **Titles ready without credits.** After inserting titles and `setCatalogMeta({ builtAt, revision, source })`, `titlesReady() === true` and `creditsReady() === false` until people exist or the credits flag is set.
2. **Batch SQL hydration.** `listTitles` attaches genres (alphabetical from `ORDER BY genre`) and people (`ORDER BY role, position`, bucketed into `directors` / `cast`).
3. **Rating sort uses displayed IMDb rating then votes.** An 8.5 title with 580_000 votes ranks above an 8.3 title with 1_700_000 votes when `sort=rating&order=desc`.
4. **FTS prefix.** Query `"matr"` matches title `"The Matrix"` and not unrelated titles.
5. **Exact IMDb id.** Query `"tt0133093"` uses `t.id` equality, not FTS.
6. **`includeTotal: false` still pages.** A full page estimates `total >= actual` so clients can request the next page.
7. **For You never shows watched or skipped titles.** The apps drop them from the pool; `/v1/for-you` excludes them itself: `imdb_votes >= 5000`, or `1000` for a liked director; watchlist titles may still appear; watched/skipped must not.
8. **Skipped titles never appear in `/v1/titles` search**, even if `hideWatched`/`hideWatchlist` are unset.
9. **Reconcile preserves library and media** for surviving title ids: upsert-if-changed never overwrites `poster_url`/`synopsis`; `DELETE … NOT IN ingest_seen` drops gone ids (FK CASCADE). Survivors keep the same `rowid`. Wipe-rebuild and JS library/media snapshots are not used.
10. **Ratings-only sync does not insert titles.** Unchanged rating/votes pairs produce `0` SQLite `changes`.
11. **TMDB miss vs pending:** `NULL` = not looked up; `''` = looked up, none found; do not retry `''`. `updatePosterUrls` writes only when the column is currently `NULL`.
12. **Dump reuse** skips gzip re-download when HEAD/ETag/size/gzip checks match. Unchanged dump fingerprints skip TSV parse. `--force` re-downloads then reconciles.
13. **IDs lowercased** at ingest, import, library, and query.
14. **Genre chips** round-trip only if desktop uses `genreId(name)` as specified.
15. **Credits caps:** ≤4 directors, ≤8 unique cast nconsts per title; unresolved nconsts omitted (no empty names). Known nconsts are not re-read from `name.basics`.
16. **Health `ready`** is true when titles exist and phase is not `error`, including dump checks against an already-usable catalogue. It is false during a first build (`building` and not `titlesReady`) or `error`.
17. **Missing TMDB key** logs once per process that new poster lookups are skipped; existing `poster_url` values still render via `/v1/media`.
18. **CORS** rejects non-localhost browser origins.
19. **People storage is `nconst`**, not display-name PKs. `TitleDto.directors` / `cast` are still **names** via `hydrateTitles` JOIN. There are no `nm` ids in API responses.

---

## 9. Explicit non-goals and stubs

Do **not** implement these as working catalogue features. They exist as TypeScript fields or IPC handlers that return empty.

- `catalog:providers`, `catalog:searchKeywords` → `[]`
- People search (`GET /v1/people`) and the `director` / `cast` title filters: removed, with the `people_name_idx` index only they read
- Discover fields `withoutGenres`, `cast`, `directors`, `keywords`, `providers`, `ratingMax` are not query parameters
- Separate people / keyword / watch-provider indexes
- Desktop-direct TMDB or IMDb HTTP
- Ranking algorithm, ranking modes, For You insight text, IMDb CSV import UI
- Search history is persisted in desktop `userData` (`rescore.json`) via IPC, not in this catalogue API
- `movieMeta` IPC (exists; Discover does not call it for catalogue search)
- Vendor-specific licensed bundle formats other than the version-1 JSON manifest above

Rebuilding this system with feature parity means matching sections 4–8, including constants, SQL semantics, and the Electron mapping in section 6. Ranking may differ without violating this spec, except that `sortBy === "match"` with fewer than 3 rated titles must leave API vote-desc order unchanged, and with 3 or more must re-rank the current page in the desktop main process rather than in SQLite.
