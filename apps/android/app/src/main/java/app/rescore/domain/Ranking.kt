package app.rescore.domain

import app.rescore.generated.RankingConstants
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.min

/*
 * Port of packages/core/src/ranking.ts, with its tunables generated into
 * RankingConstants. npm run generate:android writes ranking-parity.json from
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
    val recentGenreIds: List<Long>,
    val ready: Boolean,
)

data class ForYouHints(
    val genres: List<String> = emptyList(),
    val directors: List<String> = emptyList(),
    val decades: List<Int> = emptyList(),
)

class TasteModel(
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
    val skippedGenres = LinkedHashMap<Long, Int>()
    var recentGenreIds: List<Long> = emptyList()
}

private const val W_GENRE = RankingConstants.W_GENRE
private const val W_DIRECTOR = RankingConstants.W_DIRECTOR
private const val W_CAST = RankingConstants.W_CAST
private const val W_DECADE = RankingConstants.W_DECADE
private const val W_RUNTIME = RankingConstants.W_RUNTIME
private const val W_LANGUAGE = RankingConstants.W_LANGUAGE
private const val W_PATTERN = RankingConstants.W_PATTERN
private const val PERSONAL_WEIGHT_SUM = RankingConstants.PERSONAL_WEIGHT_SUM
private const val GENRE_VETO_THRESHOLD = RankingConstants.GENRE_VETO_THRESHOLD
private const val GENRE_VETO_PULL = RankingConstants.GENRE_VETO_PULL
private const val RATING_DELTA = RankingConstants.RATING_DELTA
private const val PRIOR_STRENGTH = RankingConstants.PRIOR_STRENGTH

fun buildProfile(library: List<LibraryEntry>, genres: List<Genre>): TasteModel {
    val genreNames = genres.associate { it.id to it.name }
    val rated = library.filter { it.status == WatchStatus.WATCHED && it.rating != null }
    val watched = library.filter { it.status == WatchStatus.WATCHED }
    val globalAvg = if (rated.isNotEmpty()) mean(rated.map { it.rating!! }) else 7.0
    val runtimes = watched.mapNotNull { it.movie.runtime }.filter { it > 0 }.map { it.toDouble() }
    val profile = TasteModel(
        ratedCount = rated.size,
        watchedCount = watched.size,
        watchlistCount = library.count { it.status == WatchStatus.WATCHLIST },
        skippedCount = library.count { it.status == WatchStatus.SKIPPED },
        globalAvg = globalAvg,
        runtimeMean = if (runtimes.isNotEmpty()) mean(runtimes) else 120.0,
        genreNames = genreNames,
    )
    val directorNames = HashMap<Long, String>()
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
            directorNames[id] = name
            bump(profile.directors, id, rating, globalAvg, name)
        }
        movie.castIds.take(6).forEachIndexed { i, id ->
            bump(profile.cast, id, rating, globalAvg, movie.castNames.getOrNull(i) ?: "Actor $id")
        }
        if (movie.originalLanguage.isNotEmpty())
            bump(profile.languages, movie.originalLanguage, rating, globalAvg, movie.originalLanguage)
    }
    for (entry in library.filter { it.status == WatchStatus.SKIPPED }) {
        for (id in entry.movie.genreIds) profile.skippedGenres[id] = (profile.skippedGenres[id] ?: 0) + 1
    }
    val recent = watched
        .sortedByDescending { it.ratedAt ?: it.updatedAt }
        .take(12)
    val recentCounts = LinkedHashMap<Long, Int>()
    for (entry in recent) for (id in entry.movie.genreIds) recentCounts[id] = (recentCounts[id] ?: 0) + 1
    profile.recentGenreIds = recentCounts.entries
        .sortedByDescending { it.value }
        .take(4)
        .map { it.key }
    return profile
}

fun tasteReady(ratedCount: Int): Boolean = ratedCount >= RankingConstants.TASTE_READY_COUNT

fun forYouHints(profile: TasteModel): ForYouHints {
    if (!tasteReady(profile.ratedCount)) return ForYouHints()
    fun liked(list: List<Affinity>) = list.filter { it.weight > 0 }
    return ForYouHints(
        genres = liked(topAffinities(profile.genres, 3)).map { it.name },
        directors = liked(topAffinities(profile.directors, 5)).map { it.name },
        decades = liked(topAffinities(profile.decades, 3)).map { it.id.toInt() },
    )
}

fun publicProfile(profile: TasteModel): TasteProfile = TasteProfile(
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
    recentGenreIds = profile.recentGenreIds,
    ready = tasteReady(profile.ratedCount),
)

fun describeProfile(profile: TasteModel): List<String> {
    val insights = mutableListOf<String>()
    val genres = topAffinities(profile.genres, 3)
    val decades = topAffinities(profile.decades, 2)
    val directors = topAffinities(profile.directors, 2)
    if (profile.ratedCount == 0) {
        insights += "Rate a handful of movies you have already seen so Rescore can learn your taste."
        return insights
    }
    if (genres.isNotEmpty())
        insights += "You score ${genres.joinToString(" / ") { it.name }} highest — those genres carry the most weight."
    if (decades.isNotEmpty())
        insights += "Your ratings lean ${decades.joinToString(" and ") { it.name }}."
    if (directors.isNotEmpty() && directors[0].count >= 2)
        insights += "${directors[0].name} is a strong signal (avg ${jsFixed(directors[0].avg, 1)} across ${directors[0].count} films)."
    if (profile.recentGenreIds.isNotEmpty() && profile.watchedCount >= 4) {
        val names = profile.recentGenreIds.mapNotNull { profile.genreNames[it] }.take(2)
        if (names.isNotEmpty())
            insights += "Lately your watch pattern has been clustering around ${names.joinToString(" and ")}."
    }
    insights += "Typical runtime you finish: ~${jsRound(profile.runtimeMean).toLong()} minutes. " +
        "Community rating baseline vs you: ${jsFixed(profile.globalAvg, 1)}/10."
    return insights
}

fun scoreMovie(
    movie: MovieSummary,
    profile: TasteModel,
    mode: RankingMode,
    library: Map<String, LibraryEntry>,
): RankedMovie {
    val reasons = mutableListOf<RankReason>()
    val entry = library[movie.imdbId.lowercase()]

    val genre = genreAffinity(movie.genreIds, profile)
    reasons += reason(genre.first, "Genre taste", genre.second)

    val decade = movie.year?.takeIf { it != 0 }?.let(::decadeOf) ?: ""
    val decadeScore = if (decade.isNotEmpty()) profile.decades[decade]?.weight ?: 0.0 else 0.0
    reasons += reason(decadeScore, "Era", if (decade.isNotEmpty()) "${decade}s" else "Unknown year")

    val directorScore = maxOrZero(movie.directorIds.map { profile.directors[it]?.weight ?: 0.0 })
    val directorName = movie.directorNames.firstOrNull()
    if (!directorName.isNullOrEmpty() || directorScore != 0.0)
        reasons += reason(directorScore, "Director", directorName ?: "No director match yet")

    val castWeights = movie.castIds.map { profile.cast[it]?.weight ?: 0.0 }.filter { it != 0.0 }.take(3)
    val castScore = average(castWeights)
    val knownCast = movie.castNames.filterIndexed { i, _ ->
        val id = movie.castIds.getOrNull(i)
        id != null && id != 0L && profile.cast.containsKey(id)
    }
    if (knownCast.isNotEmpty()) reasons += reason(castScore, "Cast", knownCast.take(2).joinToString(", "))

    val publicRating = bayesianRating(movie.voteAverage, movie.voteCount.toDouble())
    val quality = clamp((publicRating - 6.2) / 2.4, -1.0, 1.0)
    reasons += reason(
        quality,
        "Public rating",
        "${jsFixed(movie.voteAverage, 1)} from ${formatVotes(movie.voteCount)} votes",
    )

    val runtime = movie.runtime ?: 0
    val runtimeScore = if (runtime != 0 && profile.runtimeMean != 0.0)
        StrictMath.exp(-((runtime - profile.runtimeMean) * (runtime - profile.runtimeMean)) / (2.0 * 35 * 35)) * 2 - 1
    else 0.0
    if (runtime != 0)
        reasons += reason(runtimeScore, "Runtime", "$runtime min vs your ~${jsRound(profile.runtimeMean).toLong()} min")

    val languageScore =
        if (movie.originalLanguage.isNotEmpty()) profile.languages[movie.originalLanguage]?.weight ?: 0.0 else 0.0

    val overlap = movie.genreIds.count { it in profile.recentGenreIds }
    var pattern = when (mode) {
        RankingMode.SAME -> if (overlap > 0) min(1.0, overlap / 2.0) else -0.15
        RankingMode.DIVERSE -> if (overlap > 0) -0.35 * overlap else 0.25
        RankingMode.BALANCED -> if (overlap > 0) 0.12 else 0.04
    }
    for (id in movie.genreIds) if ((profile.skippedGenres[id] ?: 0) >= 3) pattern -= 0.08
    if (entry?.status == WatchStatus.SKIPPED) pattern -= 0.8
    if (entry?.status == WatchStatus.WATCHED) pattern -= 1.0
    reasons += reason(
        pattern,
        "Watch pattern",
        when (mode) {
            RankingMode.DIVERSE -> "Surprise mix vs recent watches"
            RankingMode.SAME -> "Continues your recent streak"
            RankingMode.BALANCED -> "Balanced against recent watches"
        },
    )

    val personal = (W_GENRE * genre.first +
        W_DIRECTOR * directorScore +
        W_CAST * castScore +
        W_DECADE * decadeScore +
        W_RUNTIME * runtimeScore +
        W_LANGUAGE * languageScore +
        W_PATTERN * pattern) / PERSONAL_WEIGHT_SUM
    val personalRating = profile.globalAvg + personal * RATING_DELTA
    val priorMix = PRIOR_STRENGTH / (PRIOR_STRENGTH + profile.ratedCount)
    val predicted = priorMix * publicRating + (1 - priorMix) * personalRating
    val match = clamp(round1(predicted * 10), 1.0, 99.0)
    return RankedMovie(
        movie = movie,
        match = match,
        reasons = reasons.sortedByDescending { abs(it.weight) }.take(4),
    )
}

/** Ranks by taste once enough ratings exist; until then keeps the order. */
fun <T> tasteRanked(ratedCount: Int, movies: List<T>, rank: (List<T>) -> List<T>): List<T> =
    if (tasteReady(ratedCount)) rank(movies) else movies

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

