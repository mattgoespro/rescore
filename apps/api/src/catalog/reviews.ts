import type Database from "better-sqlite3";
import type { TitleReview } from "@rescore/core/wire";

/** Titles whose reviews are kept; the least recently fetched go first. */
export const REVIEW_CACHE_LIMIT = 2_000;

/** What the catalogue keeps of a title's TMDb reviews. */
export interface StoredReviews {
  id: string;
  /** Null when TMDb has no record of the title. */
  tmdbId: number | null;
  /** "movie" or "tv", as TMDb files the title. */
  tmdbKind: "movie" | "tv" | null;
  tmdbRating: number | null;
  tmdbVotes: number | null;
  totalReviews: number;
  reviews: TitleReview[];
  fetchedAt: string;
}

interface ReviewRow {
  title_id: string;
  tmdb_id: number | null;
  tmdb_kind: string | null;
  tmdb_rating: number | null;
  tmdb_votes: number | null;
  total_reviews: number;
  reviews: string;
  fetched_at: string;
}

export function readReviews(
  db: Database.Database,
  id: string,
): StoredReviews | null {
  const row = db
    .prepare("SELECT * FROM title_reviews WHERE title_id = ?")
    .get(id.toLowerCase()) as ReviewRow | undefined;
  if (!row) return null;
  let reviews: TitleReview[] = [];
  try {
    reviews = JSON.parse(row.reviews) as TitleReview[];
  } catch {
    // A damaged row reads as stale, so the next request fetches it again.
    return null;
  }
  return {
    id: row.title_id,
    tmdbId: row.tmdb_id,
    tmdbKind:
      row.tmdb_kind === "movie" || row.tmdb_kind === "tv"
        ? row.tmdb_kind
        : null,
    tmdbRating: row.tmdb_rating,
    tmdbVotes: row.tmdb_votes,
    totalReviews: row.total_reviews,
    reviews,
    fetchedAt: row.fetched_at,
  };
}

export function writeReviews(
  db: Database.Database,
  stored: StoredReviews,
  limit = REVIEW_CACHE_LIMIT,
): void {
  db.transaction(() => {
    db.prepare(
      `INSERT INTO title_reviews(title_id, tmdb_id, tmdb_kind, tmdb_rating, tmdb_votes, total_reviews, reviews, fetched_at)
       VALUES (@id, @tmdbId, @tmdbKind, @tmdbRating, @tmdbVotes, @totalReviews, @reviews, @fetchedAt)
       ON CONFLICT(title_id) DO UPDATE SET
         tmdb_id = excluded.tmdb_id, tmdb_kind = excluded.tmdb_kind,
         tmdb_rating = excluded.tmdb_rating, tmdb_votes = excluded.tmdb_votes,
         total_reviews = excluded.total_reviews, reviews = excluded.reviews,
         fetched_at = excluded.fetched_at`,
    ).run({
      ...stored,
      id: stored.id.toLowerCase(),
      reviews: JSON.stringify(stored.reviews),
    });
    db.prepare(
      `DELETE FROM title_reviews WHERE fetched_at <
         (SELECT fetched_at FROM title_reviews INDEXED BY title_reviews_fetched_idx
          ORDER BY fetched_at DESC LIMIT 1 OFFSET ?)`,
    ).run(limit - 1);
  })();
}
