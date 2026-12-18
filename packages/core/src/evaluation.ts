import type { Genre, LibraryEntry, MovieSummary } from "./movie.js";
import type { RankingMode } from "./ranking-types.js";
import { buildTaste, scoreTitle } from "./ranking.js";
import { fitEnjoyment, fitInterest, outlierWeights } from "./taste-model.js";

/*
 * Measures rankers against the user's own library: part of it is hidden, each
 * ranker learns from the rest, and its scores for the hidden titles are
 * compared with what the user did. `npm run evaluate:ranking` runs it.
 */

/** A library title as the catalogue serves it, and what the user did with it. */
export interface LibraryItem {
  movie: MovieSummary;
  entry: LibraryEntry;
}

export interface Ranker {
  name: string;
  /** Whether a score is ten times the rating it predicts. */
  predictsRating: boolean;
  fit(
    library: LibraryEntry[],
    genres: Genre[],
  ): (movie: MovieSummary) => number;
}

/** One ranker's scores for titles it did not learn from. */
export interface Scores {
  library: number[];
  catalogue: number[];
}

export interface Metrics {
  /** Mean distance between predicted and given rating, or null for rankers that predict none. */
  ratingError: number | null;
  /** Share of title pairs rated differently that are put in the right order. */
  ratingOrder: number | null;
  /** Chance that a watched or watchlisted title outscores a skipped one. */
  chosenOverSkipped: number | null;
  /** Chance that a watchlisted title, wanted now, outscores a skipped one. */
  wantedOverSkipped: number | null;
  /** Chance that a watchlisted title outscores an unseen one. */
  wantedOverCatalogue: number | null;
  /** Chance that a watched or watchlisted title outscores an unseen one. */
  chosenOverCatalogue: number | null;
  /** What the highest-scored titles of the whole pool turned out to be. */
  top: { chosen: number; skipped: number; catalogue: number };
}

export type MetricName = Exclude<keyof Metrics, "top">;
export interface Interval {
  low: number;
  high: number;
}

export const PUBLIC_RATING = "Public rating only";
export const ENJOYMENT = "Enjoyment model";

/** Titles a For You page shows, and so the size of `Metrics.top`. */
const TOP_COUNT = 40;

/**
 * The app's own ranker, as if used at the time of the latest edit it learned
 * from. `unseen` is what interest learns from, so it must share no title with
 * the catalogue sample being scored.
 */
function shippingRanker(
  name: string,
  mode: RankingMode,
  unseen: MovieSummary[],
): Ranker {
  return {
    name,
    predictsRating: false,
    fit(library, genres) {
      const now = Math.max(
        0,
        ...library.map((entry) => Date.parse(entry.updatedAt)),
      );
      const taste = buildTaste(library, genres, unseen, now);
      return (movie) => scoreTitle(movie, taste, mode).match;
    },
  };
}

/** The app's ranker first, then each of its parts, then what it must beat. */
export function standardRankers(unseen: MovieSummary[]): Ranker[] {
  return [
    shippingRanker("Balanced (shipping)", "balanced", unseen),
    shippingRanker("Same mode", "same", unseen),
    shippingRanker("Diverse mode", "diverse", unseen),
    {
      name: ENJOYMENT,
      predictsRating: true,
      fit(library) {
        const { predict } = fitEnjoyment(library);
        return (movie) => predict(movie) * 10;
      },
    },
    {
      name: "Interest model",
      predictsRating: false,
      fit: (library) => fitInterest(library, unseen).predict,
    },
    {
      name: PUBLIC_RATING,
      predictsRating: true,
      fit: () => publicRating,
    },
    {
      name: "Vote count only",
      predictsRating: false,
      fit: () => (movie) => movie.voteCount,
    },
  ];
}

/** Ten times the public rating, drawn towards the average while votes are few. */
function publicRating({ voteAverage, voteCount }: MovieSummary): number {
  const usual = { rating: 6.8, votes: 800 };
  return (
    (10 * (voteAverage * voteCount + usual.rating * usual.votes)) /
    (voteCount + usual.votes)
  );
}

/**
 * The interest model with watched titles counting less, as many were seen long
 * before they were rated. The even weight matches the outlier weights' mean,
 * so the two differ only in which titles they turn down.
 */
