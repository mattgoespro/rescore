import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { readLines, readTsvRows } from "./gzip-tsv.js";

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

async function* chunked(...parts: Buffer[]): AsyncGenerator<Buffer> {
  yield* parts;
}

test("lines split across chunks, with CRLF and a character cut in two", async () => {
  const text = Buffer.from("a\tb\r\nAmélie\nlast", "utf8");
  const cut = text.indexOf(0xc3) + 1; // inside the two bytes of é
  const lines = await collect(
    readLines(
      chunked(text.subarray(0, 3), text.subarray(3, cut), text.subarray(cut)),
    ),
  );
  assert.deepEqual(lines, ["a\tb", "Amélie", "last"]);
});

test("a trailing newline ends the last line without adding an empty one", async () => {
  assert.deepEqual(await collect(readLines(chunked(Buffer.from("x\ny\n")))), [
    "x",
    "y",
  ]);
});

test("rows of a gzipped TSV skip the header and empty lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rescore-tsv-"));
  try {
    const file = join(dir, "rows.tsv.gz");
    writeFileSync(file, gzipSync("tconst\tvotes\ntt1\t5\n\ntt2\t\\N\n"));
    let reported = -1;
    const rows = await collect(readTsvRows(file, (read) => (reported = read)));
    assert.deepEqual(rows, [
      ["tt1", "5"],
      ["tt2", "\\N"],
    ]);
    assert.ok(reported > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
