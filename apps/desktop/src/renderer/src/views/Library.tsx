import LoadingOverlay from "../components/loading-overlay";
import { useVisibleMedia, mergeTitleMedia } from "../lib/use-visible-media";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type {
  LibraryEntry,
  MovieSummary,
  RankingMode,
} from "../../../shared/types";
import {
  posterUrl,
  SORT_OPTIONS,
  sortMovies,
  titleKey,
  titleKindLabel,
} from "../../../shared/types";
import SortField from "../components/filter-panel/sort-field";
import { errorMessage } from "../lib/error-message";
import { AgeCaption } from "../components/movie-card";
import { cn } from "../lib/cn";
import { libraryMovie } from "../lib/library-movie";
import { btn, pageTitleClass, rankedRow, rankedThumb } from "../lib/ui";
import OverlayScroll from "../components/overlay-scroll";
import VirtualList from "../components/virtual-list";

// The same words as the preview panel's library choice.
const SHELVES = [
  { id: "watched", label: "Watched" },
  { id: "watchlist", label: "Watchlist" },
  { id: "skipped", label: "Not for me" },
] as const;

type Shelf = (typeof SHELVES)[number]["id"];

// What fills each shelf, said where it is empty.
const EMPTY_SHELF: Record<Shelf, string> = {
  watched: "Search for a title you know well and rate it to start the pattern.",
  watchlist: "Save a title to your watchlist from its preview to keep it here.",
  skipped: "Titles you mark Not for me leave your results and gather here.",
};

const SORT_KEY = "rescore.library.sort";

/** The last order chosen, so the shelves open the way they were left. */
function readLibrarySort(): string {
  try {
    const stored = localStorage.getItem(SORT_KEY);
    return SORT_OPTIONS.some((option) => option.value === stored)
      ? stored!
      : "match";
  } catch {
    return "match";
  }
}

function saveLibrarySort(sortBy: string): void {
  try {
    localStorage.setItem(SORT_KEY, sortBy);
  } catch {
    /* An order that is not remembered is only a convenience lost. */
  }
}

