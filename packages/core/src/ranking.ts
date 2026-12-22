import {
  sortMovies,
  titleKindLabel,
  type Genre,
  type LibraryEntry,
  type MovieSummary,
} from "./movie.js";
import type {
  Affinity,
  RankReason,
  RankedMovie,
  RankingMode,
  TasteProfile,
} from "./ranking-types.js";
import {
  enjoymentFeatures,
  fitEnjoyment,
  fitInterest,
  TASTE_MODEL,
  tasteFeatures,
  type EnjoymentModel,
  type InterestModel,
} from "./taste-model.js";

interface InternalProfile {
  ratedCount: number;
  watchedCount: number;
  watchlistCount: number;
  skippedCount: number;
  globalAvg: number;
  runtimeMean: number;
  genres: Map<number, Stat>;
  decades: Map<string, Stat>;
  directors: Map<number, Stat>;
  cast: Map<number, Stat>;
  languages: Map<string, Stat>;
  names: {
    genres: Map<number, string>;
    directors: Map<number, string>;
    cast: Map<number, string>;
  };
}

interface Stat {
  count: number;
  sum: number;
  avg: number;
  weight: number;
  name: string;
}

/**
 * The ranker's tunables. The Android ranker reads the same values from the
 * Kotlin that `npm run generate-kotlin -w packages/core` writes from this object.
 */
export const RANKING = {
  /** Ratings needed before titles rank by taste. */
  tasteReadyCount: 3,
  /** About how many unseen titles the interest model learns from. */
  unseenCount: 700,
  /** Days for a watchlist addition or a skip to count half as recent. */
  recentHalfLifeDays: 90,
  /** Recent choices' worth of the usual mix, so a few cannot sway everything. */
  recentPrior: 5,
  /**
   * How far each mode leans towards the genres the user adds most, lately above
   * all. Balanced stays at zero until there is enough dated history to show
   * that following recent additions helps.
   */
  modeStrength: { balanced: 0, same: 1, diverse: -1 },
} as const;

export function buildProfile(
  library: LibraryEntry[],
  genres: Genre[],
): InternalProfile {
  const genreNames = new Map(genres.map((g) => [g.id, g.name]));
  const rated = library.filter(
    (e) => e.status === "watched" && typeof e.rating === "number",
  );
  const watched = library.filter((e) => e.status === "watched");
  const globalAvg = rated.length
    ? mean(rated.map((e) => e.rating as number))
    : 7;
  const runtimes = watched
    .map((e) => e.runtime)
    .filter((n): n is number => Boolean(n && n > 0));

  const profile: InternalProfile = {
    ratedCount: rated.length,
    watchedCount: watched.length,
    watchlistCount: library.filter((e) => e.status === "watchlist").length,
    skippedCount: library.filter((e) => e.status === "skipped").length,
    globalAvg,
    runtimeMean: runtimes.length ? mean(runtimes) : 120,
    genres: new Map(),
    decades: new Map(),
    directors: new Map(),
    cast: new Map(),
    languages: new Map(),
    names: {
      genres: genreNames,
      directors: new Map(),
      cast: new Map(),
    },
  };

  for (const entry of rated) {
    const rating = entry.rating as number;
    for (const id of entry.genreIds) {
      bump(
        profile.genres,
        id,
        rating,
        globalAvg,
        genreNames.get(id) ?? `Genre ${id}`,
      );
    }
    if (entry.year) {
      const decade = decadeOf(entry.year);
      bump(profile.decades, decade, rating, globalAvg, `${decade}s`);
    }
    entry.directorIds.forEach((id, i) => {
      const name = entry.directorNames[i] ?? `Director ${id}`;
      profile.names.directors.set(id, name);
      bump(profile.directors, id, rating, globalAvg, name);
    });
    entry.castIds.slice(0, 6).forEach((id, i) => {
      const name = entry.castNames[i] ?? `Actor ${id}`;
      profile.names.cast.set(id, name);
      bump(profile.cast, id, rating, globalAvg, name);
    });
    if (entry.originalLanguage) {
      bump(
        profile.languages,
        entry.originalLanguage,
        rating,
        globalAvg,
        entry.originalLanguage,
      );
    }
  }

  return profile;
}

export function tasteReady(ratedCount: number): boolean {
  return ratedCount >= RANKING.tasteReadyCount;
}

