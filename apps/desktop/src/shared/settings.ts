import {
  DEFAULT_ACCENT_COLOR,
  normalizeAccentColor,
  normalizeThemeMode,
  type ThemeMode,
} from "./appearance";
import type { RankingMode } from "@rescore/core/ranking-types";

export type { ThemeMode } from "./appearance";

/** This PC's catalogue service, or a catalogue API on another machine. */
export type CatalogSource = "this-pc" | "remote";

export interface Settings {
  catalogApiUrl: string;
  catalogSource: CatalogSource;
  /** A catalogue API on another machine, such as a web server. */
  remoteApiUrl: string;
  /** The device key that API issued to this PC. */
  remoteApiKey: string;
  rankingMode: RankingMode;
  /**
   * When the ranking mode was last chosen, here or on another device. The
   * catalogue keeps the newer choice and both apps follow it.
   */
  rankingModeEditedAt?: string;
  themeMode: ThemeMode;
  accentColor: string;
}

export const DEFAULT_CATALOG_API_URL = "http://127.0.0.1:3847";

export function defaultSettings(): Settings {
  return {
    catalogApiUrl: DEFAULT_CATALOG_API_URL,
    catalogSource: "this-pc",
    remoteApiUrl: "",
    remoteApiKey: "",
    rankingMode: "balanced",
    themeMode: "dark",
    accentColor: DEFAULT_ACCENT_COLOR,
  };
}

export function normalizeSettings(
  raw?:
    | (Partial<Settings> & {
        tmdbApiKey?: unknown;
        tmdbApiKeys?: unknown;
        region?: unknown;
        imdbApiUrl?: unknown;
      })
    | null,
): Settings {
  const merged = { ...defaultSettings(), ...raw };
  return {
    catalogApiUrl: merged.catalogApiUrl,
    catalogSource: merged.catalogSource === "remote" ? "remote" : "this-pc",
    remoteApiUrl:
      typeof merged.remoteApiUrl === "string" ? merged.remoteApiUrl.trim() : "",
    remoteApiKey:
      typeof merged.remoteApiKey === "string" ? merged.remoteApiKey.trim() : "",
    rankingMode: merged.rankingMode,
    ...(typeof merged.rankingModeEditedAt === "string"
      ? { rankingModeEditedAt: merged.rankingModeEditedAt }
      : {}),
    themeMode: normalizeThemeMode(merged.themeMode),
    accentColor: normalizeAccentColor(merged.accentColor),
  };
}

/**
 * The remote catalogue these settings select: its origin and key, or null to
 * use this PC. A remote choice without a usable address or key also means
 * this PC, so a half-finished form never strands the app.
 */
export function remoteCatalog(
  settings: Pick<Settings, "catalogSource" | "remoteApiUrl" | "remoteApiKey">,
): { url: string; key: string } | null {
  if (settings.catalogSource !== "remote" || !settings.remoteApiKey)
    return null;
  try {
    const url = new URL(settings.remoteApiUrl);
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname)
      return null;
    return {
      url: `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
      key: settings.remoteApiKey,
    };
  } catch {
    return null;
  }
}
