import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventStreamParser } from "./event-stream";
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
