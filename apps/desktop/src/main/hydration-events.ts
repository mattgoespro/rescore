import type { TmdbHydrationProgress } from "../shared/types";
import { createEventStreamParser, type EventFrame } from "./event-stream";

export interface HydrationEventParser {
  push(chunk: string): TmdbHydrationProgress[];
}

export function hydrationEventsUrl(baseUrl: string): URL {
  return new URL("/v1/catalog/hydration/events", `${baseUrl}/`);
}

export function createHydrationEventParser(): HydrationEventParser {
  const frames = createEventStreamParser();
  return {
    push(chunk) {
      return frames
        .push(chunk)
        .map(hydrationFromFrame)
        .filter((event): event is TmdbHydrationProgress => event != null);
    },
  };
}

/** The hydration progress a frame carries, or null for any other frame. */
export function hydrationFromFrame(
  frame: EventFrame,
): TmdbHydrationProgress | null {
  if (frame.event !== "hydration") return null;
  try {
    return toHydrationProgress(JSON.parse(frame.data));
  } catch {
    return null;
  }
}

function toHydrationProgress(value: unknown): TmdbHydrationProgress | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const processed = numberValue(input.processed);
  const total = numberValue(input.total);
  const percent = numberValue(input.percent);
  const posters = numberValue(input.posters);
  const synopses = numberValue(input.synopses);
  if (
    processed == null ||
    total == null ||
    percent == null ||
    typeof input.complete !== "boolean" ||
    typeof input.message !== "string"
  ) {
    return null;
  }
  return {
    ...(posters !== null ? { posters } : {}),
    ...(synopses !== null ? { synopses } : {}),
    ...(Array.isArray(input.completedIds)
      ? {
          completedIds: input.completedIds
            .filter(
              (id): id is string =>
                typeof id === "string" && /^tt\d+$/.test(id),
            )
            .slice(0, 400),
        }
      : {}),
    processed,
    total,
    percent: Math.min(100, percent),
    complete: input.complete,
    message: input.message,
  };
}

function numberValue(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
}
