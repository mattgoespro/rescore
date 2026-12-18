import type Database from "better-sqlite3";
import { now } from "./now.js";

export const TMDB_HYDRATION_PENDING_SQL =
  "poster_url IS NULL OR synopsis IS NULL OR certification IS NULL OR COALESCE(languages_checked, 0) != 1";

/**
 * `titles.genre_mask` mirrors `title_genres` as one bit per genre so genre
 * filters test an indexed integer instead of probing `title_genres` for every
 * title the sort walks. Bits are assigned once, in first-seen order, up to 53
 * so a mask stays exact as a JS number; a genre past that has no bit and its
 * filters keep the `EXISTS` form.
 */
export const GENRE_BIT_LIMIT = 53;

const ASSIGN_GENRE_BITS_SQL = `INSERT INTO genre_bits(genre, bit)
   SELECT genre, (SELECT count(*) FROM genre_bits) + row_number() OVER (ORDER BY genre) - 1
   FROM (SELECT DISTINCT genre FROM title_genres WHERE genre NOT IN (SELECT genre FROM genre_bits))
   LIMIT max(0, ${GENRE_BIT_LIMIT} - (SELECT count(*) FROM genre_bits));`;

const REBUILD_GENRE_MASKS_SQL = `UPDATE titles SET genre_mask = m.mask
   FROM (SELECT g.title_id, sum(1 << b.bit) AS mask
         FROM title_genres g JOIN genre_bits b ON b.genre = g.genre
         GROUP BY g.title_id) AS m
   WHERE titles.id = m.title_id AND titles.genre_mask IS NOT m.mask;
   UPDATE titles SET genre_mask = 0
   WHERE genre_mask != 0 AND NOT EXISTS (
     SELECT 1 FROM title_genres g JOIN genre_bits b ON b.genre = g.genre
     WHERE g.title_id = titles.id);`;

export const GENRE_MASK_INSERT_TRIGGER = `CREATE TRIGGER IF NOT EXISTS title_genres_mask_ai AFTER INSERT ON title_genres BEGIN
    INSERT OR IGNORE INTO genre_bits(genre, bit)
      SELECT new.genre, count(*) FROM genre_bits HAVING count(*) < ${GENRE_BIT_LIMIT};
    UPDATE titles SET genre_mask = genre_mask | (1 << (SELECT bit FROM genre_bits WHERE genre = new.genre))
      WHERE id = new.title_id AND EXISTS (SELECT 1 FROM genre_bits WHERE genre = new.genre);
   END;`;

export const GENRE_MASK_DELETE_TRIGGER = `CREATE TRIGGER IF NOT EXISTS title_genres_mask_ad AFTER DELETE ON title_genres BEGIN
    UPDATE titles SET genre_mask = genre_mask & ~(1 << (SELECT bit FROM genre_bits WHERE genre = old.genre))
      WHERE id = old.title_id AND EXISTS (SELECT 1 FROM genre_bits WHERE genre = old.genre);
   END;`;

