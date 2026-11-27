import { AGE_RATINGS, EQUIVALENT_RATINGS } from "../shared/certifications";
import { defaultFilters, SORT_OPTIONS } from "../shared/filters";
import { LANGUAGES, languageQueryCodes } from "../shared/languages";
import {
  genreId,
  movieFromTitle,
  sortMovies,
  type CatalogueTitle,
  type LibraryEntry,
} from "../shared/movie";
import type { RankingMode } from "../shared/ranking-types";
import {
  buildProfile,
  describeProfile,
  forYouHints,
  publicProfile,
  scoreMovie,
} from "./ranking";

/**
 * The Android app keeps no second copy of these tables or rules by hand: this
 * module writes them as JSON into the Android project, and a test fails when
 * the committed files fall behind the desktop sources.
 */
export const ANDROID_SHARED_PATH =
  "apps/android/app/src/main/assets/rescore-shared.json";
export const ANDROID_RANKING_FIXTURE_PATH =
  "apps/android/app/src/test/resources/ranking-parity.json";

export function androidSharedData(): unknown {
  const filters = defaultFilters();
  const aliased = LANGUAGES.map((language) => language.id).filter(
    (id) => languageQueryCodes([id]).join() !== id,
  );
  return {
    languages: LANGUAGES,
    languageAliases: Object.fromEntries(
      aliased.map((id) => [id, languageQueryCodes([id])]),
    ),
    ageRatings: AGE_RATINGS.map((rating) => ({
      id: rating,
      equivalents: EQUIVALENT_RATINGS[rating],
    })),
    sortOptions: SORT_OPTIONS,
    defaultFilters: {
      titleKind: filters.titleKind,
      yearMin: filters.yearMin,
      ratingMin: filters.ratingMin,
      voteCountMin: filters.voteCountMin,
      excludeLanguages: filters.excludeLanguages,
      sortBy: filters.sortBy,
      hideWatched: filters.hideWatched,
    },
  };
}

function title(
  id: string,
  fields: Partial<CatalogueTitle> & Pick<CatalogueTitle, "genres">,
): CatalogueTitle {
  return {
    id,
    title: `Title ${id}`,
    originalTitle: null,
    kind: "movie",
    year: 2000,
    runtimeMinutes: 110,
    synopsis: null,
    posterUrl: null,
    certification: null,
    imdbRating: 7,
    imdbVotes: 10_000,
    directors: [],
    cast: [],
    languages: ["en"],
    ...fields,
  };
}

function entry(
  catalogue: CatalogueTitle,
  status: LibraryEntry["status"],
  rating: number | undefined,
  updatedAt: string,
): LibraryEntry {
  const movie = movieFromTitle(catalogue);
  return {
    ...movie,
    status,
    rating,
    updatedAt,
    ratedAt: rating === undefined ? undefined : updatedAt,
    directorIds: movie.directorIds ?? [],
    directorNames: movie.directorNames ?? [],
    castIds: movie.castIds ?? [],
    castNames: movie.castNames ?? [],
  };
}

