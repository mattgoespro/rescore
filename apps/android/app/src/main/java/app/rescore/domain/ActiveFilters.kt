package app.rescore.domain

import java.time.Year

/** The filter sheet's pages: one per filter that opens on its own. */
enum class FilterPage(val title: String) {
    ALL("Filters"),
    GENRES("Genres"),
    YEARS("Years"),
    RUNTIME("Runtime"),
    VOTES("Votes"),
    AGE("Age rating"),
    LANGUAGES("Languages"),
}

/** A filter that is on, and the page that changes it. */
data class ActiveFilter(val label: String, val page: FilterPage)

/** Every filter that narrows the results, so none is at work unseen. */
fun activeFilters(filters: DiscoverFilters, shared: SharedData, thisYear: Int = Year.now().value): List<ActiveFilter> = buildList {
    fun on(label: String, page: FilterPage) = add(ActiveFilter(label, page))
    on(filters.titleKind.label, FilterPage.ALL)
    filters.genres.sorted().forEach { on(it, FilterPage.GENRES) }
    filters.withoutGenres.sorted().forEach { on("No $it", FilterPage.GENRES) }
    ageText(filters, shared)?.let { on(it, FilterPage.AGE) }
    filters.languages.map(shared::languageName).sorted().forEach { on(it, FilterPage.LANGUAGES) }
    if (filters.ratingMin > 0) on("${jsNumber(filters.ratingMin)}+", FilterPage.ALL)
    yearsText(filters, thisYear).takeIf { it != ANY }?.let { on(it, FilterPage.YEARS) }
    runtimeText(filters).takeIf { it != ANY }?.let { on(it, FilterPage.RUNTIME) }
    if (filters.voteCountMin > 0) on("${formatVotes(filters.voteCountMin)}+ votes", FilterPage.VOTES)
    if (filters.excludeLanguages.isNotEmpty()) on(hiddenLanguagesText(filters), FilterPage.LANGUAGES)
    if (filters.hideWatched) on("Hide watched", FilterPage.ALL)
    if (filters.hideWatchlist) on("Hide watchlist", FilterPage.ALL)
    if (filters.hideMissingPoster) on("Has poster", FilterPage.ALL)
    if (filters.hideMissingSynopsis) on("Has synopsis", FilterPage.ALL)
}

const val ANY = "Any"

/** "2000 to now", "Up to 1999", "1994" or "Any". */
fun yearsText(filters: DiscoverFilters, thisYear: Int = Year.now().value): String {
    val from = filters.yearMin?.takeIf { it > FIRST_YEAR }
    val to = filters.yearMax?.takeIf { it < thisYear }
    return when {
        from == null && to == null -> ANY
        to == null -> "$from to now"
        from == null -> "Up to $to"
        from == to -> "$from"
        else -> "$from to $to"
    }
}

fun runtimeText(filters: DiscoverFilters): String {
    val from = filters.runtimeMin
    val to = filters.runtimeMax
    return when {
        from == null && to == null -> ANY
        to == null -> "Over ${length(from)}"
        from == null -> "Under ${length(to)}"
        else -> "$from to $to min"
    }
}

/** "90 min", or "2 hours" when it is whole hours. */
private fun length(minutes: Int?): String = when {
    minutes == null -> ""
    minutes == 60 -> "1 hour"
    minutes > 0 && minutes % 60 == 0 -> "${minutes / 60} hours"
    else -> "$minutes min"
}

fun votesText(filters: DiscoverFilters): String =
    if (filters.voteCountMin > 0) "${formatVotes(filters.voteCountMin)} or more" else ANY

fun ageText(filters: DiscoverFilters, shared: SharedData): String? =
    shared.ageRatings.filter { it.id in filters.ageRatings }.joinToString(", ") { it.id }.ifEmpty { null }

fun genresText(filters: DiscoverFilters): String =
    (filters.genres.sorted() + filters.withoutGenres.sorted().map { "No $it" }).joinToString(", ").ifEmpty { ANY }

private fun hiddenLanguagesText(filters: DiscoverFilters): String =
    if (filters.excludeLanguages.size == 1) "1 language hidden" else "${filters.excludeLanguages.size} languages hidden"

fun languagesText(filters: DiscoverFilters, shared: SharedData): String = listOfNotNull(
    filters.languages.map(shared::languageName).sorted().joinToString(", ").ifEmpty { null }?.let { "$it only" },
    filters.excludeLanguages.size.takeIf { it > 0 }?.let { "$it hidden" },
).joinToString(", ").ifEmpty { ANY }

/** What the genre choices do, in a sentence. Several included genres match any of them. */
fun genreSentence(filters: DiscoverFilters): String {
    val included = filters.genres.sorted()
    val excluded = filters.withoutGenres.sorted()
    if (included.isEmpty() && excluded.isEmpty()) return "Titles of every genre."
    return listOfNotNull(
        included.takeIf { it.isNotEmpty() }?.let { "Only titles with ${listed(it, "or")}." },
        excluded.takeIf { it.isNotEmpty() }?.let { "No ${listed(it, "or")} titles." },
    ).joinToString(" ")
}

/** "a", "a or b", "a, b or c". */
fun listed(names: List<String>, last: String): String =
    if (names.size < 2) names.joinToString("") else "${names.dropLast(1).joinToString(", ")} $last ${names.last()}"

