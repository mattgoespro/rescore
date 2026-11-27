import type Database from "better-sqlite3";
import type {
  LibraryEntryDto,
  PreferenceDto,
  SyncResponse,
} from "@rescore/core/wire";
import { getMetaValue, setMetaValue } from "./meta.js";
import { now } from "./now.js";

/*
 * The change feed both apps sync from. Triggers on library_entries (schema
 * migration "Sync") give each change the next revision and leave a
 * tombstone for each removal; this module reads them, decides conflicts and
 * stores the preferences clients share.
 */

/** Tombstones older than this are dropped; a client further behind starts over. */
export const TOMBSTONE_RETENTION_DAYS = 180;

/** Preferences clients share, with what each may hold. */
export const SHARED_PREFERENCES = {
  rankingMode: ["balanced", "same", "diverse"],
} as const satisfies Record<string, readonly string[]>;
export type SharedPreferenceKey = keyof typeof SHARED_PREFERENCES;

/** An edit older than the one the catalogue holds; the caller gets the newer state. */
export class SyncConflictError extends Error {
  readonly status = 409;
  constructor(
    readonly current:
      | { kind: "entry"; entry: LibraryEntryDto | null }
      | { kind: "deleted"; id: string; revision: number; editedAt: string }
      | { kind: "preference"; preference: PreferenceDto },
  ) {
    super("A newer edit of this item exists.");
  }
}

export function syncRevision(db: Database.Database): number {
  return Number(getMetaValue(db, "syncRevision") ?? "0");
}

export function syncCatalogId(db: Database.Database): string {
  return getMetaValue(db, "syncCatalogId") ?? "";
}

/**
 * When the user made an edit, as the catalogue records it. A client clock
 * ahead of the catalogue's could otherwise win every later conflict, so an
 * edit is never later than now; an edit without a time happened now.
 */
export function editTime(editedAt: string | undefined): string {
  const current = now();
  if (!editedAt) return current;
  const time = new Date(editedAt);
  if (!Number.isFinite(time.getTime())) return current;
  const iso = time.toISOString();
  return iso > current ? current : iso;
}

/** The newer of an entry or a tombstone for this title, if either is newer than the edit. */
export function newerLibraryEdit(
  db: Database.Database,
  id: string,
  editedAt: string,
):
  | { kind: "entry" }
  | { kind: "deleted"; revision: number; editedAt: string }
  | null {
  const entry = db
    .prepare("SELECT edited_at FROM library_entries WHERE title_id = ?")
    .get(id) as { edited_at: string | null } | undefined;
  if (entry?.edited_at && entry.edited_at > editedAt) return { kind: "entry" };
  const tombstone = db
    .prepare(
      "SELECT revision, edited_at FROM library_tombstones WHERE title_id = ?",
    )
    .get(id) as { revision: number; edited_at: string } | undefined;
  if (tombstone && tombstone.edited_at > editedAt)
    return {
      kind: "deleted",
      revision: tombstone.revision,
      editedAt: tombstone.edited_at,
    };
  return null;
}

/** Records when the user removed entries; the delete trigger stamps only the time it ran. */
export function stampTombstones(
  db: Database.Database,
  ids: string[],
  editedAt: string,
): void {
  const stamp = db.prepare(
    "UPDATE library_tombstones SET edited_at = ? WHERE title_id = ?",
  );
  for (const id of ids) stamp.run(editedAt, id);
}

/** Drops tombstones past retention and remembers the newest revision dropped. */
export function pruneTombstones(
  db: Database.Database,
  cutoff = new Date(
    Date.now() - TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString(),
): number {
  return db.transaction(() => {
    const floor = db
      .prepare(
        "SELECT max(revision) AS revision FROM library_tombstones WHERE edited_at < ?",
      )
      .get(cutoff) as { revision: number | null };
    if (floor.revision == null) return 0;
    const removed = db
      .prepare("DELETE FROM library_tombstones WHERE edited_at < ?")
      .run(cutoff).changes;
    const previous = Number(getMetaValue(db, "syncTombstoneFloor") ?? "0");
    setMetaValue(
      db,
      "syncTombstoneFloor",
      String(Math.max(previous, floor.revision)),
    );
    return removed;
  })();
}

function preferenceRows(db: Database.Database, since: number): PreferenceDto[] {
  return (
    db
      .prepare(
        "SELECT key, value, revision, edited_at FROM preferences WHERE revision > ? ORDER BY revision",
      )
      .all(since) as Array<{
      key: string;
      value: string;
      revision: number;
      edited_at: string;
    }>
  ).map((row) => ({
    key: row.key,
    value: row.value,
    revision: row.revision,
    editedAt: row.edited_at,
  }));
}

/**
 * Everything that changed after `since`. A client that is ahead of this
 * catalogue, or behind its oldest tombstone, cannot apply a delta: it gets
 * the whole library with `reset` set and replaces what it holds.
 */
export function readSyncDelta(
  db: Database.Database,
  since: number,
  entries: (ids: string[] | null) => LibraryEntryDto[],
): SyncResponse {
  return db.transaction(() => {
    const revision = syncRevision(db);
    const floor = Number(getMetaValue(db, "syncTombstoneFloor") ?? "0");
    const reset = since > revision || (since > 0 && since < floor);
    const from = reset ? 0 : since;
    const changedIds = from
      ? (
          db
            .prepare(
              "SELECT title_id FROM library_entries WHERE revision > ? ORDER BY revision",
            )
            .all(from) as Array<{ title_id: string }>
        ).map((row) => row.title_id)
      : null;
    const deleted = from
      ? (
          db
            .prepare(
              "SELECT title_id, revision, edited_at FROM library_tombstones WHERE revision > ? ORDER BY revision",
            )
            .all(from) as Array<{
            title_id: string;
            revision: number;
            edited_at: string;
          }>
        ).map((row) => ({
          id: row.title_id,
          revision: row.revision,
          editedAt: row.edited_at,
        }))
      : [];
    return {
      catalogId: syncCatalogId(db),
      revision,
      reset: reset || from === 0,
      library: changedIds && !changedIds.length ? [] : entries(changedIds),
      deleted,
      preferences: preferenceRows(db, from),
    };
  })();
}

export function readPreferences(db: Database.Database): PreferenceDto[] {
  return preferenceRows(db, 0);
}

/** Stores a shared preference unless a newer edit of it exists. */
export function writePreference(
  db: Database.Database,
  key: SharedPreferenceKey,
  value: string,
  editedAt: string,
): PreferenceDto {
  return db.transaction(() => {
    const existing = db
      .prepare(
        "SELECT key, value, revision, edited_at FROM preferences WHERE key = ?",
      )
      .get(key) as
      | { key: string; value: string; revision: number; edited_at: string }
      | undefined;
    if (existing && existing.edited_at > editedAt)
      throw new SyncConflictError({
        kind: "preference",
        preference: {
          key: existing.key,
          value: existing.value,
          revision: existing.revision,
          editedAt: existing.edited_at,
        },
      });
    const revision = syncRevision(db) + 1;
    setMetaValue(db, "syncRevision", String(revision));
    db.prepare(
      `INSERT INTO preferences(key, value, revision, edited_at) VALUES(?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, revision = excluded.revision, edited_at = excluded.edited_at`,
    ).run(key, value, revision, editedAt);
    return { key, value, revision, editedAt };
  })();
}
