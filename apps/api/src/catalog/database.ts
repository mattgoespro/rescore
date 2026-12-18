import { acquireCatalogOwnership } from "../services/catalog-ownership.js";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  FacetsResponse,
  ImportStatusDto,
  LibraryEntryDto,
  LibraryStatus,
  TitleDto,
  TitleListResponse,
} from "../catalog-types.js";
import { normalizeLanguageCodes } from "./languages.js";
import {
  invalidateQueryCache,
  invalidateCountCache,
  queryCache,
  type TmdbCoverage,
} from "./query-cache.js";
import {
  flagIsSet,
  getMetaValue,
  readCatalogMeta,
  readiness,
  setFlag,
  setMetaValue,
  writeCatalogMeta,
} from "./meta.js";
import { now } from "./now.js";
import {
  editTime,
  newerLibraryEdit,
  pruneTombstones,
  readPreferences,
  readSyncDelta,
  stampTombstones,
  SyncConflictError,
  syncRevision,
  writePreference,
  type SharedPreferenceKey,
} from "./sync.js";
import type {
  PreferenceDto,
  SyncResponse,
  TitlePool,
} from "@rescore/core/wire";
import type { SetupTimings } from "../types.js";
import {
  facets,
  listForYouCandidates,
  libraryEntriesFromWrites,
  listLibrary,
  listTitles,
  titleById,
} from "./query.js";
import {
  abortTitleIngest,
  beginBulkLoad,
  endBulkLoad,
  finishCreditsRebuild,
  finishTitleIngest,
  insertPeople,
  insertTitleRows,
  queueAnalyze,
  startCreditsRebuild,
  startTitleIngest,
  titleIdSet,
  creditSignatureReader,
  existingPeopleNames,
  replaceTitleCredits,
  upsertRatingsChunked,
  upsertRatingsFromFile,
  upsertRatingsSync,
  upsertTitleRows,
} from "./rebuild.js";
import { readReviews, writeReviews, type StoredReviews } from "./reviews.js";
import { applyMigrations, TMDB_HYDRATION_PENDING_SQL } from "./schema.js";
import {
  personKey,
  type CatalogMeta,
  type CatalogPersonRow,
  type CatalogReadiness,
  type CatalogTitleInput,
  type CatalogTitleRow,
  type ForYouHints,
  type HydrationStats,
  type TitleQuery,
} from "./types.js";
import { buildTitlePool } from "./title-pool.js";
import { mediaWorkQueue } from "./work-queue.js";

type LibraryWriteRow = {
  title_id: string;
  status: LibraryStatus;
  personal_rating: number | null;
  rated_at: string | null;
  note: string | null;
  updated_at: string;
  revision: number;
  edited_at: string | null;
  watchlisted_at: string | null;
};

const NO_TIMINGS: SetupTimings = {
  downloadBytesPerSecond: null,
  downloadBytes: null,
  indexSeconds: null,
};

