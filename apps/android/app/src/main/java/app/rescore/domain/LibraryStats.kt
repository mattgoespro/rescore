package app.rescore.domain

import app.rescore.generated.SharedTables

/** How the user rates a genre, over how many titles. */
data class RatedGenre(val name: String, val average: Double, val count: Int)

/** Your taste's summary: how the user rates. */
data class LibraryStats(
    /** Titles rated 1 to 10, by score. */
    val histogram: List<Int>,
    val ratedCount: Int,
    val average: Double?,
    /** Genres by average rating, best first, at most five; a few ratings are no pattern. */
    val bestGenres: List<RatedGenre>,
)

/** Fewer ratings than this say little about a genre, decade or director. */
const val PATTERN_RATINGS = 5

/** The ratings part of libraryStats (desktop views/Library.tsx), with the best-rated genres. */
fun libraryStats(library: Collection<LibraryEntry>): LibraryStats {
    val histogram = IntArray(10)
    val ratings = LinkedHashMap<String, MutableList<Double>>()
    var rated = 0
    var sum = 0.0
    for (entry in library) {
        entry.rating?.let { rating ->
            rated += 1
            sum += rating
            val bar = Math.round(rating).toInt() - 1
            if (bar in 0..9) histogram[bar] += 1
        }
        if (entry.status != WatchStatus.WATCHED) continue
        val rating = entry.rating ?: continue
        for (name in entry.movie.genreNames) ratings.getOrPut(name) { mutableListOf() } += rating
    }
    return LibraryStats(
        histogram = histogram.toList(),
        ratedCount = rated,
        average = if (rated > 0) sum / rated else null,
        bestGenres = ratings.filter { it.value.size >= PATTERN_RATINGS }
            .map { (name, scores) -> RatedGenre(name, scores.average(), scores.size) }
            .sortedWith(compareByDescending<RatedGenre> { it.average }.thenByDescending { it.count })
            .take(5),
    )
}

const val SORT_YOUR_RATING = "rating.desc"
const val SORT_ADDED = "added.desc"

/** The orders a shelf offers: Discover's, when it was added, and on Watched the user's rating. */
fun shelfSorts(status: WatchStatus): List<SortOption> = listOfNotNull(
    SortOption(SORT_YOUR_RATING, "Your rating, highest").takeIf { status == WatchStatus.WATCHED },
    SortOption(SORT_ADDED, "Recently added"),
) + SharedTables.sortOptions.map { (value, label) -> SortOption(value, label) }

/** What a shelf opens in until the user picks an order. */
fun defaultShelfSort(status: WatchStatus): String = if (status == WatchStatus.WATCHED) SORT_YOUR_RATING else "match"

/** When a title joined the shelf it is on. */
private fun LibraryEntry.addedAt(): String = when (status) {
    WatchStatus.WATCHED -> ratedAt
    WatchStatus.WATCHLIST -> watchlistedAt
    WatchStatus.SKIPPED -> null
} ?: updatedAt

/**
 * One shelf in the chosen order: as Discover sorts (IMDb rating, best match by
 * the taste score in [matches], release date or popularity), by the user's
 * rating, or by when it was added.
 */
fun sortShelf(entries: List<LibraryEntry>, sortBy: String, matches: Map<String, Double>): List<LibraryEntry> {
    val byId = compareBy<LibraryEntry> { it.movie.imdbId }
    return when (sortBy) {
        // Equal ratings fall back to the match, so the order is not arbitrary.
        SORT_YOUR_RATING -> entries.sortedWith(
            compareByDescending<LibraryEntry> { it.rating ?: 0.0 }.thenByDescending { matches[it.movie.imdbId] ?: 0.0 }.then(byId),
        )
        SORT_ADDED -> entries.sortedWith(compareByDescending<LibraryEntry> { it.addedAt() }.then(byId))
        else -> {
            val ranked = entries.map { RankedMovie(it.movie, matches[it.movie.imdbId] ?: 0.0) }
            val entryOf = entries.associateBy { it.movie.imdbId }
            sortRanked(ranked, sortBy).map { entryOf.getValue(it.movie.imdbId) }
        }
    }
}

/** Whether a library title answers a search by name, director or cast. */
fun LibraryEntry.answers(search: String): Boolean {
    val needle = search.trim()
    if (needle.isEmpty()) return true
    return (listOfNotNull(movie.title, movie.originalTitle) + movie.directorNames + movie.castNames).any { it.contains(needle, ignoreCase = true) }
}
