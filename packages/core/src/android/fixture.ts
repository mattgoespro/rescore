import {
  genreId,
  movieFromTitle,
  sortMovies,
  type CatalogueTitle,
  type LibraryEntry,
} from "../movie.js";
import type { RankedMovie, RankingMode } from "../ranking-types.js";
import {
  buildTaste,
  describeTaste,
  publicProfile,
  rankTitles,
  scoreTitle,
} from "../ranking.js";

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
  watchlistedAt?: string,
): LibraryEntry {
  const movie = movieFromTitle(catalogue);
  return {
    ...movie,
    status,
    rating,
    updatedAt,
    watchlistedAt,
    ratedAt: rating === undefined ? undefined : updatedAt,
    directorIds: movie.directorIds ?? [],
    directorNames: movie.directorNames ?? [],
    castIds: movie.castIds ?? [],
    castNames: movie.castNames ?? [],
  };
}

const NOW = "2026-06-01T10:00:00.000Z";

/** Enough varied titles that both models tune themselves, as they do in use. */
function manyTitles(from: number, count: number): CatalogueTitle[] {
  const genres = [
    ["Drama", "Romance"],
    ["Action", "Sci-Fi"],
    ["Crime", "Drama", "Thriller"],
    ["Comedy"],
    ["Horror", "Thriller"],
  ];
  return Array.from({ length: count }, (_, i) =>
    title(`tt${String(from + i).padStart(7, "0")}`, {
      genres: genres[(i * 3) % 5]!,
      kind: i % 9 === 4 ? "tvSeries" : "movie",
      year: 1960 + ((i * 17) % 65),
      runtimeMinutes: 80 + ((i * 13) % 90),
      imdbRating: 4 + ((i * 7) % 50) / 10,
      imdbVotes: 5_000 + i * i * 900,
      directors: [`Director ${i % 7}`],
      cast: [`Actor ${i % 5}`, `Actor ${5 + (i % 4)}`],
      languages: [["en", "en", "ko", "fr"][i % 4]!],
    }),
  );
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
      "2026-05-01T10:00:00.000Z",
    ),
    ...manyTitles(100, 45).map((item, i) => {
      const day = (months: number): string =>
        new Date(Date.UTC(2026, months, 1 + (i % 28))).toISOString();
      if (i % 4 === 1) return entry(item, "skipped", undefined, day(i % 5));
      if (i % 4 === 2)
        return entry(item, "watchlist", undefined, day(i % 5), day(i % 5));
      return entry(
        item,
        "watched",
        Math.min(10, Math.round(item.imdbRating! + (i % 3) - 1)),
        day(i % 5),
        i % 8 === 0 ? day(0) : undefined,
      );
    }),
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
  const unseen = manyTitles(500, 60);
  const now = Date.parse(NOW);
  const taste = buildTaste(library, genres, unseen.map(movieFromTitle), now);
  const movies = candidates.map(movieFromTitle);
  const pool = [...movies, ...unseen.map(movieFromTitle)];
  const modes: RankingMode[] = ["balanced", "same", "diverse"];
  const answers = (ranked: RankedMovie[]): unknown =>
    ranked.map(({ imdbId, match, interest, predicted, reasons }) => ({
      imdbId,
      match,
      interest,
      predicted,
      reasons,
    }));
  return {
    now: NOW,
    library,
    genres,
    candidates,
    unseen,
    profile: publicProfile(taste.profile),
    insights: describeTaste(taste),
    emptyInsights: describeTaste(buildTaste([], [], [], now)),
    ranked: Object.fromEntries(
      modes.map((mode) => [
        mode,
        answers(
          sortMovies(
            movies.map((movie) => scoreTitle(movie, taste, mode)),
            "match",
          ),
        ),
      ]),
    ),
    /** The first of the candidates and unseen titles together. */
    best: answers(rankTitles(pool, taste, "balanced", 12)),
  };
}
