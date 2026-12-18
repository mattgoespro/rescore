import assert from "node:assert/strict";
import { test } from "node:test";
import type { LibraryEntry, MovieSummary } from "./movie.js";
import {
  buildTaste,
  describeTaste,
  rankTitles,
  scoreTitle,
} from "./ranking.js";
import { poolMovies, unseenSample } from "./title-pool.js";

const DRAMA = 1;
const HORROR = 2;
const NOW = Date.parse("2026-06-01T00:00:00.000Z");

function title(id: number, genre: number): MovieSummary {
  return {
    imdbId: `tt${id}`,
    mediaType: "movie",
    titleKind: "movie",
    title: `Title ${id}`,
    overview: "",
    posterPath: null,
    backdropPath: null,
    releaseDate: "2000-01-01",
    year: 2000,
    genreIds: [genre],
    originalLanguage: "en",
    voteAverage: 7,
    voteCount: 10_000,
    popularity: 0,
    adult: false,
  };
}

function entries(
  count: number,
  from: number,
  genre: number,
  status: LibraryEntry["status"],
  fields: Partial<LibraryEntry> = {},
): LibraryEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    ...title(from + i, genre),
    directorIds: [],
    directorNames: [],
    castIds: [],
    castNames: [],
    status,
    rating: status === "watched" ? 7 : undefined,
    updatedAt: "2020-01-01T00:00:00.000Z",
    ...fields,
  }));
}

const genres = [
  { id: 1, name: "Drama" },
  { id: 2, name: "Horror" },
];

const taste = (library: LibraryEntry[]) => buildTaste(library, genres, [], NOW);

test("a match is the chance of choosing a title times its predicted rating", () => {
  const ranked = scoreTitle(
    title(999, DRAMA),
    taste([
      ...entries(20, 1, DRAMA, "watched"),
      ...entries(20, 100, HORROR, "skipped"),
    ]),
    "balanced",
  );
  assert.ok(ranked.interest! > 60);
  assert.equal(ranked.predicted, 7);
  assert.ok(Math.abs(ranked.match - (ranked.interest! * 7) / 10) < 0.2);
});

test("a title rated highly but usually skipped ranks below one the user picks", () => {
  const learned = taste([
    ...entries(20, 1, DRAMA, "watched"),
    ...entries(3, 50, HORROR, "watched", { rating: 9 }),
    ...entries(30, 100, HORROR, "skipped"),
  ]);
  const drama = scoreTitle(title(998, DRAMA), learned, "balanced");
  const horror = scoreTitle(title(999, HORROR), learned, "balanced");
  assert.ok(horror.predicted! > drama.predicted!);
  assert.ok(horror.match < drama.match);
  const genre = horror.reasons.find((reason) => reason.label === "Genre");
  assert.equal(genre?.detail, "Horror, rarely your pick");
});

test("recent additions lean Same towards a genre and Diverse away, not Balanced", () => {
  const library = [
    ...entries(10, 1, DRAMA, "watched"),
    ...entries(10, 50, HORROR, "watched"),
    ...entries(10, 100, DRAMA, "skipped"),
    ...entries(10, 150, HORROR, "skipped"),
  ];
  const before = taste([...library, ...entries(5, 200, HORROR, "watchlist")]);
  const after = taste([
    ...library,
    ...entries(5, 200, HORROR, "watchlist", {
      watchlistedAt: "2026-05-30T00:00:00.000Z",
    }),
  ]);
  const match = (
    learned: typeof before,
    mode: Parameters<typeof scoreTitle>[2],
  ) => scoreTitle(title(999, HORROR), learned, mode).match;
  assert.equal(match(after, "balanced"), match(before, "balanced"));
  assert.ok(match(after, "same") > match(after, "balanced") + 1);
  assert.ok(match(after, "diverse") < match(after, "balanced") - 1);
  const reasons = scoreTitle(title(999, HORROR), after, "same").reasons;
  assert.ok(
    reasons.some(
      (reason) => reason.detail === "Close to what you have been adding",
    ),
  );
});

