import { z } from "zod";

/*
 * The catalogue API's JSON, defined once. The API types its responses with
 * these, desktop reads them, and `npm run generate-kotlin -w packages/core` writes the same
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
  /** The change that last touched this entry; see GET /v1/sync. */
  revision: long(),
  /** When the user made the edit, which decides conflicts between devices. */
  editedAt: z.string(),
  /** When the title joined the watchlist; kept once it is watched. */
  watchlistedAt: z.string().nullable().optional(),
});
export type LibraryEntryDto = z.infer<typeof libraryEntryDto>;

export const libraryListResponse = z.object({ data: z.array(libraryEntryDto) });

export const forYouResponse = z.object({ candidates: z.array(titleDto) });
export type ForYouResponse = z.infer<typeof forYouResponse>;

/** A title as the taste models read it. Lists hold positions in the pool's names. */
export const poolTitle = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  year: z.number().int().nullable(),
  runtimeMinutes: z.number().int().nullable(),
  imdbRating: z.number().nullable(),
  imdbVotes: long().nullable(),
  language: z.string().nullable(),
  genres: z.array(z.number().int()),
  directors: z.array(z.number().int()),
  /** The leading cast, as many as the models read. */
  cast: z.array(z.number().int()),
});

/**
 * GET /v1/for-you/pool: every title For You may recommend. Names repeat across
 * thousands of titles, so each is sent once.
 */
export const titlePool = z.object({
  genres: z.array(z.string()),
  people: z.array(z.string()),
  titles: z.array(poolTitle),
});
export type TitlePool = z.infer<typeof titlePool>;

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

/** One TMDb user's review of a title. */
export const titleReview = z.object({
  author: z.string(),
  /** The reviewer's own score out of 10, when they gave one. */
  rating: z.number().nullable(),
  createdAt: z.string(),
  /** Plain text, cut short when very long; `url` has all of it. */
  content: z.string(),
  url: z.string(),
});
export type TitleReview = z.infer<typeof titleReview>;

/**
 * GET /v1/titles/:id/reviews: what TMDb users say about a title, newest
 * first. `tmdbUrl` is null when TMDb has no record of the title.
 */
export const titleReviews = z.object({
  id: z.string(),
  tmdbRating: z.number().nullable(),
  tmdbVotes: long().nullable(),
  /** Every review TMDb holds, which may be more than `reviews` carries. */
  totalReviews: long(),
  reviews: z.array(titleReview),
  tmdbUrl: z.string().nullable(),
  fetchedAt: z.string(),
});
export type TitleReviews = z.infer<typeof titleReviews>;

export const titleReviewsResponse = z.object({ data: titleReviews });

/** Something failing quietly on the server while it still answers. */
export const serverWarning = z.object({
  /** backup-stale, disk-low or unexpected-restarts; clients show the message. */
  code: z.string(),
  message: z.string(),
});
export type ServerWarning = z.infer<typeof serverWarning>;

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
  /** Empty when all is well; absent from an API that checks nothing. */
  serverWarnings: z.array(serverWarning).optional(),
});
export type CatalogHealth = z.infer<typeof catalogHealth>;

/** A setting both apps share, such as the ranking mode. */
export const preferenceDto = z.object({
  key: z.string(),
  value: z.string(),
  revision: long(),
  editedAt: z.string(),
});
export type PreferenceDto = z.infer<typeof preferenceDto>;

export const preferenceListResponse = z.object({
  data: z.array(preferenceDto),
});

/** A library entry removed since a client last synced. */
export const deletedEntry = z.object({
  id: z.string(),
  revision: long(),
  editedAt: z.string(),
});

/**
 * GET /v1/sync?since=N: what changed after revision N. With `reset` set the
 * client replaces everything it holds with `library`, which is then the whole
 * library: on a first sync, after the catalogue changed (`catalogId`), or when
 * the client is too far behind for the tombstones the catalogue keeps.
 */
export const syncResponse = z.object({
  catalogId: z.string(),
  revision: long(),
  reset: z.boolean(),
  library: z.array(libraryEntryDto),
  deleted: z.array(deletedEntry),
  preferences: z.array(preferenceDto),
});
export type SyncResponse = z.infer<typeof syncResponse>;

/** GET /v1/sync/events sends one of these whenever the revision moves. */
export const syncEvent = z.object({ revision: long() });
export type SyncEvent = z.infer<typeof syncEvent>;

/**
 * The 409 body for an edit older than the catalogue's. `entry` is what the
 * catalogue holds now; `deleted` says the title was removed later.
 */
export const syncConflict = z.object({
  error: z.string(),
  entry: libraryEntryDto.nullable().optional(),
  deleted: deletedEntry.nullable().optional(),
  preference: preferenceDto.nullable().optional(),
});
export type SyncConflict = z.infer<typeof syncConflict>;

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

// What POST /v1/sign-in answers.
export const signInResponse = z.object({
  device: pairedDevice,
  key: z.string(),
});
export type SignInResponse = z.infer<typeof signInResponse>;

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
  PoolTitle: poolTitle,
  TitlePool: titlePool,
  MediaFill: mediaFill,
  MediaFillResponse: mediaFillResponse,
  TmdbHydration: tmdbHydration,
  TitleReview: titleReview,
  TitleReviews: titleReviews,
  TitleReviewsResponse: titleReviewsResponse,
  ServerWarning: serverWarning,
  CatalogHealth: catalogHealth,
  PreferenceDto: preferenceDto,
  PreferenceListResponse: preferenceListResponse,
  DeletedEntry: deletedEntry,
  SyncResponse: syncResponse,
  SyncEvent: syncEvent,
  SyncConflict: syncConflict,
  PairedDevice: pairedDevice,
  NetworkAccess: networkAccess,
  SignInResponse: signInResponse,
} as const;
