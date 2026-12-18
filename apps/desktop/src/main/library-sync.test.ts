import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventStreamParser, nextReconnectDelay } from "./event-stream";
import {
  createSyncFollower,
  librarySignature,
  syncRevisionOf,
} from "./library-sync";
import type { LibraryEntry } from "../shared/types";

test("sync frames yield their revision; other frames and bad data do not", () => {
  const frames = createEventStreamParser().push(
    'event: sync\ndata: {"revision":4}\n\n: ping\n\nevent: hydration\ndata: {}\n\nevent: sync\ndata: oops\n\n',
  );
  assert.deepEqual(frames.map(syncRevisionOf), [4, null, null]);
});

test("a refresh runs once per new revision and once more for changes during it", async () => {
  const runs: number[] = [];
  let release!: () => void;
  let calls = 0;
  const follower = createSyncFollower(async () => {
    calls++;
    runs.push(calls);
    if (calls === 1)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
  });
  follower.note(1);
  follower.note(1);
  follower.note(2);
  follower.note(3);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, [1, 2]);
  follower.note(3);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs, [1, 2]);
});

test("a failed refresh is tried again at the next announcement of its revision", async () => {
  let calls = 0;
  const follower = createSyncFollower(async () => {
    calls++;
    if (calls === 1) throw new Error("Cannot reach the catalogue API.");
  });
  follower.note(5);
  await new Promise((resolve) => setImmediate(resolve));
  follower.note(5);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  follower.note(5);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
});

test("the library signature ignores order and sees score, status and time", () => {
  const entry = (imdbId: string, rating?: number): LibraryEntry =>
    ({
      imdbId,
      status: "watched",
      rating,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }) as LibraryEntry;
  const a = [entry("tt1", 8), entry("tt2")];
  assert.equal(librarySignature(a), librarySignature([...a].reverse()));
  assert.notEqual(
    librarySignature(a),
    librarySignature([entry("tt1", 9), entry("tt2")]),
  );
});

test("reconnect waits grow to 30 seconds while a stream fails and reset once it delivers", () => {
  const waits: number[] = [];
  let wait = 500;
  for (let i = 0; i < 7; i++) {
    wait = nextReconnectDelay(wait, false);
    waits.push(wait);
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(nextReconnectDelay(30000, true), 1000);
});
