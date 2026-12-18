import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import {
  cachedServerWarnings,
  noteCleanExit,
  noteStart,
  readServerWarnings,
} from "./server-warnings.js";

const DAY = 24 * 60 * 60 * 1000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rescore-warnings-"));
  dirs.push(dir);
  return dir;
}

function codes(dir: string, now: number): string[] {
  return readServerWarnings(dir, now)
    .map((warning) => warning.code)
    .filter((code) => code !== "disk-low");
}

test("backups are checked only where the server keeps them", () => {
  const dir = dataDir();
  const now = Date.now();
  assert.deepEqual(codes(dir, now), []);

  mkdirSync(join(dir, "backups"));
  assert.deepEqual(codes(dir, now), ["backup-stale"]);

  const backup = join(dir, "backups", "library-2026-12-01.sql.gz");
  writeFileSync(backup, "");
  const at = (now - DAY) / 1000;
  utimesSync(backup, at, at);
  assert.deepEqual(codes(dir, now), []);
  assert.deepEqual(codes(dir, now + 2 * DAY), ["backup-stale"]);
  assert.match(
    readServerWarnings(dir, now + 2 * DAY).find(
      (warning) => warning.code === "backup-stale",
    )!.message,
    /3 days old/,
  );
});

test("a start after a run that did not exit cleanly is reported for a day", () => {
  const dir = dataDir();
  const now = Date.now();
  noteStart(dir, now, true);
  assert.deepEqual(codes(dir, now), [], "a first start is not a restart");

  noteCleanExit(dir);
  noteStart(dir, now + 1000, true);
  assert.deepEqual(codes(dir, now), [], "a graceful stop is not reported");

  // No clean exit: crashed, out of memory or killed.
  noteStart(dir, now + 2000, true);
  noteStart(dir, now + 3000, true);
  assert.deepEqual(codes(dir, now + 3000), ["unexpected-restarts"]);
  assert.match(readServerWarnings(dir, now + 3000).at(-1)!.message, /2 times/);
  assert.deepEqual(codes(dir, now + 3000 + DAY), []);
});

test("starts are not tracked without a supervisor that stops gracefully", () => {
  const dir = dataDir();
  noteStart(dir, Date.now(), false);
  noteStart(dir, Date.now(), false);
  assert.deepEqual(codes(dir, Date.now()), []);
});

test("warnings are re-read at most once a minute", () => {
  const dir = dataDir();
  const read = cachedServerWarnings(dir);
  const now = Date.now();
  assert.deepEqual(
    read(now).filter((w) => w.code !== "disk-low"),
    [],
  );
  mkdirSync(join(dir, "backups"));
  assert.deepEqual(
    read(now + 30_000).filter((w) => w.code !== "disk-low"),
    [],
  );
  assert.deepEqual(
    read(now + 60_000)
      .map((w) => w.code)
      .filter((c) => c !== "disk-low"),
    ["backup-stale"],
  );
});

test("a data folder that cannot be read gives no warnings rather than an error", () => {
  const read = cachedServerWarnings(
    join(tmpdir(), "rescore-missing-data-folder"),
  );
  assert.deepEqual(read(Date.now()), []);
});
