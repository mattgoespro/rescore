import { languageName } from "../../../shared/languages";
import type { DiscoverFilters, Genre } from "../../../shared/types";
import { defaultFilters, mediaTypeOf } from "../../../shared/types";
import {
  runtimeCaption,
  yearCaption,
} from "../components/filter-panel/captions";
import {
  RUNTIME_CEILING,
  RUNTIME_FLOOR,
  YEAR_CEILING,
  YEAR_FLOOR,
} from "../components/filter-panel/constants";

export type FilterFieldId =
  | "genres"
  | "languages"
  | "ageRatings"
  | "released"
  | "quality"
  | "runtime"
  | "hiding";

/**
 * One filter in the Discover bar, shown as a pill that opens its editor.
 * Type, sort and the query are view controls, not filters, and are never
 * fields here.
 */
export interface FilterFieldSpec {
  id: FilterFieldId;
  /** Pill label, read before the summary ("Genres", "Hiding"). */
  label: string;
  /** The editor's accessible label. */
  name: string;
  changed: (filters: DiscoverFilters) => boolean;
  /** The whole setting, for the pill's tooltip and accessible name. */
  summary: (filters: DiscoverFilters, genres: readonly Genre[]) => string;
  /**
   * For fields that both include and exclude: the pill shows `lead`, which
   * may truncate, then the excluded values pinned after it so a long lead
   * can never push them out of view.
   */
  exclusionTail?: (
    filters: DiscoverFilters,
    genres: readonly Genre[],
  ) => { lead: string; excluded: string[] };
  /** The filter values that put this field back to its default. */
  clear: () => Partial<DiscoverFilters>;
}

const base = defaultFilters();

/** Range ends at or past the slider's limit mean "no limit", stored or not. */
function sameRange(
  a: [number | null, number | null],
  b: [number | null, number | null],
  floor: number,
  ceiling: number,
): boolean {
  const low = (v: number | null) => (v == null || v <= floor ? floor : v);
  const high = (v: number | null) => (v == null || v >= ceiling ? ceiling : v);
  return low(a[0]) === low(b[0]) && high(a[1]) === high(b[1]);
}

