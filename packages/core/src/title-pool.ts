import { genreId, movieFromTitle, type MovieSummary } from "./movie.js";
import { RANKING } from "./ranking.js";
import type { TitlePool } from "./wire.js";

/** The pool's titles. Posters and synopses are not in it; screens fill them in. */
export function poolMovies(pool: TitlePool): MovieSummary[] {
  // Names repeat across thousands of titles, so each is hashed once.
  const genreIds = pool.genres.map(genreId);
  const personIds = pool.people.map(genreId);
  return pool.titles.map((title) => ({
    ...movieFromTitle({
      ...title,
      originalTitle: null,
      synopsis: null,
      posterUrl: null,
      certification: null,
      genres: [],
      directors: [],
      cast: [],
      languages: title.language ? [title.language] : [],
    }),
    genreIds: title.genres.map((index) => genreIds[index]!),
    directorIds: title.directors.map((index) => personIds[index]!),
    directorNames: title.directors.map((index) => pool.people[index]!),
    castIds: title.cast.map((index) => personIds[index]!),
    castNames: title.cast.map((index) => pool.people[index]!),
  }));
}

/**
 * The unseen titles taste learns from: an even pick by a hash of the id, so
 * the same titles are picked on every device and stay picked as others come
 * and go.
 */
export function unseenSample(
  movies: MovieSummary[],
  inLibrary: (imdbId: string) => boolean,
): MovieSummary[] {
  const stride = Math.max(1, Math.floor(movies.length / RANKING.unseenCount));
  return movies.filter(
    (movie) => genreId(movie.imdbId) % stride === 0 && !inLibrary(movie.imdbId),
  );
}
