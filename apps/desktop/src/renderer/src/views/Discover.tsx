import {
  createDiscoverResults,
  visibleDiscoverItems,
} from "../lib/discover-results";
import { useVisibleMedia, mergeTitleMedia } from "../lib/use-visible-media";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import InfiniteScroll from "react-infinite-scroll-component";
import type {
  DiscoverFilters,
  Genre,
  LibraryEntry,
  RankingMode,
  MovieSummary,
  SearchHistoryEntry,
} from "../../../shared/types";
import { titleKey } from "../../../shared/types";
import {
  applySearchHistory,
  matchesSearchHistory,
  snapshotSearchHistory,
} from "../../../shared/search-history";
import {
  listSearchHistory,
  removeSearchHistory,
  saveSearchHistory,
} from "../lib/search-history-store";
import FilterBar from "../components/filter-bar";
import HistoryMenu from "../components/filter-panel/history-menu";
import SortField from "../components/filter-panel/sort-field";
import TitleKindField from "../components/filter-panel/title-kind-field";
import MovieCard from "../components/movie-card";
import OverlayScroll from "../components/overlay-scroll";
import VirtualList from "../components/virtual-list";
import CatalogLoader from "../components/catalog-loader";
import { useNotify } from "../components/notifications";
import { IconGrid, IconList, IconStarOutline } from "../components/icons";
import { enterDelayMs } from "../motion";
import { cn } from "../lib/cn";
import { discoverCountLabel } from "../lib/discover-count";
import {
  iconBtn,
  pageTitleClass,
  segmentedCell,
  segmentedGroup,
} from "../lib/ui";

const SEARCH_DEBOUNCE_MS = 400;
const SCROLLABLE_TARGET_ID = "discover-results-scroll";
const LAYOUT_KEY = "rescore.discover.layout";

type ResultLayout = "list" | "grid";

/** The last layout chosen, so Discover opens the way it was left. */
function readResultLayout(): ResultLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function saveResultLayout(layout: ResultLayout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    /* A layout that is not remembered is only a convenience lost. */
  }
}