export function tasteRanked<T>(
  ratedCount: number,
  movies: T[],
  rank: (movies: T[]) => T[],
): T[] {
  return tasteReady(ratedCount) ? rank(movies) : movies;
}

export function publicProfile(profile: InternalProfile): TasteProfile {
  return {
    ratedCount: profile.ratedCount,
    watchedCount: profile.watchedCount,
    watchlistCount: profile.watchlistCount,
    skippedCount: profile.skippedCount,
    globalAvg: round1(profile.globalAvg),
    runtimeMean: Math.round(profile.runtimeMean),
    topGenres: topAffinities(profile.genres, 6),
    topDecades: topAffinities(profile.decades, 5),
    topDirectors: topAffinities(profile.directors, 5),
    topCast: topAffinities(profile.cast, 5),
    topLanguages: topAffinities(profile.languages, 4),
    ready: tasteReady(profile.ratedCount),
  };
}

export function describeTaste(taste: Taste): string[] {
  const { profile } = taste;
  if (!profile.ratedCount)
    return [
      "Rate a handful of movies you have already seen so Rescore can learn your taste.",
    ];
  const insights: string[] = [];
  const genres = topAffinities(profile.genres, 3);
  const decades = topAffinities(profile.decades, 2);
  const directors = topAffinities(profile.directors, 2);
  const picks = genreLeanings(taste);
  if (picks.chosen.length)
    insights.push(`You tend to choose ${picks.chosen.join(" and ")}.`);
  if (picks.passed.length)
    insights.push(`You tend to pass on ${picks.passed.join(" and ")}.`);
  if (genres.length)
    insights.push(
      `You score ${genres.map((g) => g.name).join(" / ")} highest, whether or not you choose them often.`,
    );
  if (decades.length)
    insights.push(
      `Your ratings lean ${decades.map((d) => d.name).join(" and ")}.`,
    );
  if (directors.length && directors[0]!.count >= 2)
    insights.push(
      `${directors[0]!.name} is a strong signal (avg ${directors[0]!.avg.toFixed(1)} across ${directors[0]!.count} films).`,
    );
  insights.push(
    `Typical runtime you finish: ~${Math.round(profile.runtimeMean)} minutes. Your average rating: ${profile.globalAvg.toFixed(1)}/10.`,
  );
  return insights;
}

/** The two genres the interest model favours most, and the two it favours least. */
function genreLeanings(taste: Taste): { chosen: string[]; passed: string[] } {
  const leanings = [...taste.profile.names.genres]
    .map(([id, name]) => ({
      name,
      weight: round2(taste.interest.model.weights.get(`genre:${id}`) ?? 0),
    }))
    .sort((a, b) => b.weight - a.weight || compareText(a.name, b.name));
  const names = (rows: typeof leanings): string[] =>
    rows.slice(0, 2).map((row) => row.name);
  return {
    chosen: names(leanings.filter((row) => row.weight > 0)),
    passed: names(leanings.filter((row) => row.weight < 0).reverse()),
  };
}

/** Everything learned from the library, built once per library state. */
export interface Taste {
  profile: InternalProfile;
  /** Predicts the rating the user would give. */
  enjoyment: EnjoymentModel;
  /** Predicts whether the user would choose the title at all. */
  interest: InterestModel;
  /** By genre, what the user has been adding and skipping. */
  habits: Map<number, Habit>;
}

/** Both are logarithms of a ratio, from -1 to 1: 0 says nothing either way. */
interface Habit {
  /** How much of what the user adds, lately above all, has this genre. */
  added: number;
  /** How much more often than usual it has been skipped lately. */
  skipped: number;
}

/**
 * Learns from the library and `unseen`, a sample of titles not in it (see
 * `unseenSample`). Both apps must learn alike from the same library however
 * they store it, so titles are taken in id order.
 */
export function buildTaste(
  library: LibraryEntry[],
  genres: Genre[],
  unseen: MovieSummary[],
  now: number,
): Taste {
  const entries = [...library].sort(byId);
  return {
    profile: buildProfile(entries, genres),
    enjoyment: fitEnjoyment(entries),
    interest: fitInterest(entries, [...unseen].sort(byId)),
    habits: habitsOf(entries, genres, now),
  };
}

