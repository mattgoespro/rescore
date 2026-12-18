import type { LibraryEntryDto } from "@rescore/core/wire";
import { movieFromTitle, type LibraryEntry } from "@rescore/core/movie";

export function libraryEntryFromDto(row: LibraryEntryDto): LibraryEntry {
  const movie = movieFromTitle(row.title);
  return {
    ...movie,
    status: row.status,
    rating: row.personalRating ?? undefined,
    updatedAt: row.updatedAt,
    ratedAt: row.ratedAt ?? undefined,
    watchlistedAt: row.watchlistedAt ?? undefined,
    directorIds: movie.directorIds ?? [],
    directorNames: movie.directorNames ?? [],
    castIds: movie.castIds ?? [],
    castNames: movie.castNames ?? [],
  };
}
