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

/**
 * Reads a catalogue event stream until stopped, reconnecting a second after
 * it drops. A dropped stream is not an outage: health checks decide that.
 */
export function followEventStream(
  url: URL,
  onFrame: (frame: EventFrame) => void,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  void (async () => {
    while (!signal.aborted) {
      try {
        const response = await catalogFetch(url, {
          headers: { Accept: "text/event-stream" },
          signal,
        });
        if (!response.ok || !response.body)
          throw new Error("Event stream unavailable");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = createEventStreamParser();
        try {
          while (!signal.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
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
      }
      if (!signal.aborted)
        await delay(1000, undefined, { signal }).catch(() => undefined);
    }
  })();
  return () => controller.abort();
}
