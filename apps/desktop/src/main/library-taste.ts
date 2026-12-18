import {
  CatalogError,
  editedNow,
  retryWhileUnreachable,
  type CatalogClient,
} from "./catalog-client";
import { loadDiscoverSlice } from "@rescore/core/discover";
import { createTasteCache, withLibraryWrite } from "./taste-cache";
import {
  buildProfile,
  describeProfile,
  forYouHints,
  publicProfile,
  scoreMovie,
  tasteRanked,
} from "@rescore/core/ranking";
import { movieFromTitle } from "@rescore/core/movie";
import {
  sortMovies,
  titleKey,
  type DiscoverFilters,
  type ImportProgress,
  type LibraryEntry,
  type MovieSummary,
  type MovieEnrichment,
  type RankingMode,
  type RankedMovie,
  type WatchStatus,
} from "../shared/types";
import { librarySignature } from "./library-sync";
import type { ImdbCsvRow } from "@rescore/core/imdb-csv";

export type LibraryCatalogue = Pick<
  CatalogClient,
  | "listLibrary"
  | "genres"
  | "saveLibrary"
  | "removeLibrary"
  | "clearLibrary"
  | "findByImdb"
  | "discover"
  | "forYouPage"
>;
/** CSV rows imported at once. */
const IMPORT_CONCURRENCY = 6;

export interface LibraryUpsert {
  movie: MovieSummary;
  status: WatchStatus;
  rating?: number;
  ratedAt?: string;
}

export function createLibraryTasteWorkflow<
  C extends LibraryCatalogue,
