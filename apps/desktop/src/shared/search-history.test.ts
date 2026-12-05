import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultFilters, type DiscoverFilters } from "@rescore/core/filters";
import {
  snapshotSearchHistory,
  applySearchHistory,
  normalizeDiscoverFilters,
  normalizeSearchHistory,
  upsertSearchHistory,
} from "./search-history";

test("history round trips the whole form and clears unrelated current filters", () => {
  const filters: DiscoverFilters = {
    ...defaultFilters(),
    query: "Heat",
    voteCountMin: 5000,
    runtimeMax: 180,
    withoutGenres: [5],
    languages: ["ja", "ko"],
    ageRatings: ["R", "NC-17"],
    excludeLanguages: ["fr"],
    hideWatched: false,
    hideMissingPoster: true,
    hideMissingSynopsis: true,
  };
  const [entry] = normalizeSearchHistory(
    upsertSearchHistory([], snapshotSearchHistory(filters, [])),
  );
  assert.deepEqual(
    applySearchHistory(
      { ...defaultFilters(), query: "unrelated", runtimeMin: 200 },
      entry,
    ),
    filters,
  );
});

test("saved exclusions retain IMDb and compatibility codes but reject unknown values", () => {
  const snapshot = snapshotSearchHistory(defaultFilters(), []);
  const [entry] = normalizeSearchHistory([
    {
      ...snapshot,
      id: "languages",
      savedAt: "fixture",
      filters: {
        ...snapshot.filters,
        excludeLanguages: [
          "ase",
          "tlh",
          "zxx",
          "cn",
          "iw",
          "ig",
          "nb",
          "nn",
          "fy",
          "not-a-language",
          123,
          null,
        ],
      },
    },
  ]);
  assert.deepEqual(
    applySearchHistory(defaultFilters(), entry).excludeLanguages,
    ["ase", "tlh", "zxx", "cn", "iw", "ig", "nb", "nn", "fy"],
  );
});

test("legacy history restores saved fields over defaults, not the active search", () => {
  const entry = {
    id: "old",
    savedAt: "fixture",
    titleKind: "tv" as const,
    genres: [{ id: 1, name: "Drama" }],
    yearMin: 1990,
    yearMax: 2000,
    ratingMin: 8,
    sortBy: "vote_average.desc",
  };
  const restored = applySearchHistory(
    {
      ...defaultFilters(),
      query: "unrelated",
      voteCountMin: 999999,
      runtimeMin: 200,
    },
    entry,
  );
  assert.equal(restored.query, "");
  assert.equal(restored.voteCountMin, defaultFilters().voteCountMin);
  assert.equal(restored.runtimeMin, null);
  assert.deepEqual(restored.genres, [1]);
});

test("saved empty language exclusions override the defaults when replayed", () => {
  const filters: DiscoverFilters = {
    ...defaultFilters(),
    excludeLanguages: [],
  };
  const [entry] = normalizeSearchHistory(
    upsertSearchHistory([], snapshotSearchHistory(filters, [])),
  );
  assert.deepEqual(
    applySearchHistory(defaultFilters(), entry).excludeLanguages,
    [],
  );
});

test("stored discover filters restore whole, and malformed ones fall back", () => {
  const filters: DiscoverFilters = {
    ...defaultFilters(),
    titleKind: "tv",
    genres: [18],
    yearMin: null,
    languages: ["ja"],
    ageRatings: ["R"],
    sortBy: "primary_release_date.asc",
    hideWatchlist: true,
  };
  const { page: _page, ...stored } = filters;
  assert.deepEqual(
    normalizeDiscoverFilters(JSON.parse(JSON.stringify(stored))),
    filters,
  );
  assert.deepEqual(normalizeDiscoverFilters(null), defaultFilters());
  const bad = normalizeDiscoverFilters({ sortBy: "gone", languages: ["zz9"] });
  assert.equal(bad.sortBy, "match");
  assert.deepEqual(bad.languages, []);
});
