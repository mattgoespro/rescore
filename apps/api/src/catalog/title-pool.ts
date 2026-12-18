import { setImmediate as nextTurn } from "node:timers/promises";
import type Database from "better-sqlite3";
import type { TitlePool } from "@rescore/core/wire";
import { hydrateTitles } from "./hydrate.js";
import { FOR_YOU_VOTE_FLOOR } from "./query.js";
import type { TitleRow } from "./types.js";

/** Titles read at a time; about 10 ms, with other requests served between. */
const CHUNK = 250;
/** The taste models read this many of the cast (CAST_USED in taste-model.ts). */
const CAST_SENT = 6;

/** Gives each name one position, so titles can refer to it by number. */
function nameTable(): { names: string[]; indexOf(name: string): number } {
  const names: string[] = [];
  const known = new Map<string, number>();
  return {
    names,
    indexOf(name) {
      let index = known.get(name);
      if (index === undefined) {
        index = names.push(name) - 1;
        known.set(name, index);
      }
      return index;
    },
  };
}

/**
 * Every title with enough votes for its rating to mean much, most-voted first.
 * Tens of thousands of titles take seconds to read, and the service has one
 * thread, so it yields between chunks.
 */
export async function buildTitlePool(
  db: Database.Database,
): Promise<TitlePool> {
  const ids = (
    db
      .prepare(
        `SELECT id FROM titles INDEXED BY titles_votes_desc_idx
         WHERE imdb_votes >= ? ORDER BY imdb_votes DESC, id`,
      )
      .all(FOR_YOU_VOTE_FLOOR) as Array<{ id: string }>
  ).map((row) => row.id);
  const genres = nameTable();
  const people = nameTable();
  const titles: TitlePool["titles"] = [];
  for (let start = 0; start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    const rows = db
      .prepare(
        `SELECT * FROM titles WHERE id IN (${chunk.map(() => "?").join(",")})
         ORDER BY imdb_votes DESC, id`,
      )
      .all(...chunk) as TitleRow[];
    for (const title of hydrateTitles(db, rows))
      titles.push({
        id: title.id,
        title: title.title,
        kind: title.kind,
        year: title.year,
        runtimeMinutes: title.runtimeMinutes,
        imdbRating: title.imdbRating,
        imdbVotes: title.imdbVotes,
        language: title.languages[0] ?? null,
        genres: title.genres.map(genres.indexOf),
        directors: title.directors.map(people.indexOf),
        cast: title.cast.slice(0, CAST_SENT).map(people.indexOf),
      });
    await nextTurn();
  }
  return { genres: genres.names, people: people.names, titles };
}
