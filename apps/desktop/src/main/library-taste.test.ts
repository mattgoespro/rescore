import { defaultFilters } from "@rescore/core/filters";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createLibraryTasteWorkflow,
  type LibraryCatalogue,
} from "./library-taste";
import { movieFromTitle } from "@rescore/core/movie";
import { CatalogError } from "./catalog-client";
import type { LibraryEntry } from "../shared/types";
const movie = movieFromTitle({
  id: "tt1",
  title: "Fixture",
  originalTitle: null,
  kind: "movie",
  year: 2000,
  runtimeMinutes: 100,
  synopsis: null,
  posterUrl: null,
  certification: null,
  imdbRating: 8,
  imdbVotes: 1000,
  genres: [],
  directors: [],
  cast: [],
});
function fixture() {
  let library: LibraryEntry[] = [];
  const writes: unknown[][] = [];
  let reads = 0;
  const client: LibraryCatalogue = {
    listLibrary: async () => {
      reads++;
      return library;
    },
    genres: async () => [],
    saveLibrary: async (m, status, _editedAt, rating, ratedAt) => {
      writes.push([m.imdbId, status, rating, ratedAt]);
      library = [
        {
          ...m,
          status,
          rating,
          ratedAt,
          updatedAt: "2026-01-01",
          directorIds: [],
          directorNames: [],
          castIds: [],
          castNames: [],
        },
      ];
    },
    removeLibrary: async () => {
      library = [];
    },
    clearLibrary: async () => {
      const old = library;
      library = [];
      return old;
    },
    findByImdb: async (id) => (id === "tt404" ? null : movie),
    discover: async () => ({
      page: 1,
      totalPages: 1,
      totalResults: 1,
      results: [{ ...movie, match: 0, reasons: [] }],
      nextCursor: null,
      canLoadMore: false,
    }),
    titlePool: async () => [],
  };
  let identity = "a";
  const workflow = createLibraryTasteWorkflow({
    connection: () => ({ identity, url: "http://fixture" }),
    createClient: () => client,
    rankingMode: () => "balanced",
  });
  return {
    workflow,
    client,
    writes,
    get reads() {
      return reads;
    },
    setIdentity: (x: string) => {
      identity = x;
    },
  };
}

test("Library edits and CSV import share write dates, invalidation, and progress", async () => {
  const f = fixture();
  const filters = { ...defaultFilters(), sortBy: "match" };
  await f.workflow.discover(filters);
  await f.workflow.discover(filters);
  assert.equal(f.reads, 1);
  const rows = await f.workflow.upsert({
    movie,
    status: "watched",
    rating: 8,
    ratedAt: "2012-04-05T00:00:00.000Z",
  });
  assert.equal(rows[0].ratedAt, "2012-04-05T00:00:00.000Z");
  await f.workflow.discover(filters);
  assert.equal(f.reads, 3);
  const progress: number[] = [];
  const result = await f.workflow.importRatings(
    [
      {
        imdbId: "tt1",
        title: "Fixture",
        titleType: "movie",
        rating: 9,
        dateRated: "2001-01-01T00:00:00.000Z",
      },
      { imdbId: "tt404", title: "Missing", titleType: "movie", rating: 7 },
    ],
    (p) => progress.push(p.current),
  );
  assert.equal(result.imported, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.done, true);
  assert.deepEqual(f.writes.at(-1), [
    "tt1",
    "watched",
    9,
    "2001-01-01T00:00:00.000Z",
  ]);
  assert.deepEqual(progress, [1, 2, 2]);
  assert.deepEqual(await f.workflow.clear(), []);
});

test("a Library read cannot publish after its catalogue identity changes", async () => {
  const f = fixture();
  let resolve!: (rows: LibraryEntry[]) => void;
  f.client.listLibrary = () =>
    new Promise((r) => {
      resolve = r;
    });
  const pending = f.workflow.list();
  f.setIdentity("b");
  resolve([]);
  await assert.rejects(pending, /Catalogue changed/);
});

