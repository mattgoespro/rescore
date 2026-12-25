import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { CatalogDatabase } from "../services/catalog-db.js";
import {
  catalogStatus,
  ensureCatalog,
  isCatalogBuilding,
} from "../services/ensure-catalog.js";
import { emit } from "../log/write.js";
import { syncDataset } from "../services/dataset.js";
import type { RatingsStore } from "../services/ratings-store.js";
import { mediaHandler } from "./media.js";
import type { PackedTitlePool } from "../services/packed-title-pool.js";
import { forYouHandler, titlePoolHandler } from "./for-you.js";
import { queryList } from "./query-list.js";
import { publishSyncChange } from "./sync.js";
import { certificationKey } from "../catalog/schema.js";
import {
  admitTitleHydration,
  fillTitles,
  isPosterEnrichmentRunning,
} from "../services/tmdb-posters.js";
import { TitleNotFoundError, titleReviews } from "../services/tmdb-reviews.js";

const titleId = z
  .string()
  .regex(/^tt\d+$/i, "Must be an IMDb title id")
  .transform((id) => id.toLowerCase());
const optionalInteger = (min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).optional();

const optionalBoolean = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();
const listQuery = z
  .object({
    page: optionalInteger(1, 100000).default(1),
    pageSize: optionalInteger(1, 100).default(25),
    limit: optionalInteger(1, 100),
    sort: z
      .enum(["title", "year", "rating", "votes", "updatedAt"])
      .default("title"),
    order: z.enum(["asc", "desc"]).default("asc"),
    query: z.string().trim().min(1).max(200).optional(),
    genre: queryList(z.string().trim().min(1).max(60), 30),
    withoutGenre: queryList(z.string().trim().min(1).max(60), 30),
    // Above every code the desktop can send, so any selection is accepted.
    language: queryList(z.string().regex(/^[a-z]{2,3}$/), 400, (value) =>
      value.toLowerCase(),
    ),
    withoutLanguage: queryList(z.string().regex(/^[a-z]{2,3}$/), 400, (value) =>
      value.toLowerCase(),
    ),
    // Above every rating the desktop can send, so any selection is accepted.
    certification: queryList(z.string().min(1).max(40), 400, certificationKey),
    kind: z.string().trim().min(1).max(40).optional(),
    yearMin: optionalInteger(1870, 3000),
    yearMax: optionalInteger(1870, 3000),
    ratingMin: z.coerce.number().min(0).max(10).optional(),
    ratingMax: z.coerce.number().min(0).max(10).optional(),
    votesMin: optionalInteger(0, 2_000_000_000),
    runtimeMin: optionalInteger(1, 2000),
    runtimeMax: optionalInteger(1, 2000),
    hideWatched: optionalBoolean,
    hideWatchlist: optionalBoolean,
    hideMissingPoster: optionalBoolean,
    hideMissingSynopsis: optionalBoolean,
    includeTotal: optionalBoolean,
    cursor: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.yearMin || !value.yearMax || value.yearMin <= value.yearMax,
    { message: "yearMin must be less than or equal to yearMax" },
  )
  .transform(
    ({
      limit,
      genre,
      withoutGenre,
      language,
      withoutLanguage,
      certification,
      ...query
    }) => ({
      ...query,
      pageSize: limit ?? query.pageSize,
      genres: genre,
      withoutGenres: withoutGenre,
      languages: language,
      withoutLanguages: withoutLanguage,
      certifications: certification,
      includeTotal: query.includeTotal ?? true,
    }),
  );

/** Removals carry the edit time as a query parameter; DELETE has no body. */
const editedAtQuery = z
  .object({ editedAt: z.string().datetime().optional() })
  .strict();

const manifestTitle = z
  .object({
    id: titleId,
    title: z.string().trim().min(1).max(500),
    originalTitle: z.string().trim().min(1).max(500).nullable().optional(),
    kind: z.string().trim().min(1).max(40).optional(),
    year: z.number().int().min(1870).max(3000).nullable().optional(),
    runtimeMinutes: z.number().int().min(1).max(2000).nullable().optional(),
    synopsis: z.string().trim().max(10000).nullable().optional(),
    posterUrl: z.string().url().max(2000).nullable().optional(),
    genres: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    directors: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
    cast: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  })
  .strict();

// The licensed bundle format is deliberately provider-neutral and versioned.
const catalogManifest = z
  .object({
    version: z.literal(1),
    titles: z.array(manifestTitle).min(1).max(50_000),
  })
  .strict()
  .superRefine((manifest, context) => {
    const seen = new Set<string>();
    manifest.titles.forEach((title, index) => {
      if (seen.has(title.id))
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["titles", index, "id"],
          message: "Duplicate title id",
        });
      seen.add(title.id);
    });
  });