private fun reason(weight: Double, label: String, detail: String) = RankReason(label, detail, round2(weight))

private fun genreAffinity(genreIds: List<Long>, profile: TasteModel): Pair<Double, String> {
    data class Signal(val id: Long, val name: String?, val weight: Double)
    val signals = genreIds.map { Signal(it, profile.genreNames[it], profile.genres[it]?.weight ?: 0.0) }
    val named = signals.mapNotNull { it.name?.ifEmpty { null } }.take(2)
    val fallback = if (named.isNotEmpty()) named.joinToString(", ") else "Limited genre overlap"
    if (signals.isEmpty()) return 0.0 to fallback
    val best = signals.reduce { lead, signal -> if (signal.weight > lead.weight) signal else lead }
    val disliked = signals.filter { it.weight <= GENRE_VETO_THRESHOLD }
    val liked = signals.filter { it.weight > 0 && it.id != best.id }
    val vetoNames = disliked.mapNotNull { it.name?.ifEmpty { null } }.take(2)
    if (disliked.size == signals.size) {
        val score = clamp(average(disliked.map { it.weight }), -1.0, 1.0)
        return score to if (vetoNames.isNotEmpty()) "${vetoNames.joinToString(", ")} clashes with your taste" else fallback
    }
    var score = best.weight
    for (signal in disliked) score += min(0.0, signal.weight) * GENRE_VETO_PULL
    if (liked.isNotEmpty()) score = score * 0.75 + average(liked.map { it.weight }) * 0.25
    val detail = if (vetoNames.isNotEmpty())
        "${best.name ?: "Strong genre"}, but ${vetoNames.joinToString(", ")} is a poor fit"
    else fallback
    return clamp(score, -1.0, 1.0) to detail
}

private fun bayesianRating(voteAverage: Double, voteCount: Double): Double {
    val m = RankingConstants.BAYES_VOTES
    val c = RankingConstants.BAYES_MEAN
    return (voteCount / (voteCount + m)) * voteAverage + (m / (voteCount + m)) * c
}

private fun decadeOf(year: Int): String = (floor(year / 10.0).toInt() * 10).toString()

private fun mean(values: List<Double>): Double = values.fold(0.0) { a, b -> a + b } / values.size

private fun average(values: List<Double>): Double = if (values.isEmpty()) 0.0 else mean(values)

private fun maxOrZero(values: List<Double>): Double = values.maxOrNull() ?: 0.0

private fun clamp(n: Double, low: Double, high: Double): Double = min(high, maxOf(low, n))
