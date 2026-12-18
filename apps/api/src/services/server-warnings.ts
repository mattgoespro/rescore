import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ServerWarning } from "@rescore/core/wire";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A backup older than this means the daily timer has stopped. */
export const BACKUP_STALE_MS = 2 * DAY_MS;
/** Share of the data disk in use above which the API warns. */
export const DISK_LOW_RATIO = 0.85;
/** Unexpected starts are reported for this long. */
export const RESTART_WINDOW_MS = DAY_MS;
/** Warnings are read at most this often; health is polled far more. */
const RECHECK_MS = 60_000;

const RUNNING = "running";
const RESTARTS = "unexpected-restarts.json";

/**
 * Notes a start, and reports one the API did not choose. A run removes its
 * marker only when it shuts down gracefully, so a marker left at start means
 * the last run crashed, ran out of memory or was killed by the health
 * watchdog. Only under systemd (`INVOCATION_ID`), which stops the API with
 * SIGTERM; elsewhere a stop may be a hard kill and every start would count.
 */
export function noteStart(
  dataDir: string,
  now: number = Date.now(),
  supervised = Boolean(process.env.INVOCATION_ID),
): void {
  if (!supervised) return;
  const marker = join(dataDir, RUNNING);
  if (existsSync(marker)) {
    const recent = readRestarts(dataDir).filter(
      (at) => now - at < RESTART_WINDOW_MS,
    );
    writeFileSync(
      join(dataDir, RESTARTS),
      JSON.stringify([...recent, now].map((at) => new Date(at).toISOString())),
    );
  }
  writeFileSync(marker, new Date(now).toISOString());
}

/** Called after a graceful shutdown has closed the database. */
export function noteCleanExit(dataDir: string): void {
  rmSync(join(dataDir, RUNNING), { force: true });
}

function readRestarts(dataDir: string): number[] {
  try {
    const value: unknown = JSON.parse(
      readFileSync(join(dataDir, RESTARTS), "utf8"),
    );
    return Array.isArray(value)
      ? value
          .map((at) => (typeof at === "string" ? Date.parse(at) : NaN))
          .filter(Number.isFinite)
      : [];
  } catch {
    return [];
  }
}

function newestBackup(dir: string): number | null {
  let newest: number | null = null;
  for (const name of readdirSync(dir)) {
    if (!/^library-.*\.sql\.gz$/.test(name)) continue;
    const at = statSync(join(dir, name)).mtimeMs;
    if (newest === null || at > newest) newest = at;
  }
  return newest;
}

function days(ms: number): string {
  const count = Math.floor(ms / DAY_MS);
  return count === 1 ? "1 day" : `${count} days`;
}

/** Each quiet failure the API can see, newest state; empty when all is well. */
export function readServerWarnings(
  dataDir: string,
  now: number = Date.now(),
): ServerWarning[] {
  const warnings: ServerWarning[] = [];

  // Only a server that keeps backups here (deploy/server/backup.sh) is
  // checked; the PC's own service keeps none.
  const backups = join(dataDir, "backups");
  if (existsSync(backups)) {
    const newest = newestBackup(backups);
    if (newest === null)
      warnings.push({
        code: "backup-stale",
        message: "The server has no library backup.",
      });
    else if (now - newest > BACKUP_STALE_MS)
      warnings.push({
        code: "backup-stale",
        message: `The server's newest library backup is ${days(now - newest)} old.`,
      });
  }

  const disk = statfsSync(dataDir);
  // As df counts it: space reserved for root is neither used nor available.
  const used = disk.blocks - disk.bfree;
  const ratio = used / (used + disk.bavail);
  if (ratio > DISK_LOW_RATIO)
    warnings.push({
      code: "disk-low",
      message: `The server's data disk is ${Math.round(ratio * 100)}% full.`,
    });

  const restarts = readRestarts(dataDir).filter(
    (at) => now - at < RESTART_WINDOW_MS,
  );
  if (restarts.length)
    warnings.push({
      code: "unexpected-restarts",
      message:
        restarts.length === 1
          ? "The catalogue API restarted unexpectedly in the last day."
          : `The catalogue API restarted unexpectedly ${restarts.length} times in the last day.`,
    });

  return warnings;
}

/**
 * `readServerWarnings`, re-read at most once a minute. A check that cannot
 * read the disk reports nothing rather than failing /health, which every
 * client needs to answer.
 */
export function cachedServerWarnings(
  dataDir: string,
): (now?: number) => ServerWarning[] {
  let readAt = -Infinity;
  let warnings: ServerWarning[] = [];
  return (now = Date.now()) => {
    if (now - readAt >= RECHECK_MS) {
      try {
        warnings = readServerWarnings(dataDir, now);
      } catch {
        warnings = [];
      }
      readAt = now;
    }
    return warnings;
  };
}
