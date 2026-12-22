import type { LibraryEntry, MovieSummary } from "./movie.js";

/*
 * Two linear models learned from the library. Enjoyment predicts the user's
 * rating, starting from the public one; interest predicts whether they would
 * choose a title at all. Both share one solver and one way to describe titles.
 */

/** What the models read; library entries and catalogue titles both have it. */
export type ModelTitle = Pick<
  LibraryEntry & MovieSummary,
  "titleKind" | "genreIds" | "voteAverage" | "voteCount"
> &
  Partial<
    Pick<
      LibraryEntry,
      "year" | "runtime" | "originalLanguage" | "directorIds" | "castIds"
    >
  >;

/** A title's traits by name. A trait that is simply present has the value 1. */
export type Features = Map<string, number>;

interface Example {
  features: Features;
  target: number;
  weight: number;
}

export interface LinearModel {
  intercept: number;
  weights: Map<string, number>;
}

type Family = "linear" | "logistic";

/** The models' tunables, which `npm run generate-kotlin -w packages/core` also writes as Kotlin. */
export const TASTE_MODEL = {
  /** Leading cast a title is described by; the API's title pool sends as many. */
  castUsed: 6,
  sweeps: 60,
  /** Least-squares fits a logistic one takes at most. */
  newtonSteps: 8,
  /** A sweep that moves nothing by more than this ends the fit. */
  settled: 1e-3,
  tuningFolds: 5,
  /**
   * Strengths of shrinkage towards no effect that tuning chooses between,
   * strongest first: each fit starts from the one before, which is close.
   */
  penalties: [300, 100, 30, 10, 3],
  /** What the unseen titles weigh together, as a share of the skips. */
  unseenShare: 0.5,
} as const;
const { castUsed, sweeps, newtonSteps, settled, tuningFolds, penalties } =
  TASTE_MODEL;

/** Traits the user's taste may follow, the same for both models. */
export function tasteFeatures(title: ModelTitle): Features {
  const features: Features = new Map();
  const genres = [...new Set(title.genreIds)].sort((a, b) => a - b);
  genres.forEach((id, i) => {
    features.set(`genre:${id}`, 1);
    for (const other of genres.slice(i + 1))
      features.set(`genres:${id}+${other}`, 1);
  });
  if (title.year) features.set(`decade:${Math.floor(title.year / 10) * 10}`, 1);
  if (title.originalLanguage)
    features.set(`language:${title.originalLanguage}`, 1);
  for (const id of title.directorIds ?? []) features.set(`director:${id}`, 1);
  for (const id of (title.castIds ?? []).slice(0, castUsed))
    features.set(`cast:${id}`, 1);
  features.set(`kind:${title.titleKind}`, 1);
  // Series runtimes are per episode, so they say nothing beside a film's.
  if (title.runtime && title.titleKind === "movie")
    features.set("runtime", clamp((title.runtime - 110) / 30, -2, 3));
  return features;
}

/** Taste, with the public's verdict for it to differ from. */
export function enjoymentFeatures(title: ModelTitle): Features {
  const features = tasteFeatures(title);
  // A title without a rating is taken as average rather than as a zero.
  features.set(PUBLIC, title.voteAverage ? title.voteAverage - 7 : 0);
  // Written as a quotient because log10 may round differently in Kotlin.
  features.set("votes", Math.log(title.voteCount + 1) / Math.LN10 - 5);
  return features;
}

const PUBLIC = "public";

export interface EnjoymentModel {
  /** The rating, from 1 to 10, that the user would give. */
  predict(title: ModelTitle): number;
  /** The same from the title's `enjoymentFeatures`, which both models can read. */
  predictFrom(features: Features): number;
  model: LinearModel;
}

