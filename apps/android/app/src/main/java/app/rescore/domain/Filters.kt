package app.rescore.domain

import app.rescore.generated.SharedTables
import kotlinx.serialization.Serializable
import java.time.Year

/** The Discover tables generated from the shared core (SharedTables). */
class SharedData(
    val languages: List<LanguageOption>,
    val languageAliases: Map<String, List<String>>,
    val ageRatings: List<AgeRatingOption>,
    val sortOptions: List<SortOption>,
    val yearPresets: List<YearPreset> = emptyList(),
) {
    private val names = languages.associate { it.id to it.name }

    fun languageName(code: String): String = names[code.lowercase()] ?: code.uppercase()

    fun languageQueryCodes(codes: Collection<String>): List<String> =
        codes.flatMap { languageAliases[it] ?: listOf(it) }.distinct()

    fun equivalentRatings(chosen: Collection<String>): List<String> =
        ageRatings.filter { it.id in chosen }.flatMap { it.equivalents }

    fun searchLanguages(query: String, limit: Int = 8): List<LanguageOption> {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) return emptyList()
        val exact = languages.filter { it.id == needle }
        val prefix = languages.filter { it.id != needle && (it.name.lowercase().startsWith(needle) || it.id.startsWith(needle)) }
        val contains = languages.filter { needle in it.name.lowercase() } - exact.toSet() - prefix.toSet()
        return (exact + prefix + contains).distinctBy { it.name }.take(limit)
    }

    companion object {
        fun generated(): SharedData = SharedData(
            languages = SharedTables.languages.map { (id, name) -> LanguageOption(id, name) },
            languageAliases = SharedTables.languageAliases,
            ageRatings = SharedTables.ageRatings.map { (id, equivalents) -> AgeRatingOption(id, equivalents) },
            sortOptions = SharedTables.sortOptions.map { (value, label) -> SortOption(value, label) },
            yearPresets = SharedTables.yearPresets.map { (label, yearMin, lastYears) -> YearPreset(label, yearMin, lastYears) },
        )
    }
}

data class LanguageOption(val id: String, val name: String)

data class AgeRatingOption(val id: String, val equivalents: List<String>)

data class SortOption(val value: String, val label: String)

/** A one-tap release range (packages/core/src/filters.ts, YEAR_PRESETS). */
data class YearPreset(val label: String, val yearMin: Int?, val lastYears: Int?) {
    /** The years it stands for this year; "Any year" clears both ends. Port of yearPresetRange. */
    fun range(thisYear: Int): Pair<Int?, Int?> = when {
        lastYears != null -> (thisYear - lastYears + 1) to thisYear
        yearMin == null -> null to null
        else -> yearMin to thisYear
    }
}

/**
 * Discover results as the library now stands: a title marked Not for me never
 * shows, and one just marked watched or watchlisted leaves at once when those
 * are hidden. Port of visibleDiscoverItems (desktop discover-results.ts).
 */
fun visibleResults(
    results: List<RankedMovie>,
    library: Map<String, LibraryEntry>,
    filters: DiscoverFilters,
): List<RankedMovie> = results.filter { ranked ->
    when (library[ranked.movie.imdbId]?.status) {
        WatchStatus.SKIPPED -> false
        WatchStatus.WATCHED -> !filters.hideWatched
        WatchStatus.WATCHLIST -> !filters.hideWatchlist
        null -> true
    }
}

