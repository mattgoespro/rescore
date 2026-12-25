import cors from "cors";
import { shutdownSignal } from "./services/runtime-lifecycle.js";
import express, { type RequestHandler } from "express";
import { requestLog } from "./log/http.js";
import { errorHandler } from "./middleware/error.js";
import { healthRouter } from "./routes/health.js";
import { createHydrationEventsRouter } from "./routes/hydration-events.js";
import { ratingsRouter } from "./routes/ratings.js";
import { v1Router } from "./routes/v1.js";
import { devicesRouter } from "./routes/devices.js";
import { signInRouter, type SignInOptions } from "./routes/sign-in.js";
import { syncRouter } from "./routes/sync.js";
import { PackedTitlePool } from "./services/packed-title-pool.js";
import { runtimeAuth } from "./services/runtime-auth.js";
import { syncDataset } from "./services/dataset.js";
import type { CatalogDatabase } from "./services/catalog-db.js";
import type { ClientKeys } from "./services/client-keys.js";
import type { RatingsStore } from "./services/ratings-store.js";
import type { RemoteAccess } from "./services/remote-access.js";

const localhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

export interface AppOptions {
  // Only the network listener exposes it, ahead of `auth`.
  readonly signIn?: SignInOptions;

  // Admits or refuses every request before any other route runs.
  auth?: RequestHandler;
  /** Stops the process; only the local listener exposes it. */
  stop?: () => void;
  /** Device pairing; only the local listener exposes it. */
  devices?: { keys: ClientKeys; remote: RemoteAccess };
  /** The For You pool, shared so both listeners serve one copy. */
  pool?: PackedTitlePool;
}

export function createApp(
  store: RatingsStore,
  catalog: CatalogDatabase,
  options: AppOptions = {},
): express.Express {
  const app = express();
  // Logged before authorization, so a refused device shows up in the log.
  app.use(requestLog);
  if (options.signIn) {
    app.use("/v1/sign-in", signInRouter(options.signIn));
  }
  if (options.auth) app.use(options.auth);
  if (options.stop) {
    const stop = options.stop;
    app.post(
      "/internal/shutdown",
      runtimeAuth(process.env.RESCORE_CONTROL_TOKEN ?? ""),
      (_req, res) => {
        res.json({ ok: true });
        setImmediate(stop);
      },
    );
  }
  app.use((_req, res, next) => {
    if (shutdownSignal.aborted) {
      res.status(503).json({ error: "Catalogue is stopping" });
      return;
    }
    next();
  });

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || localhost.test(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error("Origin not allowed"));
      },
    }),
  );
  app.use(express.json({ limit: "15mb" }));

  app.use("/health", healthRouter(store, catalog));
  app.use("/ratings", ratingsRouter(store));
  if (options.devices)
    app.use(
      "/v1/devices",
      devicesRouter(options.devices.keys, options.devices.remote),
    );
  app.use("/v1", syncRouter(catalog));
  app.use(
    "/v1",
    v1Router(catalog, store, options.pool ?? new PackedTitlePool(catalog)),
  );
  app.use("/v1/catalog/hydration", createHydrationEventsRouter());
  app.post("/sync", async (_req, res, next) => {
    try {
      await syncDataset(store, true);
      res.json({
        ok: true,
        ready: store.ready(),
        syncedAt: store.lastSyncedAt(),
        titleCount: store.titleCount(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.use(errorHandler);
  return app;
}
