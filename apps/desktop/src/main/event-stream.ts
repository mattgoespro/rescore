import { setTimeout as delay } from "node:timers/promises";
import { catalogFetch } from "./catalog-connection";

/** One server-sent event: its name and its data lines joined. */
export interface EventFrame {
  event: string;
  data: string;
}

export interface EventStreamParser {
  push(chunk: string): EventFrame[];
}

/** Splits a text/event-stream into frames, across chunk boundaries; comments are dropped. */
export function createEventStreamParser(): EventStreamParser {
  let pending = "";
  return {
    push(chunk) {
      pending += chunk.replace(/\r\n/g, "\n");
      const frames = pending.split("\n\n");
      pending = frames.pop() ?? "";
      return frames.flatMap((frame) => {
        let event = "message";
        const data: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith(":")) continue;
          if (line.startsWith("event:"))
            event = line.slice("event:".length).trim();
          else if (line.startsWith("data:"))
            data.push(line.slice("data:".length).trimStart());
        }
        return data.length ? [{ event, data: data.join("\n") }] : [];
      });
    },
  };
}

/** First wait before reconnecting, and the longest. */
export const RECONNECT_MIN_MS = 1000;
export const RECONNECT_MAX_MS = 30_000;
/**
 * A stream silent this long is dead. The catalogue sends a comment every 15
 * seconds, so a connection a proxy dropped without closing is noticed.
 */
export const STREAM_IDLE_MS = 45_000;

/**
 * The wait before the next connect: back to the shortest once a connection
 * delivered anything, otherwise twice the last, up to 30 seconds.
 */
export function nextReconnectDelay(
  previous: number,
  received: boolean,
): number {
  return received ? RECONNECT_MIN_MS : Math.min(previous * 2, RECONNECT_MAX_MS);
}

/**
 * Reads a catalogue event stream until stopped, reconnecting after it drops
 * or goes silent, with growing waits while it keeps failing. A dropped
 * stream is not an outage: health checks decide that.
 */
export function followEventStream(
  url: URL,
  onFrame: (frame: EventFrame) => void,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  void (async () => {
    let wait = RECONNECT_MIN_MS / 2;
    while (!signal.aborted) {
      let received = false;
      const connection = new AbortController();
      const stop = () => connection.abort();
      signal.addEventListener("abort", stop);
      let idle = setTimeout(stop, STREAM_IDLE_MS);
      try {
        const response = await catalogFetch(url, {
          headers: { Accept: "text/event-stream" },
          signal: connection.signal,
        });
        if (!response.ok || !response.body)
          throw new Error("Event stream unavailable");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = createEventStreamParser();
        try {
          while (!connection.signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
            received = true;
            clearTimeout(idle);
            idle = setTimeout(stop, STREAM_IDLE_MS);
            for (const frame of parser.push(
              decoder.decode(chunk.value, { stream: true }),
            ))
              if (!signal.aborted) onFrame(frame);
          }
        } finally {
          reader.releaseLock();
        }
      } catch {
        /* Reconnect below; health observations decide liveness. */
      } finally {
        clearTimeout(idle);
        signal.removeEventListener("abort", stop);
      }
      wait = nextReconnectDelay(wait, received);
      if (!signal.aborted)
        await delay(wait, undefined, { signal }).catch(() => undefined);
    }
  })();
  return () => controller.abort();
}