/** Taps on a genre while including ([include]) or excluding: on, or off again. */
fun DiscoverFilters.tapGenre(name: String, include: Boolean): DiscoverFilters {
    val wasOn = name in if (include) genres else withoutGenres
    return copy(
        genres = if (include && !wasOn) genres + name else genres - name,
        withoutGenres = if (!include && !wasOn) withoutGenres + name else withoutGenres - name,
    )
}

const val FIRST_YEAR = 1900

/** Ten years, or everything before 1990 as one step. */
data class Decade(val label: String, val from: Int, val to: Int)

fun decades(thisYear: Int): List<Decade> =
    (thisYear / 10 * 10 downTo 1990 step 10).map { Decade("${it}s", it, minOf(it + 9, thisYear)) } + Decade("Older", FIRST_YEAR, 1989)

/** Whether the chosen years take in the whole decade; "Any" lights none of them. */
fun DiscoverFilters.hasDecade(decade: Decade, thisYear: Int): Boolean =
    yearsText(this, thisYear) != ANY && (yearMin ?: FIRST_YEAR) <= decade.from && (yearMax ?: thisYear) >= decade.to

/**
 * Taps a decade. The years stay one range: a new decade stretches it, an end
 * one shortens it, a middle one is chosen alone, and the last one clears it.
 */
fun DiscoverFilters.tapDecade(decade: Decade, thisYear: Int): DiscoverFilters {
    val from = yearMin ?: FIRST_YEAR
    val to = yearMax ?: thisYear
    val alone = decade.from to decade.to
    val (low, high) = when {
        yearsText(this, thisYear) == ANY -> alone
        !hasDecade(decade, thisYear) -> minOf(from, decade.from) to maxOf(to, decade.to)
        from == decade.from && to == decade.to -> FIRST_YEAR to thisYear
        from == decade.from -> decade.to + 1 to to
        to == decade.to -> from to decade.from - 1
        else -> alone
    }
    return withYears(low, high, thisYear)
}

/** An open end is null, as the presets store it, but for this year, which they name. */
fun DiscoverFilters.withYears(from: Int, to: Int, thisYear: Int): DiscoverFilters {
    val low = from.coerceIn(FIRST_YEAR, thisYear)
    val high = to.coerceIn(low, thisYear)
    if (low == FIRST_YEAR && high == thisYear) return copy(yearMin = null, yearMax = null)
    return copy(yearMin = low.takeIf { it > FIRST_YEAR }, yearMax = high)
}

/** Why the filters leave a title out, for a search that looks past them. */
fun hiddenBecause(
    movie: MovieSummary,
    status: WatchStatus?,
    filters: DiscoverFilters,
    shared: SharedData,
): List<String> = buildList {
    when (status) {
        WatchStatus.SKIPPED -> add("marked Not for me")
        WatchStatus.WATCHED -> if (filters.hideWatched) add("watched")
        WatchStatus.WATCHLIST -> if (filters.hideWatchlist) add("on your watchlist")
        null -> {}
    }
    if (movie.titleKind != filters.titleKind) add(
        when (movie.titleKind) {
            TitleKind.MOVIE -> "a movie"
            TitleKind.TV -> "a TV series"
            TitleKind.MINISERIES -> "a mini-series"
        },
    )
    if (filters.genres.isNotEmpty() && movie.genreNames.none { it in filters.genres }) add("not ${listed(filters.genres.sorted(), "or")}")
    movie.genreNames.filter { it in filters.withoutGenres }.forEach { add(it) }
    if (filters.yearMin != null && (movie.year ?: 0) < filters.yearMin) add("before ${filters.yearMin}")
    if (filters.yearMax != null && (movie.year ?: 0) > filters.yearMax) add("after ${filters.yearMax}")
    if (movie.voteAverage < filters.ratingMin) add("rated under ${jsNumber(filters.ratingMin)}")
    if (movie.voteCount < filters.voteCountMin) add("under ${formatVotes(filters.voteCountMin)} votes")
    if (filters.ageRatings.isNotEmpty() && movie.certification !in shared.equivalentRatings(filters.ageRatings))
        add(movie.certification?.let { "rated $it" } ?: "no age rating")
    val codes = movie.languages.map { it.lowercase() }
    if (filters.languages.isNotEmpty() && codes.none { it in shared.languageQueryCodes(filters.languages) })
        add("not in ${listed(filters.languages.map(shared::languageName).sorted(), "or")}")
    if (movie.originalLanguage.lowercase() in shared.languageQueryCodes(filters.excludeLanguages))
        add("in ${shared.languageName(movie.originalLanguage)}")
    val runtime = movie.runtime
    if (filters.runtimeMin != null && (runtime ?: 0) < filters.runtimeMin) add("under ${length(filters.runtimeMin)}")
    if (filters.runtimeMax != null && (runtime ?: Int.MAX_VALUE) > filters.runtimeMax) add("over ${length(filters.runtimeMax)}")
    if (filters.hideMissingPoster && movie.posterPath == null) add("no poster")
    if (filters.hideMissingSynopsis && movie.overview.isEmpty()) add("no synopsis")
}

/** A search by name or IMDb id alone, every other filter set aside, best known first. */
fun titleSearchParams(query: String): List<Pair<String, String>> = listOf(
    "page" to "1",
    "pageSize" to "$DISCOVER_PAGE_SIZE",
    "limit" to "$DISCOVER_PAGE_SIZE",
    "query" to query.trim(),
    "sort" to "votes",
    "order" to "desc",
    "includeTotal" to "false",
)
