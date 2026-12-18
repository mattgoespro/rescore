import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { SyncConflict, SyncResponse } from "@rescore/core/wire";
import { createApp } from "../app.js";
import { RatingsStore } from "../services/ratings-store.js";
import { CatalogDatabase } from "./database.js";
import { applyMigrations, migrations } from "./schema.js";
import { editTime, SyncConflictError } from "./sync.js";

function catalog(): CatalogDatabase {
  const db = new CatalogDatabase(":memory:");
  db.upsertTitles(
    ["tt1", "tt2", "tt3"].map((id) => ({
      id,
      title: `Title ${id}`,
      kind: "movie",
      year: 2000,
      genres: ["Drama"],
    })),
  );
  return db;
}

const at = (minute: number): string =>
  new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

test("each library change takes the next revision and a delta holds only what changed", () => {
  const db = catalog();
  try {
    const first = db.syncDelta(0);
    assert.equal(first.reset, true);
    assert.equal(first.revision, 0);
    assert.match(first.catalogId, /^[0-9a-f]{32}$/);

    db.saveLibrary("tt1", "watched", 8, null, undefined, at(1));
    db.saveLibrary("tt2", "watchlist", undefined, null, undefined, at(2));
    const mark = db.syncRevision();
    assert.equal(mark, 2);
    db.saveLibrary("tt1", "watched", 9, null, undefined, at(3));
    db.deleteLibrary("tt2", at(4));

    const delta = db.syncDelta(mark);
    assert.equal(delta.reset, false);
    assert.equal(delta.revision, 4);
    assert.deepEqual(
      delta.library.map((entry) => [
        entry.title.id,
        entry.personalRating,
        entry.revision,
        entry.editedAt,
      ]),
      [["tt1", 9, 3, at(3)]],
    );
    assert.deepEqual(delta.deleted, [
      { id: "tt2", revision: 4, editedAt: at(4) },
    ]);
    assert.deepEqual(db.syncDelta(4).library, []);

    const full = db.syncDelta(0);
    assert.equal(full.reset, true);
    assert.deepEqual(
      full.library.map((entry) => entry.title.id),
      ["tt1"],
    );
    assert.deepEqual(full.deleted, []);
  } finally {
    db.close();
  }
});

test("an edit older than the catalogue's loses and reports what the catalogue holds", () => {
  const db = catalog();
  try {
    db.saveLibrary("tt1", "watched", 9, null, undefined, at(10));
    assert.throws(
      () => db.saveLibrary("tt1", "skipped", undefined, null, undefined, at(5)),
      (error: unknown) =>
        error instanceof SyncConflictError &&
        error.current.kind === "entry" &&
        error.current.entry?.personalRating === 9,
    );
    assert.throws(
      () => db.deleteLibrary("tt1", at(5)),
      (error: unknown) => error instanceof SyncConflictError,
    );
    assert.equal(db.listLibrary()[0]?.status, "watched");

    // A removal later than a queued rating keeps the title out.
    db.deleteLibrary("tt1", at(20));
    assert.throws(
      () => db.saveLibrary("tt1", "watched", 7, null, undefined, at(15)),
      (error: unknown) =>
        error instanceof SyncConflictError &&
        error.current.kind === "deleted" &&
        error.current.editedAt === at(20),
    );
    assert.deepEqual(db.listLibrary(), []);

    // A newer edit brings it back, and an edit without a time is now.
    db.saveLibrary("tt1", "watchlist", undefined, null, undefined, at(25));
    db.saveLibrary("tt1", "watched", 6, null);
    assert.equal(db.listLibrary()[0]?.personalRating, 6);
  } finally {
    db.close();
  }
});

test("clearing keeps entries edited after the clear", () => {
  const db = catalog();
  try {
    db.saveLibrary("tt1", "watched", 8, null, undefined, at(1));
    db.saveLibrary("tt2", "watched", 7, null, undefined, at(30));
    const removed = db.clearLibrary(at(10));
    assert.deepEqual(
      removed.map((entry) => entry.title.id),
      ["tt1"],
    );
    assert.deepEqual(
      db.listLibrary().map((entry) => entry.title.id),
      ["tt2"],
    );
    assert.deepEqual(
      db.syncDelta(2).deleted.map((entry) => [entry.id, entry.editedAt]),
      [["tt1", at(10)]],
    );
  } finally {
    db.close();
  }
});