test("Surprise me favours rarely chosen genres but not ones lately skipped", () => {
  const library = [
    ...entries(20, 1, DRAMA, "watched"),
    ...entries(4, 50, HORROR, "watched"),
    ...entries(5, 100, DRAMA, "skipped"),
    ...entries(5, 150, HORROR, "skipped"),
  ];
  const lift = (learned: ReturnType<typeof taste>) =>
    scoreTitle(title(999, HORROR), learned, "diverse").interest! -
    scoreTitle(title(999, HORROR), learned, "balanced").interest!;
  const skippedLately = library.map((entry) =>
    entry.status === "skipped" && entry.genreIds[0] === HORROR
      ? { ...entry, updatedAt: "2026-05-30T00:00:00.000Z" }
      : entry,
  );
  assert.ok(lift(taste(library)) > 5);
  assert.ok(lift(taste(skippedLately)) < lift(taste(library)));
});

test("the date of a rating does not count as recent interest", () => {
  const learned = taste([
    ...entries(10, 1, DRAMA, "watched"),
    ...entries(5, 50, HORROR, "watched", {
      updatedAt: "2026-05-30T00:00:00.000Z",
      ratedAt: "2026-05-30T00:00:00.000Z",
    }),
  ]);
  const older = taste([
    ...entries(10, 1, DRAMA, "watched"),
    ...entries(5, 50, HORROR, "watched"),
  ]);
  const movie = title(999, HORROR);
  assert.deepEqual(
    scoreTitle(movie, learned, "same"),
    scoreTitle(movie, older, "same"),
  );
});

test("the order of the library does not change what is learned", () => {
  const library = [
    ...entries(20, 1, DRAMA, "watched"),
    ...entries(20, 100, HORROR, "skipped"),
  ];
  const movie = title(999, DRAMA);
  assert.deepEqual(
    scoreTitle(movie, taste(library), "balanced"),
    scoreTitle(movie, taste([...library].reverse()), "balanced"),
  );
});

test("ranking many titles keeps the best and explains them", () => {
  const learned = taste([
    ...entries(20, 1, DRAMA, "watched"),
    ...entries(20, 100, HORROR, "skipped"),
  ]);
  const best = rankTitles(
    [title(900, HORROR), title(901, DRAMA), title(902, HORROR)],
    learned,
    "balanced",
    1,
  );
  assert.deepEqual(
    best.map((movie) => movie.imdbId),
    ["tt901"],
  );
  assert.ok(best[0]!.reasons.length);
});

test("insights name what the user chooses and what they pass on", () => {
  const insights = describeTaste(
    taste([
      ...entries(20, 1, DRAMA, "watched"),
      ...entries(20, 100, HORROR, "skipped"),
    ]),
  );
  assert.ok(insights.includes("You tend to choose Drama."));
  assert.ok(insights.includes("You tend to pass on Horror."));
});

test("the pool becomes titles, and unseen ones are picked by id alone", () => {
  const movies = poolMovies({
    genres: ["Drama"],
    people: ["Ann Lee", "Bo Park"],
    titles: Array.from({ length: 3_000 }, (_, i) => ({
      id: `tt${i}`,
      title: `Title ${i}`,
      kind: "movie",
      year: 2000,
      runtimeMinutes: 100,
      imdbRating: 7,
      imdbVotes: 6_000,
      language: "en",
      genres: [0],
      directors: [1],
      cast: [0],
    })),
  });
  assert.deepEqual(movies[0]!.directorNames, ["Bo Park"]);
  assert.equal(movies[0]!.originalLanguage, "en");
  const sample = unseenSample(movies, () => false);
  assert.ok(sample.length > 500 && sample.length < 1_000);
  const without = unseenSample(movies, (id) => id === sample[0]!.imdbId);
  assert.deepEqual(without, sample.slice(1));
});