const libraryBody = z
  .object({
    status: z.enum(["watched", "watchlist", "skipped"]),
    personalRating: z.number().min(0).max(10).nullable().optional(),
    ratedAt: z.string().datetime().optional(),
    note: z.string().trim().max(2000).nullable().optional(),
    /** When the user made the edit; an older edit than the catalogue's gets 409. */
    editedAt: z.string().datetime().optional(),
    /** Set when a removal is undone, to keep the date; the catalogue dates other additions. */
    watchlistedAt: z.string().datetime().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.status !== "watched" ||
      body.personalRating === undefined ||
      body.personalRating !== null,
    { message: "Watched titles require a personalRating when provided" },
  );

export function v1Router(
  db: CatalogDatabase,
  ratings: RatingsStore,
  pool: PackedTitlePool,
): Router {
  const router = Router();
  router.get("/titles", (req, res) =>
    res.json(db.listTitles(listQuery.parse(req.query))),
  );
  router.get("/titles/:id", (req, res) => {
    const id = titleId.parse(req.params.id);
    const title = db.title(id);
    if (!title) return res.status(404).json({ error: "Title not found" });
    return res.json({ data: title });
  });
  router.get("/titles/:id/reviews", async (req, res) => {
    const id = titleId.parse(req.params.id);
    try {
      return res.json({ data: await titleReviews(db, id) });
    } catch (error) {
      if (error instanceof TitleNotFoundError)
        return res.status(404).json({ error: "Title not found" });
      return res.status(502).json({
        error: `TMDb reviews are unavailable. ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });
  router.get("/facets", (_req, res) => res.json(db.facets()));
  router.get("/for-you", forYouHandler(db));
  router.get("/for-you/pool", titlePoolHandler(pool));
  router.get("/media", mediaHandler);

  router.post("/catalog/rebuild", (req, res) => {
    z.object({ force: z.boolean().optional() })
      .strict()
      .parse(req.body && typeof req.body === "object" ? req.body : {});
    if (isCatalogBuilding()) {
      return res
        .status(409)
        .json({ error: "A catalogue rebuild is already in progress." });
    }
    void ensureCatalog(db, { force: true })
      .then(async () => {
        await syncDataset(ratings).catch((error: unknown) => {
          emit({
            channel: "ratings",
            phase: "reconcile",
            level: "warn",
            message: `Ratings sync after catalogue rebuild failed. ${error instanceof Error ? error.message : String(error)}`,
          });
        });
      })
      .catch((error: unknown) => {
        emit({
          channel: "catalog",
          phase: "reconcile",
          level: "error",
          message: `Catalogue rebuild failed. ${error instanceof Error ? error.message : String(error)}`,
        });
      });
    return res.status(202).json({ ok: true, ...catalogStatus() });
  });

  router.get("/catalog/tmdb-health", (_req, res) => {
    res.json({ data: db.tmdbCoverage() });
  });

  router.post("/catalog/fill", async (req, res) => {
    const body = z
      .object({ ids: z.array(titleId).max(40) })
      .strict()
      .parse(req.body && typeof req.body === "object" ? req.body : {});
    const data = await fillTitles(db, body.ids);
    return res.json({ data });
  });

  router.post("/catalog/enrich-posters", (req, res) => {
    const body = z
      .object({
        ids: z.array(titleId).max(400).optional(),
      })
      .strict()
      .parse(req.body && typeof req.body === "object" ? req.body : {});
    // Background work for every id: `fillTitles` answers at most 40 and
    // jumps the interactive queue. Titles already hydrated resolve at once.
    for (const row of db.mediaFor(body.ids ?? []))
      void admitTitleHydration(db, row.id, row.kind, false);
    return res
      .status(202)
      .json({ ok: true, running: isPosterEnrichmentRunning() });
  });

  router.get("/library", (req, res) => {
    const { status } = z
      .object({
        status: z.enum(["watched", "watchlist", "skipped"]).optional(),
      })
      .strict()
      .parse(req.query);
    res.json({ data: db.listLibrary(status) });
  });
  router.put("/library/:id", (req, res) => {
    const entry = db.saveLibrary(
      titleId.parse(req.params.id),
      ...toLibraryArgs(libraryBody.parse(req.body)),
    );
    if (!entry) return res.status(404).json({ error: "Title not found" });
    publishSyncChange();
    return res.json({ data: entry });
  });
  router.delete("/library", (req, res) => {
    const removed = db.clearLibrary(editedAtQuery.parse(req.query).editedAt);
    if (removed.length) publishSyncChange();
    return res.json({ data: removed });
  });
  router.delete("/library/:id", (req, res) => {
    if (
      !db.deleteLibrary(
        titleId.parse(req.params.id),
        editedAtQuery.parse(req.query).editedAt,
      )
    )
      return res.status(404).json({ error: "Library entry not found" });
    publishSyncChange();
    return res.status(204).end();
  });

  router.post("/imports/catalog", (req, res) => {
    const manifest = catalogManifest.parse(req.body);
    const id = randomUUID();
    db.createImport(id, "catalog");
    try {
      const importedTitles = db.upsertTitles(manifest.titles);
      db.upsertRatings(
        ratings.forIds(manifest.titles.map((title) => title.id)),
      );
      db.finishImport(id, "completed", importedTitles);
    } catch (error) {
      db.finishImport(
        id,
        "failed",
        0,
        error instanceof Error ? error.message : "Import failed",
      );
      throw error;
    }
    return res.status(201).json({ data: db.importStatus(id) });
  });
  router.get("/imports/:id", (req, res) => {
    const result = db.importStatus(z.string().uuid().parse(req.params.id));
    if (!result) return res.status(404).json({ error: "Import not found" });
    return res.json({ data: result });
  });
  return router;
}

function toLibraryArgs(
  body: z.infer<typeof libraryBody>,
): [
  z.infer<typeof libraryBody>["status"],
  number | null | undefined,
  string | null,
  string | undefined,
  string | undefined,
  string | undefined,
] {
  return [
    body.status,
    body.personalRating,
    body.note ?? null,
    body.ratedAt,
    body.editedAt,
    body.watchlistedAt,
  ];
}
