import { Router, type Response } from "express";
import { z } from "zod";
import type { SyncEvent } from "@rescore/core/wire";
import type { CatalogDatabase } from "../services/catalog-db.js";
import { SHARED_PREFERENCES } from "../catalog/sync.js";

const HEARTBEAT_MS = 15_000;
/** A CSV import saves titles one after another; clients hear once per burst. */
const BURST_MS = 250;

const streams = new Set<Response>();
const listeners = new Set<() => void>();
let burst: NodeJS.Timeout | null = null;

/** Tells listening clients the sync revision moved, once per burst of writes. */
export function publishSyncChange(): void {
  if (burst) return;
  burst = setTimeout(() => {
    burst = null;
    for (const listener of listeners) listener();
  }, BURST_MS);
  burst.unref();
}

export function closeSyncEventStreams(): void {
  if (burst) clearTimeout(burst);
  burst = null;
  for (const stream of streams) stream.end();
  streams.clear();
}

const since = z.object({
  since: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
});

const preferenceBody = z
  .object({
    value: z.string().min(1).max(200),
    editedAt: z.string().datetime().optional(),
  })
  .strict();

/**
 * The change feed: GET /sync?since=N for what changed, /sync/events to hear
 * when to ask, and the preferences both apps share.
 */
export function syncRouter(db: CatalogDatabase): Router {
  const router = Router();

  router.get("/sync", (req, res) => {
    res.json(db.syncDelta(since.strict().parse(req.query).since));
  });

  router.get("/sync/events", (_req, res) => {
    res.status(200);
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    streams.add(res);
    let sent = db.syncRevision();
    writeSyncEvent(res, { revision: sent });
    const send = (): void => {
      const revision = db.syncRevision();
      if (revision === sent) return;
      sent = revision;
      writeSyncEvent(res, { revision });
    };
    listeners.add(send);
    // Changes no route announces, such as entries a title's removal takes
    // with it, still reach clients within a heartbeat.
    const heartbeat = setInterval(() => {
      send();
      if (!res.writableEnded) res.write(": ping\n\n");
    }, HEARTBEAT_MS);
    heartbeat.unref();
    res.on("close", () => {
      clearInterval(heartbeat);
      listeners.delete(send);
      streams.delete(res);
    });
  });

  router.get("/preferences", (_req, res) => {
    res.json({ data: db.preferences() });
  });

  router.put("/preferences/:key", (req, res) => {
    const key = z
      .enum(
        Object.keys(SHARED_PREFERENCES) as [keyof typeof SHARED_PREFERENCES],
      )
      .parse(req.params.key);
    const body = preferenceBody.parse(req.body);
    const allowed: readonly string[] = SHARED_PREFERENCES[key];
    if (!allowed.includes(body.value))
      return res
        .status(400)
        .json({ error: `${key} must be one of ${allowed.join(", ")}.` });
    const saved = db.setPreference(key, body.value, body.editedAt);
    publishSyncChange();
    return res.json({ data: saved });
  });

  return router;
}

function writeSyncEvent(res: Response, event: SyncEvent): void {
  if (res.writableEnded) return;
  res.write(`event: sync\ndata: ${JSON.stringify(event)}\n\n`);
}