/**
 * Only dates that show intent count as recent: joining the watchlist and being
 * skipped. A rating's date does not, as the viewing may have been years before.
 */
function habitsOf(
  library: LibraryEntry[],
  genres: Genre[],
  now: number,
): Map<number, Habit> {
  const chosen = genreShares(
    library.filter((entry) => entry.status !== "skipped"),
    (entry) => entry.watchlistedAt,
    now,
  );
  const skipped = genreShares(
    library.filter((entry) => entry.status === "skipped"),
    (entry) => entry.updatedAt,
    now,
  );
  // What an average genre gets, for the others to be more or less than.
  const typical = average(genres.map(({ id }) => chosen(id).usual));
  return new Map(
    genres.map(({ id }) => [
      id,
      {
        added: logRatio(chosen(id).recent, typical),
        skipped: logRatio(skipped(id).recent, skipped(id).usual),
      },
    ]),
  );
}

/** The share of entries with a genre: of them all, and weighted to the recent. */
function genreShares(
  entries: LibraryEntry[],
  dateOf: (entry: LibraryEntry) => string | undefined,
  now: number,
): (genre: number) => { usual: number; recent: number } {
  const counts = new Map<number, { all: number; recent: number }>();
  let total = 0;
  for (const entry of entries) {
    const at = Date.parse(dateOf(entry) ?? "");
    const days = Math.max(0, (now - at) / 86_400_000);
    const weight = Number.isNaN(at)
      ? 0
      : Math.exp((-Math.LN2 * days) / RANKING.recentHalfLifeDays);
    total += weight;
    for (const id of entry.genreIds) {
      const count = counts.get(id) ?? { all: 0, recent: 0 };
      count.all += 1;
      count.recent += weight;
      counts.set(id, count);
    }
  }
  const prior = RANKING.recentPrior;
  return (genre) => {
    const count = counts.get(genre) ?? { all: 0, recent: 0 };
    const usual = entries.length ? count.all / entries.length : 0;
    return { usual, recent: (count.recent + prior * usual) / (total + prior) };
  };
}

/** Limited, so a genre never touched counts as rare rather than as infinitely so. */
function logRatio(share: number, against: number): number {
  if (!against) return 0;
  return share ? clamp(Math.log(share / against), -1, 1) : -1;
}

/**
 * Ranks a title by the chance the user would choose it times the rating they
 * would give it. The two disagree often enough that each is kept beside the
 * match: what someone rates highest is not what they put on.
 */
export function scoreTitle(
  movie: MovieSummary,
  taste: Taste,
  mode: RankingMode,
): RankedMovie {
  const { lean, predicted, interest, match } = judge(movie, taste, mode);
  return {
    ...movie,
    match,
    interest: round1(interest * 100),
    predicted: round1(predicted),
    reasons: reasonsFor(movie, taste, lean, predicted),
  };
}

/**
 * The best `count` of many titles. Only those few get reasons, as explaining
 * every title in the pool would take longer than ranking it.
 */
export function rankTitles(
  movies: MovieSummary[],
  taste: Taste,
  mode: RankingMode,
  count: number,
): RankedMovie[] {
  return sortMovies(
    movies.map((movie) => ({
      ...movie,
      match: judge(movie, taste, mode).match,
      reasons: [],
    })),
    "match",
  )
    .slice(0, count)
    .map((movie) => scoreTitle(movie, taste, mode));
}

function judge(
  movie: MovieSummary,
  taste: Taste,
  mode: RankingMode,
): { lean: Habit; predicted: number; interest: number; match: number } {
  const strength = RANKING.modeStrength[mode];
  const habits = movie.genreIds.map((id) => taste.habits.get(id));
  // Surprise is a turn away from the usual, never towards what gets skipped.
  const lean = {
    added: average(habits.map((habit) => habit?.added ?? 0)) * strength,
    skipped:
      average(habits.map((habit) => habit?.skipped ?? 0)) * -Math.abs(strength),
  };
  const features = enjoymentFeatures(movie);
  const predicted = taste.enjoyment.predictFrom(features);
  const interest = taste.interest.predictFrom(
    features,
    lean.added + lean.skipped,
  );
  const match = clamp(round1(interest * predicted * 10), 1, 99);
  return { lean, predicted, interest, match };
}

