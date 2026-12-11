import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { CatalogDatabase } from "../catalog/database.js";
import { insertCredits } from "./import-credits.js";
import type { Credit } from "./types.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function openCatalog(): CatalogDatabase {
  const dir = mkdtempSync(join(tmpdir(), "rescore-credits-"));
  dirs.push(dir);
  return new CatalogDatabase(join(dir, "catalog.sqlite"));
}

const names = new Map([
  ["nm1", "Director One"],
  ["nm2", "Actor Two"],
  ["nm3", "Actor Three"],
]);

function credits(...nconsts: string[]): Credit[] {
  return nconsts.map((nconst, ordering) => ({ nconst, ordering }));
}

function people(catalog: CatalogDatabase, titleId: string): string[] {
  const title = catalog.title(titleId)!;
  return [
    ...(title.directors ?? []).map((name) => `director:${name}`),
    ...(title.cast ?? []).map((name) => `cast:${name}`),
  ].sort();
}

test("a re-import rewrites only titles whose credits changed", async () => {
  const catalog = openCatalog();
  try {
    catalog.upsertTitles(
      ["tt1", "tt2", "tt3"].map((id) => ({ id, title: id, kind: "movie" })),
    );
    const kept = new Set(["tt1", "tt2", "tt3"]);
    await insertCredits(
      catalog,
      new Map([["tt1", credits("nm1")]]),
      new Map([
        ["tt1", credits("nm2", "nm3")],
        ["tt2", credits("nm2")],
        ["tt3", credits("nm3")],
      ]),
      names,
      kept,
    );

    const rewritten: string[] = [];
    const replace = catalog.replaceTitleCredits.bind(catalog);
    catalog.replaceTitleCredits = (titleId, rows) => {
      rewritten.push(titleId);
      replace(titleId, rows);
    };
    // tt1 keeps a director and two actors; tt2 changes actor; tt3 loses its
    // only credit.
    await insertCredits(
      catalog,
      new Map([["tt1", credits("nm1")]]),
      new Map([
        ["tt1", credits("nm2", "nm3")],
        ["tt2", credits("nm3")],
      ]),
      names,
      kept,
    );

    assert.deepEqual(rewritten.sort(), ["tt2", "tt3"]);
    assert.deepEqual(people(catalog, "tt1"), [
      "cast:Actor Three",
      "cast:Actor Two",
      "director:Director One",
    ]);
    assert.deepEqual(people(catalog, "tt2"), ["cast:Actor Three"]);
    assert.deepEqual(people(catalog, "tt3"), []);
  } finally {
    catalog.close();
  }
});
