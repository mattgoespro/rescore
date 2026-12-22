package app.rescore.domain

import app.rescore.generated.RankingConstants
import java.time.Instant
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.min

/*
 * Port of packages/core/src/ranking.ts, with its tunables generated into
 * RankingConstants. npm run generate-kotlin -w packages/core writes ranking-parity.json from
 * the TypeScript ranker, and RankingParityTest checks this port against it.
 * StrictMath gives the fdlibm results JavaScript engines use.
 */

class Stat(var name: String) {
    var count = 0
    var sum = 0.0
    var avg = 0.0
    var weight = 0.0
}

data class Affinity(
    val id: String,
    val name: String,
    val weight: Double,
    val count: Int,
    val avg: Double,
)

data class TasteProfile(
    val ratedCount: Int,
    val watchedCount: Int,
    val watchlistCount: Int,
    val skippedCount: Int,
    val globalAvg: Double,
    val runtimeMean: Int,
    val topGenres: List<Affinity>,
    val topDecades: List<Affinity>,
    val topDirectors: List<Affinity>,
    val topCast: List<Affinity>,
    val topLanguages: List<Affinity>,
    val ready: Boolean,
)

/** What the ratings say by genre, decade, person and language. */
class RatingProfile(
    val ratedCount: Int,
    val watchedCount: Int,
    val watchlistCount: Int,
    val skippedCount: Int,
    val globalAvg: Double,
    val runtimeMean: Double,
    val genreNames: Map<Long, String>,
) {
    val genres = LinkedHashMap<Long, Stat>()
    val decades = LinkedHashMap<String, Stat>()
    val directors = LinkedHashMap<Long, Stat>()
    val cast = LinkedHashMap<Long, Stat>()
    val languages = LinkedHashMap<String, Stat>()
}

fun buildProfile(library: List<LibraryEntry>, genres: List<Genre>): RatingProfile {
    val genreNames = genres.associate { it.id to it.name }
    val rated = library.filter { it.status == WatchStatus.WATCHED && it.rating != null }
    val watched = library.filter { it.status == WatchStatus.WATCHED }
    val globalAvg = if (rated.isNotEmpty()) mean(rated.map { it.rating!! }) else 7.0
    val runtimes = watched.mapNotNull { it.movie.runtime }.filter { it > 0 }.map { it.toDouble() }
    val profile = RatingProfile(
        ratedCount = rated.size,
        watchedCount = watched.size,
        watchlistCount = library.count { it.status == WatchStatus.WATCHLIST },
        skippedCount = library.count { it.status == WatchStatus.SKIPPED },
        globalAvg = globalAvg,
        runtimeMean = if (runtimes.isNotEmpty()) mean(runtimes) else 120.0,
        genreNames = genreNames,
    )
    for (entry in rated) {
        val rating = entry.rating!!
        val movie = entry.movie
        for (id in movie.genreIds) bump(profile.genres, id, rating, globalAvg, genreNames[id] ?: "Genre $id")
        movie.year?.takeIf { it != 0 }?.let { year ->
            val decade = decadeOf(year)
            bump(profile.decades, decade, rating, globalAvg, "${decade}s")
        }
        movie.directorIds.forEachIndexed { i, id ->
            val name = movie.directorNames.getOrNull(i) ?: "Director $id"
            bump(profile.directors, id, rating, globalAvg, name)
        }
        movie.castIds.take(6).forEachIndexed { i, id ->
            bump(profile.cast, id, rating, globalAvg, movie.castNames.getOrNull(i) ?: "Actor $id")
        }
        if (movie.originalLanguage.isNotEmpty())
            bump(profile.languages, movie.originalLanguage, rating, globalAvg, movie.originalLanguage)
    }
    return profile
}

fun tasteReady(ratedCount: Int): Boolean = ratedCount >= RankingConstants.TASTE_READY_COUNT

