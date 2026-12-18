import assert from "node:assert/strict";
import { test } from "node:test";
import type { LibraryEntry } from "./movie.js";
import {
  fitEnjoyment,
  fitInterest,
  fitLinear,
  outlierWeights,
  type ModelTitle,
} from "./taste-model.js";

const DRAMA = 1;
const HORROR = 2;

function title(genre: number, publicRating = 7): ModelTitle {
  return {
    titleKind: "movie",
    genreIds: [genre],
    voteAverage: publicRating,
    voteCount: 100_000,
    year: 2000,
    runtime: 110,
    originalLanguage: "en",
  };
}

function entry(
  id: number,
  genre: number,
  status: LibraryEntry["status"],
  rating?: number,
  publicRating = 7,
): LibraryEntry {
  return {
    ...title(genre, publicRating),
    imdbId: `tt${id}`,
    mediaType: "movie",
    titleKind: "movie",
    title: `Title ${id}`,
    directorIds: [],
    directorNames: [],
    castIds: [],
    castNames: [],
    status,
    rating,
    updatedAt: "2026-01-01",
  };
}

test("enjoyment follows the public rating and the user's difference from it", () => {
  const library = Array.from({ length: 60 }, (_, i) => {
    const publicRating = 5 + (i % 5);
    const genre = i % 2 ? DRAMA : HORROR;
    const rating = publicRating + (genre === DRAMA ? 0.5 : -0.5);
    return entry(i, genre, "watched", rating, publicRating);
  });
  const { predict } = fitEnjoyment(library);
  assert.ok(Math.abs(predict(title(DRAMA, 8)) - 8.5) < 0.2);
  assert.ok(Math.abs(predict(title(HORROR, 6)) - 5.5) < 0.2);
});

test("interest separates what is chosen from what is skipped", () => {
  const library = Array.from({ length: 60 }, (_, i) =>
    i % 2 ? entry(i, DRAMA, "watched", 7) : entry(i, HORROR, "skipped"),
  );
  const { predict } = fitInterest(library, []);
  assert.ok(predict(title(DRAMA)) > 0.7);
  assert.ok(predict(title(HORROR)) < 0.3);
});

test("unseen titles count against a genre less than skips do", () => {
  const chosen = Array.from({ length: 20 }, (_, i) =>
    entry(i, DRAMA, "watched", 7),
  );
  const skips = Array.from({ length: 20 }, (_, i) =>
    entry(100 + i, DRAMA, "skipped"),
  );
  const horror = Array.from({ length: 20 }, () => title(HORROR));
  const unseen = fitInterest([...chosen, ...skips], horror);
  const skipped = fitInterest(
    [
      ...chosen,
      ...skips,
      ...horror.map((_, i) => entry(200 + i, HORROR, "skipped")),
    ],
    [],
  );
  const drama = unseen.predict(title(DRAMA));
  const unseenHorror = unseen.predict(title(HORROR));
  assert.ok(unseenHorror < drama);
  assert.ok(skipped.predict(title(HORROR)) < unseenHorror);
});

test("a trait seen once moves a prediction less than one seen often", () => {
  const examples = [
    ...Array.from({ length: 20 }, (_, i) => ({
      features: new Map([[i % 2 ? "often" : "other", 1]]),
      target: i % 2 ? 1 : -1,
      weight: 1,
    })),
    { features: new Map([["once", 1]]), target: 1, weight: 1 },
  ];
  const { weights } = fitLinear(examples, "linear", 5);
  assert.ok(weights.get("once")! < weights.get("often")! / 2);
});

test("a library too small to learn from still gives usable predictions", () => {
  assert.ok(Number.isFinite(fitEnjoyment([]).predict(title(DRAMA))));
  assert.equal(fitInterest([], []).predict(title(DRAMA)), 0.5);
});

test("watched titles unlike the watchlist weigh the least", () => {
  const like = entry(1, DRAMA, "watched", 9);
  const unlike = entry(2, HORROR, "watched", 9);
  const weigh = outlierWeights([like, unlike, entry(3, DRAMA, "watchlist")]);
  assert.equal(weigh(unlike), 0.1);
  assert.equal(weigh(like), 0.5);
});
