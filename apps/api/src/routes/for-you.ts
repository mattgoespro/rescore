import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { ForYouResponse } from "../catalog-types.js";
import type { CatalogDatabase } from "../services/catalog-db.js";
import { queryList } from "./query-list.js";

const query = z
  .object({
    limit: z.coerce.number().int().min(1).max(120).default(80),
    // What the user's ratings favour; each widens the candidates past the
    // most-voted titles.
    genre: queryList(z.string().min(1).max(60), 6),
    director: queryList(z.string().min(1).max(200), 6, undefined, {
      split: false,
    }),
    decade: queryList(
      z.coerce
        .number()
        .int()
        .min(1870)
        .max(2100)
        .refine(
          (year) => year % 10 === 0,
          "Must be the first year of a decade",
        ),
      5,
    ),
  })
  .strict();

export function forYouHandler(db: CatalogDatabase) {
  return (req: Request, res: Response): void => {
    const { limit, genre, director, decade } = query.parse(req.query);
    const body: ForYouResponse = {
      candidates: db.listForYouCandidates(limit, {
        genres: genre,
        directors: director,
        decades: decade,
      }),
    };
    res.json(body);
  };
}

/**
 * The pool is read again after this long. Ratings move a little once a day and
 * nothing in the pool depends on the library, so it need not follow each write.
 */
export const POOL_FRESH_MS = 6 * 60 * 60_000;

interface PackedPool {
  body: Buffer;
  etag: string;
  builtAt: number;
  creditsReady: boolean;
}

/**
 * Every title For You may recommend, for clients to score. It is megabytes of
 * JSON, so it is kept compressed and a client that has it is answered 304.
 */
export function titlePoolHandler(db: CatalogDatabase, now = Date.now) {
  let packed: PackedPool | null = null;
  let packing: Promise<PackedPool> | null = null;

  async function pack(): Promise<PackedPool> {
    const creditsReady = db.creditsReady();
    const json = JSON.stringify(await db.titlePool());
    const body = await promisify(gzip)(json);
    return {
      body,
      etag: `"${createHash("sha1").update(body).digest("base64url")}"`,
      builtAt: now(),
      creditsReady,
    };
  }

  function current(): Promise<PackedPool> | PackedPool {
    // Directors and cast arrive after the titles, and the models read both.
    if (
      packed &&
      now() - packed.builtAt < POOL_FRESH_MS &&
      packed.creditsReady === db.creditsReady()
    )
      return packed;
    packing ??= pack()
      .then((next) => (packed = next))
      .finally(() => {
        packing = null;
      });
    return packing;
  }

  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { body, etag } = await current();
      res.set({
        ETag: etag,
        // Clients ask each time, yet a phone may use its copy while offline.
        "Cache-Control": "private, max-age=0",
        Vary: "Accept-Encoding",
      });
      if (req.get("If-None-Match") === etag) {
        res.status(304).end();
        return;
      }
      res.type("json");
      if (req.acceptsEncodings("gzip")) {
        res.set("Content-Encoding", "gzip").send(body);
        return;
      }
      res.send(await promisify(gunzip)(body));
    } catch (error) {
      next(error);
    }
  };
}
