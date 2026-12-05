import { normalizeDiscoverFilters } from "../../../shared/search-history";
import { defaultFilters, type DiscoverFilters } from "../../../shared/types";

const STORAGE_KEY = "rescore.discover.filters";

/** The filters Discover was left with, so a restart opens the same search. */
export function readDiscoverFilters(): DiscoverFilters {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeDiscoverFilters(JSON.parse(raw)) : defaultFilters();
  } catch {
    return defaultFilters();
  }
}

export function saveDiscoverFilters(filters: DiscoverFilters): void {
  const { page: _page, cursor: _cursor, ...rest } = filters;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rest));
  } catch {
    /* Filters that are not remembered are only a convenience lost. */
  }
}
