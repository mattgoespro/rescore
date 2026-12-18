package app.rescore.domain

import app.rescore.generated.RankingConstants
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/*
 * Port of packages/core/src/taste-model.ts: the two linear models learned from
 * the library. Traits, sums and steps keep the TypeScript order, so both apps
 * reach the same numbers; RankingParityTest checks them.
 */

/** A title's traits by name. A trait that is simply present has the value 1. */
typealias Features = Map<String, Double>

private class Example(val features: Features, val target: Double, val weight: Double)

class LinearModel(val intercept: Double, val weights: Map<String, Double>)

private const val PUBLIC = "public"

/** Math.LN10. */
private const val LN10 = 2.302585092994046

/** Traits the user's taste may follow, the same for both models. */
fun tasteFeatures(title: MovieSummary): MutableMap<String, Double> {
    val features = LinkedHashMap<String, Double>()
    val genres = title.genreIds.distinct().sorted()
    genres.forEachIndexed { i, id ->
        features["genre:$id"] = 1.0
        for (other in genres.drop(i + 1)) features["genres:$id+$other"] = 1.0
    }
    title.year?.takeIf { it != 0 }?.let { features["decade:${decadeOf(it)}"] = 1.0 }
    if (title.originalLanguage.isNotEmpty()) features["language:${title.originalLanguage}"] = 1.0
    for (id in title.directorIds) features["director:$id"] = 1.0
    for (id in title.castIds.take(RankingConstants.CAST_USED)) features["cast:$id"] = 1.0
    features["kind:${title.titleKind.wire}"] = 1.0
    // Series runtimes are per episode, so they say nothing beside a film's.
    val runtime = title.runtime ?: 0
    if (runtime != 0 && title.isMovie) features["runtime"] = clamp((runtime - 110) / 30.0, -2.0, 3.0)
    return features
}

/** Taste, with the public's verdict for it to differ from. */
fun enjoymentFeatures(title: MovieSummary): Features {
    val features = tasteFeatures(title)
    // A title without a rating is taken as average rather than as a zero.
    features[PUBLIC] = if (title.voteAverage != 0.0) title.voteAverage - 7 else 0.0
    features["votes"] = StrictMath.log(title.voteCount + 1.0) / LN10 - 5
    return features
}

/** Predicts the rating, from 1 to 10, that the user would give. */
class EnjoymentModel(private val model: LinearModel) {
    /** From the title's [enjoymentFeatures], which both models can read. */
    fun predictFrom(features: Features): Double = clamp(linearScore(model, features), 1.0, 10.0)
}

/** Predicts the chance, from 0 to 1, that the user would choose a title over skipping it. */
class InterestModel(val model: LinearModel) {
    /** [lean] shifts the odds for the ranking mode. */
    fun predictFrom(features: Features, lean: Double): Double = sigmoid(linearScore(model, features) + lean)
}

fun fitEnjoyment(library: List<LibraryEntry>): EnjoymentModel = EnjoymentModel(
    fitTuned(
        library.filter { it.status == WatchStatus.WATCHED && it.rating != null }
            .map { Example(enjoymentFeatures(it.movie), it.rating!!, 1.0) },
        logistic = false,
    ),
)

/**
 * Learns from choices and skips. [unseen] titles are weak evidence against:
 * the user has not chosen them, but may never have come across them.
 */
fun fitInterest(library: List<LibraryEntry>, unseen: List<MovieSummary>): InterestModel {
    val skips = library.count { it.status == WatchStatus.SKIPPED }
    val unseenWeight =
        if (unseen.isNotEmpty()) max(skips, 1) * RankingConstants.UNSEEN_SHARE / unseen.size else 0.0
    val examples = library.map {
        Example(tasteFeatures(it.movie), if (it.status == WatchStatus.SKIPPED) 0.0 else 1.0, 1.0)
    } + unseen.map { Example(tasteFeatures(it), 0.0, unseenWeight) }
    return InterestModel(fitTuned(examples, logistic = true))
}

private fun linearScore(model: LinearModel, features: Features): Double {
    var score = model.intercept
    for ((name, value) in features) score += (model.weights[name] ?: 0.0) * value
    return score
}

/** Examples by trait, the order the solver works in. */
private class Design(
    /** The traits each column stands for, with each one's share of its weight. */
    val traits: List<List<Pair<String, Double>>>,
    val rows: List<IntArray>,
    val values: List<DoubleArray>,
    val targets: DoubleArray,
    val rowWeights: DoubleArray,
)

/** A fit in progress, with every example's score kept up to date. */
private class Fit(design: Design) {
    var intercept = 0.0
    val weights = DoubleArray(design.traits.size)
    val scores = DoubleArray(design.targets.size)
}

private class Column {
    val rows = ArrayList<Int>()
    val values = ArrayList<Double>()
}

