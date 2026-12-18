import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import Database from "better-sqlite3";
import { CatalogDatabase } from "../catalog/index.js";
import { readReviews, writeReviews } from "../catalog/reviews.js";
import { applyMigrations } from "../catalog/schema.js";
import {
  plainText,
  REVIEW_TEXT_LIMIT,
  REVIEW_TTL_MS,
  TitleNotFoundError,
  titleReviews,
} from "./tmdb-reviews.js";

beforeEach(() => {
  process.env.TMDB_API_KEY = "test";
});
afterEach(() => {
  delete process.env.TMDB_API_KEY;
});

function review(author: string, createdAt: string, rating: number | null) {
  return {
    author,
    author_details: { name: "", username: author, rating },
    content: `**${author}** liked it.\r\n\r\n\r\nA lot.`,
    created_at: createdAt,
    url: `https://www.themoviedb.org/review/${author}`,
  };
}

function catalogWith(id: string, kind = "movie"): CatalogDatabase {
  const catalog = new CatalogDatabase(":memory:");
  catalog.upsertTitles([{ id, title: "Heat", kind }]);
  return catalog;
}

test("reviews are read from TMDb newest first, then served from the catalogue", async (t) => {
  const catalog = catalogWith("tt0113277");
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    paths.push(`${input.pathname}${input.searchParams.get("page") ?? ""}`);
    if (input.pathname.endsWith("/find/tt0113277"))
      return Response.json({ movie_results: [{ id: 949 }], tv_results: [] });
    if (input.pathname.endsWith("/movie/949/reviews"))
      return Response.json({
        results: [review("carol", "2024-05-01T00:00:00Z", null)],
      });
    if (input.pathname.endsWith("/movie/949"))
      return Response.json({
        vote_average: 7.9,
        vote_count: 7_000,
        reviews: {
          results: [
            review("alice", "2019-01-01T00:00:00Z", 8),
            review("bob", "2021-01-01T00:00:00Z", 11),
          ],
          total_pages: 2,
          total_results: 3,
        },
      });
    return new Response(null, { status: 404 });
  });
  try {
    const first = await titleReviews(catalog, "TT0113277");
    assert.deepEqual(paths, [
      "/3/find/tt0113277",
      "/3/movie/949",
      "/3/movie/949/reviews2",
    ]);
    assert.equal(first.tmdbRating, 7.9);
    assert.equal(first.tmdbVotes, 7_000);
    assert.equal(first.totalReviews, 3);
    assert.equal(first.tmdbUrl, "https://www.themoviedb.org/movie/949/reviews");
    assert.deepEqual(
      first.reviews.map((item) => [item.author, item.rating]),
      [
        ["carol", null],
        ["bob", null],
        ["alice", 8],
      ],
    );
    assert.equal(first.reviews[0].content, "carol liked it.\n\nA lot.");

    const second = await titleReviews(catalog, "tt0113277");
    assert.equal(paths.length, 3, "a fresh copy is not fetched again");
    assert.deepEqual(second, first);
  } finally {
    catalog.close();
  }
});

test("a week-old copy refreshes by its TMDb id and survives a failed refresh", async (t) => {
  const catalog = catalogWith("tt0903747", "tv");
  catalog.storeReviews({
    id: "tt0903747",
    tmdbId: 1396,
    tmdbKind: "tv",
    tmdbRating: 8.9,
    tmdbVotes: 10,
    totalReviews: 0,
    reviews: [],
    fetchedAt: "2026-01-01T00:00:00.000Z",
  });
  const later = Date.parse("2026-01-01T00:00:00.000Z") + REVIEW_TTL_MS + 1;
  const paths: string[] = [];
  let fail = false;
  t.mock.method(globalThis, "fetch", async (input: URL) => {
    paths.push(input.pathname);
    if (fail) throw new TypeError("fetch failed");
    return Response.json({ vote_average: 9.1, vote_count: 20, reviews: {} });
  });
  try {
    const fresh = await titleReviews(catalog, "tt0903747", () => later);
    assert.deepEqual(paths, ["/3/tv/1396"], "no IMDb lookup on a refresh");
    assert.equal(fresh.tmdbRating, 9.1);

    fail = true;
    const kept = await titleReviews(
      catalog,
      "tt0903747",
      () => Date.parse(fresh.fetchedAt) + REVIEW_TTL_MS + 1,
    );
    assert.equal(kept.tmdbRating, 9.1);
    assert.equal(kept.fetchedAt, fresh.fetchedAt);
  } finally {
    catalog.close();
  }
});

test("concurrent requests share one fetch, and a title TMDb lacks has no link", async (t) => {
  const catalog = catalogWith("tt0000001");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return Response.json({ movie_results: [], tv_results: [] });
  });
  try {
    const [a, b] = await Promise.all([
      titleReviews(catalog, "tt0000001"),
      titleReviews(catalog, "tt0000001"),
    ]);
    assert.equal(calls, 1);
    assert.deepEqual(a, b);
    assert.equal(a.tmdbUrl, null);
    assert.equal(a.totalReviews, 0);
    await assert.rejects(
      titleReviews(catalog, "tt9999999"),
      TitleNotFoundError,
    );
  } finally {
    catalog.close();
  }
});

test("review text drops markup and is cut at a word past the limit", () => {
  assert.equal(
    plainText("## Verdict\r\n<em>Great</em> film<br/>truly __so__"),
    "Verdict\nGreat film\ntruly so",
  );
  const long = plainText("word ".repeat(REVIEW_TEXT_LIMIT));
  assert.ok(long.length <= REVIEW_TEXT_LIMIT + 1);
  assert.ok(long.endsWith("word…"));
});

test("the review cache keeps only the most recently fetched titles", () => {
  const db = new Database(":memory:");
  applyMigrations(db);
  for (let day = 1; day <= 5; day++)
    writeReviews(
      db,
      {
        id: `tt000000${day}`,
        tmdbId: day,
        tmdbKind: "movie",
        tmdbRating: null,
        tmdbVotes: null,
        totalReviews: 0,
        reviews: [],
        fetchedAt: `2026-01-0${day}T00:00:00.000Z`,
      },
      3,
    );
  const kept = [1, 2, 3, 4, 5].filter((day) =>
    readReviews(db, `tt000000${day}`),
  );
  assert.deepEqual(kept, [3, 4, 5]);
  db.close();
});