/** Everything the summary cards and shelf counts show, in one pass. */
function libraryStats(library: LibraryEntry[], genreMap: Map<number, string>) {
  const shelves: Record<Shelf, number> = {
    watched: 0,
    watchlist: 0,
    skipped: 0,
  };
  const histogram = Array.from({ length: 10 }, (_, i) => ({
    score: i + 1,
    count: 0,
  }));
  const genreCounts = new Map<string, number>();
  let rated = 0;
  let ratingSum = 0;
  for (const entry of library) {
    shelves[entry.status] += 1;
    if (entry.rating != null) {
      rated += 1;
      ratingSum += entry.rating;
      const bar = histogram[Math.round(entry.rating) - 1];
      if (bar) bar.count += 1;
    }
    if (entry.status !== "watched") continue;
    for (const id of entry.genreIds) {
      const name = genreMap.get(id) ?? "Other";
      genreCounts.set(name, (genreCounts.get(name) ?? 0) + 1);
    }
  }
  const topGenres = [...genreCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  return {
    shelves,
    histogram,
    histogramPeak: Math.max(1, ...histogram.map((bar) => bar.count)),
    rated,
    average: rated ? ratingSum / rated : 0,
    topGenres,
    genrePeak: Math.max(1, ...topGenres.map(([, count]) => count)),
  };
}

export default function Library({
  library,
  genreMap,
  rankingMode,
  selectedId,
  onOpen,
  onError,
  onRemove,
  busy,
  inspector,
}: {
  library: LibraryEntry[];
  genreMap: Map<number, string>;
  rankingMode: RankingMode;
  selectedId: string | null;
  onOpen: (movie: MovieSummary) => void;
  onError: (message: string) => void;
  onRemove: (id: string, mediaType: LibraryEntry["mediaType"]) => Promise<void>;
  busy: boolean;
  /** The open title's details, beside the shelves while one is open. */
  inspector: ReactNode | null;
}): JSX.Element {
  const [tab, setTab] = useState<Shelf>("watched");
  const tabsRef = useRef<HTMLDivElement>(null);
  const { containerRef, media } = useVisibleMedia(onError);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [sortBy, setSortByState] = useState(readLibrarySort);
  const setSortBy = (next: string): void => {
    setSortByState(next);
    saveLibrarySort(next);
  };
  const shelfEntries = useMemo(
    () => library.filter((entry) => entry.status === tab),
    [library, tab],
  );

  // Best match scores the shelf with the same taste ranking as Discover.
  // Within a shelf every title shares its status, so the ranker's penalty
  // for watched or skipped titles moves them all alike.
  const [matches, setMatches] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  useEffect(() => {
    if (sortBy !== "match" || !shelfEntries.length) return;
    let current = true;
    window.api.movieMeta(shelfEntries.map(libraryMovie)).then(
      (meta) => {
        if (!current) return;
        setMatches(
          new Map(
            Object.entries(meta).map(([key, patch]) => [key, patch.match ?? 0]),
          ),
        );
      },
      (cause: unknown) => {
        if (current) onError(errorMessage(cause, "Could not rank this shelf."));
      },
    );
    return () => {
      current = false;
    };
  }, [shelfEntries, sortBy, rankingMode, onError]);

  const rows = useMemo(
    () =>
      sortMovies(
        shelfEntries.map((entry) => ({
          ...libraryMovie(entry),
          match: matches.get(titleKey(entry)) ?? 0,
          entry,
        })),
        sortBy,
      ).map((row) => row.entry),
    [shelfEntries, sortBy, matches],
  );

  const {
    shelves,
    histogram,
    histogramPeak,
    rated,
    average,
    topGenres,
    genrePeak,
  } = useMemo(() => libraryStats(library, genreMap), [library, genreMap]);

  // Arrow keys, Home and End move between shelves, as tabs do.
  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = SHELVES.length - 1;
    const next =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setTab(SHELVES[next]!.id);
    tabsRef.current
      ?.querySelectorAll<HTMLButtonElement>("[role=tab]")
      [next]?.focus();
  }

  return (
    <section
      ref={containerRef}
      className={cn(
        "grid h-full min-h-0 flex-1 grid-cols-1",
        inspector != null &&
          "grid-rows-[1fr_auto] inspect:grid-cols-[minmax(0,1fr)_auto] inspect:grid-rows-none",
      )}
    >
      <div className="flex min-h-0 min-w-0 flex-col gap-6 px-6 pt-6 pb-4">
        <div className="flex shrink-0 flex-col gap-1">
          <h1 className={pageTitleClass}>Library</h1>
          <p className="m-0 text-sm leading-copy text-muted">
            Everything you rate, finish, save or skip trains the ranker.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap gap-4">
          <section className="flex min-w-80 flex-[2_1_420px] flex-col gap-4 rounded-app border border-line bg-rail p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="m-0 text-base font-semibold">How you rate</h2>
              <span className="text-ui text-muted tabular">
                {rated ? (
                  <>
                    Average{" "}
                    <strong className="font-semibold text-ink">
                      {average.toFixed(1)}
                    </strong>{" "}
                    across {rated.toLocaleString()}{" "}
                    {rated === 1 ? "rating" : "ratings"}
                  </>
                ) : (
                  "No ratings yet"
                )}
              </span>
            </div>
            <div
              role="img"
              aria-label={`Ratings from 1 to 10: ${histogram
                .map((bar) => `${bar.score}: ${bar.count}`)
                .join(", ")}`}
              className="flex flex-col gap-1.5"
            >
              <div className="grid h-20 grid-cols-10 items-end gap-2 border-b border-line">
                {histogram.map((bar) => (
                  <span
                    key={bar.score}
                    className={cn(
                      "block rounded-t-pip",
                      bar.score >= 8 ? "bg-accent" : "bg-track",
                    )}
                    style={{
                      height: `${Math.max(bar.count ? 4 : 0, (bar.count / histogramPeak) * 100)}%`,
                    }}
                  />
                ))}
              </div>
              <div aria-hidden="true" className="grid grid-cols-10 gap-2">
                {histogram.map((bar) => (
                  <span
                    key={bar.score}
                    className="text-center text-xs text-faint tabular"
                  >
                    {bar.score}
                  </span>
                ))}
              </div>
            </div>
          </section>
          <section className="flex min-w-72 flex-[1_1_300px] flex-col gap-4 rounded-app border border-line bg-rail p-5">
            <h2 className="m-0 text-base font-semibold">Most watched genres</h2>
            {topGenres.length ? (
              <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
                {topGenres.map(([name, count]) => (
                  <li
                    key={name}
                    className="grid grid-cols-[88px_minmax(0,1fr)_40px] items-center gap-3 text-ui"
                  >
                    <span className="truncate">{name}</span>
                    <span aria-hidden="true" className="block h-1 bg-track">
                      <span
                        className="block h-1 bg-accent"
                        style={{ width: `${(count / genrePeak) * 100}%` }}
                      />
                    </span>
                    <span className="text-right text-muted tabular">
                      {count}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="m-0 text-ui text-muted">
                Mark titles as watched to see your genres.
              </p>
            )}
          </section>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-line">
          <div
            ref={tabsRef}
            role="tablist"
            aria-label="Shelves"
            className="flex gap-6"
          >
            {SHELVES.map((shelf, index) => (
              <button
                key={shelf.id}
                type="button"
                role="tab"
                aria-selected={tab === shelf.id}
                tabIndex={tab === shelf.id ? 0 : -1}
                onKeyDown={(event) => onTabKey(event, index)}
                className={cn(
                  "h-11 border-0 bg-transparent p-0 text-sm transition-colors duration-140",
                  tab === shelf.id
                    ? "font-semibold text-ink shadow-[inset_0_-2px_0_var(--imd-accent)]"
                    : "font-medium text-muted hover:text-ink",
                )}
                onClick={() => setTab(shelf.id)}
              >
                {shelf.label}
                <span className="ml-1.5 text-xs text-faint tabular">
                  {shelves[shelf.id].toLocaleString()}
                </span>
              </button>
            ))}
          </div>
          <div className="w-52">
            <SortField value={sortBy} onChange={setSortBy} />
          </div>
        </div>
        {!rows.length ? (
          <div className="relative min-h-40 flex-1">
            <LoadingOverlay
              busy={false}
              completeText="Nothing in this shelf yet"
              detail={EMPTY_SHELF[tab]}
            />
          </div>
        ) : (
          <OverlayScroll ref={scrollRef}>
            <VirtualList
              items={rows}
              scrollRef={scrollRef}
              getKey={titleKey}
              estimateSize={78}
              label="Library titles"
              renderItem={(item) => {
                const entry = mergeTitleMedia(item, media);
                const poster = posterUrl(entry.posterPath, "w185");
                return (
                  <div
                    className={rankedRow(
                      selectedId === titleKey(entry),
                      "relative isolate grid-cols-[32px_36px_minmax(0,1fr)_auto]",
                    )}
                    key={titleKey(entry)}
                    data-imdb-id={entry.imdbId}
                  >
                    <button
                      type="button"
                      className="absolute inset-0 z-1 border-0 bg-transparent p-0"
                      aria-label={`Open ${entry.title}`}
                      onClick={() => onOpen(libraryMovie(entry))}
                    />
                    {entry.rating != null ? (
                      <span
                        className="grid size-8 place-items-center rounded-control bg-accent/15 text-ui font-semibold text-accent-text tabular"
                        aria-label={`Your rating ${entry.rating} out of 10`}
                      >
                        {entry.rating}
                      </span>
                    ) : (
                      <span
                        className="grid size-8 place-items-center rounded-control bg-wash-6 text-ui text-faint"
                        aria-label="Not rated"
                      >
                        –
                      </span>
                    )}
                    {poster ? (
                      <img
                        className={rankedThumb()}
                        src={poster}
                        alt=""
                        width={36}
                        height={54}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className={rankedThumb()} />
                    )}
                    <div className="flex min-w-0 flex-col gap-1 wrap-break-word">
                      <h2 className="m-0 text-sm font-semibold">
                        {entry.title}
                        <AgeCaption rating={entry.certification} />
                      </h2>
                      <div className="text-ui leading-copy text-muted tabular">
                        {[
                          entry.year,
                          titleKindLabel(entry.titleKind),
                          ...entry.genreIds
                            .map((id) => genreMap.get(id))
                            .filter(Boolean)
                            .slice(0, 3),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`${btn("ghost", "compact")} relative z-2`}
                      disabled={busy}
                      aria-label={`Remove ${entry.title} from library`}
                      onClick={async (event) => {
                        event.stopPropagation();
                        await onRemove(entry.imdbId, entry.mediaType);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                );
              }}
            />
          </OverlayScroll>
        )}
      </div>
      {inspector}
    </section>
  );
}