/** Port of DiscoverFilters (packages/core/src/filters.ts). */
@Serializable
data class DiscoverFilters(
    val query: String = "",
    val titleKind: TitleKind = TitleKind.MOVIE,
    val genres: Set<String> = emptySet(),
    val withoutGenres: Set<String> = emptySet(),
    val languages: Set<String> = emptySet(),
    val excludeLanguages: Set<String> = emptySet(),
    val ageRatings: Set<String> = emptySet(),
    val yearMin: Int? = null,
    val yearMax: Int? = null,
    val ratingMin: Double = 0.0,
    val ratingMax: Double = 10.0,
    val voteCountMin: Long = 0,
    val runtimeMin: Int? = null,
    val runtimeMax: Int? = null,
    val sortBy: String = "match",
    val hideWatched: Boolean = false,
    val hideWatchlist: Boolean = false,
    val hideMissingPoster: Boolean = false,
    val hideMissingSynopsis: Boolean = false,
) {
    companion object {
        fun defaults(): DiscoverFilters {
            val d = SharedTables.Defaults
            return DiscoverFilters(
                titleKind = TitleKind.entries.firstOrNull { it.wire == d.TITLE_KIND } ?: TitleKind.MOVIE,
                yearMin = d.YEAR_MIN,
                yearMax = Year.now().value,
                ratingMin = d.RATING_MIN,
                voteCountMin = d.VOTE_COUNT_MIN,
                excludeLanguages = d.EXCLUDE_LANGUAGES.toSet(),
                sortBy = d.SORT_BY,
                hideWatched = d.HIDE_WATCHED,
            )
        }
    }
}

const val DISCOVER_PAGE_SIZE = SharedTables.DISCOVER_PAGE_SIZE

fun discoverHasAnotherPage(count: Int, nextCursor: String?): Boolean =
    count >= DISCOVER_PAGE_SIZE && nextCursor != null

/** Port of discoverQueryParams (packages/core/src/discover.ts). */
fun discoverQueryParams(
    filters: DiscoverFilters,
    shared: SharedData,
    cursor: String?,
): List<Pair<String, String>> {
    val params = mutableListOf<Pair<String, String>>()
    fun put(key: String, value: Any?) {
        if (value != null && value.toString().isNotEmpty()) params += key to value.toString()
    }
    put("page", 1)
    put("pageSize", DISCOVER_PAGE_SIZE)
    put("limit", DISCOVER_PAGE_SIZE)
    put("query", filters.query.trim().ifEmpty { null })
    put("kind", filters.titleKind.wire)
    put("yearMin", filters.yearMin)
    put("yearMax", filters.yearMax)
    put("ratingMin", filters.ratingMin.takeIf { it > 0 }?.let(::jsNumber))
    put("ratingMax", filters.ratingMax.takeIf { it < 10 }?.let(::jsNumber))
    put("votesMin", filters.voteCountMin.takeIf { it > 0 })
    put("runtimeMin", filters.runtimeMin)
    put("runtimeMax", filters.runtimeMax)
    put("genre", filters.genres.sorted().joinToString(",").ifEmpty { null })
    put("withoutGenre", filters.withoutGenres.sorted().joinToString(",").ifEmpty { null })
    put("language", shared.languageQueryCodes(filters.languages).joinToString(",").ifEmpty { null })
    put("withoutLanguage", shared.languageQueryCodes(filters.excludeLanguages).joinToString(",").ifEmpty { null })
    put("certification", shared.equivalentRatings(filters.ageRatings).joinToString(",").ifEmpty { null })
    if (filters.hideWatched) put("hideWatched", "true")
    if (filters.hideWatchlist) put("hideWatchlist", "true")
    if (filters.hideMissingPoster) put("hideMissingPoster", "true")
    if (filters.hideMissingSynopsis) put("hideMissingSynopsis", "true")
    put("sort", sortFor(filters.sortBy))
    put("order", orderFor(filters.sortBy))
    put("includeTotal", "false")
    put("cursor", cursor)
    return params
}

private fun sortFor(sort: String): String = when {
    "vote_average" in sort -> "rating"
    "vote_count" in sort || "popularity" in sort -> "votes"
    "release_date" in sort -> "year"
    sort == "match" -> "votes"
    else -> "title"
}

private fun orderFor(sort: String): String = when {
    sort.contains(".asc") -> "asc"
    sort == "title" -> "asc"
    else -> "desc"
}
