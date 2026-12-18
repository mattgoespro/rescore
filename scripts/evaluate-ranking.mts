// Tests the For You ranker against the ratings and choices in the library.
//
//   npm run evaluate:ranking                          the server behind SSH Host `rescore`
//   npm run evaluate:ranking -- <ssh target>          another server
//   npm run evaluate:ranking -- http://127.0.0.1:3847 a catalogue API on this PC
//   npm run evaluate:ranking -- --watched             also test watched titles counting less
//
// It only reads (GET requests to the API's loopback listener) and saves nothing.
import { spawnSync } from "node:child_process";
import {
  compareToFirst,
  crossValidate,
  ENJOYMENT,
  interestVariants,
  measure,
  PUBLIC_RATING,
  scoreRecent,
  splitByTime,
  standardRankers,
  type Interval,
  type LibraryItem,
  type MetricName,
} from "@rescore/core/evaluation";
import { genreId, movieFromTitle } from "@rescore/core/movie";
import {
  fitEnjoyment,
  fitInterest,
  type LinearModel,
} from "@rescore/core/taste-model";
import type {
  FacetsResponse,
  LibraryEntryDto,
  TitleListResponse,
} from "@rescore/core/wire";
import { DEFAULT_TARGET, isSshTarget, ssh } from "./ssh.mjs";

/** For You's own floor, so the sample is titles it could have shown. */
const VOTE_FLOOR = 5_000;
const PAGE_SIZE = 100;
const SAMPLE_PAGES = 30;

const args = process.argv.slice(2);
const source = args.find((arg) => !arg.startsWith("--")) ?? DEFAULT_TARGET;