fun publicProfile(profile: RatingProfile): TasteProfile = TasteProfile(
    ratedCount = profile.ratedCount,
    watchedCount = profile.watchedCount,
    watchlistCount = profile.watchlistCount,
    skippedCount = profile.skippedCount,
    globalAvg = round1(profile.globalAvg),
    runtimeMean = jsRound(profile.runtimeMean).toInt(),
    topGenres = topAffinities(profile.genres, 6),
    topDecades = topAffinities(profile.decades, 5),
    topDirectors = topAffinities(profile.directors, 5),
    topCast = topAffinities(profile.cast, 5),
    topLanguages = topAffinities(profile.languages, 4),
    ready = tasteReady(profile.ratedCount),
)

/**
 * The desktop's summary in sentences. Your taste words its own, so this port
 * stays for the parity test, which checks the leanings and profile through it.
 */
fun describeTaste(taste: Taste): List<String> {
    val profile = taste.profile
    if (profile.ratedCount == 0)
        return listOf("Rate a handful of movies you have already seen so Rescore can learn your taste.")
    val insights = mutableListOf<String>()
    val genres = topAffinities(profile.genres, 3)
    val decades = topAffinities(profile.decades, 2)
    val directors = topAffinities(profile.directors, 2)
    val (chosen, passed) = genreLeanings(taste)
    if (chosen.isNotEmpty()) insights += "You tend to choose ${chosen.joinToString(" and ")}."
    if (passed.isNotEmpty()) insights += "You tend to pass on ${passed.joinToString(" and ")}."
    if (genres.isNotEmpty())
        insights += "You score ${genres.joinToString(" / ") { it.name }} highest, whether or not you choose them often."
    if (decades.isNotEmpty())
        insights += "Your ratings lean ${decades.joinToString(" and ") { it.name }}."
    if (directors.isNotEmpty() && directors[0].count >= 2)
        insights += "${directors[0].name} is a strong signal (avg ${jsFixed(directors[0].avg, 1)} across ${directors[0].count} films)."
    insights += "Typical runtime you finish: ~${jsRound(profile.runtimeMean).toLong()} minutes. " +
        "Your average rating: ${jsFixed(profile.globalAvg, 1)}/10."
    return insights
}

/** The two genres the interest model favours most, and the two it favours least. */
fun genreLeanings(taste: Taste): Pair<List<String>, List<String>> {
    val leanings = taste.profile.genreNames
        .map { (id, name) -> name to round2(taste.interest.model.weights["genre:$id"] ?: 0.0) }
        .sortedWith(compareByDescending<Pair<String, Double>> { it.second }.thenBy { it.first })
    return leanings.filter { it.second > 0 }.take(2).map { it.first } to
        leanings.filter { it.second < 0 }.reversed().take(2).map { it.first }
}

/** Both are logarithms of a ratio, from -1 to 1: 0 says nothing either way. */
class Habit(
    /** How much of what the user adds, lately above all, has this genre. */
    val added: Double,
    /** How much more often than usual it has been skipped lately. */
    val skipped: Double,
)

/** Everything learned from the library, built once per library state. */
class Taste(
    val profile: RatingProfile,
    /** Predicts the rating the user would give. */
    val enjoyment: EnjoymentModel,
    /** Predicts whether the user would choose the title at all. */
    val interest: InterestModel,
    /** By genre, what the user has been adding and skipping. */
    val habits: Map<Long, Habit>,
)

/**
 * Learns from the library and [unseen], a sample of titles not in it (see
 * [unseenSample]). Both apps must learn alike from the same library however
 * they store it, so titles are taken in id order.
 */
fun buildTaste(library: List<LibraryEntry>, genres: List<Genre>, unseen: List<MovieSummary>, nowMs: Long): Taste {
    val entries = library.sortedBy { it.movie.imdbId }
    return Taste(
        profile = buildProfile(entries, genres),
        enjoyment = fitEnjoyment(entries),
        interest = fitInterest(entries, unseen.sortedBy { it.imdbId }),
        habits = habitsOf(entries, genres, nowMs),
    )
}

/**
 * Only dates that show intent count as recent: joining the watchlist and being
 * skipped. A rating's date does not, as the viewing may have been years before.
 */
