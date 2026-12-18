import Database from "better-sqlite3";

/**
 * Garbage collection closes an unreferenced connection and drops its lock, so
 * every held lock stays referenced here until its release runs, whether or not
 * the caller keeps the release function.
 */
const heldLocks = new Set<Database.Database>();

/** SQLite releases this separate process lock even after a crash or forced stop. */
export function acquireCatalogOwnership(path: string): () => void {
  if (path === ":memory:") {
    return () => undefined;
  }
  const lock = new Database(`${path}.owner.sqlite`);
  try {
    lock.pragma("busy_timeout = 0");
    lock.exec("BEGIN EXCLUSIVE");
  } catch {
    lock.close();
    throw new Error(
      "Another process owns this catalogue. Stop it before opening the catalogue.",
    );
  }
  heldLocks.add(lock);
  return () => {
    heldLocks.delete(lock);
    if (lock.open) {
      lock.close();
    }
  };
}