export default function Discover({
  library,
  rankingMode,
  filters,
  setFilters,
  genres,
  selectedId,
  onOpen,
  onError,
  inspector,
}: {
  library: LibraryEntry[];
  rankingMode: RankingMode;
  filters: DiscoverFilters;
  setFilters: (filters: DiscoverFilters) => void;
  genres: Genre[];
  selectedId: string | null;
  onOpen: (movie: MovieSummary) => void;
  onError: (message: string) => void;
  inspector: ReactNode;
}): JSX.Element {
  const { containerRef, media } = useVisibleMedia(onError);
  const notify = useNotify();
  const results = useMemo(
    () => createDiscoverResults((filters) => window.api.discover(filters)),
    [],
  );
  const snapshot = useSyncExternalStore(results.subscribe, results.getSnapshot);
  const { items, totalResults, loading } = snapshot;
  const visibleItems = useMemo(
    () => visibleDiscoverItems(snapshot.items, library, filters),
    [snapshot.items, library, filters],
  );
  const [entering, setEntering] = useState(false);
  const [layout, setLayoutState] = useState<ResultLayout>(readResultLayout);
  const setLayout = (next: ResultLayout): void => {
    setLayoutState(next);
    saveResultLayout(next);
  };
  const [history, setHistory] = useState<SearchHistoryEntry[]>([]);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const openedId = useRef<string | null>(null);
  const [historyReplay, setHistoryReplay] = useState(0);

  const filterKey = useMemo(
    () =>
      JSON.stringify({
        ...filters,
        page: 1,
      }),
    [filters],
  );

  useEffect(() => {
    void listSearchHistory().then(setHistory);
  }, []);

  // The search starts from the filters of the render that scheduled it.
  const configureSearch = useEffectEvent(() => results.configure(filters));
  useEffect(() => {
    configureSearch();
    const handle = window.setTimeout(() => {
      void results.replace();
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(handle);
      results.cancel();
    };
  }, [filterKey, historyReplay, results]);
  // Library writes do not search again: visibleDiscoverItems hides watched,
  // watchlist, and skipped titles from `library`, and taste ranking applies
  // from the next search. Only a ranking mode change re-ranks what is loaded.
  const previousRankingMode = useRef(rankingMode);
  useEffect(() => {
    if (previousRankingMode.current === rankingMode) return;
    previousRankingMode.current = rankingMode;
    void results.refresh();
  }, [rankingMode, results]);
  useEffect(() => () => results.dispose(), [results]);
  // Report this view's own errors, and clear only an error it reported:
  // mounting must not wipe a banner raised elsewhere.
  const reportedError = useRef("");
  useEffect(() => {
    if (!snapshot.error && !reportedError.current) return;
    reportedError.current = snapshot.error;
    onError(snapshot.error);
  }, [snapshot.error, onError]);
  // A finished search opens its first title; the items and callbacks it
  // reads are the latest, not reasons to run again.
  const onSearchComplete = useEffectEvent(() => {
    scrollerRef.current?.scrollTo({ top: 0 });
    const first = snapshot.items[0];
    if (first) {
      openedId.current = first.imdbId;
      onOpen(first);
    }
    setEntering(true);
  });
  useEffect(() => {
    if (snapshot.completion?.reset) onSearchComplete();
  }, [snapshot.completion]);
  function canLoadMore(): boolean {
    return !loading && !snapshot.loadingMore && snapshot.canLoadMore;
  }
  function loadMore(): void {
    void results.loadMore();
  }

  function handleCardOpen(movie: MovieSummary): void {
    openedId.current = movie.imdbId;
    onOpen(movie);
  }

  useEffect(() => {
    if (!entering) return;
    const handle = window.setTimeout(() => setEntering(false), 640);
    return () => window.clearTimeout(handle);
  }, [entering]);

  const hasResults = visibleItems.length > 0;

  const refreshing = loading && hasResults;
  const countLabel = discoverCountLabel(totalResults, loading && !items.length);
  const noResults = !loading && !visibleItems.length;
  const activeHistoryId =
    history.find((entry) => matchesSearchHistory(filters, entry))?.id ?? null;

  // Searches are saved only from the star; it removes the search when saved.
  function toggleSavedSearch(): void {
    if (activeHistoryId) {
      removeSavedSearch(activeHistoryId);
      return;
    }
    void saveSearchHistory(snapshotSearchHistory(filters, genres)).then(
      setHistory,
      () => notify({ tone: "error", message: "Could not save this search." }),
    );
  }

  function removeSavedSearch(id: string): void {
    const removed = history.find((entry) => entry.id === id);
    void removeSearchHistory(id).then((next) => {
      setHistory(next);
      if (!removed) return;
      const { id: _id, savedAt: _savedAt, ...input } = removed;
      notify({
        tone: "success",
        message: "Saved search removed.",
        undo: () =>
          saveSearchHistory(input).then(setHistory, () =>
            notify({
              tone: "error",
              message: "Could not restore that saved search.",
            }),
          ),
      });
    });
  }

  return (
    <section
      ref={containerRef}
      className="grid h-full min-h-0 flex-1 grid-cols-1 grid-rows-[1fr_auto] inspect:grid-cols-[minmax(0,1fr)_auto] inspect:grid-rows-none"
    >
      <div className="flex min-h-0 min-w-0 flex-col pt-6 pr-0 pb-4 pl-6">
        {/* Everything that chooses the titles shares one left edge: the kind,
            the history that restores a whole search, then the filters. */}
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3 pr-6">
          <h1 className={pageTitleClass}>Discover</h1>
          <div className="flex items-center gap-2.5">
            <div className="w-72">
              <TitleKindField
                value={filters.titleKind}
                onChange={(titleKind) =>
                  setFilters({
                    ...filters,
                    titleKind,
                    genres: [],
                    withoutGenres: [],
                    sortBy:
                      titleKind !== "movie" && filters.sortBy === "revenue.desc"
                        ? "popularity.desc"
                        : filters.sortBy,
                    page: 1,
                  })
                }
              />
            </div>
            <HistoryMenu
              entries={history}
              activeId={activeHistoryId}
              onApply={(entry) => {
                setFilters(applySearchHistory(filters, entry));
                setHistoryReplay((revision) => revision + 1);
              }}
              onRemove={removeSavedSearch}
            />
            <button
              type="button"
              className={cn(iconBtn("bare"), "size-8")}
              title={activeHistoryId ? "Remove saved search" : "Save search"}
              aria-label="Save search"
              aria-pressed={activeHistoryId !== null}
              onClick={toggleSavedSearch}
            >
              {/* The colour sits on the icon: the button's own text colour
                  comes from iconBtn and would win over a second one. */}
              <IconStarOutline
                className={cn("size-4", activeHistoryId && "text-warn")}
                filled={activeHistoryId !== null}
              />
            </button>
          </div>
        </div>
        <div className="mb-4 pr-6">
          <FilterBar
            filters={filters}
            setFilters={setFilters}
            genres={genres}
          />
        </div>
        {/* How the results are ordered and drawn sits with the results, apart
            from the filters that choose them. The count's text coming and
            going moves nothing: the controls hold the bar's right end. */}
        <div className="mr-6 mb-3 flex items-center justify-between gap-4 border-t border-line pt-3">
          {/* With no results the banner below says so; the count stays for
              screen readers, which the banner does not announce. */}
          <p
            className={cn(
              "m-0 min-w-0 truncate text-sm text-muted tabular",
              noResults && "sr-only",
            )}
            role="status"
            aria-live="polite"
          >
            {countLabel}
          </p>
          <div className="flex shrink-0 items-center gap-2.5">
            <div className="w-52">
              <SortField
                value={filters.sortBy}
                onChange={(sortBy) =>
                  setFilters({ ...filters, sortBy, page: 1 })
                }
              />
            </div>
            <div
              className={segmentedGroup("icon")}
              role="group"
              aria-label="Result layout"
            >
              <button
                type="button"
                className={segmentedCell(layout === "list", "icon")}
                aria-label="List view"
                aria-pressed={layout === "list"}
                onClick={() => setLayout("list")}
              >
                <IconList className="size-3.5" />
                <span aria-hidden="true">List</span>
              </button>
              <button
                type="button"
                className={segmentedCell(layout === "grid", "icon")}
                aria-label="Grid view"
                aria-pressed={layout === "grid"}
                onClick={() => setLayout("grid")}
              >
                <IconGrid className="size-3.5" />
                <span aria-hidden="true">Grid</span>
              </button>
            </div>
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <OverlayScroll
            ref={scrollerRef}
            id={SCROLLABLE_TARGET_ID}
            className={cn(refreshing && "opacity-45")}
          >
            {noResults ? (
              <div className="flex min-h-full flex-col items-center justify-center gap-2 px-4 py-12 text-center">
                <h2 className="m-0 text-base font-semibold text-ink">
                  No titles match these filters
                </h2>
                <p className="m-0 max-w-90 text-sm leading-copy text-muted">
                  Lower the quality floor, widen the year range or clear a genre
                  to see more.
                </p>
              </div>
            ) : null}
            {hasResults ? (
              <InfiniteScroll
                dataLength={visibleItems.length}
                next={loadMore}
                hasMore={canLoadMore()}
                loader={
                  <div
                    className="my-4 mb-2 flex items-center justify-center gap-2.5 text-ui text-muted"
                    role="status"
                  >
                    Loading more titles…
                  </div>
                }
                endMessage={
                  <p className="my-6 text-center text-ui text-faint">
                    You have reached the end of these results.
                  </p>
                }
                scrollableTarget={SCROLLABLE_TARGET_ID}
              >
                <VirtualList
                  items={visibleItems}
                  scrollRef={scrollerRef}
                  getKey={titleKey}
                  grid={layout === "grid"}
                  estimateSize={90}
                  label="Search results"
                  renderItem={(item, index) => {
                    const movie = mergeTitleMedia(item, media);
                    return (
                      <MovieCard
                        key={titleKey(movie)}
                        movie={movie}
                        active={selectedId === titleKey(movie)}
                        layout={layout}
                        entering={entering}
                        enterDelay={enterDelayMs(
                          index,
                          1,
                          layout === "grid" ? 36 : 18,
                        )}
                        onOpen={handleCardOpen}
                      />
                    );
                  }}
                />
              </InfiniteScroll>
            ) : null}
          </OverlayScroll>
          {loading ? (
            <CatalogLoader
              label={
                refreshing ? "Updating results…" : "Searching the catalogue…"
              }
            />
          ) : null}
        </div>
      </div>
      {inspector}
    </section>
  );
}