/** Library, candidates and the desktop ranker's answers for each mode. */
export function rankingParityFixture(): unknown {
  const library = [
    entry(
      title("tt0000001", {
        genres: ["Drama", "Crime"],
        year: 1994,
        runtimeMinutes: 142,
        directors: ["Frank Darabont"],
        cast: ["Tim Robbins", "Morgan Freeman"],
        imdbRating: 9.3,
        imdbVotes: 2_900_000,
      }),
      "watched",
      10,
      "2026-01-03T10:00:00.000Z",
    ),
    entry(
      title("tt0000002", {
        genres: ["Crime", "Thriller"],
        year: 1995,
        runtimeMinutes: 127,
        directors: ["David Fincher"],
        cast: ["Brad Pitt", "Morgan Freeman"],
        imdbRating: 8.6,
        imdbVotes: 1_800_000,
      }),
      "watched",
      9,
      "2026-02-11T10:00:00.000Z",
    ),
    entry(
      title("tt0000003", {
        genres: ["Comedy", "Romance"],
        year: 2004,
        runtimeMinutes: 97,
        directors: ["Some Director"],
        cast: ["Comic Actor"],
        imdbRating: 6.1,
        imdbVotes: 80_000,
      }),
      "watched",
      4,
      "2026-03-01T10:00:00.000Z",
    ),
    entry(
      title("tt0000004", {
        genres: ["Drama", "Mystery"],
        year: 1999,
        runtimeMinutes: 139,
        directors: ["David Fincher"],
        cast: ["Brad Pitt", "Edward Norton"],
        imdbRating: 8.8,
        imdbVotes: 2_400_000,
        languages: ["en", "fr"],
      }),
      "watched",
      9.5,
      "2026-03-20T10:00:00.000Z",
    ),
    entry(
      title("tt0000005", {
        genres: ["Horror"],
        year: 2012,
        runtimeMinutes: 88,
        directors: ["Fright Maker"],
        cast: ["Scream Queen"],
        imdbRating: 5.4,
        imdbVotes: 30_000,
        languages: ["es"],
      }),
      "watched",
      3,
      "2026-04-02T10:00:00.000Z",
    ),
    entry(
      title("tt0000006", { genres: ["Horror", "Comedy"], year: 2015 }),
      "skipped",
      undefined,
      "2026-04-03T10:00:00.000Z",
    ),
    entry(
      title("tt0000007", { genres: ["Horror"], year: 2016 }),
      "skipped",
      undefined,
      "2026-04-04T10:00:00.000Z",
    ),
    entry(
      title("tt0000008", { genres: ["Horror", "Thriller"], year: 2017 }),
      "skipped",
      undefined,
      "2026-04-05T10:00:00.000Z",
    ),
    entry(
      title("tt0000009", {
        genres: ["Sci-Fi", "Drama"],
        year: 2014,
        directors: ["Christopher Nolan"],
      }),
      "watchlist",
      undefined,
      "2026-05-01T10:00:00.000Z",
    ),
  ];
  const genreNames = [
    "Drama",
    "Crime",
    "Thriller",
    "Comedy",
    "Romance",
    "Mystery",
    "Horror",
    "Sci-Fi",
    "Action",
  ];
  const genres = genreNames.map((name) => ({ id: genreId(name), name }));
  const candidates = [
    title("tt0000010", {
      genres: ["Crime", "Drama"],
      year: 1997,
      runtimeMinutes: 130,
      directors: ["David Fincher"],
      cast: ["Morgan Freeman", "Unknown Actor"],
      imdbRating: 8.1,
      imdbVotes: 600_000,
    }),
    title("tt0000011", {
      genres: ["Horror", "Comedy"],
      year: 2019,
      runtimeMinutes: 92,
      imdbRating: 6.5,
      imdbVotes: 4_500,
    }),
    title("tt0000012", {
      genres: ["Action"],
      year: 2023,
      runtimeMinutes: 175,
      imdbRating: 7.9,
      imdbVotes: 120,
      languages: [],
    }),
    title("tt0000013", {
      genres: [],
      year: null,
      runtimeMinutes: null,
      imdbRating: null,
      imdbVotes: null,
      languages: [],
    }),
    title("tt0000014", {
      genres: ["Drama", "Mystery", "Horror"],
      year: 1999,
      runtimeMinutes: 139,
      directors: ["David Fincher"],
      cast: ["Brad Pitt", "Edward Norton", "Morgan Freeman"],
      imdbRating: 8.8,
      imdbVotes: 2_400_000,
      languages: ["fr"],
    }),
    title("tt0000005", { genres: ["Horror"], year: 2012, imdbRating: 5.4 }),
    title("tt0000003", {
      genres: ["Comedy", "Romance"],
      year: 2004,
      imdbVotes: 1_234_567,
    }),
  ];
  const profile = buildProfile(library, genres);
  const entries = new Map(library.map((item) => [item.imdbId, item]));
  const movies = candidates.map(movieFromTitle);
  const modes: RankingMode[] = ["balanced", "same", "diverse"];
  return {
    library,
    genres,
    candidates,
    profile: publicProfile(profile),
    insights: describeProfile(profile),
    hints: forYouHints(profile),
    emptyInsights: describeProfile(buildProfile([], [])),
    ranked: Object.fromEntries(
      modes.map((mode) => [
        mode,
        sortMovies(
          movies.map((movie) => scoreMovie(movie, profile, mode, entries)),
          "match",
        ).map((movie) => ({
          imdbId: movie.imdbId,
          match: movie.match,
          reasons: movie.reasons,
        })),
      ]),
    ),
  };
}

/** Both files as they should read on disk. */
export function androidExports(): Array<{ path: string; text: string }> {
  return [
    {
      path: ANDROID_SHARED_PATH,
      text: `${JSON.stringify(androidSharedData(), null, 2)}\n`,
    },
    {
      path: ANDROID_RANKING_FIXTURE_PATH,
      text: `${JSON.stringify(rankingParityFixture(), null, 2)}\n`,
    },
  ];
}
