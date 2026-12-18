import type { TitleReview, TitleReviews } from "@rescore/core/wire";
import type { StoredReviews } from "../catalog/reviews.js";
import { now } from "../catalog/now.js";
import { emit } from "../log/write.js";
import type { CatalogDatabase } from "./catalog-db.js";
import { tmdbJson } from "./tmdb-posters.js";

/** Reviews older than this are fetched again when the title is opened. */
export const REVIEW_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** TMDb pages of 20 reviews read per title; the TMDb link has the rest. */
const REVIEW_PAGES = 3;
/** Review text past this many characters is cut; the link reads the rest. */
export const REVIEW_TEXT_LIMIT = 4_000;

export class TitleNotFoundError extends Error {
  constructor() {
    super("Title not found");
  }
}

interface TmdbReview {
  author?: string | null;
  author_details?: {
    name?: string | null;
    username?: string | null;
    rating?: number | null;
  } | null;
  content?: string | null;
  created_at?: string | null;
  url?: string | null;
}

interface TmdbReviewPage {
  results?: TmdbReview[];
  total_pages?: number;
  total_results?: number;
}

interface TmdbDetails {
  vote_average?: number | null;
  vote_count?: number | null;
  reviews?: TmdbReviewPage;
}

interface FindResponse {
  movie_results?: Array<{ id?: number }>;
  tv_results?: Array<{ id?: number }>;
}

/** Fetches in flight by title, so a second request joins the first. */
const inflight = new Map<string, Promise<TitleReviews>>();

/**
 * A title's TMDb reviews: from the catalogue while under a week old, else
 * fetched again. A failed refresh answers with the older copy when there is
 * one.
 */
export function titleReviews(
  catalog: CatalogDatabase,
  rawId: string,
  clock: () => number = Date.now,
): Promise<TitleReviews> {
  const id = rawId.toLowerCase();
  const stored = catalog.storedReviews(id);
  if (stored && clock() - Date.parse(stored.fetchedAt) < REVIEW_TTL_MS)
    return Promise.resolve(toDto(stored));
  let pending = inflight.get(id);
  if (!pending) {
    pending = refresh(catalog, id, stored).finally(() => inflight.delete(id));
    inflight.set(id, pending);
  }
  return pending;
}

async function refresh(
  catalog: CatalogDatabase,
  id: string,
  stored: StoredReviews | null,
): Promise<TitleReviews> {
  const title = catalog.mediaFor([id])[0];
  if (!title) throw new TitleNotFoundError();
  try {
    const fresh = await fetchReviews(id, title.kind, stored);
    catalog.storeReviews(fresh);
    return toDto(fresh);
  } catch (error) {
    if (!stored) throw error;
    emit({
      channel: "posters",
      phase: "posters",
      level: "warn",
      message: `TMDb reviews for ${catalog.titleLabel(id) ?? id} kept from ${stored.fetchedAt}: ${error instanceof Error ? error.message : String(error)}`,
    });
    return toDto(stored);
  }
}

async function fetchReviews(
  id: string,
  kind: string,
  stored: StoredReviews | null,
): Promise<StoredReviews> {
  const match =
    stored?.tmdbId != null && stored.tmdbKind
      ? { tmdbId: stored.tmdbId, tmdbKind: stored.tmdbKind }
      : await findTmdbTitle(id, kind);
  const empty: StoredReviews = {
    id,
    tmdbId: null,
    tmdbKind: null,
    tmdbRating: null,
    tmdbVotes: null,
    totalReviews: 0,
    reviews: [],
    fetchedAt: now(),
  };
  if (!match) return empty;
  const base = `/${match.tmdbKind}/${match.tmdbId}`;
  const details = await tmdbJson<TmdbDetails>(base, {
    language: "en-US",
    append_to_response: "reviews",
  });
  if (!details) return empty;
  const pages = [details.reviews ?? {}];
  const totalPages = Math.min(REVIEW_PAGES, details.reviews?.total_pages ?? 1);
  for (let page = 2; page <= totalPages; page++) {
    const next = await tmdbJson<TmdbReviewPage>(`${base}/reviews`, {
      language: "en-US",
      page: String(page),
    });
    if (next) pages.push(next);
  }
  const reviews = mergeReviews(pages.flatMap((page) => page.results ?? []));
  return {
    id,
    tmdbId: match.tmdbId,
    tmdbKind: match.tmdbKind,
    tmdbRating: details.vote_count ? (details.vote_average ?? null) : null,
    tmdbVotes: details.vote_count ?? null,
    totalReviews: Math.max(details.reviews?.total_results ?? 0, reviews.length),
    reviews,
    fetchedAt: now(),
  };
}

async function findTmdbTitle(
  id: string,
  kind: string,
): Promise<{ tmdbId: number; tmdbKind: "movie" | "tv" } | null> {
  const found = await tmdbJson<FindResponse>(
    `/find/${encodeURIComponent(id)}`,
    { external_source: "imdb_id" },
  );
  const movies = (found?.movie_results ?? []).map((hit) => ({
    tmdbId: hit.id,
    tmdbKind: "movie" as const,
  }));
  const shows = (found?.tv_results ?? []).map((hit) => ({
    tmdbId: hit.id,
    tmdbKind: "tv" as const,
  }));
  const ordered =
    kind === "tv" || kind === "miniseries"
      ? [...shows, ...movies]
      : [...movies, ...shows];
  const hit = ordered.find((item) => typeof item.tmdbId === "number");
  return hit ? { tmdbId: hit.tmdbId!, tmdbKind: hit.tmdbKind } : null;
}

/** Newest first, each review once, as plain text. */
export function mergeReviews(raw: TmdbReview[]): TitleReview[] {
  const seen = new Set<string>();
  const reviews: TitleReview[] = [];
  for (const item of raw) {
    const content = plainText(item.content ?? "");
    const url = item.url?.trim() ?? "";
    const key = url || `${item.author ?? ""}\n${item.created_at ?? ""}`;
    if (!content || seen.has(key)) continue;
    seen.add(key);
    const rating = item.author_details?.rating;
    reviews.push({
      author:
        item.author_details?.name?.trim() ||
        item.author?.trim() ||
        item.author_details?.username?.trim() ||
        "Anonymous",
      rating:
        typeof rating === "number" && rating >= 0 && rating <= 10
          ? rating
          : null,
      createdAt: item.created_at ?? "",
      content,
      url,
    });
  }
  return reviews.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * TMDb review text is loose Markdown with HTML breaks. Emphasis marks and tags
 * are dropped, paragraphs kept, and very long reviews cut at a word.
 */
export function plainText(content: string): string {
  const text = content
    .replace(/\r\n?/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\*\*|__/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.length <= REVIEW_TEXT_LIMIT) return text;
  const cut = text.slice(0, REVIEW_TEXT_LIMIT);
  const space = cut.lastIndexOf(" ");
  return `${(space > REVIEW_TEXT_LIMIT * 0.8 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function toDto(stored: StoredReviews): TitleReviews {
  return {
    id: stored.id,
    tmdbRating: stored.tmdbRating,
    tmdbVotes: stored.tmdbVotes,
    totalReviews: stored.totalReviews,
    reviews: stored.reviews,
    tmdbUrl:
      stored.tmdbId != null && stored.tmdbKind
        ? `https://www.themoviedb.org/${stored.tmdbKind}/${stored.tmdbId}/reviews`
        : null,
    fetchedAt: stored.fetchedAt,
  };
}
