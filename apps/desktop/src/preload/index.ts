import type { BackgroundServiceStatus } from "../shared/background-service";
import { contextBridge, ipcRenderer } from "electron";
import type {
  CatalogStatus,
  DiscoverFilters,
  ForYouResult,
  Genre,
  ImdbAuthStatus,
  ImportProgress,
  LibraryEntry,
  MediaType,
  MovieDetails,
  MovieEnrichment,
  MovieSummary,
  PagedMovies,
  SearchHistoryEntry,
  Settings,
  TasteProfile,
  WatchStatus,
} from "../shared/types";
import type { SearchHistoryInput } from "../shared/search-history";
import type { ServiceLogRead } from "../shared/service-log";
import type { DeviceList, PairingResult } from "@rescore/core/devices";

const api = {
  backgroundService: {
    getStatus: (): Promise<BackgroundServiceStatus> =>
      ipcRenderer.invoke("background-service:status"),
    retry: (): Promise<BackgroundServiceStatus> =>
      ipcRenderer.invoke("background-service:retry"),
    openLogs: (): Promise<void> =>
      ipcRenderer.invoke("background-service:logs"),
    readLog: (cursor: string | null): Promise<ServiceLogRead> =>
      ipcRenderer.invoke("service-log:read", cursor),
  },
  devices: {
    list: (): Promise<DeviceList> => ipcRenderer.invoke("devices:list"),
    pair: (name: string): Promise<PairingResult> =>
      ipcRenderer.invoke("devices:pair", name),
    revoke: (id: string): Promise<void> =>
      ipcRenderer.invoke("devices:revoke", id),
    /** An SVG QR code the Android app scans to pair. */
    pairingCode: (url: string, key: string): Promise<string> =>
      ipcRenderer.invoke("devices:pairingCode", { url, key }),
  },
  getSettings: (): Promise<Settings> => ipcRenderer.invoke("settings:get"),
  setSettings: (patch: Partial<Settings>): Promise<Settings> =>
    ipcRenderer.invoke("settings:set", patch),
  configured: (): Promise<boolean> => ipcRenderer.invoke("catalog:configured"),
  catalogStatus: (): Promise<CatalogStatus> =>
    ipcRenderer.invoke("catalog:status"),
  tmdbHealth: (): Promise<{
    total: number;
    posters: number;
    synopses: number;
    certifications: number;
  }> => ipcRenderer.invoke("catalog:tmdbHealth"),
  retryCatalog: (): Promise<CatalogStatus> =>
    ipcRenderer.invoke("catalog:retry"),
  rebuildCatalog: (): Promise<CatalogStatus> =>
    ipcRenderer.invoke("catalog:rebuild"),
  onCatalogStatus: (handler: (status: CatalogStatus) => void): (() => void) => {
    const listener = (_event: unknown, status: CatalogStatus): void =>
      handler(status);
    ipcRenderer.on("catalog:status", listener);
    return () => ipcRenderer.removeListener("catalog:status", listener);
  },
  genres: (mediaType?: MediaType): Promise<Genre[]> =>
    ipcRenderer.invoke("catalog:genres", mediaType),
  discover: (filters: DiscoverFilters): Promise<PagedMovies> =>
    ipcRenderer.invoke("catalog:discover", filters),
  movie: (id: string, _mediaType?: MediaType): Promise<MovieDetails | null> =>
    ipcRenderer.invoke("catalog:title", id),
  fillMedia: (
    ids: string[],
  ): Promise<
    Array<{
      id: string;
      synopsis: string | null;
      posterUrl: string | null;
      certification: string | null;
      hydrationComplete: boolean;
    }>
  > => ipcRenderer.invoke("catalog:fillMedia", ids),
  movieMeta: (
    movies: MovieSummary[],
  ): Promise<Record<string, MovieEnrichment>> =>
    ipcRenderer.invoke("catalog:movieMeta", movies),
  listLibrary: (): Promise<LibraryEntry[]> =>
    ipcRenderer.invoke("library:list"),
  upsertLibrary: (payload: {
    movie: MovieSummary | MovieDetails;
    status: WatchStatus;
    rating?: number;
    ratedAt?: string;
  }): Promise<LibraryEntry[]> => ipcRenderer.invoke("library:upsert", payload),
  removeLibrary: (
    imdbId: string,
    _mediaType?: MediaType,
  ): Promise<LibraryEntry[]> => ipcRenderer.invoke("library:remove", imdbId),
  clearLibrary: (): Promise<LibraryEntry[]> =>
    ipcRenderer.invoke("library:clear"),
  exportLibrary: (): Promise<{ ok: boolean; path?: string }> =>
    ipcRenderer.invoke("library:export"),
  importImdbCsv: (): Promise<ImportProgress> =>
    ipcRenderer.invoke("library:importImdbCsv"),
  imdbAuthStatus: (): Promise<ImdbAuthStatus> =>
    ipcRenderer.invoke("imdb:authStatus"),
  setImdbCredentials: (
    email: string,
    password: string,
  ): Promise<ImdbAuthStatus> =>
    ipcRenderer.invoke("imdb:setCredentials", { email, password }),
  importImdbWatched: (): Promise<ImportProgress> =>
    ipcRenderer.invoke("imdb:importWatched"),
  listSearchHistory: (): Promise<SearchHistoryEntry[]> =>
    ipcRenderer.invoke("search-history:list"),
  saveSearchHistory: (
    input: SearchHistoryInput,
  ): Promise<SearchHistoryEntry[]> =>
    ipcRenderer.invoke("search-history:save", input),
  removeSearchHistory: (id: string): Promise<SearchHistoryEntry[]> =>
    ipcRenderer.invoke("search-history:remove", id),
  forYou: (): Promise<ForYouResult> => ipcRenderer.invoke("ranking:forYou"),
  profile: (): Promise<TasteProfile> => ipcRenderer.invoke("ranking:profile"),
  /** Settings after another device chose a ranking mode. */
  onSettingsChanged: (handler: (settings: Settings) => void): (() => void) => {
    const listener = (_event: unknown, settings: Settings): void =>
      handler(settings);
    ipcRenderer.on("settings:changed", listener);
    return () => ipcRenderer.removeListener("settings:changed", listener);
  },
  /** The library after another device changed it. */
  onLibraryChanged: (
    handler: (library: LibraryEntry[]) => void,
  ): (() => void) => {
    const listener = (_event: unknown, library: LibraryEntry[]): void =>
      handler(library);
    ipcRenderer.on("library:changed", listener);
    return () => ipcRenderer.removeListener("library:changed", listener);
  },
  onImportProgress: (
    handler: (progress: ImportProgress) => void,
  ): (() => void) => {
    const listener = (_event: unknown, progress: ImportProgress): void =>
      handler(progress);
    ipcRenderer.on("library:importProgress", listener);
    return () => ipcRenderer.removeListener("library:importProgress", listener);
  },
};

export type RescoreAPI = typeof api;

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld("api", api);
  } catch (error) {
    console.error(error);
  }
} else {
  window.api = api;
}