export const migrations = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS titles (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, original_title TEXT, kind TEXT NOT NULL DEFAULT 'movie',
    year INTEGER, runtime_minutes INTEGER, synopsis TEXT, poster_url TEXT,
    imdb_rating REAL, imdb_votes INTEGER, updated_at TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS title_genres (title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE, genre TEXT NOT NULL, PRIMARY KEY(title_id, genre));
   CREATE TABLE IF NOT EXISTS title_people (title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('director','cast')), position INTEGER NOT NULL, PRIMARY KEY(title_id, name, role));
   CREATE TABLE IF NOT EXISTS library_entries (
    title_id TEXT PRIMARY KEY REFERENCES titles(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('watched','watchlist','skipped')),
    personal_rating REAL, note TEXT, updated_at TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS imports (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
    imported_titles INTEGER NOT NULL DEFAULT 0, message TEXT
   );
   CREATE INDEX IF NOT EXISTS titles_sort_idx ON titles(kind, year, imdb_rating, imdb_votes);
   CREATE INDEX IF NOT EXISTS title_genres_genre_idx ON title_genres(genre);`,
  `CREATE TABLE IF NOT EXISTS catalog_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS titles_title_idx ON titles(title COLLATE NOCASE);
   CREATE INDEX IF NOT EXISTS titles_votes_idx ON titles(kind, imdb_votes);
   CREATE INDEX IF NOT EXISTS titles_runtime_idx ON titles(kind, runtime_minutes);`,
  `CREATE INDEX IF NOT EXISTS titles_poster_pending_idx ON titles(imdb_votes DESC, id) WHERE poster_url IS NULL;`,
  `ALTER TABLE titles ADD COLUMN bayesian_score REAL;
   UPDATE titles SET bayesian_score = (CAST(COALESCE(imdb_votes, 0) AS REAL) / (COALESCE(imdb_votes, 0) + 25000)) * COALESCE(imdb_rating, 0);
   CREATE INDEX IF NOT EXISTS titles_bayesian_idx ON titles(kind, bayesian_score DESC);
   CREATE TABLE IF NOT EXISTS ratings_staging (
    id TEXT PRIMARY KEY,
    rating REAL NOT NULL,
    votes INTEGER NOT NULL
   );`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS titles_fts USING fts5(
    title,
    original_title,
    id,
    content='titles',
    content_rowid='rowid'
  );
   CREATE TRIGGER IF NOT EXISTS titles_fts_ai AFTER INSERT ON titles BEGIN
    INSERT INTO titles_fts(rowid, title, original_title, id)
    VALUES (new.rowid, new.title, new.original_title, new.id);
   END;
   CREATE TRIGGER IF NOT EXISTS titles_fts_ad AFTER DELETE ON titles BEGIN
    INSERT INTO titles_fts(titles_fts, rowid, title, original_title, id)
    VALUES ('delete', old.rowid, old.title, old.original_title, old.id);
   END;
   CREATE TRIGGER IF NOT EXISTS titles_fts_au AFTER UPDATE ON titles BEGIN
    INSERT INTO titles_fts(titles_fts, rowid, title, original_title, id)
    VALUES ('delete', old.rowid, old.title, old.original_title, old.id);
    INSERT INTO titles_fts(rowid, title, original_title, id)
    VALUES (new.rowid, new.title, new.original_title, new.id);
   END;
   INSERT INTO titles_fts(rowid, title, original_title, id)
   SELECT rowid, title, original_title, id FROM titles;`,
  `CREATE INDEX IF NOT EXISTS titles_enrich_pending_idx
     ON titles(imdb_votes DESC, id)
     WHERE poster_url IS NULL OR synopsis IS NULL;`,
  `DROP TRIGGER IF EXISTS titles_fts_au;
   CREATE TRIGGER titles_fts_au AFTER UPDATE ON titles
   WHEN old.title IS NOT new.title
     OR old.original_title IS NOT new.original_title
     OR old.id IS NOT new.id
   BEGIN
    INSERT INTO titles_fts(titles_fts, rowid, title, original_title, id)
    VALUES ('delete', old.rowid, old.title, old.original_title, old.id);
    INSERT INTO titles_fts(rowid, title, original_title, id)
    VALUES (new.rowid, new.title, new.original_title, new.id);
   END;`,
  `CREATE TABLE IF NOT EXISTS people (
      nconst TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );
    DROP TABLE IF EXISTS title_people;
    CREATE TABLE title_people (
      title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
      nconst TEXT NOT NULL REFERENCES people(nconst),
      role TEXT NOT NULL CHECK(role IN ('director','cast')),
      position INTEGER NOT NULL,
      PRIMARY KEY(title_id, nconst, role)
    );
    CREATE INDEX IF NOT EXISTS title_people_nconst_idx ON title_people(nconst);
    DELETE FROM catalog_meta WHERE key = 'creditsReady';`,
  `CREATE INDEX IF NOT EXISTS titles_kind_votes_desc_idx ON titles(kind, imdb_votes DESC);`,
  `ALTER TABLE titles ADD COLUMN certification TEXT;`,
  `CREATE INDEX IF NOT EXISTS people_name_idx ON people(name)`,
  `DROP INDEX IF EXISTS titles_enrich_pending_idx;
   CREATE INDEX IF NOT EXISTS titles_tmdb_pending_idx
     ON titles(imdb_votes DESC, id)
     WHERE poster_url IS NULL OR synopsis IS NULL OR certification IS NULL;`,
  `CREATE TABLE IF NOT EXISTS title_languages (
      title_id TEXT NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
      language TEXT NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (title_id, language)
    );
    ALTER TABLE titles ADD COLUMN languages_checked INTEGER NOT NULL DEFAULT 0;`,
  `DROP INDEX IF EXISTS titles_tmdb_pending_idx;
   CREATE INDEX IF NOT EXISTS titles_tmdb_pending_idx
     ON titles(imdb_votes DESC, id)
     WHERE ${TMDB_HYDRATION_PENDING_SQL};`,
  `ALTER TABLE titles ADD COLUMN tmdb_checked_at INTEGER;
   CREATE INDEX titles_tmdb_retry_idx
     ON titles(COALESCE(tmdb_checked_at, 0), imdb_votes DESC, id)
     WHERE poster_url = '' OR synopsis = '';`,
  `ALTER TABLE library_entries ADD COLUMN rated_at TEXT;`,
  // Discover's rating and year sorts walk these in result order; the trailing
  // columns let the vote, rating, and year floors filter without a row lookup.
  `CREATE INDEX IF NOT EXISTS titles_kind_rating_idx
     ON titles(kind, imdb_rating DESC, imdb_votes DESC, year);
   CREATE INDEX IF NOT EXISTS titles_kind_year_idx
     ON titles(kind, year DESC, imdb_votes, imdb_rating);`,
  // The votes index widens to carry Discover's floors and genre mask, so sparse
  // filters skip titles without a row lookup. For You ranks every kind by
  // votes, which the kind-led index could only gather and sort.
  `ALTER TABLE titles ADD COLUMN genre_mask INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE IF NOT EXISTS genre_bits (genre TEXT PRIMARY KEY, bit INTEGER NOT NULL UNIQUE);
   ${ASSIGN_GENRE_BITS_SQL}
   ${REBUILD_GENRE_MASKS_SQL}
   ${GENRE_MASK_INSERT_TRIGGER}
   ${GENRE_MASK_DELETE_TRIGGER}
   DROP INDEX IF EXISTS titles_kind_votes_desc_idx;
   CREATE INDEX IF NOT EXISTS titles_kind_votes_cover_idx
     ON titles(kind, imdb_votes DESC, year, imdb_rating, genre_mask);
   CREATE INDEX IF NOT EXISTS titles_votes_desc_idx ON titles(imdb_votes DESC, id);`,
  // People search and the director and cast filters were the only readers of
  // the name index; credits import writes it on every new person.
  `DROP INDEX IF EXISTS people_name_idx;`,
  // Lead columns of titles_kind_votes_cover_idx and titles_kind_year_idx, which
  // serve every query these did; each cost a write on every ratings update.
  // The poster queue moved to titles_tmdb_pending_idx, leaving the poster index
  // with no reader while every poster write still updated it.
  `DROP INDEX IF EXISTS titles_votes_idx;
   DROP INDEX IF EXISTS titles_sort_idx;
   DROP INDEX IF EXISTS titles_poster_pending_idx;`,
  // The vote-weighted score had no reader: Discover sorts by the IMDb rating
  // shown on each card, and every ratings refresh rewrote the column and index.
  `DROP INDEX IF EXISTS titles_bayesian_idx;
   ALTER TABLE titles DROP COLUMN bayesian_score;`,
  // Discover's original-language filter reads a language's titles from here;
  // position 0 is the title's original language.
  `CREATE INDEX IF NOT EXISTS title_languages_original_idx
     ON title_languages(language, title_id) WHERE position = 0;`,
  // Discover's age-rating filter reads a rating's titles from here.
  `CREATE INDEX IF NOT EXISTS titles_certification_idx
     ON titles(${certificationKeySql("certification")}) WHERE certification != '';`,
  // Sync: every library change takes the next revision, so a client asks for
  // what changed since the last one it saw. Triggers stamp it, so writes from
  // any path count, including entries a title's removal cascades away.
  // edited_at is when the user made the edit, which decides conflicts.
  `ALTER TABLE library_entries ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE library_entries ADD COLUMN edited_at TEXT;
   UPDATE library_entries SET edited_at = updated_at;
   DELETE FROM catalog_meta WHERE key = 'librarySkipRev';
   INSERT INTO catalog_meta(key, value)
     VALUES('syncRevision', (SELECT count(*) FROM library_entries))
     ON CONFLICT(key) DO NOTHING;
   INSERT INTO catalog_meta(key, value)
     VALUES('syncCatalogId', lower(hex(randomblob(16))))
     ON CONFLICT(key) DO NOTHING;
   UPDATE library_entries SET revision =
     (SELECT count(*) FROM library_entries l WHERE l.rowid <= library_entries.rowid);
   CREATE INDEX library_entries_revision_idx ON library_entries(revision);
   CREATE TABLE library_tombstones (
     title_id TEXT PRIMARY KEY,
     revision INTEGER NOT NULL,
     edited_at TEXT NOT NULL
   );
   CREATE INDEX library_tombstones_revision_idx ON library_tombstones(revision);
   CREATE TABLE preferences (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL,
     revision INTEGER NOT NULL,
     edited_at TEXT NOT NULL
   );
   CREATE TRIGGER library_sync_ai AFTER INSERT ON library_entries BEGIN
     UPDATE catalog_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'syncRevision';
     UPDATE library_entries SET revision =
       (SELECT CAST(value AS INTEGER) FROM catalog_meta WHERE key = 'syncRevision')
       WHERE title_id = NEW.title_id;
     DELETE FROM library_tombstones WHERE title_id = NEW.title_id;
   END;
   CREATE TRIGGER library_sync_au
     AFTER UPDATE OF status, personal_rating, rated_at, note, edited_at ON library_entries BEGIN
     UPDATE catalog_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'syncRevision';
     UPDATE library_entries SET revision =
       (SELECT CAST(value AS INTEGER) FROM catalog_meta WHERE key = 'syncRevision')
       WHERE title_id = NEW.title_id;
   END;
   CREATE TRIGGER library_sync_ad AFTER DELETE ON library_entries BEGIN
     UPDATE catalog_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'syncRevision';
     INSERT INTO library_tombstones(title_id, revision, edited_at)
       VALUES(OLD.title_id,
         (SELECT CAST(value AS INTEGER) FROM catalog_meta WHERE key = 'syncRevision'),
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(title_id) DO UPDATE SET revision = excluded.revision, edited_at = excluded.edited_at;
   END;`,
  // When a title joined the watchlist, kept once it is watched: the only date
  // that says when the user was interested, since a rating may come years after
  // the viewing. Setting edited_at to itself stamps a new revision, so clients
  // that already synced these entries read them again.
  `ALTER TABLE library_entries ADD COLUMN watchlisted_at TEXT;
   UPDATE library_entries SET watchlisted_at = COALESCE(edited_at, updated_at), edited_at = edited_at
     WHERE status = 'watchlist';`,
  // TMDb user reviews, fetched when a title is opened and kept a week. The
  // TMDb id saves the IMDb lookup on a refresh. No foreign key: a rebuild
  // replaces titles, and a review row for a lost title is pruned by age.
  `CREATE TABLE title_reviews (
     title_id TEXT PRIMARY KEY,
     tmdb_id INTEGER,
     tmdb_kind TEXT,
     tmdb_rating REAL,
     tmdb_votes INTEGER,
     total_reviews INTEGER NOT NULL,
     reviews TEXT NOT NULL,
     fetched_at TEXT NOT NULL
   );
   CREATE INDEX title_reviews_fetched_idx ON title_reviews(fetched_at);`,
];