async function read(paths: string[]): Promise<unknown[]> {
  if (/^https?:\/\//.test(source))
    return Promise.all(
      paths.map(async (path) => {
        const response = await fetch(new URL(path, source));
        if (!response.ok)
          throw new Error(`${path} answered ${response.status}`);
        return response.json();
      }),
    );
  if (!isSshTarget(source))
    throw new Error("Name an API address, <user>@<address> or an SSH Host.");
  const result = spawnSync(ssh, ["-o", "BatchMode=yes", source, "bash -s"], {
    input: `set -e\n${paths.map((path) => `curl -fsS --max-time 60 'http://127.0.0.1:3847${path}'; echo`).join("\n")}\n`,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`ssh ${source} failed. ${result.stderr.trim()}`);
  return result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);
}

const titlesPath = (page: number, total = false): string =>
  `/v1/titles?sort=title&votesMin=${VOTE_FLOOR}&pageSize=${PAGE_SIZE}&page=${page}${total ? "&includeTotal=true" : ""}`;

const [library, facets, first] = (await read([
  "/v1/library",
  "/v1/facets",
  titlesPath(1, true),
])) as [{ data: LibraryEntryDto[] }, FacetsResponse, TitleListResponse];
const total = first.pagination.total;
if (!total) throw new Error("The catalogue did not count its titles.");

// Pages spread over the alphabet stand in for a random sample.
const pages = Math.floor(total / PAGE_SIZE);
const sampled = (await read(
  Array.from({ length: Math.min(SAMPLE_PAGES, pages) }, (_, i) =>
    titlesPath(1 + Math.floor((i * pages) / Math.min(SAMPLE_PAGES, pages))),
  ),
)) as TitleListResponse[];

const items: LibraryItem[] = library.data.map((row) => {
  const movie = movieFromTitle(row.title);
  return {
    movie,
    entry: {
      ...movie,
      directorIds: movie.directorIds ?? [],
      directorNames: movie.directorNames ?? [],
      castIds: movie.castIds ?? [],
      castNames: movie.castNames ?? [],
      status: row.status,
      rating: row.personalRating ?? undefined,
      ratedAt: row.ratedAt ?? undefined,
      updatedAt: row.editedAt,
      watchlistedAt: row.watchlistedAt ?? undefined,
    },
  };
});
const known = new Set(items.map((item) => item.movie.imdbId));
// Interest learns from one half and is scored on the other.
const unseenIn = (half: 0 | 1) =>
  sampled
    .filter((_, page) => page % 2 === half)
    .flatMap((page) => page.data)
    .map(movieFromTitle)
    .filter((movie) => !known.has(movie.imdbId));
const catalogue = unseenIn(0);
const background = unseenIn(1);
const genres = facets.genres.map(({ value }) => ({
  id: genreId(value),
  name: value,
}));

const rankers = standardRankers(background);
const shipping = rankers[0]!;
const percent = (value: number | null): string =>
  value === null ? "-" : `${(value * 100).toFixed(1)}%`;
/** Marks a difference from the shipping ranker that chance does not explain. */
function mark(name: MetricName, interval?: Interval): string {
  if (!interval || (interval.low <= 0 && interval.high >= 0)) return "";
  const better = name === "ratingError" ? interval.high < 0 : interval.low > 0;
  return better ? " +" : " -";
}

function report(
  heading: string,
  tested: LibraryItem[],
  score: (ranker: (typeof rankers)[number]) => ReturnType<typeof scoreRecent>,
): void {
  const ranked = rankers.map((ranker) => ({ ranker, scores: score(ranker) }));
  const intervals = compareToFirst(ranked, tested, VOTE_FLOOR);
  console.log(`\n${heading}`);
  console.table(
    Object.fromEntries(
      ranked.map(({ ranker, scores }, i) => {
        const m = measure(ranker, tested, scores, VOTE_FLOOR);
        const range = intervals[i]!;
        return [
          ranker.name,
          {
            "rating error": `${m.ratingError?.toFixed(3) ?? "-"}${mark("ratingError", range.ratingError)}`,
            "rating order": `${percent(m.ratingOrder)}${mark("ratingOrder", range.ratingOrder)}`,
            "chosen > skipped": `${percent(m.chosenOverSkipped)}${mark("chosenOverSkipped", range.chosenOverSkipped)}`,
            "chosen > unseen": `${percent(m.chosenOverCatalogue)}${mark("chosenOverCatalogue", range.chosenOverCatalogue)}`,
            "top 40: chosen/skipped/unseen": `${m.top.chosen}/${m.top.skipped}/${m.top.catalogue}`,
          },
        ];
      }),
    ),
  );
  // Enjoyment has to add something to the rating it starts from.
  const pair = [PUBLIC_RATING, ENJOYMENT].map((name) =>
    ranked.find(({ ranker }) => ranker.name === name)!,
  );
  const gain = compareToFirst(pair, tested, VOTE_FLOOR)[1]!;
  const span = (interval: Interval | undefined, scale: number): string =>
    interval
      ? `${(interval.low * scale).toFixed(2)} to ${(interval.high * scale).toFixed(2)}`
      : "-";
  console.log(
    `Enjoyment model against public rating (95%): error ${span(gain.ratingError, 1)}, order ${span(gain.ratingOrder, 100)} points.`,
  );
}

const counted = (status: string): number =>
  items.filter((item) => item.entry.status === status).length;
const unlabelled = catalogue.filter((movie) => !movie.originalLanguage).length;
console.log(
  `${counted("watched")} watched, ${counted("watchlist")} watchlisted, ${counted("skipped")} skipped; ${catalogue.length} unseen titles of ${total} with ${VOTE_FLOOR}+ votes (${unlabelled} without a language).`,
);
console.log(
  "50% is chance. + and - mark a difference from the first row that chance does not explain (95%).",
);

report("Every title, hidden a fifth at a time", items, (ranker) =>
  crossValidate(ranker, items, catalogue, genres),
);
const split = splitByTime(items);
report(
  `The latest ${split.recent.length} edits, learned from the ${split.past.length} before them`,
  split.recent,
  (ranker) => scoreRecent(ranker, split, catalogue, genres),
);

// Whether seen-long-ago ratings should teach interest less. The watchlist is
// what the user wants now, so it is scored on its own.
if (args.includes("--watched")) {
  const ranked = [shipping, ...interestVariants(background)].map((ranker) => ({
    ranker,
    scores: crossValidate(ranker, items, catalogue, genres),
  }));
  const [current, ...variants] = ranked;
  const ranges = compareToFirst(variants, items, VOTE_FLOOR);
  const cell = (value: number | null, range?: Interval): string =>
    `${percent(value)}${range ? ` (${(range.low * 100).toFixed(1)} to ${(range.high * 100).toFixed(1)})` : ""}`;
  console.log(
    "\nInterest with watched titles counting less (95% range of the difference from counting fully)",
  );
  console.table(
    Object.fromEntries(
      [current!, ...variants].map(({ ranker, scores }, i) => {
        const m = measure(ranker, items, scores, VOTE_FLOOR);
        const range = i > 1 ? ranges[i - 1] : undefined;
        return [
          ranker.name,
          {
            "watchlist > skipped": cell(
              m.wantedOverSkipped,
              range?.wantedOverSkipped,
            ),
            "watchlist > unseen": cell(
              m.wantedOverCatalogue,
              range?.wantedOverCatalogue,
            ),
            "chosen > skipped": cell(
              m.chosenOverSkipped,
              range?.chosenOverSkipped,
            ),
          },
        ];
      }),
    ),
  );
}

// What the whole library teaches the models, to judge by eye.
const names = new Map(
  items.flatMap(({ movie }) => [
    ...movie.directorNames!.map((name) => [genreId(name), name] as const),
    ...movie.castNames!.map((name) => [genreId(name), name] as const),
  ]),
);
for (const { id, name } of genres) names.set(id, name);
function traits(model: LinearModel): string {
  const named = [...model.weights]
    .sort((a, b) => b[1] - a[1])
    .map(
      ([name, weight]) =>
        `${name.replace(/\d{5,}/g, (id) => names.get(Number(id)) ?? id)} ${weight.toFixed(2)}`,
    );
  return `  for:     ${named.slice(0, 12).join(", ")}\n  against: ${named.slice(-12).reverse().join(", ")}`;
}
const everything = items.map((item) => item.entry);
console.log(
  `\nEnjoyment learned\n${traits(fitEnjoyment(everything).model)}\nInterest learned\n${traits(fitInterest(everything, background).model)}`,
);
for (const ranker of rankers.slice(0, 3)) {
  const score = ranker.fit(everything, genres);
  const picks = [...catalogue].sort((a, b) => score(b) - score(a)).slice(0, 15);
  console.log(
    `\n${ranker.name}: first 15 of the ${catalogue.length} unseen\n${picks
      .map((movie) => `  ${movie.title} (${movie.year}) ${movie.voteAverage}`)
      .join("\n")}`,
  );
}