export function interestVariants(unseen: MovieSummary[]): Ranker[] {
  const variant = (
    name: string,
    weigh: (library: LibraryEntry[]) => (entry: LibraryEntry) => number,
  ): Ranker => ({
    name,
    predictsRating: false,
    fit: (library) =>
      fitInterest(library, unseen, { watchedWeight: weigh(library) }).predict,
  });
  return [
    variant("Watched count fully", () => () => 1),
    variant("Watched all 0.3", () => () => 0.3),
    variant("Watched 0.1-0.5, outliers least", (library) =>
      outlierWeights(library),
    ),
    variant("Watched 0.1-0.5, outliers most", (library) =>
      outlierWeights(library, { least: 0.5, most: 0.1 }),
    ),
    variant("Watched 0-1, outliers least", (library) =>
      outlierWeights(library, { least: 0, most: 1 }),
    ),
    variant("Watchlist only", () => () => 0),
  ];
}

/** A repeatable random number source (mulberry32), so runs can be compared. */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The group each item is hidden with: equal shares of every status in each. */
export function assignFolds(
  items: LibraryItem[],
  folds: number,
  random: () => number,
): number[] {
  const assigned = new Array<number>(items.length);
  const order = items.map((item, index) => ({ item, index, key: random() }));
  order.sort(
    (a, b) =>
      a.item.entry.status.localeCompare(b.item.entry.status) || a.key - b.key,
  );
  order.forEach(({ index }, place) => {
    assigned[index] = place % folds;
  });
  return assigned;
}

/**
 * Scores every library title with rankers that never saw it: each fold is
 * hidden in turn, and the scores average over several ways of dividing up.
 */
export function crossValidate(
  ranker: Ranker,
  items: LibraryItem[],
  catalogue: MovieSummary[],
  genres: Genre[],
  { folds = 5, repeats = 5, seed = 1 } = {},
): Scores {
  const random = seededRandom(seed);
  const library = new Array<number>(items.length).fill(0);
  const unseen = new Array<number>(catalogue.length).fill(0);
  for (let repeat = 0; repeat < repeats; repeat++) {
    const assigned = assignFolds(items, folds, random);
    for (let fold = 0; fold < folds; fold++) {
      const score = ranker.fit(
        items.filter((_, i) => assigned[i] !== fold).map((item) => item.entry),
        genres,
      );
      items.forEach((item, i) => {
        if (assigned[i] === fold) library[i]! += score(item.movie) / repeats;
      });
      catalogue.forEach((movie, i) => {
        unseen[i]! += score(movie) / (repeats * folds);
      });
    }
  }
  return { library, catalogue: unseen };
}

/** The library split by when the user edited it: learn from `past`, predict `recent`. */
export function splitByTime(
  items: LibraryItem[],
  recentShare = 0.2,
): { past: LibraryItem[]; recent: LibraryItem[] } {
  const ordered = [...items].sort((a, b) =>
    a.entry.updatedAt.localeCompare(b.entry.updatedAt),
  );
  const cut = Math.round(ordered.length * (1 - recentShare));
  return { past: ordered.slice(0, cut), recent: ordered.slice(cut) };
}

export function scoreRecent(
  ranker: Ranker,
  split: ReturnType<typeof splitByTime>,
  catalogue: MovieSummary[],
  genres: Genre[],
): Scores {
  const score = ranker.fit(
    split.past.map((item) => item.entry),
    genres,
  );
  return {
    library: split.recent.map((item) => score(item.movie)),
    catalogue: catalogue.map((movie) => score(movie)),
  };
}

/**
 * What the scores got right. Choices count only titles past the vote floor
 * the catalogue sample has, or popularity alone would tell the two apart.
 */
