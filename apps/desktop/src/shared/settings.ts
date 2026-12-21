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

export type RemoteCredentials = Readonly<
  Pick<Settings, "remoteApiUrl" | "remoteApiKey">
>;

export const DEFAULT_CATALOG_API_URL = "http://127.0.0.1:3847";

export function defaultSettings(): Settings {
  return {
    catalogApiUrl: DEFAULT_CATALOG_API_URL,
    catalogSource: "remote",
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

  // Profiles saved before the source was a choice all used this PC.
  const savedSource = raw?.catalogSource === "remote" ? "remote" : "this-pc";
  return {
    catalogApiUrl: merged.catalogApiUrl,
    catalogSource: raw ? savedSource : merged.catalogSource,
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
 * Whether the host is on the local network, where a catalogue on a PC has no
 * certificate. Tailscale (100.64/10 and .ts.net) counts, and so does a bare
 * computer name.
 */
export function isLocalNetworkHost(host: string): boolean {
  if (host.startsWith("[")) {
    return /^\[(::1\]|f[cd]|fe[89ab])/.test(host);
  }
  return (
    !host.includes(".") ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".ts.net") ||
    /^(10|127)\.\d+\.\d+\.\d+$/.test(host) ||
    /^(192\.168|169\.254)\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host)
  );
}

/**
 * The scheme may be left out: it is then https://, or http:// on the local
 * network. Null when the result is not an HTTP(S) address.
 */
export function remoteApiAddress(value: string): string | null {
  let address = value.trim();
  if (!address.includes("://")) {
    const plain = `http://${address}`;
    const isLocal =
      URL.canParse(plain) && isLocalNetworkHost(new URL(plain).hostname);
    address = isLocal ? plain : `https://${address}`;
  }
  if (!URL.canParse(address)) {
    return null;
  }
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * The remote catalogue these settings select: its address and key, or null.
 * Null with a remote source means no catalogue is configured yet.
 */
export function remoteCatalog(
  settings: Pick<Settings, "catalogSource" | "remoteApiUrl" | "remoteApiKey">,
): { url: string; key: string } | null {
  if (settings.catalogSource !== "remote" || !settings.remoteApiKey)
    return null;
  const url = remoteApiAddress(settings.remoteApiUrl);
  return url === null ? null : { url, key: settings.remoteApiKey };
}

type ConnectionSettings = Pick<
  Settings,
  "catalogApiUrl" | "catalogSource" | "remoteApiUrl" | "remoteApiKey"
>;

/**
 * Whether the user still has to choose a catalogue. Until then nothing may
 * start: a local start can ask for administrator approval and download the
 * IMDb datasets.
 */
export function needsCatalogConnection(
  settings: Omit<ConnectionSettings, "catalogApiUrl">,
): boolean {
  return settings.catalogSource === "remote" && !remoteCatalog(settings);
}

export function sameCatalogConnection(
  a: ConnectionSettings,
  b: ConnectionSettings,
): boolean {
  const remoteA = remoteCatalog(a);
  const remoteB = remoteCatalog(b);
  return (
    a.catalogSource === b.catalogSource &&
    a.catalogApiUrl === b.catalogApiUrl &&
    remoteA?.url === remoteB?.url &&
    remoteA?.key === remoteB?.key
  );
}
