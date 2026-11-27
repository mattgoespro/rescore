import { z } from "zod";

/*
 * The catalogue API's JSON, defined once. The API types its responses with
 * these, desktop reads them, and `npm run generate:android` writes the same
 * shapes as Kotlin classes for the Android app. Change a shape here and every
 * client follows; a stale Kotlin copy fails the core tests.
 */

/** Whole numbers the Kotlin side holds as Long rather than Int. */
const long = () => z.number().int().describe("Long");

export const titleDto = z.object({
  id: z.string(),
  title: z.string(),
  originalTitle: z.string().nullable(),
  kind: z.string(),
  year: z.number().int().nullable(),
  runtimeMinutes: z.number().int().nullable(),
  synopsis: z.string().nullable(),
  posterUrl: z.string().nullable(),
  posterStatus: z.enum(["pending", "available", "unavailable"]).optional(),
  certification: z.string().nullable(),
  imdbRating: z.number().nullable(),
  imdbVotes: long().nullable(),
  genres: z.array(z.string()),
  directors: z.array(z.string()),
  cast: z.array(z.string()),
  languages: z.array(z.string()),
});
export type TitleDto = z.infer<typeof titleDto>;

export const pagination = z.object({
  page: z.number().int(),
  pageSize: z.number().int(),
  total: long().nullable(),
  totalPages: z.number().int().nullable(),
  nextCursor: z.string().nullable(),
});

export const titleListResponse = z.object({
  data: z.array(titleDto),
  pagination,
});
export type TitleListResponse = z.infer<typeof titleListResponse>;

export const titleResponse = z.object({ data: titleDto });

export const facetValue = z.object({ value: z.string(), count: long() });

export const facetsResponse = z.object({
  genres: z.array(facetValue),
  kinds: z.array(facetValue),
  years: z.object({
    min: z.number().int().nullable(),
    max: z.number().int().nullable(),
  }),
});
export type FacetsResponse = z.infer<typeof facetsResponse>;

export const libraryStatus = z.enum(["watched", "watchlist", "skipped"]);
export type LibraryStatus = z.infer<typeof libraryStatus>;

export const libraryEntryDto = z.object({
  title: titleDto,
  status: libraryStatus,
  personalRating: z.number().nullable(),
  ratedAt: z.string().nullable().optional(),
  note: z.string().nullable(),
  updatedAt: z.string(),
});
export type LibraryEntryDto = z.infer<typeof libraryEntryDto>;

export const libraryListResponse = z.object({ data: z.array(libraryEntryDto) });

export const forYouResponse = z.object({ candidates: z.array(titleDto) });
export type ForYouResponse = z.infer<typeof forYouResponse>;

/** What the user's ratings favour, sent so candidates reach past the most-voted titles. */
export interface ForYouHints {
  genres?: string[];
  directors?: string[];
  /** First years of decades, such as 1990. */
  decades?: number[];
}

export const mediaFill = z.object({
  id: z.string(),
  synopsis: z.string().nullable(),
  posterUrl: z.string().nullable(),
  certification: z.string().nullable(),
  hydrationComplete: z.boolean(),
});
export type MediaFill = z.infer<typeof mediaFill>;

export const mediaFillResponse = z.object({ data: z.array(mediaFill) });

export const tmdbHydration = z.object({
  processed: long(),
  total: long(),
  percent: z.number(),
  complete: z.boolean(),
  message: z.string(),
});

/**
 * The part of GET /health every client reads. The API's full health body
 * (apps/api/src/types.ts) must satisfy it.
 */
export const catalogHealth = z.object({
  ok: z.boolean(),
  ready: z.boolean(),
  building: z.boolean(),
  catalogPhase: z.string(),
  catalogMessage: z.string(),
  catalogError: z.string().nullable(),
  titleCount: long(),
  titlesReady: z.boolean().optional(),
  creditsReady: z.boolean().optional(),
  catalogUsable: z.boolean(),
  tmdbHydration: tmdbHydration,
});
export type CatalogHealth = z.infer<typeof catalogHealth>;

/** A device allowed to call the catalogue over the network. */
export const pairedDevice = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
});
export type PairedDevice = z.infer<typeof pairedDevice>;

/** The catalogue's listener for paired devices. */
export const networkAccess = z.object({
  /** 0 when network access is turned off. */
  port: z.number().int(),
  listening: z.boolean(),
  /** Addresses on the host's networks, such as http://192.168.1.20:3848. */
  urls: z.array(z.string()),
});
export type NetworkAccess = z.infer<typeof networkAccess>;

export const deviceListResponse = z.object({
  data: z.array(pairedDevice),
  remote: networkAccess,
});
export type DeviceListResponse = z.infer<typeof deviceListResponse>;

export const pairingResponse = z.object({
  data: z.object({ device: pairedDevice, key: z.string() }),
  remote: networkAccess,
});
export type PairingResponse = z.infer<typeof pairingResponse>;

/** Every response shape, by the class name the Kotlin side gives it. */
export const WIRE_TYPES = {
  TitleDto: titleDto,
  Pagination: pagination,
  TitleListResponse: titleListResponse,
  TitleResponse: titleResponse,
  FacetValue: facetValue,
  FacetsResponse: facetsResponse,
  LibraryEntryDto: libraryEntryDto,
  LibraryListResponse: libraryListResponse,
  ForYouResponse: forYouResponse,
  MediaFill: mediaFill,
  MediaFillResponse: mediaFillResponse,
  TmdbHydration: tmdbHydration,
  CatalogHealth: catalogHealth,
  PairedDevice: pairedDevice,
  NetworkAccess: networkAccess,
} as const;