export class CatalogDatabase {
  private readonly db: Database.Database;
  private readonly releaseOwnership: () => void;
  private ingestBulk = false;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.releaseOwnership = acquireCatalogOwnership(path);
    let opened: Database.Database | undefined;
    try {
      this.db = opened = new Database(path);
      this.db.pragma("foreign_keys = ON");
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("busy_timeout = 15000");
      // SQLite's default 2 MB cache holds little of a catalogue near 800 MB;
      // For You's index ranges were read again on every request. 64 MB is a
      // ceiling the cache grows into, not an allocation.
      this.db.pragma("cache_size = -65536");
      applyMigrations(this.db);
    } catch (error) {
      opened?.close();
      this.releaseOwnership();
      throw error;
    }
  }

  upsertTitles(titles: CatalogTitleInput[]): number {
    const upsert = this.db
      .prepare(`INSERT INTO titles(id,title,original_title,kind,year,runtime_minutes,synopsis,poster_url,imdb_rating,imdb_votes,updated_at)
      VALUES (@id,@title,@originalTitle,@kind,@year,@runtimeMinutes,@synopsis,@posterUrl,@imdbRating,@imdbVotes,@updatedAt)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title,original_title=excluded.original_title,kind=excluded.kind,year=excluded.year,runtime_minutes=excluded.runtime_minutes,synopsis=excluded.synopsis,poster_url=excluded.poster_url,updated_at=excluded.updated_at`);
    const clearGenres = this.db.prepare(
      "DELETE FROM title_genres WHERE title_id = ?",
    );
    const addGenre = this.db.prepare(
      "INSERT OR IGNORE INTO title_genres(title_id, genre) VALUES (?, ?)",
    );
    const clearPeople = this.db.prepare(
      "DELETE FROM title_people WHERE title_id = ?",
    );
    const upsertPerson = this.db.prepare(
      "INSERT INTO people(nconst, name) VALUES (?, ?) ON CONFLICT(nconst) DO UPDATE SET name=excluded.name",
    );
    const addPerson = this.db.prepare(
      "INSERT OR IGNORE INTO title_people(title_id, nconst, role, position) VALUES (?, ?, ?, ?)",
    );
    this.db.transaction((items: CatalogTitleInput[]) => {
      for (const input of items) {
        upsert.run({
          ...input,
          originalTitle: input.originalTitle ?? null,
          kind: input.kind ?? "movie",
          year: input.year ?? null,
          runtimeMinutes: input.runtimeMinutes ?? null,
          synopsis: input.synopsis ?? null,
          posterUrl: input.posterUrl ?? null,
          imdbRating: null,
          imdbVotes: null,
          updatedAt: now(),
        });
        clearGenres.run(input.id);
        for (const genre of input.genres ?? []) addGenre.run(input.id, genre);
        clearPeople.run(input.id);
        for (const [position, name] of (input.directors ?? []).entries()) {
          const nconst = personKey(name);
          upsertPerson.run(nconst, name);
          addPerson.run(input.id, nconst, "director", position);
        }
        for (const [position, name] of (input.cast ?? []).entries()) {
          const nconst = personKey(name);
          upsertPerson.run(nconst, name);
          addPerson.run(input.id, nconst, "cast", position);
        }
      }
    })(titles);
    invalidateQueryCache(this.db);
    invalidateCountCache(this.db);
    return titles.length;
  }

  upsertRatings(
    ratings: Map<string, { rating: number; votes: number }>,
  ): number {
    if (ratings.size <= 5_000) return upsertRatingsSync(this.db, ratings);
    void upsertRatingsChunked(this.db, ratings);
    return ratings.size;
  }

  upsertRatingsChunked(
    ratings: Map<string, { rating: number; votes: number }>,
  ): Promise<number> {
    return upsertRatingsChunked(this.db, ratings);
  }

  ratings(
    ids: string[],
  ): Record<string, { rating: number; votes: number } | null> {
    const select = this.db.prepare(
      "SELECT imdb_rating, imdb_votes FROM titles WHERE id = ?",
    );
    return Object.fromEntries(
      ids.map((id) => {
        const row = select.get(id.toLowerCase()) as
          { imdb_rating: number | null; imdb_votes: number | null } | undefined;
        return [
          id,
          row?.imdb_rating == null || row.imdb_votes == null
            ? null
            : { rating: row.imdb_rating, votes: row.imdb_votes },
        ];
      }),
    );
  }

  listTitles(query: TitleQuery): TitleListResponse {
    return listTitles(this.db, query);
  }

  title(id: string): TitleDto | null {
    return titleById(this.db, id);
  }

  /**
   * How many titles have each kind of TMDb metadata. Counting reads every
   * title, which held the service's only thread for over a second each time
   * hydration reported, so it is counted once and `updatePosterUrls` keeps it
   * current. A title insert or delete drops it and the next read counts again.
   */
  tmdbCoverage(): TmdbCoverage {
    const cache = queryCache(this.db);
    cache.coverage ??= this.readTmdbCoverage();
    return { ...cache.coverage };
  }

  private readTmdbCoverage(): TmdbCoverage {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN poster_url IS NOT NULL AND poster_url != '' THEN 1 ELSE 0 END) AS posters,
           SUM(CASE WHEN synopsis IS NOT NULL AND synopsis != '' THEN 1 ELSE 0 END) AS synopses,
           SUM(CASE WHEN certification IS NOT NULL AND certification != '' THEN 1 ELSE 0 END) AS certifications
         FROM titles`,
      )
      .get() as {
      total: number;
      posters: number | null;
      synopses: number | null;
      certifications: number | null;
    };
    return {
      total: row.total,
      posters: row.posters ?? 0,
      synopses: row.synopses ?? 0,
      certifications: row.certifications ?? 0,
    };
  }

  titleNeedsLanguages(id: string): boolean {
    const row = this.db
      .prepare("SELECT languages_checked AS checked FROM titles WHERE id = ?")
      .get(id.toLowerCase()) as { checked: number } | undefined;
    return row?.checked !== 1;
  }

  titleNeedsMedia(id: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS pending FROM titles
         WHERE id = ? AND (${TMDB_HYDRATION_PENDING_SQL})`,
      )
      .get(id.toLowerCase());
    return Boolean(row);
  }

  /** The TMDb reviews last fetched for a title, however old. */
  storedReviews(id: string): StoredReviews | null {
    return readReviews(this.db, id);
  }

  storeReviews(reviews: StoredReviews): void {
    writeReviews(this.db, reviews);
  }

  /** How a person would name the title, such as `"Heat" (1995)`, for log lines. */
  titleLabel(id: string): string | null {
    const row = this.db
      .prepare("SELECT title, year FROM titles WHERE id = ?")
      .get(id.toLowerCase()) as
      { title: string; year: number | null } | undefined;
    if (!row) return null;
    return row.year ? `"${row.title}" (${row.year})` : `"${row.title}"`;
  }

  mediaFor(ids: string[]): Array<{
    id: string;
    kind: string;
    posterUrl: string | null;
    synopsis: string | null;
    certification: string | null;
  }> {
    const wanted = [...new Set(ids.map((id) => id.toLowerCase()))].filter(
      Boolean,
    );
    if (!wanted.length) return [];
    const placeholders = wanted.map(() => "?").join(",");
    return this.db
      .prepare(
        `SELECT id, kind, poster_url AS posterUrl, synopsis, certification
         FROM titles WHERE id IN (${placeholders})`,
      )
      .all(...wanted) as Array<{
      id: string;
      kind: string;
      posterUrl: string | null;
      synopsis: string | null;
      certification: string | null;
    }>;
  }

  facets(): FacetsResponse {
    return facets(this.db);
  }

  listLibrary(status?: LibraryStatus): LibraryEntryDto[] {
    return listLibrary(this.db, status);
  }

  /** Every title For You may recommend, for clients to score. */
  titlePool(): Promise<TitlePool> {
    return buildTitlePool(this.db);
  }

  listForYouCandidates(limit: number, hints?: ForYouHints): TitleDto[] {
    return listForYouCandidates(this.db, limit, hints);
  }

  /**
   * Saves a library entry as edited at `editedAt` (now when absent). An edit
   * older than the entry's last one, or than the title's removal, throws
   * SyncConflictError carrying what the catalogue holds instead.
   */
  saveLibrary(
    id: string,
    status: LibraryStatus,
    personalRating: number | null | undefined,
    note: string | null,
    ratedAt?: string,
    editedAt?: string,
    /** When it joined the watchlist, as when a removal is undone. */
    watchlistedAt?: string,
  ): LibraryEntryDto | null {
    const titleId = id.toLowerCase();
    const edited = editTime(editedAt);
    const saved = this.db.transaction(() => {
      const exists = this.db
        .prepare("SELECT 1 AS found FROM titles WHERE id = ?")
        .get(titleId);
      if (!exists) return false;
      this.refuseOlderEdit(titleId, edited);
      const updatedAt = now();
      this.db
        .prepare(
          `INSERT INTO library_entries(title_id,status,personal_rating,note,updated_at,rated_at,edited_at,watchlisted_at)
           VALUES(@id,@status,@rating,@note,@updatedAt,@initialRatedAt,@editedAt,
             COALESCE(@watchlistedAt, CASE WHEN @status = 'watchlist' THEN @editedAt END))
           ON CONFLICT(title_id) DO UPDATE SET status=excluded.status,
             personal_rating=CASE WHEN @hasRating THEN excluded.personal_rating ELSE library_entries.personal_rating END,
             rated_at=CASE WHEN @ratedAt IS NOT NULL THEN @ratedAt
               WHEN @hasRating AND library_entries.personal_rating IS NOT excluded.personal_rating THEN excluded.rated_at
               ELSE library_entries.rated_at END,
             watchlisted_at=CASE WHEN @watchlistedAt IS NOT NULL THEN @watchlistedAt
               WHEN excluded.status = 'watchlist' AND library_entries.status != 'watchlist' THEN excluded.edited_at
               ELSE library_entries.watchlisted_at END,
             note=excluded.note,updated_at=excluded.updated_at,edited_at=excluded.edited_at`,
        )
        .run({
          id: titleId,
          status,
          rating: personalRating ?? null,
          note,
          updatedAt,
          editedAt: edited,
          initialRatedAt:
            ratedAt ?? (personalRating != null ? updatedAt : null),
          ratedAt: ratedAt ?? null,
          watchlistedAt: watchlistedAt ?? null,
          hasRating: personalRating !== undefined ? 1 : 0,
        });
      return true;
    })();
    if (!saved) return null;
    invalidateCountCache(this.db);
    return this.libraryEntries([titleId])[0] ?? null;
  }

  /**
   * Removes a library entry edited at `editedAt` (now when absent). A removal
   * older than the entry's last edit throws SyncConflictError.
   */
  deleteLibrary(id: string, editedAt?: string): LibraryEntryDto | null {
    const titleId = id.toLowerCase();
    const edited = editTime(editedAt);
    const removed = this.db.transaction(() => {
      const before = this.libraryEntries([titleId])[0] ?? null;
      if (!before) return null;
      this.refuseOlderEdit(titleId, edited);
      this.db
        .prepare("DELETE FROM library_entries WHERE title_id = ?")
        .run(titleId);
      stampTombstones(this.db, [titleId], edited);
      return before;
    })();
    if (removed) invalidateCountCache(this.db);
    return removed;
  }

  /**
   * Removes every entry last edited no later than `editedAt` (now when
   * absent); entries another device edited afterwards stay.
   */
  clearLibrary(editedAt?: string): LibraryEntryDto[] {
    const edited = editTime(editedAt);
    const removed = this.db.transaction(() => {
      const ids = (
        this.db
          .prepare(
            "SELECT title_id FROM library_entries WHERE COALESCE(edited_at, updated_at) <= ?",
          )
          .all(edited) as Array<{ title_id: string }>
      ).map((row) => row.title_id);
      if (!ids.length) return [];
      const before = this.libraryEntries(ids);
      const remove = this.db.prepare(
        "DELETE FROM library_entries WHERE title_id = ?",
      );
      for (const id of ids) remove.run(id);
      stampTombstones(this.db, ids, edited);
      return before;
    })();
    if (removed.length) invalidateCountCache(this.db);
    return removed;
  }

  private refuseOlderEdit(titleId: string, editedAt: string): void {
    const newer = newerLibraryEdit(this.db, titleId, editedAt);
    if (!newer) return;
    if (newer.kind === "entry")
      throw new SyncConflictError({
        kind: "entry",
        entry: this.libraryEntries([titleId])[0] ?? null,
      });
    throw new SyncConflictError({
      kind: "deleted",
      id: titleId,
      revision: newer.revision,
      editedAt: newer.editedAt,
    });
  }

  /** The library entries for these titles, or every entry for null. */
  private libraryEntries(ids: string[] | null): LibraryEntryDto[] {
    if (!ids) return listLibrary(this.db);
    const rows = ids.length
      ? (this.db
          .prepare(
            `SELECT title_id, status, personal_rating, note, updated_at, rated_at, revision, edited_at, watchlisted_at
             FROM library_entries WHERE title_id IN (${ids.map(() => "?").join(",")})
             ORDER BY revision`,
          )
          .all(...ids) as LibraryWriteRow[])
      : [];
    return libraryEntriesFromWrites(this.db, rows);
  }

  /** What changed after revision `since`; see readSyncDelta. */
  syncDelta(since: number): SyncResponse {
    return readSyncDelta(this.db, since, (ids) => this.libraryEntries(ids));
  }

  syncRevision(): number {
    return syncRevision(this.db);
  }

  preferences(): PreferenceDto[] {
    return readPreferences(this.db);
  }

  setPreference(
    key: SharedPreferenceKey,
    value: string,
    editedAt?: string,
  ): PreferenceDto {
    return writePreference(this.db, key, value, editTime(editedAt));
  }

  /** Drops tombstones past retention; returns how many went. */
  pruneTombstones(cutoff?: string): number {
    return pruneTombstones(this.db, cutoff);
  }

  createImport(id: string, kind: ImportStatusDto["kind"]): void {
    this.db
      .prepare(
        "INSERT INTO imports(id,kind,status,started_at) VALUES(?,?,'running',?)",
      )
      .run(id, kind, now());
  }

  finishImport(
    id: string,
    status: ImportStatusDto["status"],
    importedTitles: number,
    message: string | null = null,
  ): void {
    this.db
      .prepare(
        "UPDATE imports SET status=?,finished_at=?,imported_titles=?,message=? WHERE id=?",
      )
      .run(status, now(), importedTitles, message, id);
  }

  importStatus(id: string): ImportStatusDto | null {
    const row = this.db
      .prepare("SELECT * FROM imports WHERE id = ?")
      .get(id) as
      | {
          id: string;
          kind: ImportStatusDto["kind"];
          status: ImportStatusDto["status"];
          started_at: string;
          finished_at: string | null;
          imported_titles: number;
          message: string | null;
        }
      | undefined;
    return row
      ? {
          id: row.id,
          kind: row.kind,
          status: row.status,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
          importedTitles: row.imported_titles,
          message: row.message,
        }
      : null;
  }

  titleCount(): number {
    return (
      this.db.prepare("SELECT count(*) AS count FROM titles").get() as {
        count: number;
      }
    ).count;
  }

  hydrationStats(): HydrationStats {
    // Two counts, not one CASE over every row: the pending count matches the
    // partial index's predicate exactly, so it reads only that index. The
    // index is named because ANALYZE taken while every title was pending
    // records it as covering the whole table; the planner then scanned every
    // title instead, over a second on the service, three times per batch.
    const total = Number(
      (
        this.db.prepare("SELECT count(*) AS count FROM titles").get() as {
          count: number;
        }
      ).count,
    );
    const pending = Number(
      (
        this.db
          .prepare(
            `SELECT count(*) AS count FROM titles INDEXED BY titles_tmdb_pending_idx WHERE ${TMDB_HYDRATION_PENDING_SQL}`,
          )
          .get() as { count: number }
      ).count,
    );
    return {
      total,
      processed: total - pending,
      pending,
      complete: pending === 0,
    };
  }

  listTitlesNeedingPosters(
    limit = 400,
    priorityIds: string[] = [],
    fillRest = false,
  ): Array<{ id: string; kind: string }> {
    const needsEnrichment = `(${TMDB_HYDRATION_PENDING_SQL})`;
    const wanted = [
      ...new Set(priorityIds.map((id) => id.toLowerCase()).filter(Boolean)),
    ];
    const prioritized = wanted.length
      ? (this.db
          .prepare(
            `SELECT id, kind FROM titles WHERE ${needsEnrichment} AND id IN (${wanted.map(() => "?").join(",")})`,
          )
          .all(...wanted) as Array<{ id: string; kind: string }>)
      : [];
    if (!fillRest || prioritized.length >= limit)
      return prioritized.slice(0, limit);
    const exclude = new Set(prioritized.map((row) => row.id));
    // The partial index holds only pending titles in this order. Without the
    // name, stale statistics sent the planner down the votes index past every
    // finished title: 5 to 20 seconds once few titles were left.
    const rest = this.db
      .prepare(
        `SELECT id, kind FROM titles INDEXED BY titles_tmdb_pending_idx WHERE ${needsEnrichment} ORDER BY imdb_votes DESC, id LIMIT ?`,
      )
      .all(limit) as Array<{ id: string; kind: string }>;
    for (const row of rest) {
      if (exclude.has(row.id)) continue;
      prioritized.push(row);
      if (prioritized.length >= limit) break;
    }
    return prioritized;
  }

  /** Reopen only checked-empty fields; successful metadata and initial work stay intact. */
  requeueMissingMedia(checkedBefore: number, limit = 400): string[] {
    return this.db.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT id FROM titles INDEXED BY titles_tmdb_retry_idx
         WHERE (poster_url = '' OR synopsis = '')
           AND NOT (${TMDB_HYDRATION_PENDING_SQL})
           AND COALESCE(tmdb_checked_at, 0) <= ?
         ORDER BY COALESCE(tmdb_checked_at, 0), imdb_votes DESC, id LIMIT ?`,
        )
        .all(checkedBefore, limit) as Array<{ id: string }>;
      const update = this.db.prepare(
        `UPDATE titles SET poster_url = NULLIF(poster_url, ''),
          synopsis = NULLIF(synopsis, '') WHERE id = ?`,
      );
      for (const row of rows) update.run(row.id);
      return rows.map((row) => row.id);
    })();
  }

  updatePosterUrls(
    rows: Array<{
      id: string;
      posterUrl?: string | null;
      synopsis?: string | null;
      certification?: string | null;
      languages?: string[];
    }>,
  ): void {
    if (!rows.length) return;
    const update = this.db.prepare(
      `UPDATE titles SET
        poster_url = CASE
          WHEN @setPoster = 1 AND poster_url IS NULL THEN @posterUrl
          ELSE poster_url END,
        synopsis = CASE
          WHEN @setSynopsis = 1 AND synopsis IS NULL THEN @synopsis
          ELSE synopsis END,
        certification = CASE
          WHEN @setCertification = 1 AND certification IS NULL THEN @certification
          ELSE certification END,
        tmdb_checked_at = CASE
          WHEN @setPoster = 1 OR @setSynopsis = 1 THEN @checkedAt
          ELSE tmdb_checked_at END
       WHERE id = @id`,
    );
    const clearLanguages = this.db.prepare(
      "DELETE FROM title_languages WHERE title_id = ?",
    );
    const addLanguage = this.db.prepare(
      "INSERT INTO title_languages(title_id, language, position) VALUES (?, ?, ?)",
    );
    const markLanguagesChecked = this.db.prepare(
      "UPDATE titles SET languages_checked = 1 WHERE id = ?",
    );
    // Each field is written only while it is NULL, so a write fills it when
    // it was NULL and the new value is not empty.
    const unset = this.db.prepare(
      `SELECT poster_url IS NULL AS poster, synopsis IS NULL AS synopsis,
         certification IS NULL AS certification FROM titles WHERE id = ?`,
    );
    const coverage = queryCache(this.db).coverage;
    const filled = { posters: 0, synopses: 0, certifications: 0 };
    this.db.transaction(() => {
      for (const row of rows) {
        const setPoster = row.posterUrl !== undefined;
        const setSynopsis = row.synopsis !== undefined;
        const setCertification =
          row.certification !== undefined && row.certification !== null;
        const before = coverage
          ? (unset.get(row.id) as
              | { poster: number; synopsis: number; certification: number }
              | undefined)
          : undefined;
        if (before) {
          if (before.poster && row.posterUrl) filled.posters++;
          if (before.synopsis && row.synopsis) filled.synopses++;
          if (before.certification && row.certification)
            filled.certifications++;
        }
        update.run({
          id: row.id,
          setPoster: setPoster ? 1 : 0,
          setSynopsis: setSynopsis ? 1 : 0,
          setCertification: setCertification ? 1 : 0,
          posterUrl: row.posterUrl ?? "",
          synopsis: row.synopsis ?? "",
          certification: row.certification ?? "",
          checkedAt: Date.now(),
        });
        if (row.languages) {
          const languages = normalizeLanguageCodes(row.languages);
          // A later provider miss must not erase languages already discovered.
          if (languages.length) {
            clearLanguages.run(row.id);
            languages.forEach((language, position) => {
              addLanguage.run(row.id, language, position);
            });
          }
          markLanguagesChecked.run(row.id);
        }
      }
    })();
    if (coverage) {
      coverage.posters += filled.posters;
      coverage.synopses += filled.synopses;
      coverage.certifications += filled.certifications;
    }
    if (rows.some((row) => row.languages?.length))
      invalidateCountCache(this.db);
  }

  updatePosterUrlsQueued(
    rows: Array<{
      id: string;
      posterUrl?: string | null;
      synopsis?: string | null;
      certification?: string | null;
      languages?: string[];
    }>,
  ): Promise<void> {
    return mediaWorkQueue.enqueue(() => this.updatePosterUrls(rows));
  }

  upsertRatingsFromFile(file: string): Promise<number> {
    return upsertRatingsFromFile(this.db, file);
  }

  catalogMeta(): CatalogMeta {
    return readCatalogMeta(this.db);
  }

  setCatalogMeta(meta: {
    builtAt: string;
    revision: string;
    source: string;
  }): void {
    writeCatalogMeta(this.db, meta);
  }

  setBuildInProgress(running: boolean): void {
    setFlag(this.db, "buildInProgress", running);
  }

  isBuildInProgress(): boolean {
    return flagIsSet(this.db, "buildInProgress");
  }

  setCreditsInProgress(running: boolean): void {
    setFlag(this.db, "creditsInProgress", running);
  }

  isCreditsInProgress(): boolean {
    return flagIsSet(this.db, "creditsInProgress");
  }

  setCreditsReady(ready: boolean): void {
    setFlag(this.db, "creditsReady", ready);
  }

  setCreditsFailed(failed: boolean): void {
    setFlag(this.db, "creditsFailed", failed);
  }

  creditsFailed(): boolean {
    return flagIsSet(this.db, "creditsFailed");
  }

  readiness(): CatalogReadiness {
    return readiness(this.db);
  }

  titlesReady(): boolean {
    return this.readiness().titlesReady;
  }

  creditsReady(): boolean {
    return this.readiness().creditsReady;
  }

  beginBulkLoad(): void {
    beginBulkLoad(this.db);
  }

  endBulkLoad(): void {
    endBulkLoad(this.db);
  }

  startCreditsRebuild(): void {
    startCreditsRebuild(this.db);
  }

  insertTitleRows(rows: CatalogTitleRow[]): void {
    insertTitleRows(this.db, rows);
  }

  upsertTitleRows(rows: CatalogTitleRow[]): void {
    upsertTitleRows(this.db, rows, this.ingestBulk);
  }

  startTitleIngest(): void {
    this.ingestBulk = this.titleCount() === 0;
    startTitleIngest(this.db, this.ingestBulk);
  }

  finishTitleIngest(): void {
    finishTitleIngest(this.db, this.ingestBulk);
    this.ingestBulk = false;
  }

  abortTitleIngest(): void {
    abortTitleIngest(this.db, this.ingestBulk);
    this.ingestBulk = false;
  }

  titleRowid(id: string): number | null {
    const row = this.db
      .prepare("SELECT rowid AS rowid FROM titles WHERE id = ?")
      .get(id.toLowerCase()) as { rowid: number } | undefined;
    return row?.rowid ?? null;
  }

  titleDumpFingerprint(): string | null {
    return getMetaValue(this.db, "titlesDumpFingerprint");
  }

  setTitleDumpFingerprint(value: string): void {
    setMetaValue(this.db, "titlesDumpFingerprint", value);
  }

  /** What earlier title builds measured, for weighting the next one. */
  setupTimings(): SetupTimings {
    const raw = getMetaValue(this.db, "setupTimings");
    if (!raw) return NO_TIMINGS;
    try {
      const parsed = JSON.parse(raw) as Partial<SetupTimings>;
      const positive = (value: unknown): number | null =>
        typeof value === "number" && Number.isFinite(value) && value > 0
          ? value
          : null;
      return {
        downloadBytesPerSecond: positive(parsed.downloadBytesPerSecond),
        downloadBytes: positive(parsed.downloadBytes),
        indexSeconds: positive(parsed.indexSeconds),
      };
    } catch {
      return NO_TIMINGS;
    }
  }

  setSetupTimings(timings: SetupTimings): void {
    setMetaValue(this.db, "setupTimings", JSON.stringify(timings));
  }

  creditsDumpFingerprint(): string | null {
    return getMetaValue(this.db, "creditsDumpFingerprint");
  }

  setCreditsDumpFingerprint(value: string): void {
    setMetaValue(this.db, "creditsDumpFingerprint", value);
  }

  setTitlesUpdateAvailable(ready: boolean): void {
    setFlag(this.db, "titlesUpdateAvailable", ready);
  }

  titlesUpdateAvailable(): boolean {
    return flagIsSet(this.db, "titlesUpdateAvailable");
  }

  insertPeople(rows: CatalogPersonRow[]): void {
    insertPeople(this.db, rows);
  }

  peopleNames(nconsts: Iterable<string>): Map<string, string> {
    return existingPeopleNames(this.db, nconsts);
  }

  creditSignatureReader(): (titleId: string) => string {
    return creditSignatureReader(this.db);
  }

  replaceTitleCredits(titleId: string, rows: CatalogPersonRow[]): void {
    replaceTitleCredits(this.db, titleId, rows);
  }

  finishCreditsRebuild(): void {
    finishCreditsRebuild(this.db);
  }

  queueAnalyze(target?: string): Promise<void> {
    return queueAnalyze(this.db, target);
  }

  titleIdSet(): Set<string> {
    return titleIdSet(this.db);
  }

  ftsShadowRowCount(): number {
    return (
      this.db.prepare("SELECT count(*) AS n FROM titles_fts_data").get() as {
        n: number;
      }
    ).n;
  }

  close(): void {
    invalidateQueryCache(this.db);
    try {
      this.db.close();
    } finally {
      this.releaseOwnership();
    }
  }

  isHealthy(): boolean {
    try {
      this.db.prepare("SELECT 1 FROM titles LIMIT 1").get();
      return true;
    } catch {
      return false;
    }
  }
}
