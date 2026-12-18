import type { EventFrame } from "./event-stream";
import type { LibraryEntry } from "../shared/types";

export function syncEventsUrl(baseUrl: string): URL {
  return new URL("/v1/sync/events", `${baseUrl}/`);
}

/** The revision a sync frame announces, or null for any other frame. */
export function syncRevisionOf(frame: EventFrame): number | null {
  if (frame.event !== "sync") return null;
  try {
    const revision = (JSON.parse(frame.data) as { revision?: unknown })
      .revision;
    return typeof revision === "number" &&
      Number.isInteger(revision) &&
      revision >= 0
      ? revision
      : null;
  } catch {
    return null;
  }
}

/** What the renderer would show differently: membership, status, score, time. */
export function librarySignature(library: LibraryEntry[]): string {
  return library
    .map(
      (entry) =>
        `${entry.imdbId}|${entry.status}|${entry.rating ?? ""}|${entry.updatedAt}`,
    )
    .sort()
    .join("\n");
}

/**
 * Turns announced revisions into library refreshes: one at a time, again once
 * if more changes arrived meanwhile, and none for a revision already handled.
 * The catalogue announces its revision on every connect, and revisions only
 * grow, so one unchanged across a reconnect means nothing changed meanwhile.
 * A refresh that fails leaves its revision unhandled, so the next
 * announcement, at the latest the one on reconnecting, tries again.
 */
export function createSyncFollower(refresh: () => Promise<void>): {
  note(revision: number): void;
} {
  let handled: number | null = null;
  let running = false;
  let again = false;
  async function run(): Promise<void> {
    running = true;
    try {
      do {
        again = false;
        await refresh().catch(() => {
          if (!again) handled = null;
        });
      } while (again);
    } finally {
      running = false;
    }
  }
  return {
    note(revision) {
      if (revision === handled) return;
      handled = revision;
      if (running) again = true;
      else void run();
    },
  };
}