test("partial import failures count errors and invalidate previously cached taste", async () => {
  const f = fixture();
  let saves = 0;
  f.client.saveLibrary = async () => {
    if (++saves === 1) throw new Error("failed");
  };
  const result = await f.workflow.importRatings([
    { imdbId: "tt1", title: "A", titleType: "movie", rating: 7 },
    { imdbId: "tt2", title: "B", titleType: "movie", rating: 8 },
  ]);
  assert.equal(result.errors, 1);
  assert.equal(result.imported, 1);
});

test("For You ranks the whole pool but leaves out watched and skipped titles", async () => {
  const f = fixture();
  let reads = 0;
  f.client.listLibrary = async () => {
    reads++;
    return [1, 2, 3].map((id) => ({
      ...movie,
      imdbId: `tt${id}`,
      status: "watched" as const,
      rating: 8,
      ratedAt: "2001-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01",
      directorIds: [],
      directorNames: [],
      castIds: [],
      castNames: [],
    }));
  };
  f.client.genres = async () => [{ id: 18, name: "Drama" }];
  let pools = 0;
  f.client.titlePool = async () => {
    pools++;
    return ["tt1", "tt4", "tt5"].map((imdbId) => ({ ...movie, imdbId }));
  };
  const result = await f.workflow.forYou();
  await f.workflow.forYou();
  assert.equal(result.profile.ready, true);
  assert.equal(result.profile.ratedCount, 3);
  assert.deepEqual(
    result.movies.map((title) => title.imdbId),
    ["tt4", "tt5"],
  );
  assert.ok(result.movies[0]!.predicted);
  assert.equal(reads, 1, "the second load reuses the taste inputs");
  await f.workflow.upsert({ movie, status: "watched", rating: 8 });
  await f.workflow.forYou();
  assert.equal(pools, 1, "a library write leaves the pool alone");
});

test("an older catalogue API still ranks Discover and explains For You", async () => {
  const f = fixture();
  f.client.titlePool = async () => null;
  const filters = { ...defaultFilters(), sortBy: "match" };
  assert.equal((await f.workflow.discover(filters)).results.length, 1);
  await assert.rejects(f.workflow.forYou(), /Update the server/);
});

test("importWatched saves present titles without a rating and skips misses", async () => {
  const f = fixture();
  const result = await f.workflow.importWatched(["tt1", "tt404"]);
  assert.equal(result.imported, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.errors, 0);
  assert.equal(result.done, true);
  assert.deepEqual(f.writes, [["tt1", "watched", undefined, undefined]]);
});

test("a sync refresh sends only a library the renderer does not have", async () => {
  const f = fixture();
  // Before the renderer has loaded the library there is nothing to push.
  await f.client.saveLibrary(movie, "watched", "2026-12-12T10:00:00.000Z", 7);
  assert.equal(await f.workflow.changedLibrary(), null);
  await f.workflow.upsert({ movie, status: "watched", rating: 8 });
  // The write's own announcement brings nothing new.
  assert.equal(await f.workflow.changedLibrary(), null);
  // Another device rates the title differently.
  await f.client.saveLibrary(movie, "watched", "2026-12-12T10:00:01.000Z", 6);
  const changed = await f.workflow.changedLibrary();
  assert.equal(changed?.[0]?.rating, 6);
  assert.equal(await f.workflow.changedLibrary(), null);
});

test("a write another device has since overtaken shows the newer edit instead of failing", async () => {
  const f = fixture();
  await f.workflow.upsert({ movie, status: "watched", rating: 9 });
  const save = f.client.saveLibrary;
  f.client.saveLibrary = async () => {
    throw new CatalogError("A newer edit of this item exists.", 409);
  };
  const library = await f.workflow.upsert({ movie, status: "skipped" });
  assert.equal(library[0]?.status, "watched");
  f.client.saveLibrary = async () => {
    throw new CatalogError("Catalogue request failed (500)", 500);
  };
  await assert.rejects(f.workflow.upsert({ movie, status: "skipped" }));
  f.client.saveLibrary = save;
});