export function fitEnjoyment(library: LibraryEntry[]): EnjoymentModel {
  const examples = library
    .filter((entry) => entry.status === "watched" && entry.rating !== undefined)
    .map((entry) => ({
      features: enjoymentFeatures(entry),
      target: entry.rating!,
      weight: 1,
    }));
  const model = fitTuned(examples, "linear");
  const predictFrom = (features: Features): number =>
    clamp(linearScore(model, features), 1, 10);
  return {
    model,
    predict: (title) => predictFrom(enjoymentFeatures(title)),
    predictFrom,
  };
}

export interface InterestModel {
  /**
   * The chance, from 0 to 1, that the user would choose the title over
   * skipping it.
   */
  predict(title: ModelTitle): number;
  /** The same from features, with `lean` shifting the odds for the ranking mode. */
  predictFrom(features: Features, lean?: number): number;
  model: LinearModel;
}

/**
 * Learns from choices and skips. `unseen` titles, sampled from the catalogue,
 * are weak evidence against: the user has not chosen them, but may never have
 * come across them. Together they weigh `unseenShare` of the skips.
 *
 * Popularity is left out. A library holds titles the user was shown, which are
 * the famous ones, so it would only learn that.
 */
export function fitInterest(
  library: LibraryEntry[],
  unseen: ModelTitle[],
  {
    unseenShare = TASTE_MODEL.unseenShare,
    watchedWeight = () => 1,
  }: {
    unseenShare?: number;
    /** How far a watched title stands for what the user would choose today. */
    watchedWeight?: (entry: LibraryEntry) => number;
  } = {},
): InterestModel {
  const skips = library.filter((entry) => entry.status === "skipped").length;
  const unseenWeight = unseen.length
    ? (Math.max(skips, 1) * unseenShare) / unseen.length
    : 0;
  const examples = [
    ...library.map((entry) => ({
      features: tasteFeatures(entry),
      target: entry.status === "skipped" ? 0 : 1,
      weight: entry.status === "watched" ? watchedWeight(entry) : 1,
    })),
    ...unseen.map((title) => ({
      features: tasteFeatures(title),
      target: 0,
      weight: unseenWeight,
    })),
  ];
  const model = fitTuned(examples, "logistic");
  const predictFrom = (features: Features, lean = 0): number =>
    sigmoid(linearScore(model, features) + lean);
  return {
    model,
    predict: (title) => predictFrom(tasteFeatures(title)),
    predictFrom,
  };
}

/** Watchlist titles a watched one is compared with: its closest few. */
const NEIGHBOURS = 5;

/**
 * Weights for watched titles by how like the watchlist they are: `least` for
 * the furthest outlier, rising evenly by rank to `most`. The watchlist stands
 * for current interest because a rating may be of something seen long ago.
 */
export function outlierWeights(
  library: LibraryEntry[],
  { least = 0.1, most = 0.5 } = {},
): (entry: LibraryEntry) => number {
  const wanted = library
    .filter((entry) => entry.status === "watchlist")
    .map(tasteFeatures);
  const ranked = library
    .filter((entry) => entry.status === "watched")
    .map((entry) => {
      const features = tasteFeatures(entry);
      const closest = wanted
        .map((other) => similarity(features, other))
        .sort((a, b) => b - a)
        .slice(0, NEIGHBOURS);
      return {
        id: entry.imdbId,
        likeness: closest.reduce((sum, value) => sum + value, 0),
      };
    })
    .sort((a, b) => a.likeness - b.likeness);
  const weights = new Map(
    ranked.map(({ id }, place) => [
      id,
      least + (most - least) * (place / Math.max(1, ranked.length - 1)),
    ]),
  );
  return (entry) => weights.get(entry.imdbId) ?? most;
}

/** The cosine between two titles' traits: 1 when they share every one. */
function similarity(a: Features, b: Features): number {
  let shared = 0;
  for (const [name, value] of a) shared += value * (b.get(name) ?? 0);
  const size = (features: Features): number =>
    Math.sqrt([...features.values()].reduce((sum, v) => sum + v * v, 0));
  return shared / (size(a) * size(b) || 1);
}