export function measure(
  ranker: Pick<Ranker, "predictsRating">,
  items: LibraryItem[],
  scores: Scores,
  voteFloor: number,
): Metrics {
  const rated: Array<{ rating: number; score: number }> = [];
  const chosen: number[] = [];
  const wanted: number[] = [];
  const skipped: number[] = [];
  items.forEach(({ movie, entry }, i) => {
    const score = scores.library[i]!;
    if (entry.status === "watched" && entry.rating !== undefined)
      rated.push({ rating: entry.rating, score });
    if (movie.voteCount < voteFloor) return;
    (entry.status === "skipped" ? skipped : chosen).push(score);
    if (entry.status === "watchlist") wanted.push(score);
  });
  const pool = [
    ...chosen.map((score) => ({ score, kind: "chosen" as const })),
    ...skipped.map((score) => ({ score, kind: "skipped" as const })),
    ...scores.catalogue.map((score) => ({ score, kind: "catalogue" as const })),
  ].sort((a, b) => b.score - a.score);
  const top = { chosen: 0, skipped: 0, catalogue: 0 };
  for (const { kind } of pool.slice(0, TOP_COUNT)) top[kind]++;
  return {
    ratingError:
      ranker.predictsRating && rated.length
        ? rated.reduce(
            (sum, { rating, score }) => sum + Math.abs(score / 10 - rating),
            0,
          ) / rated.length
        : null,
    ratingOrder: orderedShare(rated),
    chosenOverSkipped: winShare(chosen, skipped),
    wantedOverSkipped: winShare(wanted, skipped),
    wantedOverCatalogue: winShare(wanted, scores.catalogue),
    chosenOverCatalogue: winShare(chosen, scores.catalogue),
    top,
  };
}

/** The chance that one of `winners` outscores one of `losers`; a tie is half. */
export function winShare(winners: number[], losers: number[]): number | null {
  if (!winners.length || !losers.length) return null;
  const sorted = [...losers].sort((a, b) => a - b);
  let wins = 0;
  for (const score of winners) {
    const below = firstIndex(sorted, (value) => value >= score);
    const upTo = firstIndex(sorted, (value) => value > score);
    wins += (below + upTo) / 2;
  }
  return wins / (winners.length * losers.length);
}

function firstIndex(sorted: number[], test: (value: number) => boolean) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (test(sorted[middle]!)) high = middle;
    else low = middle + 1;
  }
  return low;
}

function orderedShare(
  rated: Array<{ rating: number; score: number }>,
): number | null {
  let right = 0;
  let pairs = 0;
  for (let i = 0; i < rated.length; i++) {
    for (let j = 0; j < i; j++) {
      const rating = rated[i]!.rating - rated[j]!.rating;
      if (!rating) continue;
      const score = rated[i]!.score - rated[j]!.score;
      pairs++;
      if (!score) right += 0.5;
      else if (score > 0 === rating > 0) right++;
    }
  }
  return pairs ? right / pairs : null;
}

const METRIC_NAMES: MetricName[] = [
  "ratingError",
  "ratingOrder",
  "chosenOverSkipped",
  "wantedOverSkipped",
  "wantedOverCatalogue",
  "chosenOverCatalogue",
];

/**
 * The 95% range of each ranker's difference from the first, from redrawing the
 * titles at random. A range that spans zero may be chance.
 */
export function compareToFirst(
  ranked: Array<{ ranker: Ranker; scores: Scores }>,
  items: LibraryItem[],
  voteFloor: number,
  { draws = 400, seed = 2 } = {},
): Array<Partial<Record<MetricName, Interval>>> {
  const random = seededRandom(seed);
  const differences = ranked.map(() =>
    Object.fromEntries(METRIC_NAMES.map((name) => [name, [] as number[]])),
  );
  const redraw = (length: number): number[] =>
    Array.from({ length }, () => Math.floor(random() * length));
  const unseen = ranked[0]?.scores.catalogue.length ?? 0;
  for (let draw = 0; draw < draws; draw++) {
    const picks = redraw(items.length);
    const catalogue = redraw(unseen);
    const drawn = picks.map((i) => items[i]!);
    const measured = ranked.map(({ ranker, scores }) =>
      measure(
        ranker,
        drawn,
        {
          library: picks.map((i) => scores.library[i]!),
          catalogue: catalogue.map((i) => scores.catalogue[i]!),
        },
        voteFloor,
      ),
    );
    measured.forEach((metrics, i) => {
      for (const name of METRIC_NAMES) {
        const own = metrics[name];
        const first = measured[0]![name];
        if (own !== null && first !== null)
          differences[i]![name]!.push(own - first);
      }
    });
  }
  return differences.map((byMetric) =>
    Object.fromEntries(
      Object.entries(byMetric)
        .filter(([, values]) => values.length)
        .map(([name, values]) => {
          values.sort((a, b) => a - b);
          const at = (share: number): number =>
            values[Math.floor(share * (values.length - 1))]!;
          return [name, { low: at(0.025), high: at(0.975) }];
        }),
    ),
  );
}