private fun habitsOf(library: List<LibraryEntry>, genres: List<Genre>, nowMs: Long): Map<Long, Habit> {
    val (skips, choices) = library.partition { it.status == WatchStatus.SKIPPED }
    val chosen = GenreShares(choices, nowMs) { it.watchlistedAt }
    val skipped = GenreShares(skips, nowMs) { it.updatedAt }
    // What an average genre gets, for the others to be more or less than.
    val typical = average(genres.map { chosen.usual(it.id) })
    return genres.associate {
        it.id to Habit(
            added = logRatio(chosen.recent(it.id), typical),
            skipped = logRatio(skipped.recent(it.id), skipped.usual(it.id)),
        )
    }
}

/** Math.LN2. */
private const val LN2 = 0.6931471805599453

/** The share of entries with a genre: of them all, and weighted to the recent. */
private class GenreShares(private val entries: List<LibraryEntry>, nowMs: Long, dateOf: (LibraryEntry) -> String?) {
    private val counts = HashMap<Long, Int>()
    private val weights = HashMap<Long, Double>()
    private var total = 0.0

    init {
        for (entry in entries) {
            val at = dateOf(entry)?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
            val weight = if (at == null) 0.0 else {
                val days = maxOf(0.0, (nowMs - at) / 86_400_000.0)
                StrictMath.exp(-LN2 * days / RankingConstants.RECENT_HALF_LIFE_DAYS)
            }
            total += weight
            for (id in entry.movie.genreIds) {
                counts[id] = (counts[id] ?: 0) + 1
                weights[id] = (weights[id] ?: 0.0) + weight
            }
        }
    }

    fun usual(genre: Long): Double =
        if (entries.isEmpty()) 0.0 else (counts[genre] ?: 0).toDouble() / entries.size

    fun recent(genre: Long): Double {
        val prior = RankingConstants.RECENT_PRIOR
        return ((weights[genre] ?: 0.0) + prior * usual(genre)) / (total + prior)
    }
}

/** Limited, so a genre never touched counts as rare rather than as infinitely so. */
private fun logRatio(share: Double, against: Double): Double = when {
    against == 0.0 -> 0.0
    share == 0.0 -> -1.0
    else -> clamp(StrictMath.log(share / against), -1.0, 1.0)
}

private class Judgement(val lean: Habit, val predicted: Double, val interest: Double, val match: Double)

private fun judge(movie: MovieSummary, taste: Taste, mode: RankingMode): Judgement {
    val strength = when (mode) {
        RankingMode.BALANCED -> RankingConstants.STRENGTH_BALANCED
        RankingMode.SAME -> RankingConstants.STRENGTH_SAME
        RankingMode.DIVERSE -> RankingConstants.STRENGTH_DIVERSE
    }
    val habits = movie.genreIds.map { taste.habits[it] }
    // Surprise is a turn away from the usual, never towards what gets skipped.
    val lean = Habit(
        added = average(habits.map { it?.added ?: 0.0 }) * strength,
        skipped = average(habits.map { it?.skipped ?: 0.0 }) * -abs(strength),
    )
    val features = enjoymentFeatures(movie)
    val predicted = taste.enjoyment.predictFrom(features)
    val interest = taste.interest.predictFrom(features, lean.added + lean.skipped)
    return Judgement(lean, predicted, interest, clamp(round1(interest * predicted * 10), 1.0, 99.0))
}

/**
 * Ranks a title by the chance the user would choose it times the rating they
 * would give it, and keeps each beside the match.
 */
fun scoreTitle(movie: MovieSummary, taste: Taste, mode: RankingMode): RankedMovie {
    val judged = judge(movie, taste, mode)
    return RankedMovie(
        movie = movie,
        match = judged.match,
        interest = round1(judged.interest * 100),
        predicted = round1(judged.predicted),
        reasons = reasonsFor(movie, taste, judged.lean, judged.predicted),
    )
}

/** The best [count] of many titles; only those few get reasons. */
fun rankTitles(movies: List<MovieSummary>, taste: Taste, mode: RankingMode, count: Int): List<RankedMovie> =
    sortRanked(movies.map { RankedMovie(it, judge(it, taste, mode).match) }, "match")
        .take(count)
        .map { scoreTitle(it.movie, taste, mode) }