>(options: {
  connection(): { identity: string; url: string };
  createClient(url: string): C;
  rankingMode(): RankingMode;
}) {
  type Connection = { identity: string; client: C };
  let active: Connection | null = null;
  // The profile and entry index are built once per library state, not on
  // every Discover page or match lookup.
  const taste = createTasteCache<{
    library: LibraryEntry[];
    profile: ReturnType<typeof buildProfile>;
    entries: Map<string, LibraryEntry>;
  }>();
  function connection(): Connection {
    const next = options.connection();
    if (!active || active.identity !== next.identity) {
      taste.drop();
      active = {
        identity: next.identity,
        client: options.createClient(next.url),
      };
    }
    return active;
  }
  function check(captured: Connection): void {
    if (connection() !== captured)
      throw new Error(
        "Catalogue changed while the operation was in progress. Try again.",
      );
  }
  async function run<T>(
    work: (client: C, captured: Connection) => Promise<T>,
  ): Promise<T> {
    const captured = connection();
    const result = await work(captured.client, captured);
    check(captured);
    return result;
  }
  /** The library and genres taste reads, shared until the next library write. */
  function tasteInputs(client: C, captured: Connection) {
    return taste.read(async () => {
      const [library, genres] = await Promise.all([
        client.listLibrary(),
        client.genres(),
      ]);
      check(captured);
      return {
        library,
        profile: buildProfile(library, genres),
        entries: new Map(library.map((entry) => [titleKey(entry), entry])),
      };
    });
  }
  // What the renderer last received, so a sync refresh sends only news.
  let delivered: string | null = null;
  const deliver = (library: LibraryEntry[]): LibraryEntry[] => {
    delivered = librarySignature(library);
    return library;
  };
  const list = () => run(async (client) => deliver(await client.listLibrary()));
  // Each write keeps the time it was asked for, and is sent again until the
  // catalogue takes it if the catalogue stops answering meanwhile.
  const upsert = (payload: LibraryUpsert, editedAt = editedNow()) =>
    withLibraryWrite(taste, () =>
      run(async (client, captured) => {
        await keepNewerEdit(
          retryWhileUnreachable(() => {
            // A write for a catalogue the user has left goes no further.
            check(captured);
            return client.saveLibrary(
              payload.movie,
              payload.status,
              editedAt,
              payload.rating,
              payload.ratedAt,
            );
          }),
        );
        return deliver(await client.listLibrary());
      }),
    );
  const remove = (id: string, editedAt = editedNow()) =>
    withLibraryWrite(taste, () =>
      run(async (client, captured) => {
        await keepNewerEdit(
          retryWhileUnreachable(() => {
            check(captured);
            return client.removeLibrary(id, editedAt);
          }),
        );
        return deliver(await client.listLibrary());
      }),
    );
  // Entries another device edited after the clear stay, so read what is left.
  const clear = (editedAt = editedNow()) =>
    withLibraryWrite(taste, () =>
      run(async (client, captured) => {
        await retryWhileUnreachable(() => {
          check(captured);
          return client.clearLibrary(editedAt);
        });
        return deliver(await client.listLibrary());
      }),
    );
  /**
   * The library after another device changed it, or null when the renderer
   * already shows it or has yet to load it. Taste inputs are dropped either way.
   */
  const changedLibrary = () => {
    taste.drop();
    return run(async (client) => {
      // Until the renderer reads the library itself there is nothing to update.
      if (delivered === null) return null;
      const library = await client.listLibrary();
      if (librarySignature(library) === delivered) return null;
      return deliver(library);
    });
  };
  const discover = (filters: DiscoverFilters) =>
    run(async (client, captured) => {
      let profile = buildProfile([], []);
      let entries = new Map<string, LibraryEntry>();
      if (filters.sortBy === "match") {
        ({ profile, entries } = await tasteInputs(client, captured));
        check(captured);
      }
      return loadDiscoverSlice({
        filters,
        mode: filters.cursor == null ? "replace" : "append",
        cursor: filters.cursor ?? null,
        ratedCount: profile.ratedCount,
        fetchPage: (page) => client.discover(page),
        rankPage: (movies) =>
          sortMovies(
            movies.map((movie) =>
              scoreMovie(movie, profile, options.rankingMode(), entries),
            ),
            "match",
          ),
      });
    });
  const forYou = () =>
    run(async (client, captured) => {
      // The shared taste inputs drop on every library write, so the profile
      // that picks the hints also ranks what they bring back.
      const { profile, entries } = await tasteInputs(client, captured);
      const payload = await client.forYouPage(80, forYouHints(profile));
      const movies = tasteRanked<RankedMovie>(
        profile.ratedCount,
        payload.candidates.map((title) => ({
          ...movieFromTitle(title),
          match: 0,
          reasons: [],
        })),
        (rows) =>
          sortMovies(
            rows.map((movie) =>
              scoreMovie(movie, profile, options.rankingMode(), entries),
            ),
            "match",
          ),
      ).slice(0, 40);
      return {
        profile: publicProfile(profile),
        insights: describeProfile(profile),
        movies,
      };
    });
  const profile = () =>
    run(async (client, captured) => {
      const { profile } = await tasteInputs(client, captured);
      return publicProfile(profile);
    });
  const enrich = (
    movies: MovieSummary[],
  ): Promise<Record<string, MovieEnrichment>> =>
    run(async (client, captured) => {
      const { profile, entries } = await tasteInputs(client, captured);
      return Object.fromEntries(
        movies.map((movie) => {
          const ranked = scoreMovie(
            movie,
            profile,
            options.rankingMode(),
            entries,
          );
          return [
            titleKey(movie),
            { match: ranked.match, reasons: ranked.reasons },
          ];
        }),
      );
    });
  const importRatings = (
    rows: ImdbCsvRow[],
    report: (progress: ImportProgress) => void = () => {},
  ) =>
    run(async (client, captured) => {
      const progress: ImportProgress = {
        current: 0,
        total: rows.length,
        title: "",
        imported: 0,
        skipped: 0,
        errors: 0,
        done: false,
      };
      // A few rows at a time: each is a lookup and a save, and one after
      // another a large export waits on thousands of round trips.
      let next = 0;
      const importRow = async (row: ImdbCsvRow): Promise<void> => {
        try {
          const movie = await client.findByImdb(row.imdbId);
          check(captured);
          if (!movie) progress.skipped++;
          else {
            await client.saveLibrary(
              movie,
              "watched",
              editedNow(),
              row.rating,
              row.dateRated,
            );
            progress.imported++;
          }
        } catch {
          check(captured);
          progress.errors++;
        }
        progress.current++;
        progress.title = row.title;
        report({ ...progress });
      };
      const worker = async (): Promise<void> => {
        while (next < rows.length) {
          check(captured);
          await importRow(rows[next++]!);
        }
      };
      await withLibraryWrite(taste, () =>
        Promise.all(
          Array.from(
            { length: Math.min(IMPORT_CONCURRENCY, rows.length) },
            worker,
          ),
        ),
      );
      progress.done = true;
      progress.title = "Import complete";
      report({ ...progress });
      return progress;
    });
  const importWatched = (
    ids: string[],
    report: (progress: ImportProgress) => void = () => {},
  ) =>
    run(async (client, captured) => {
      const progress: ImportProgress = {
        current: 0,
        total: ids.length,
        title: "",
        imported: 0,
        skipped: 0,
        errors: 0,
        done: false,
      };
      let next = 0;
      const importId = async (imdbId: string): Promise<void> => {
        try {
          const movie = await client.findByImdb(imdbId);
          check(captured);
          if (!movie) progress.skipped++;
          else {
            await client.saveLibrary(movie, "watched", editedNow());
            progress.imported++;
          }
        } catch {
          check(captured);
          progress.errors++;
        }
        progress.current++;
        progress.title = imdbId;
        report({ ...progress });
      };
      const worker = async (): Promise<void> => {
        while (next < ids.length) {
          check(captured);
          await importId(ids[next++]!);
        }
      };
      await withLibraryWrite(taste, () =>
        Promise.all(
          Array.from(
            { length: Math.min(IMPORT_CONCURRENCY, ids.length) },
            worker,
          ),
        ),
      );
      progress.done = true;
      progress.title = "Import complete";
      report({ ...progress });
      return progress;
    });
  return {
    client: () => connection().client,
    list,
    upsert,
    remove,
    clear,
    discover,
    forYou,
    profile,
    enrich,
    importRatings,
    importWatched,
    changedLibrary,
    invalidate: () => taste.drop(),
  };
}

/**
 * Another device edited this title later; its edit stands, and the library
 * read that follows shows it.
 */
async function keepNewerEdit(write: Promise<unknown>): Promise<void> {
  try {
    await write;
  } catch (error) {
    if (!(error instanceof CatalogError && error.status === 409)) throw error;
  }
}
