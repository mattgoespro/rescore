import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createApp } from "../app.js";
import {
  PackedTitlePool,
  POOL_FRESH_MS,
} from "../services/packed-title-pool.js";
import { RatingsStore } from "../services/ratings-store.js";
import { CatalogDatabase } from "./database.js";

function seed(): CatalogDatabase {
  const db = new CatalogDatabase(":memory:");
  const votes = { tt1: 6_000, tt2: 900_000, tt3: 4_999 };
  db.upsertTitles(
    Object.keys(votes).map((id) => ({
      id,
      title: `Title ${id}`,
      kind: "movie",
      year: 2000,
      genres: ["Drama", "War"],
      directors: ["Ann Lee"],
      cast: ["A", "B", "C", "D", "E", "F", "G"],
    })),
  );
  db.upsertRatings(
    new Map(
      Object.entries(votes).map(([id, count]) => [
        id,
        { rating: 7, votes: count },
      ]),
    ),
  );
  return db;
}

test("the pool holds every title past the vote floor and sends each name once", async () => {
  const db = seed();
  try {
    const pool = await db.titlePool();
    assert.deepEqual(
      pool.titles.map((title) => title.id),
      ["tt2", "tt1"],
    );
    assert.deepEqual(pool.genres, ["Drama", "War"]);
    assert.deepEqual(pool.people, ["Ann Lee", "A", "B", "C", "D", "E", "F"]);
    assert.deepEqual(pool.titles[0]?.cast, [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(pool.titles[1]?.directors, [0]);
  } finally {
    db.close();
  }
});

test("/v1/for-you/pool is compressed and answers 304 to a client that has it", async () => {
  const db = seed();
  const server = createApp(new RatingsStore(db), db).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/for-you/pool`;
  try {
    const first = await fetch(url);
    assert.equal(first.headers.get("content-encoding"), "gzip");
    const body = (await first.json()) as { titles: unknown[] };
    assert.equal(body.titles.length, 2);
    const again = await fetch(url, {
      headers: { "If-None-Match": first.headers.get("etag")! },
    });
    assert.equal(again.status, 304);
    const plain = await fetch(url, {
      headers: { "Accept-Encoding": "identity" },
    });
    assert.equal(plain.headers.get("content-encoding"), null);
    assert.deepEqual(await plain.json(), body);
  } finally {
    server.close();
    db.close();
  }
});

test("an old pool is served while its replacement is built", async () => {
  const db = seed();
  db.setCatalogMeta({ builtAt: "2026-01-01", revision: "1", source: "test" });
  let now = 0;
  const pool = new PackedTitlePool(db, () => now);
  try {
    await pool.refresh();
    const first = await pool.current();
    await pool.refresh();
    assert.equal(await pool.current(), first, "a fresh pool is kept");
    db.upsertRatings(new Map([["tt3", { rating: 8, votes: 5_001 }]]));
    now = POOL_FRESH_MS;
    const replacing = pool.refresh();
    assert.equal(await pool.current(), first, "nobody waits for the rebuild");
    await replacing;
    assert.notEqual((await pool.current()).etag, first.etag);
  } finally {
    db.close();
  }
});

test("a pool read before the titles were ready is not kept", async () => {
  const db = seed();
  const pool = new PackedTitlePool(db);
  try {
    await pool.refresh();
    const early = await pool.current();
    db.setCatalogMeta({ builtAt: "2026-01-01", revision: "1", source: "test" });
    assert.notEqual(await pool.current(), early);
  } finally {
    db.close();
  }
});