/** What moved the score most, for and against. */
private fun reasonsFor(movie: MovieSummary, taste: Taste, lean: Habit, predicted: Double): List<RankReason> {
    val weights = taste.interest.model.weights
    val sums = HashMap<String, Double>()
    for ((name, value) in tasteFeatures(movie)) {
        val group = name.substringBefore(':').replace("genres", "genre")
        sums[group] = (sums[group] ?: 0.0) + (weights[name] ?: 0.0) * value
    }

    /** The names that moved the score most, from ids the model has a weight for. */
    fun strongest(kind: String, ids: List<Long>, nameOf: (Long, Int) -> String?): String =
        ids.mapIndexed { index, id -> nameOf(id, index) to abs(round2(weights["$kind:$id"] ?: 0.0)) }
            .filter { (name, weight) -> !name.isNullOrEmpty() && weight != 0.0 }
            .sortedByDescending { it.second }
            .take(2)
            .joinToString(", ") { it.first!! }

    val reasons = mutableListOf<RankReason>()
    fun add(label: String, weight: Double, detail: String) {
        val rounded = round2(weight)
        if (rounded != 0.0 && detail.isNotEmpty()) reasons += RankReason(label, detail, rounded)
    }

    fun trait(label: String, group: String, detail: String) {
        val weight = sums[group] ?: 0.0
        add(label, weight, if (detail.isNotEmpty() && weight < 0) "$detail, rarely your pick" else detail)
    }
    trait("Genre", "genre", strongest("genre", movie.genreIds) { id, _ -> taste.profile.genreNames[id] })
    trait("Era", "decade", movie.year?.takeIf { it != 0 }?.let { "${decadeOf(it)}s" } ?: "")
    trait("Director", "director", strongest("director", movie.directorIds) { _, i -> movie.directorNames.getOrNull(i) })
    trait(
        "Cast",
        "cast",
        strongest("cast", movie.castIds.take(RankingConstants.CAST_USED)) { _, i -> movie.castNames.getOrNull(i) },
    )
    trait("Language", "language", movie.originalLanguage.uppercase(Locale.ROOT))
    trait("Type", "kind", movie.titleKind.singular)
    trait("Runtime", "runtime", movie.runtime?.takeIf { it != 0 }?.let { "$it min" } ?: "")
    val usual = average(movie.genreIds.map { taste.habits[it]?.added ?: 0.0 })
    add(
        "Your usual",
        lean.added,
        if (usual > 0) "Close to what you have been adding" else "A change from what you have been adding",
    )
    add(
        "Skips",
        lean.skipped,
        if (lean.skipped < 0) "Like what you have been skipping" else "Unlike what you have been skipping",
    )
    add(
        "Predicted rating",
        StrictMath.log(predicted / taste.profile.globalAvg),
        "${jsFixed(predicted, 1)} against your average ${jsFixed(taste.profile.globalAvg, 1)}",
    )
    return reasons.sortedByDescending { abs(it.weight) }.take(4)
}

private fun bump(map: MutableMap<*, Stat>, key: Any, rating: Double, globalAvg: Double, name: String) {
    @Suppress("UNCHECKED_CAST")
    val stats = map as MutableMap<Any, Stat>
    val current = stats[key] ?: Stat(name)
    current.count += 1
    current.sum += rating
    current.avg = current.sum / current.count
    val confidence = StrictMath.log1p(current.count.toDouble()) / StrictMath.log1p(10.0)
    current.weight = StrictMath.tanh((current.avg - globalAvg) / 1.8) * min(1.0, confidence)
    current.name = name
    stats[key] = current
}

private fun topAffinities(map: Map<*, Stat>, n: Int): List<Affinity> =
    map.entries
        .map { (id, stat) -> Affinity(id.toString(), stat.name, round2(stat.weight), stat.count, round1(stat.avg)) }
        .sortedWith(compareByDescending<Affinity> { it.weight }.thenByDescending { it.count })
        .take(n)

internal fun decadeOf(year: Int): String = (floor(year / 10.0).toInt() * 10).toString()

private fun mean(values: List<Double>): Double = values.fold(0.0) { a, b -> a + b } / values.size

private fun average(values: List<Double>): Double = if (values.isEmpty()) 0.0 else mean(values)