function sameSet(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

export function compactCount(value: number): string {
  if (value < 1000) return String(value);
  const thousands = value / 1000;
  return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}k`;
}

function genreNames(ids: number[], genres: readonly Genre[]): string[] {
  const names = new Map(genres.map((genre) => [genre.id, genre.name]));
  return ids.map((id) => names.get(id) ?? `Genre ${id}`);
}

export const FILTER_FIELDS: readonly FilterFieldSpec[] = [
  {
    id: "genres",
    label: "Genres",
    name: "Genres",
    changed: (f) => f.genres.length > 0 || f.withoutGenres.length > 0,
    summary: (f, genres) => {
      const parts: string[] = [];
      if (f.genres.length) parts.push(genreNames(f.genres, genres).join(", "));
      if (f.withoutGenres.length)
        parts.push(`not ${genreNames(f.withoutGenres, genres).join(", ")}`);
      return parts.length ? parts.join("; ") : "Any";
    },
    exclusionTail: (f, genres) => ({
      lead: f.genres.length ? genreNames(f.genres, genres).join(", ") : "Any",
      excluded: genreNames(f.withoutGenres, genres),
    }),
    clear: () => ({ genres: [], withoutGenres: [] }),
  },
  {
    id: "languages",
    label: "Language",
    name: "Original language",
    changed: (f) => f.languages.length > 0,
    summary: (f) =>
      f.languages.length ? f.languages.map(languageName).join(", ") : "Any",
    clear: () => ({ languages: [] }),
  },
  {
    id: "ageRatings",
    label: "Age rating",
    name: "Age rating",
    changed: (f) => f.ageRatings.length > 0,
    summary: (f) => (f.ageRatings.length ? f.ageRatings.join(", ") : "Any"),
    clear: () => ({ ageRatings: [] }),
  },
  {
    id: "released",
    label: "Released",
    name: "Release year",
    changed: (f) =>
      !sameRange(
        [f.yearMin, f.yearMax],
        [base.yearMin, base.yearMax],
        YEAR_FLOOR,
        YEAR_CEILING,
      ),
    summary: (f) => yearCaption(f.yearMin, f.yearMax),
    clear: () => ({ yearMin: base.yearMin, yearMax: base.yearMax }),
  },
  {
    id: "quality",
    label: "Quality",
    name: "Quality floor",
    changed: (f) =>
      f.ratingMin !== base.ratingMin ||
      f.ratingMax !== base.ratingMax ||
      f.voteCountMin !== base.voteCountMin,
    summary: (f) =>
      `${f.ratingMin > 0 ? `IMDb ${f.ratingMin.toFixed(1)}+` : "Any rating"}, ${
        f.voteCountMin > 0
          ? `${compactCount(f.voteCountMin)}+ votes`
          : "any votes"
      }`,
    clear: () => ({
      ratingMin: base.ratingMin,
      ratingMax: base.ratingMax,
      voteCountMin: base.voteCountMin,
    }),
  },
  {
    id: "runtime",
    label: "Runtime",
    name: "Runtime",
    changed: (f) =>
      !sameRange(
        [f.runtimeMin, f.runtimeMax],
        [base.runtimeMin, base.runtimeMax],
        RUNTIME_FLOOR,
        RUNTIME_CEILING,
      ),
    summary: (f) => runtimeCaption(f.runtimeMin, f.runtimeMax),
    clear: () => ({ runtimeMin: base.runtimeMin, runtimeMax: base.runtimeMax }),
  },
  {
    id: "hiding",
    label: "Hiding",
    name: "Hidden titles",
    changed: (f) =>
      f.hideWatched !== base.hideWatched ||
      f.hideWatchlist !== base.hideWatchlist ||
      f.hideMissingPoster !== base.hideMissingPoster ||
      f.hideMissingSynopsis !== base.hideMissingSynopsis ||
      !sameSet(f.excludeLanguages, base.excludeLanguages),
    summary: (f) => {
      const parts: string[] = [];
      if (f.hideWatched) parts.push("Watched");
      if (f.hideWatchlist) parts.push("Watchlist");
      if (f.hideMissingPoster) parts.push("No posters");
      if (f.hideMissingSynopsis) parts.push("No synopsis");
      if (f.excludeLanguages.length === 1)
        parts.push(languageName(f.excludeLanguages[0]!));
      else if (f.excludeLanguages.length > 1)
        parts.push(`${f.excludeLanguages.length} languages`);
      return parts.length ? parts.join(", ") : "nothing";
    },
    clear: () => ({
      hideWatched: base.hideWatched,
      hideWatchlist: base.hideWatchlist,
      hideMissingPoster: base.hideMissingPoster,
      hideMissingSynopsis: base.hideMissingSynopsis,
      excludeLanguages: [...base.excludeLanguages],
    }),
  },
];

/** "Episode length" for TV, where runtime is per episode. */
export function fieldLabel(
  field: FilterFieldSpec,
  filters: DiscoverFilters,
): string {
  return field.id === "runtime" && mediaTypeOf(filters.titleKind) === "tv"
    ? "Episode length"
    : field.label;
}

/** Filters that differ from a fresh search; type, sort and query never count. */
export function activeFilterCount(filters: DiscoverFilters): number {
  return FILTER_FIELDS.filter((field) => field.changed(filters)).length;
}

/** Every filter back to its default; the query, type and sort stay. */
export function resetFilters(filters: DiscoverFilters): DiscoverFilters {
  return FILTER_FIELDS.reduce<DiscoverFilters>(
    (next, field) => ({ ...next, ...field.clear() }),
    { ...filters, page: 1 },
  );
}