/**
 * An age rating as the filter compares it: spaces and hyphens dropped and
 * ASCII letters upper-cased, so "PG13", "pg-13" and "PG-13" are one rating.
 * SQLite's upper() changes only ASCII letters, as `certificationKey` does.
 */
export function certificationKeySql(column: string): string {
  return `upper(replace(replace(${column}, ' ', ''), '-', ''))`;
}

/** `certificationKeySql` for a value the filter receives. */
export function certificationKey(value: string): string {
  return value
    .replace(/[ -]/g, "")
    .replace(/[a-z]+/g, (letters) => letters.toUpperCase());
}

export const FTS_INSERT_TRIGGER = `CREATE TRIGGER IF NOT EXISTS titles_fts_ai AFTER INSERT ON titles BEGIN
    INSERT INTO titles_fts(rowid, title, original_title, id)
    VALUES (new.rowid, new.title, new.original_title, new.id);
   END;`;

export const FTS_DELETE_TRIGGER = `CREATE TRIGGER IF NOT EXISTS titles_fts_ad AFTER DELETE ON titles BEGIN
    INSERT INTO titles_fts(titles_fts, rowid, title, original_title, id)
    VALUES ('delete', old.rowid, old.title, old.original_title, old.id);
   END;`;

export const FTS_UPDATE_TRIGGER = `CREATE TRIGGER IF NOT EXISTS titles_fts_au AFTER UPDATE ON titles
   WHEN old.title IS NOT new.title
     OR old.original_title IS NOT new.original_title
     OR old.id IS NOT new.id
   BEGIN
    INSERT INTO titles_fts(titles_fts, rowid, title, original_title, id)
    VALUES ('delete', old.rowid, old.title, old.original_title, old.id);
    INSERT INTO titles_fts(rowid, title, original_title, id)
    VALUES (new.rowid, new.title, new.original_title, new.id);
   END;`;