export function linearScore(model: LinearModel, features: Features): number {
  let score = model.intercept;
  for (const [name, value] of features)
    score += (model.weights.get(name) ?? 0) * value;
  return score;
}

/** Examples by trait, the order the solver works in. */
interface Design {
  /** The traits each column stands for, with each one's share of its weight. */
  traits: Array<Array<[name: string, share: number]>>;
  rows: Int32Array[];
  values: Float64Array[];
  targets: Float64Array;
  rowWeights: Float64Array;
}

/** A fit in progress, with every example's score kept up to date. */
interface Fit {
  intercept: number;
  weights: Float64Array;
  scores: Float64Array;
}

function designOf(examples: Example[]): Design {
  const columns = new Map<string, { rows: number[]; values: number[] }>();
  examples.forEach(({ features }, row) => {
    for (const [name, value] of features) {
      let column = columns.get(name);
      if (!column) columns.set(name, (column = { rows: [], values: [] }));
      column.rows.push(row);
      column.values.push(value);
    }
  });
  // Most traits, such as a bit-part actor, belong to one title. Those of the
  // same title always move together, so one column fits them all exactly.
  const alone = new Map<number, Array<[string, number]>>();
  for (const [name, { rows, values }] of columns) {
    if (rows.length > 1 || name === PUBLIC) continue;
    const traits = alone.get(rows[0]!) ?? [];
    traits.push([name, values[0]!]);
    alone.set(rows[0]!, traits);
    columns.delete(name);
  }
  const design: Design = {
    traits: [...columns.keys()].map((name) => [[name, 1]]),
    rows: [...columns.values()].map(({ rows }) => Int32Array.from(rows)),
    values: [...columns.values()].map(({ values }) =>
      Float64Array.from(values),
    ),
    targets: Float64Array.from(examples, (example) => example.target),
    rowWeights: Float64Array.from(examples, (example) => example.weight),
  };
  for (const [row, traits] of alone) {
    const size = Math.sqrt(
      traits.reduce((sum, [, value]) => sum + value * value, 0),
    );
    design.traits.push(
      traits.map(([name, value]) => [name, size ? value / size : 0]),
    );
    design.rows.push(Int32Array.of(row));
    design.values.push(Float64Array.of(size));
  }
  return design;
}

/** Whether a column is the public rating, which is not taste to hold back. */
const isPublic = (design: Design, column: number): boolean =>
  design.traits[column]![0]![0] === PUBLIC;

const newFit = (design: Design): Fit => ({
  intercept: 0,
  weights: new Float64Array(design.traits.length),
  scores: new Float64Array(design.targets.length),
});

/** Fits with the penalty that best predicts examples held back from fitting. */
function fitTuned(examples: Example[], family: Family): LinearModel {
  const design = designOf(examples);
  let chosen = 0;
  if (examples.length >= tuningFolds * 2) {
    const losses = penalties.map(() => 0);
    for (let fold = 0; fold < tuningFolds; fold++) {
      // A row without weight teaches nothing but still gets a score to judge.
      const training = design.rowWeights.map((weight, row) =>
        row % tuningFolds === fold ? 0 : weight,
      );
      const fit = newFit(design);
      penalties.forEach((penalty, i) => {
        descend(design, training, family, penalty, fit);
        for (let row = fold; row < examples.length; row += tuningFolds)
          losses[i]! +=
            design.rowWeights[row]! *
            lossOf(design.targets[row]!, fit.scores[row]!, family);
      });
    }
    chosen = losses.indexOf(Math.min(...losses));
  }
  const fit = newFit(design);
  for (const penalty of penalties.slice(0, chosen + 1))
    descend(design, design.rowWeights, family, penalty, fit);
  return modelOf(design, fit);
}

