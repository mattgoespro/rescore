import { isCatalogUsable } from "../../../shared/catalog-status";
import { setupPercent } from "./setup-progress";

const FIRST_BUILD_DETAIL =
  "IMDb’s non-commercial datasets are several hundred MB. Your ratings, watchlist, and skips are kept.";

const REBUILD_FALLBACK = "Rebuilding catalogue…";

export function tmdbHealthPercent(
  filled: number,
  total: number,
): { label: string; width: number; value: number } {
  if (total <= 0 || filled <= 0) return { label: "0%", width: 0, value: 0 };
  const exact = (filled / total) * 100;
  const value = Math.round(exact);
  if (value === 0)
    return { label: "<1%", width: Math.max(exact, 0.8), value: 1 };
  return { label: `${value}%`, width: exact, value };
}

export function catalogRebuildFeedback(
  status: { phase: string; message?: string } | null,
): { label: string; button: string } | null {
  if (status?.phase !== "building") return null;
  return {
    label: status.message?.trim() || REBUILD_FALLBACK,
    button: "Rebuilding…",
  };
}

/** Views wait for the same rule the main process gates requests on. */
export function isCatalogUiBlocked(
  status: { phase: string; catalogUsable?: boolean } | null,
): boolean {
  return !isCatalogUsable(status);
}

export function catalogLoaderDetail(
  status: {
    phase: string;
    titlesReady?: boolean;
    titleCount: number;
    download?: { receivedBytes: number } | null;
  } | null,
): string | undefined {
  if (!status || status.phase !== "building") return undefined;
  if (status.titlesReady) return undefined;
  if ((status.download?.receivedBytes ?? 0) > 0) return undefined;
  return FIRST_BUILD_DETAIL;
}

export type CatalogIndicatorState = "loaded" | "starting" | "failed";

/** The pip beside each catalogue status word. */
export const CATALOG_INDICATOR_COLOR: Record<CatalogIndicatorState, string> = {
  loaded: "bg-ok",
  starting: "bg-warn",
  failed: "bg-danger",
};

export interface CatalogIndicator {
  state: CatalogIndicatorState;
  label: string;
  tip: string;
  detail: string;
}

/** Top-bar catalogue status: a word, a colour and a tooltip, never colour alone. */
export function catalogIndicator(
  status: {
    phase: string;
    catalogUsable?: boolean;
    message?: string;
    error?: string | null;
    creditsReady?: boolean;
    creditsFailed?: boolean;
    setup?: { fraction: number } | null;
    tmdbHydration?: { complete: boolean; percent: number } | null;
    unreachable?: boolean;
  } | null,
): CatalogIndicator {
  if (status?.phase === "error" && status.unreachable) {
    return {
      state: "starting",
      label: "Reconnecting",
      tip: "Cannot reach the catalogue server",
      detail:
        status.message?.trim() ||
        "Rescore keeps trying and carries on when the server answers.",
    };
  }
  if (status?.phase === "error") {
    return {
      state: "failed",
      label: "Failed",
      tip: "Catalogue has terminated",
      detail:
        status.error?.trim() ||
        status.message?.trim() ||
        "The catalogue failed to start or stopped unexpectedly.",
    };
  }
  if (isCatalogUiBlocked(status) && status?.setup) {
    return {
      state: "starting",
      label: `Setting up · ${setupPercent(status.setup.fraction)}%`,
      tip: "Catalogue is setting up",
      detail:
        "Searching and ranking unlock when the IMDb titles are downloaded and indexed.",
    };
  }
  if (isCatalogUiBlocked(status)) {
    return {
      state: "starting",
      label: "Starting",
      tip: "Catalogue is starting",
      detail:
        status?.message?.trim() ||
        "Searching and ranking unlock as soon as the catalogue is ready.",
    };
  }
  const hydration = status?.tmdbHydration;
  return {
    state: "loaded",
    label: "Loaded",
    tip: "Catalogue is running",
    detail: status?.creditsFailed
      ? "Cast and directors could not be loaded. They will be tried again next launch."
      : status?.creditsReady === false
        ? "Cast and directors are still loading."
        : hydration && !hydration.complete
          ? `TMDb posters and synopses are still filling in (${hydration.percent}%).`
          : "Your local IMDb catalogue is loaded.",
  };
}

/**
 * Whether two statuses draw the same screen. Hydration reports several times
 * a second while it runs, mostly to name finished titles, which the views
 * hear on their own; the shell redraws only for what it shows.
 */
export function sameCatalogView(
  a: {
    phase: string;
    catalogUsable?: boolean;
    tmdbHydration?: {
      percent: number;
      complete: boolean;
      processed: number;
      total: number;
    } | null;
  },
  b: typeof a,
): boolean {
  return catalogViewKey(a) === catalogViewKey(b);
}

function catalogViewKey(status: Parameters<typeof sameCatalogView>[0]): string {
  const { tmdbHydration: hydration, ...rest } = status;
  // The loader counts lookups while the shell is blocked; otherwise only the
  // percent shows, in the status tooltip.
  const blocked = isCatalogUiBlocked(status);
  return JSON.stringify({
    ...rest,
    hydration: hydration && {
      percent: hydration.percent,
      complete: hydration.complete,
      ...(blocked
        ? { processed: hydration.processed, total: hydration.total }
        : {}),
    },
  });
}