export function dropFtsTriggers(db: Database.Database): void {
  db.exec(
    "DROP TRIGGER IF EXISTS titles_fts_ai; DROP TRIGGER IF EXISTS titles_fts_ad; DROP TRIGGER IF EXISTS titles_fts_au;",
  );
}

export function restoreFtsTriggers(db: Database.Database): void {
  db.exec(
    `${FTS_INSERT_TRIGGER}; ${FTS_DELETE_TRIGGER}; ${FTS_UPDATE_TRIGGER}`,
  );
}

export function dropGenreMaskTriggers(db: Database.Database): void {
  db.exec(
    "DROP TRIGGER IF EXISTS title_genres_mask_ai; DROP TRIGGER IF EXISTS title_genres_mask_ad;",
  );
}

export function restoreGenreMaskTriggers(db: Database.Database): void {
  db.exec(`${GENRE_MASK_INSERT_TRIGGER}; ${GENRE_MASK_DELETE_TRIGGER}`);
}

export function rebuildGenreMasks(db: Database.Database): void {
  db.exec(`${ASSIGN_GENRE_BITS_SQL} ${REBUILD_GENRE_MASKS_SQL}`);
}

export function rebuildFtsIndex(db: Database.Database): void {
  db.exec("INSERT INTO titles_fts(titles_fts) VALUES('delete-all')");
  db.exec(
    "INSERT INTO titles_fts(rowid, title, original_title, id) SELECT rowid, title, original_title, id FROM titles",
  );
}

export function applyMigrations(db: Database.Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  migrations.forEach((sql, index) => {
    const version = index + 1;
    if (
      db
        .prepare("SELECT 1 FROM schema_migrations WHERE version = ?")
        .get(version)
    ) {
      return;
    }
    db.transaction(() => {
      db.exec(sql);
      db.prepare(
        "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
      ).run(version, now());
    })();
  });
}
