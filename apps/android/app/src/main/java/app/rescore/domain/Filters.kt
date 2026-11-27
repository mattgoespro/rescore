package app.rescore.domain

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.Year

/** Tables generated from the desktop sources (npm run export:android). */
@Serializable
data class SharedData(
    val languages: List<LanguageOption>,
    val languageAliases: Map<String, List<String>>,
    val ageRatings: List<AgeRatingOption>,
    val sortOptions: List<SortOption>,
    val defaultFilters: SharedDefaults,
) {
    private val names by lazy { languages.associate { it.id to it.name } }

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
        fun parse(text: String): SharedData = Json { ignoreUnknownKeys = true }.decodeFromString(text)
    }
}

@Serializable
data class LanguageOption(val id: String, val name: String)

@Serializable
data class AgeRatingOption(val id: String, val equivalents: List<String>)

@Serializable
data class SortOption(val value: String, val label: String)

@Serializable
data class SharedDefaults(
    val titleKind: String,
    val yearMin: Int?,
    val ratingMin: Double,
    val voteCountMin: Long,
    val excludeLanguages: List<String>,
    val sortBy: String,
    val hideWatched: Boolean,
)

/** Port of DiscoverFilters (apps/desktop/src/shared/filters.ts). */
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
        fun defaults(shared: SharedData): DiscoverFilters {
            val d = shared.defaultFilters
            return DiscoverFilters(
                titleKind = TitleKind.entries.firstOrNull { it.wire == d.titleKind } ?: TitleKind.MOVIE,
                yearMin = d.yearMin,
                yearMax = Year.now().value,
                ratingMin = d.ratingMin,
                voteCountMin = d.voteCountMin,
                excludeLanguages = d.excludeLanguages.toSet(),
                sortBy = d.sortBy,
                hideWatched = d.hideWatched,
            )
        }
    }
}

const val DISCOVER_PAGE_SIZE = 40

fun discoverHasAnotherPage(count: Int, nextCursor: String?): Boolean =
    count >= DISCOVER_PAGE_SIZE && nextCursor != null

/** Port of discoverQueryParams (apps/desktop/src/main/discover-slice.ts). */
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