function modelOf(design: Design, fit: Fit): LinearModel {
  return {
    intercept: fit.intercept,
    weights: new Map(
      design.traits.flatMap((traits, i) =>
        traits.map(([name, share]) => [name, fit.weights[i]! * share] as const),
      ),
    ),
  };
}

function lossOf(target: number, score: number, family: Family): number {
  if (family === "linear") return (target - score) ** 2;
  // log(1 + e^score) - target * score, without overflowing for large scores.
  return (
    Math.max(score, 0) + Math.log1p(Math.exp(-Math.abs(score))) - target * score
  );
}

export function fitLinear(
  examples: Example[],
  family: Family,
  penalty: number,
): LinearModel {
  const design = designOf(examples);
  const fit = newFit(design);
  descend(design, design.rowWeights, family, penalty, fit);
  return modelOf(design, fit);
}

/** Improves `fit` until it settles on the best weights for this penalty. */
function descend(
  design: Design,
  rowWeights: Float64Array,
  family: Family,
  penalty: number,
  fit: Fit,
): void {
  if (family === "linear") {
    leastSquares(design, rowWeights, design.targets, penalty, fit);
    return;
  }
  // Newton's method: near the current scores a logistic fit is a least-squares
  // one, with each example weighed by how undecided its score is.
  const weights = new Float64Array(rowWeights.length);
  const targets = new Float64Array(rowWeights.length);
  for (let step = 0; step < newtonSteps; step++) {
    for (let row = 0; row < weights.length; row++) {
      const score = fit.scores[row]!;
      const chance = sigmoid(score);
      const slope = Math.max(chance * (1 - chance), 1e-3);
      weights[row] = rowWeights[row]! * slope;
      targets[row] = score + (design.targets[row]! - chance) / slope;
    }
    // A quarter is the steepest slope, so penalties mean much the same here.
    if (leastSquares(design, weights, targets, penalty / 4, fit) < settled)
      return;
  }
}

/**
 * Penalised least squares, one coefficient at a time. The penalty keeps a
 * trait seen once near zero and shares credit between traits that always
 * appear together. The intercept and the public rating are not taste, so they
 * go unpenalised. Returns how far the first sweep moved anything.
 */
function leastSquares(
  design: Design,
  rowWeights: Float64Array,
  targets: Float64Array,
  penalty: number,
  fit: Fit,
): number {
  const { rows, values } = design;
  const { weights, scores } = fit;
  let first = 0;
  let total = 0;
  for (const weight of rowWeights) total += weight;
  const shrink = rows.map((_, i) => (isPublic(design, i) ? 0 : penalty));
  const steepness = rows.map((at, i) => {
    let sum = shrink[i]!;
    at.forEach((row, j) => {
      sum += rowWeights[row]! * values[i]![j]! * values[i]![j]!;
    });
    return sum;
  });
  for (let sweep = 0; sweep < sweeps; sweep++) {
    let gradient = 0;
    for (let row = 0; row < scores.length; row++)
      gradient += rowWeights[row]! * (targets[row]! - scores[row]!);
    const shift = total ? gradient / total : 0;
    fit.intercept += shift;
    for (let row = 0; row < scores.length; row++) scores[row]! += shift;
    let largest = Math.abs(shift);

    for (let i = 0; i < rows.length; i++) {
      if (!steepness[i]) continue;
      const at = rows[i]!;
      const value = values[i]!;
      gradient = -shrink[i]! * weights[i]!;
      for (let j = 0; j < at.length; j++) {
        const row = at[j]!;
        gradient +=
          value[j]! * rowWeights[row]! * (targets[row]! - scores[row]!);
      }
      const change = gradient / steepness[i]!;
      weights[i]! += change;
      for (let j = 0; j < at.length; j++) scores[at[j]!]! += change * value[j]!;
      largest = Math.max(largest, Math.abs(change));
    }
    if (sweep === 0) first = largest;
    if (largest < settled) break;
  }
  return first;
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}
