import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assignFolds,
  compareToFirst,
  crossValidate,
  measure,
  seededRandom,
  splitByTime,
  standardRankers,
  winShare,
  type LibraryItem,
  type Ranker,
} from "./evaluation.js";
import { movieFromTitle, type LibraryEntry } from "./movie.js";

function item(
  id: number,
  status: LibraryEntry["status"],
  rating?: number,
  votes = 10_000,
): LibraryItem {
  const movie = movieFromTitle({
    id: `tt${id}`,
    title: `Title ${id}`,
    originalTitle: null,
    kind: "movie",
    year: 2000,
    runtimeMinutes: 100,
    synopsis: null,
    posterUrl: null,
    certification: null,
    imdbRating: 7,
    imdbVotes: votes,
    genres: ["Drama"],
    directors: [],
    cast: [],
    languages: ["en"],
  });
  return {
    movie,
    entry: {
      ...movie,
      directorIds: [],
      directorNames: [],
      castIds: [],
      castNames: [],
      status,
      rating,
      updatedAt: `2026-01-${String(id).padStart(2, "0")}`,
    },
  };
}

const items = [
  item(1, "watched", 9),
  item(2, "watched", 6),
  item(3, "watchlist"),
  item(4, "skipped"),
  item(5, "skipped"),
  item(6, "watched", 7),
];

test("the win share counts ties as half and needs both sides", () => {
  assert.equal(winShare([3, 2], [1, 2]), 3.5 / 4);
  assert.equal(winShare([1], [2]), 0);
  assert.equal(winShare([], [2]), null);
});

test("no ranker scores a title it learned from", () => {
  const checker: Ranker = {
    name: "checker",
    predictsRating: false,
    fit: (library) => {
      const seen = new Set(library.map((entry) => entry.imdbId));
      return (movie) => {
        assert.ok(!seen.has(movie.imdbId), `${movie.imdbId} was not hidden`);
        return 1;
      };
    },
  };
  const unseen = item(99, "watched").movie;
  const scores = crossValidate(checker, items, [unseen], [], { folds: 3 });
  for (const score of [...scores.library, ...scores.catalogue])
    assert.ok(Math.abs(score - 1) < 1e-9);
});

test("folds share out every status", () => {
  const many = Array.from({ length: 40 }, (_, i) =>
    item(i + 1, i < 10 ? "skipped" : "watched"),
  );
  const assigned = assignFolds(many, 5, seededRandom(1));
  for (let fold = 0; fold < 5; fold++)
    assert.equal(assigned.filter((f, i) => f === fold && i < 10).length, 2);
});

test("a ranker that knows the answers scores perfectly", () => {
  const metrics = measure(
    { predictsRating: true },
    items,
    { library: [90, 60, 75, 10, 20, 70], catalogue: [30, 40] },
    5_000,
  );
  assert.deepEqual(metrics, {
    ratingError: 0,
    ratingOrder: 1,
    chosenOverSkipped: 1,
    wantedOverSkipped: 1,
    wantedOverCatalogue: 1,
    chosenOverCatalogue: 1,
    top: { chosen: 4, skipped: 2, catalogue: 2 },
  });
});

test("titles under the vote floor count for ratings, not choices", () => {
  const metrics = measure(
    { predictsRating: true },
    [item(1, "watched", 9, 10), item(2, "skipped")],
    { library: [90, 10], catalogue: [] },
    5_000,
  );
  assert.equal(metrics.ratingError, 0);
  assert.equal(metrics.chosenOverSkipped, null);
});

test("the time split learns from the past and predicts the latest edits", () => {
  const { past, recent } = splitByTime([...items].reverse(), 1 / 3);
  assert.deepEqual(
    recent.map(({ entry }) => entry.imdbId),
    ["tt5", "tt6"],
  );
  assert.equal(past.length, 4);
});

test("a ranker compared with itself differs by nothing", () => {
  const ranker = standardRankers([])[0]!;
  const scores = crossValidate(ranker, items, [], [], { folds: 2 });
  const ranked = [
    { ranker, scores },
    { ranker, scores },
  ];
  const [, same] = compareToFirst(ranked, items, 5_000, { draws: 20 });
  assert.deepEqual(same!.chosenOverSkipped, { low: 0, high: 0 });
});
