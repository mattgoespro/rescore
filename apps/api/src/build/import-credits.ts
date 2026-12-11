import { shutdownSignal } from "../services/runtime-lifecycle.js";
import type { CatalogDatabase, CatalogPersonRow } from "../catalog/index.js";
import { creditSignature } from "../catalog/rebuild.js";
import { imdbValue, readTsvRows } from "../services/gzip-tsv.js";
import { trimCredits } from "./parse-helpers.js";
import { log } from "./progress.js";
import { MAX_CAST, MAX_DIRECTORS, type Credit } from "./types.js";

export async function importCrew(
  file: string,
  kept: Set<string>,
  directors: Map<string, Credit[]>,
  neededNames: Set<string>,
): Promise<void> {
  let scanned = 0;
  for await (const row of readTsvRows(file)) {
    scanned += 1;
    if (scanned % 1_000_000 === 0) {
      log(`  scanned ${scanned.toLocaleString()} crew`, "credits");
    }
    const id = imdbValue(row[0])?.toLowerCase();
    if (!id || !kept.has(id)) continue;
    const nconsts = (imdbValue(row[1]) ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter((value) => /^nm\d+$/i.test(value))
      .slice(0, MAX_DIRECTORS);
    if (!nconsts.length) continue;
    directors.set(
      id,
      nconsts.map((nconst, ordering) => ({ nconst, ordering })),
    );
    for (const nconst of nconsts) neededNames.add(nconst);
  }
}

export async function importPrincipals(
  file: string,
  kept: Set<string>,
  cast: Map<string, Credit[]>,
  neededNames: Set<string>,
): Promise<void> {
  let scanned = 0;
  for await (const row of readTsvRows(file)) {
    scanned += 1;
    if (scanned % 5_000_000 === 0) {
      log(`  scanned ${scanned.toLocaleString()} principals`, "credits");
    }
    const id = imdbValue(row[0])?.toLowerCase();
    if (!id || !kept.has(id)) continue;
    const category = (row[3] ?? "").toLowerCase();
    if (category !== "actor" && category !== "actress") continue;
    const nconst = imdbValue(row[2])?.toLowerCase();
    if (!nconst || !/^nm\d+$/i.test(nconst)) continue;
    const ordering = Number(row[1]);
    const list = cast.get(id) ?? [];
    list.push({
      nconst,
      ordering: Number.isFinite(ordering) ? ordering : list.length,
    });
    if (list.length > MAX_CAST * 2) trimCredits(list, MAX_CAST);
    cast.set(id, list);
  }
  for (const [id, list] of cast) {
    trimCredits(list, MAX_CAST);
    if (!list.length) {
      cast.delete(id);
      continue;
    }
    for (const credit of list) neededNames.add(credit.nconst);
  }
}

export async function importNames(
  file: string,
  neededNames: Set<string>,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!neededNames.size) return names;
  let scanned = 0;
  for await (const row of readTsvRows(file)) {
    scanned += 1;
    if (scanned % 1_000_000 === 0) {
      log(`  scanned ${scanned.toLocaleString()} names`, "credits");
    }
    const nconst = imdbValue(row[0])?.toLowerCase();
    if (!nconst || !neededNames.has(nconst)) continue;
    const name = imdbValue(row[1]);
    if (name) names.set(nconst, name);
    if (names.size === neededNames.size) break;
  }
  return names;
}

export async function insertCredits(
  catalog: CatalogDatabase,
  directors: Map<string, Credit[]>,
  cast: Map<string, Credit[]>,
  names: Map<string, string>,
  kept: Set<string>,
): Promise<void> {
  const stored = catalog.creditSignatureReader();
  // Rows are built one title at a time: holding every title's rows, names
  // included, beside the dump's credits ran a 2 GB server out of heap.
  const rowsFor = (titleId: string): CatalogPersonRow[] => {
    const rows: CatalogPersonRow[] = [];
    const add = (credits: Credit[] | undefined, role: "director" | "cast") =>
      credits?.forEach((credit, position) => {
        const name = names.get(credit.nconst);
        if (name)
          rows.push({ titleId, nconst: credit.nconst, name, role, position });
      });
    add(directors.get(titleId), "director");
    const castCredits = cast.get(titleId);
    if (castCredits) trimCredits(castCredits, MAX_CAST);
    add(castCredits, "cast");
    return rows;
  };
  let written = 0;
  for (const titleId of kept) {
    if (++written % 1000 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      shutdownSignal.throwIfAborted();
    }
    const rows = rowsFor(titleId);
    if (creditSignature(rows) === stored(titleId)) continue;
    catalog.replaceTitleCredits(titleId, rows);
  }
}