/** What moved the score most, for and against. */
function reasonsFor(
  movie: MovieSummary,
  taste: Taste,
  lean: Habit,
  predicted: number,
): RankReason[] {
  const { weights } = taste.interest.model;
  const sums = new Map<string, number>();
  for (const [name, value] of tasteFeatures(movie)) {
    const group = name.split(":")[0]!.replace("genres", "genre");
    sums.set(group, (sums.get(group) ?? 0) + (weights.get(name) ?? 0) * value);
  }
  /** The names that moved the score most, from ids the model has a weight for. */
  const strongest = (
    kind: string,
    ids: number[],
    nameOf: (id: number, index: number) => string | undefined,
  ): string =>
    ids
      .map((id, index) => ({
        name: nameOf(id, index),
        weight: Math.abs(round2(weights.get(`${kind}:${id}`) ?? 0)),
      }))
      .filter((row) => row.name && row.weight)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 2)
      .map((row) => row.name)
      .join(", ");
  const reasons: RankReason[] = [];
  const add = (label: string, weight: number, detail: string): void => {
    const rounded = round2(weight);
    if (rounded && detail) reasons.push({ label, detail, weight: rounded });
  };
  const trait = (label: string, group: string, detail: string): void => {
    const weight = sums.get(group) ?? 0;
    add(
      label,
      weight,
      detail && weight < 0 ? `${detail}, rarely your pick` : detail,
    );
  };
  trait(
    "Genre",
    "genre",
    strongest("genre", movie.genreIds, (id) =>
      taste.profile.names.genres.get(id),
    ),
  );
  trait("Era", "decade", movie.year ? `${decadeOf(movie.year)}s` : "");
  trait(
    "Director",
    "director",
    strongest(
      "director",
      movie.directorIds ?? [],
      (_, index) => movie.directorNames?.[index],
    ),
  );
  trait(
    "Cast",
    "cast",
    strongest(
      "cast",
      (movie.castIds ?? []).slice(0, TASTE_MODEL.castUsed),
      (_, index) => movie.castNames?.[index],
    ),
  );
  trait("Language", "language", movie.originalLanguage.toUpperCase());
  trait("Type", "kind", titleKindLabel(movie.titleKind));
  trait("Runtime", "runtime", movie.runtime ? `${movie.runtime} min` : "");
  const usual = average(
    movie.genreIds.map((id) => taste.habits.get(id)?.added ?? 0),
  );
  add(
    "Your usual",
    lean.added,
    usual > 0
      ? "Close to what you have been adding"
      : "A change from what you have been adding",
  );
  add(
    "Skips",
    lean.skipped,
    lean.skipped < 0
      ? "Like what you have been skipping"
      : "Unlike what you have been skipping",
  );
  add(
    "Predicted rating",
    Math.log(predicted / taste.profile.globalAvg),
    `${predicted.toFixed(1)} against your average ${taste.profile.globalAvg.toFixed(1)}`,
  );
  return reasons
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
    .slice(0, 4);
}

/** Plain text order, the same on both apps whatever their language. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byId(a: { imdbId: string }, b: { imdbId: string }): number {
  return compareText(a.imdbId, b.imdbId);
}

function bump<K extends string | number>(
  map: Map<K, Stat>,
  key: K,
  rating: number,
  globalAvg: number,
  name: string,
): void {
  const current = map.get(key) ?? { count: 0, sum: 0, avg: 0, weight: 0, name };
  current.count += 1;
  current.sum += rating;
  current.avg = current.sum / current.count;
  const confidence = Math.log1p(current.count) / Math.log1p(10);
  current.weight =
    Math.tanh((current.avg - globalAvg) / 1.8) * Math.min(1, confidence);
  current.name = name;
  map.set(key, current);
}

function topAffinities<K extends string | number>(
  map: Map<K, Stat>,
  n: number,
): Affinity[] {
  return [...map.entries()]
    .map(([id, stat]) => ({
      id: String(id),
      name: stat.name,
      weight: round2(stat.weight),
      count: stat.count,
      avg: round1(stat.avg),
    }))
    .sort((a, b) => b.weight - a.weight || b.count - a.count)
    .slice(0, n);
}

function decadeOf(year: number): string {
  return String(Math.floor(year / 10) * 10);
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function average(values: number[]): number {
  if (!values.length) return 0;
  return mean(values);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type { InternalProfile };