test("an edit from a clock ahead of the catalogue's counts as now", () => {
  const before = new Date().toISOString();
  const clamped = editTime(new Date(Date.now() + 3_600_000).toISOString());
  assert.ok(clamped >= before && clamped <= new Date().toISOString());
  assert.equal(editTime(at(1)), at(1));
  assert.ok(editTime("not a date") >= before);
});

test("entries a title's removal takes with it reach clients as removals", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  applyMigrations(db);
  db.prepare(
    "INSERT INTO titles(id, title, kind, updated_at) VALUES('tt9', 'Gone', 'movie', ?)",
  ).run(at(0));
  db.prepare(
    "INSERT INTO library_entries(title_id, status, updated_at, edited_at) VALUES('tt9', 'watched', ?, ?)",
  ).run(at(1), at(1));
  db.prepare("DELETE FROM titles WHERE id = 'tt9'").run();
  assert.deepEqual(
    db.prepare("SELECT title_id, revision FROM library_tombstones").all(),
    [{ title_id: "tt9", revision: 2 }],
  );
  db.close();
});

test("upgrading gives existing entries revisions in the order they were stored", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(
    "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const record = db.prepare(
    "INSERT INTO schema_migrations(version, applied_at) VALUES(?, ?)",
  );
  const sync = migrations.findIndex((sql) =>
    sql.includes("CREATE TABLE library_tombstones"),
  );
  migrations.slice(0, sync).forEach((sql, index) => {
    db.exec(sql);
    record.run(index + 1, at(0));
  });
  db.prepare(
    "INSERT INTO titles(id, title, kind, updated_at) VALUES('tt1', 'A', 'movie', ?), ('tt2', 'B', 'movie', ?)",
  ).run(at(0), at(0));
  db.prepare(
    "INSERT INTO library_entries(title_id, status, updated_at) VALUES('tt2', 'watched', ?), ('tt1', 'watchlist', ?)",
  ).run(at(1), at(2));
  db.prepare(
    "INSERT INTO catalog_meta(key, value) VALUES('librarySkipRev', '7')",
  ).run();
  db.exec(migrations[sync]!);
  assert.deepEqual(
    db
      .prepare(
        "SELECT title_id, revision, edited_at FROM library_entries ORDER BY revision",
      )
      .all(),
    [
      { title_id: "tt2", revision: 1, edited_at: at(1) },
      { title_id: "tt1", revision: 2, edited_at: at(2) },
    ],
  );
  const meta = Object.fromEntries(
    (
      db.prepare("SELECT key, value FROM catalog_meta").all() as Array<{
        key: string;
        value: string;
      }>
    ).map((row) => [row.key, row.value]),
  );
  assert.equal(meta.syncRevision, "2");
  assert.equal(meta.librarySkipRev, undefined);
  db.close();
});

test("a client behind the oldest kept tombstone starts over", () => {
  const db = catalog();
  try {
    db.saveLibrary("tt1", "watched", 8, null, undefined, at(1));
    db.deleteLibrary("tt1", at(2));
    db.saveLibrary("tt2", "watched", 8, null, undefined, at(3));
    assert.equal(db.pruneTombstones(at(5)), 1);
    assert.equal(db.syncDelta(1).reset, true);
    assert.equal(db.syncDelta(2).reset, false);
    assert.equal(db.syncDelta(99).reset, true);
  } finally {
    db.close();
  }
});

test("preferences sync with the library's revisions and refuse older edits", () => {
  const db = catalog();
  try {
    db.saveLibrary("tt1", "watched", 8, null, undefined, at(1));
    const saved = db.setPreference("rankingMode", "same", at(5));
    assert.equal(saved.revision, 2);
    assert.throws(
      () => db.setPreference("rankingMode", "diverse", at(4)),
      (error: unknown) => error instanceof SyncConflictError,
    );
    assert.deepEqual(db.syncDelta(1).preferences, [saved]);
    assert.deepEqual(db.syncDelta(2).preferences, []);
  } finally {
    db.close();
  }
});