private fun designOf(examples: List<Example>): Design {
    val columns = LinkedHashMap<String, Column>()
    examples.forEachIndexed { row, example ->
        for ((name, value) in example.features) {
            val column = columns.getOrPut(name) { Column() }
            column.rows.add(row)
            column.values.add(value)
        }
    }
    // Most traits, such as a bit-part actor, belong to one title. Those of the
    // same title always move together, so one column fits them all exactly.
    val alone = LinkedHashMap<Int, MutableList<Pair<String, Double>>>()
    for ((name, column) in columns)
        if (column.rows.size == 1 && name != PUBLIC)
            alone.getOrPut(column.rows[0]) { mutableListOf() }.add(name to column.values[0])
    val shared = columns.filter { (name, column) -> column.rows.size > 1 || name == PUBLIC }
    val traits = ArrayList<List<Pair<String, Double>>>()
    val rows = ArrayList<IntArray>()
    val values = ArrayList<DoubleArray>()
    for ((name, column) in shared) {
        traits.add(listOf(name to 1.0))
        rows.add(column.rows.toIntArray())
        values.add(column.values.toDoubleArray())
    }
    for ((row, own) in alone) {
        val size = sqrt(own.fold(0.0) { sum, (_, value) -> sum + value * value })
        traits.add(own.map { (name, value) -> name to if (size != 0.0) value / size else 0.0 })
        rows.add(intArrayOf(row))
        values.add(doubleArrayOf(size))
    }
    return Design(
        traits,
        rows,
        values,
        DoubleArray(examples.size) { examples[it].target },
        DoubleArray(examples.size) { examples[it].weight },
    )
}

/** Fits with the penalty that best predicts examples held back from fitting. */
private fun fitTuned(examples: List<Example>, logistic: Boolean): LinearModel {
    val design = designOf(examples)
    val penalties = RankingConstants.PENALTIES
    val folds = RankingConstants.TUNING_FOLDS
    var chosen = 0
    if (examples.size >= folds * 2) {
        val losses = DoubleArray(penalties.size)
        for (fold in 0 until folds) {
            // A row without weight teaches nothing but still gets a score to judge.
            val training = DoubleArray(examples.size) { if (it % folds == fold) 0.0 else design.rowWeights[it] }
            val fit = Fit(design)
            penalties.forEachIndexed { i, penalty ->
                descend(design, training, logistic, penalty, fit)
                for (row in fold until examples.size step folds)
                    losses[i] += design.rowWeights[row] * lossOf(design.targets[row], fit.scores[row], logistic)
            }
        }
        chosen = losses.indices.minBy { losses[it] }
    }
    val fit = Fit(design)
    for (penalty in penalties.take(chosen + 1)) descend(design, design.rowWeights, logistic, penalty, fit)
    val weights = HashMap<String, Double>()
    design.traits.forEachIndexed { i, traits ->
        for ((name, share) in traits) weights[name] = fit.weights[i] * share
    }
    return LinearModel(fit.intercept, weights)
}

private fun lossOf(target: Double, score: Double, logistic: Boolean): Double {
    if (!logistic) return (target - score) * (target - score)
    // log(1 + e^score) - target * score, without overflowing for large scores.
    return max(score, 0.0) + StrictMath.log1p(StrictMath.exp(-abs(score))) - target * score
}

/** Improves [fit] until it settles on the best weights for this penalty. */
private fun descend(design: Design, rowWeights: DoubleArray, logistic: Boolean, penalty: Double, fit: Fit) {
    if (!logistic) {
        leastSquares(design, rowWeights, design.targets, penalty, fit)
        return
    }
    // Newton's method: near the current scores a logistic fit is a least-squares
    // one, with each example weighed by how undecided its score is.
    val weights = DoubleArray(rowWeights.size)
    val targets = DoubleArray(rowWeights.size)
    for (step in 0 until RankingConstants.NEWTON_STEPS) {
        for (row in weights.indices) {
            val score = fit.scores[row]
            val chance = sigmoid(score)
            val slope = max(chance * (1 - chance), 1e-3)
            weights[row] = rowWeights[row] * slope
            targets[row] = score + (design.targets[row] - chance) / slope
        }
        // A quarter is the steepest slope, so penalties mean much the same here.
        if (leastSquares(design, weights, targets, penalty / 4, fit) < RankingConstants.SETTLED) return
    }
}

/**
 * Penalised least squares, one coefficient at a time. The intercept and the
 * public rating are not taste, so they go unpenalised. Returns how far the
 * first sweep moved anything.
 */
private fun leastSquares(
    design: Design,
    rowWeights: DoubleArray,
    targets: DoubleArray,
    penalty: Double,
    fit: Fit,
): Double {
    val weights = fit.weights
    val scores = fit.scores
    val columns = design.rows.size
    var first = 0.0
    var total = 0.0
    for (weight in rowWeights) total += weight
    val shrink = DoubleArray(columns) { if (design.traits[it][0].first == PUBLIC) 0.0 else penalty }
    val steepness = DoubleArray(columns) { i ->
        var sum = shrink[i]
        val value = design.values[i]
        design.rows[i].forEachIndexed { j, row -> sum += rowWeights[row] * value[j] * value[j] }
        sum
    }
    for (sweep in 0 until RankingConstants.SWEEPS) {
        var gradient = 0.0
        for (row in scores.indices) gradient += rowWeights[row] * (targets[row] - scores[row])
        val shift = if (total != 0.0) gradient / total else 0.0
        fit.intercept += shift
        for (row in scores.indices) scores[row] += shift
        var largest = abs(shift)
        for (i in 0 until columns) {
            if (steepness[i] == 0.0) continue
            val at = design.rows[i]
            val value = design.values[i]
            gradient = -shrink[i] * weights[i]
            for (j in at.indices) {
                val row = at[j]
                gradient += value[j] * rowWeights[row] * (targets[row] - scores[row])
            }
            val change = gradient / steepness[i]
            weights[i] += change
            for (j in at.indices) scores[at[j]] += change * value[j]
            largest = max(largest, abs(change))
        }
        if (sweep == 0) first = largest
        if (largest < RankingConstants.SETTLED) break
    }
    return first
}

private fun sigmoid(value: Double): Double = 1 / (1 + StrictMath.exp(-value))

internal fun clamp(n: Double, low: Double, high: Double): Double = min(high, max(low, n))
