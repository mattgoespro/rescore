import {
  CATALOG_DB_PATH,
  CLIENTS_FILE,
  DATA_DIR,
  PASSWORD_FILE,
  PORT,
  REMOTE_HOST,
  REMOTE_PORT,
  SYNC_INTERVAL_MS,
} from "./config.js";
import { createApp } from "./app.js";
import { AccessPassword } from "./services/access-password.js";
import { ClientKeys } from "./services/client-keys.js";
import {
  createRemoteAccess,
  openWhenNeeded,
} from "./services/remote-access.js";
import { clientKeyAuth, runtimeAuth } from "./services/runtime-auth.js";
import { syncDataset } from "./services/dataset.js";
import { CatalogDatabase } from "./services/catalog-db.js";
import {
  ensureCatalog,
  refreshCatalogStatus,
} from "./services/ensure-catalog.js";
import { cleanupIncompleteDownloads } from "./services/gzip-tsv.js";
import { emit } from "./log/write.js";
import {
  reportSlowCatalogCall,
  timeSlowCalls,
  watchEventLoopStalls,
} from "./log/stall.js";
import {
  PackedTitlePool,
  POOL_CHECK_MS,
} from "./services/packed-title-pool.js";
import { RatingsStore } from "./services/ratings-store.js";
import { serviceConfig } from "./services/service-environment.js";
import {
  drainWork,
  requestShutdown,
  shutdownSignal,
  cancellableDelay,
} from "./services/runtime-lifecycle.js";
import {
  catalogWorkQueue,
  mediaWorkQueue,
  maintenanceWorkQueue,
} from "./catalog/work-queue.js";
import { catalogStatus, isCatalogBuilding } from "./services/ensure-catalog.js";
import { retryDelay, permanentFailure } from "./services/service-retry.js";
import { closeHydrationEventStreams } from "./routes/hydration-events.js";
import { closeSyncEventStreams } from "./routes/sync.js";
import { noteCleanExit, noteStart } from "./services/server-warnings.js";

// A closed log pipe means the desktop that started this API has gone. Losing
// its log lines must not stop catalogue work.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
}

function failureText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const stack =
    process.env.LOG_LEVEL === "debug" && error instanceof Error && error.stack
      ? ` ${error.stack}`
      : "";
  return `${message}${stack}`;
}

// Every catalogue call runs SQLite on the API's only thread; a slow one is
// named in the log so a stall says what held the thread.
const catalog = timeSlowCalls(
  new CatalogDatabase(CATALOG_DB_PATH),
  reportSlowCatalogCall,
);
cleanupIncompleteDownloads(DATA_DIR);
try {
  noteStart(DATA_DIR);
} catch {
  // A full disk must not stop the API; the disk warning then says why.
}
const store = new RatingsStore(catalog);
const pool = new PackedTitlePool(catalog);
const clientKeys = new ClientKeys(CLIENTS_FILE);
const password = new AccessPassword(PASSWORD_FILE);
const remote = createRemoteAccess({
  port: REMOTE_PORT,
  host: REMOTE_HOST,
  handler: () =>
    createApp(store, catalog, {
      auth: clientKeyAuth(clientKeys),
      signIn: { keys: clientKeys, password },
      pool,
    }),
});
const app = createApp(store, catalog, {
  // The service token proves the caller can read the service configuration.
  // A development API has no token and listens on loopback only.
  auth: serviceConfig ? runtimeAuth(serviceConfig.token) : undefined,
  stop: () => {
    void shutdown("service control");
  },
  devices: { keys: clientKeys, remote },
  pool,
});
openWhenNeeded(remote, {
  files: [CLIENTS_FILE, PASSWORD_FILE],
  isNeeded: () => clientKeys.count() > 0 || password.isSet(),
});
const onListen = (): void => {
  emit({
    channel: "api",
    phase: "startup",
    level: "info",
    message: `Rescore catalogue API listening on http://127.0.0.1:${PORT}`,
  });
  watchEventLoopStalls(CATALOG_DB_PATH);
  refreshPool();
};
// Other machines reach the catalogue only through the paired-device listener.
const server = app.listen(PORT, "127.0.0.1", onListen);
server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    emit({
      channel: "api",
      phase: "startup",
      level: "error",
      message: `Catalogue API port ${PORT} is already in use.`,
    });
  } else {
    emit({
      channel: "api",
      phase: "startup",
      level: "error",
      message: `Catalogue API failed to listen. ${failureText(error)}`,
    });
  }
  process.exit(1);
});

refreshCatalogStatus(catalog);
catalog.pruneTombstones();

let maintaining: Promise<void> | null = null;
function maintain(build: boolean): Promise<void> {
  if (maintaining) return maintaining;
  maintaining = initialize(build).finally(() => {
    maintaining = null;
  });
  return maintaining;
}
async function initialize(build: boolean): Promise<void> {
  let attempt = 0;
  while (!shutdownSignal.aborted) {
    try {
      if (build) {
        await ensureCatalog(catalog);
        const status = catalogStatus();
        if (serviceConfig && status.error) throw new Error(status.error);
        if (serviceConfig && catalog.creditsFailed())
          throw new Error("Credits import failed");
      }
      if (!shutdownSignal.aborted) await syncDataset(store);
      return;
    } catch (error) {
      if (shutdownSignal.aborted) return;
      emit({
        channel: "catalog",
        phase: "startup",
        level: "error",
        message: failureText(error),
      });
      if (!serviceConfig || permanentFailure(failureText(error))) return;
      try {
        await cancellableDelay(retryDelay(attempt++));
      } catch {
        return;
      }
    }
  }
}
void maintain(true);

const refreshTimer = setInterval(() => {
  void maintain(false).catch((error: unknown) => {
    emit({
      channel: "ratings",
      phase: "startup",
      level: "warn",
      message: `Scheduled IMDb ratings refresh failed. ${failureText(error)}`,
    });
  });
}, SYNC_INTERVAL_MS).unref();

// Builds the For You pool ahead of the requests that need it.
function refreshPool(): void {
  if (shutdownSignal.aborted || isCatalogBuilding()) return;
  pool.refresh().catch((error: unknown) => {
    emit({
      channel: "api",
      phase: "pool",
      level: "warn",
      message: `Could not build the For You pool. ${failureText(error)}`,
    });
  });
}
const poolTimer = setInterval(refreshPool, POOL_CHECK_MS).unref();

async function shutdown(signal: string): Promise<void> {
  if (shutdownSignal.aborted) return;
  emit({
    channel: "api",
    phase: "shutdown",
    level: "info",
    message: `Catalogue API stopping (${signal})`,
  });
  clearInterval(refreshTimer);
  clearInterval(poolTimer);
  requestShutdown();
  closeHydrationEventStreams();
  closeSyncEventStreams();
  const closed = Promise.all([
    new Promise<void>((resolve) => server.close(() => resolve())),
    remote.close(),
  ]);
  const deadline = setTimeout(() => process.exit(1), 29_000);
  try {
    await drainWork();
    await Promise.all([
      catalogWorkQueue.drain(),
      mediaWorkQueue.drain(),
      maintenanceWorkQueue.drain(),
    ]);
    await closed;
    catalog.close();
    noteCleanExit(DATA_DIR);
    clearTimeout(deadline);
    process.exit(0);
  } catch (error) {
    emit({
      channel: "api",
      phase: "shutdown",
      level: "error",
      message: failureText(error),
    });
    process.exit(1);
  }
}
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});
process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