test("over HTTP an older edit gets 409 with the catalogue's entry, and listeners hear each change", async () => {
  const db = catalog();
  const server = createApp(new RatingsStore(db), db).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const put = (body: object) =>
    fetch(`${base}/v1/library/tt1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const events = new AbortController();
  try {
    const stream = await fetch(`${base}/v1/sync/events`, {
      signal: events.signal,
    });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    const next = async (): Promise<number> => {
      let text = "";
      while (!text.includes("\n\n")) {
        const chunk = await reader.read();
        text += decoder.decode(chunk.value, { stream: true });
      }
      return (JSON.parse(text.split("data: ")[1]!) as { revision: number })
        .revision;
    };
    assert.equal(await next(), 0);

    assert.equal(
      (await put({ status: "watched", personalRating: 9, editedAt: at(10) }))
        .status,
      200,
    );
    assert.equal(await next(), 1);

    const stale = await put({ status: "skipped", editedAt: at(5) });
    assert.equal(stale.status, 409);
    const conflict = (await stale.json()) as SyncConflict;
    assert.equal(conflict.entry?.personalRating, 9);

    const removal = await fetch(
      `${base}/v1/library/tt1?editedAt=${encodeURIComponent(at(5))}`,
      { method: "DELETE" },
    );
    assert.equal(removal.status, 409);

    const delta = (await (
      await fetch(`${base}/v1/sync?since=0`)
    ).json()) as SyncResponse;
    assert.equal(delta.revision, 1);
    assert.equal(delta.library[0]?.editedAt, at(10));

    assert.equal(
      (
        await fetch(`${base}/v1/preferences/rankingMode`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value: "loud" }),
        })
      ).status,
      400,
    );
    const preference = await fetch(`${base}/v1/preferences/rankingMode`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: "diverse" }),
    });
    assert.equal(preference.status, 200);
    assert.equal(await next(), 2);
  } finally {
    events.abort();
    server.close();
    db.close();
  }
});

test("the watchlist date survives watching, rating and an undone removal", () => {
  const db = catalog();
  const dated = (id: string) =>
    db.listLibrary().find((entry) => entry.title.id === id)?.watchlistedAt;
  try {
    db.saveLibrary("tt1", "watchlist", undefined, null, undefined, at(1));
    // Saving it to the watchlist again does not make it a new addition.
    db.saveLibrary("tt1", "watchlist", undefined, null, undefined, at(2));
    db.saveLibrary("tt1", "watched", 8, null, undefined, at(3));
    assert.equal(dated("tt1"), at(1));
    assert.equal(db.syncDelta(0).library[0]?.watchlistedAt, at(1));

    db.deleteLibrary("tt1", at(4));
    db.saveLibrary("tt1", "watched", 8, null, undefined, at(5), at(1));
    assert.equal(dated("tt1"), at(1));

    db.saveLibrary("tt2", "watched", 7, null, undefined, at(6));
    assert.equal(dated("tt2"), null);
    db.saveLibrary("tt2", "watchlist", undefined, null, undefined, at(7));
    assert.equal(dated("tt2"), at(7));
  } finally {
    db.close();
  }
});

test("upgrading dates the current watchlist and has clients read it again", () => {
  const db = new Database(":memory:");
  try {
    const before = migrations.findIndex((sql) =>
      sql.includes("ADD COLUMN watchlisted_at"),
    );
    for (const sql of migrations.slice(0, before)) db.exec(sql);
    db.exec(`INSERT INTO titles(id, title, kind, updated_at) VALUES
        ('tt1', 'One', 'movie', '2026-01-01'), ('tt2', 'Two', 'movie', '2026-01-01');
      INSERT INTO library_entries(title_id, status, updated_at, edited_at) VALUES
        ('tt1', 'watchlist', '2026-01-01', '${at(1)}'), ('tt2', 'watched', '2026-01-01', '${at(2)}');`);
    db.exec(migrations[before]!);
    const rows = db
      .prepare(
        "SELECT title_id, watchlisted_at, edited_at, revision FROM library_entries ORDER BY title_id",
      )
      .all();
    assert.deepEqual(rows, [
      {
        title_id: "tt1",
        watchlisted_at: at(1),
        edited_at: at(1),
        revision: 3,
      },
      { title_id: "tt2", watchlisted_at: null, edited_at: at(2), revision: 2 },
    ]);
  } finally {
    db.close();
  }
});
