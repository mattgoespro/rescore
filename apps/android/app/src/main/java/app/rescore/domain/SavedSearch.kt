package app.rescore.domain

import app.rescore.generated.SharedTables
import kotlinx.serialization.Serializable
import java.time.Year
import java.util.UUID

/** A Discover search the user starred, kept on this phone only, as the desktop keeps its own. */
@Serializable
data class SavedSearch(val id: String, val savedAt: String, val filters: DiscoverFilters)

/** Two searches are the same when every filter matches; spaces around the query do not count. */
private fun DiscoverFilters.searchKey(): DiscoverFilters = copy(query = query.trim())

fun List<SavedSearch>.matching(filters: DiscoverFilters): SavedSearch? {
    val key = filters.searchKey()
    return firstOrNull { it.filters.searchKey() == key }
}

/**
 * Saves [filters] at the top. Saving the same search again moves it up rather
 * than adding a copy. Keeps the newest SEARCH_HISTORY_LIMIT. Port of
 * upsertSearchHistory (desktop shared/search-history.ts).
 */
fun List<SavedSearch>.upsert(
    filters: DiscoverFilters,
    now: String,
    newId: () -> String = { UUID.randomUUID().toString() },
): List<SavedSearch> {
    val existing = matching(filters)
    val saved = SavedSearch(existing?.id ?: newId(), now, filters.searchKey())
    return (listOf(saved) + filter { it.id != saved.id }).take(SharedTables.SEARCH_HISTORY_LIMIT)
}

/** "Any year", "2000 – 2026", "Up to 1999" or one year, as the desktop's history menu says it. */
fun yearsLabel(yearMin: Int?, yearMax: Int?, thisYear: Int = Year.now().value): String {
    val low = yearMin ?: 1900
    val high = yearMax ?: thisYear
    val openLow = yearMin == null || yearMin <= 1900
    val openHigh = yearMax == null || yearMax >= thisYear
    return when {
        openLow && openHigh -> "Any year"
        openLow -> "Up to $high"
        openHigh -> "$low – $thisYear"
        low == high -> "$low"
        else -> "$low – $high"
    }
}

/** The lines a saved search shows: what it looks for, then its filters. */
fun SavedSearch.describe(shared: SharedData): Pair<String, String> {
    val f = filters
    val title = f.query.trim().ifEmpty { "Any title" }
    val details = listOf(
        f.titleKind.label,
        f.genres.sorted().joinToString(", ").ifEmpty { "All genres" },
        yearsLabel(f.yearMin, f.yearMax),
        "${jsFixed(f.ratingMin, 1)}+",
        shared.sortOptions.firstOrNull { it.value == f.sortBy }?.label ?: f.sortBy,
    ).joinToString(" · ")
    return title to details
}
