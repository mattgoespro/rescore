package app.rescore.domain

import app.rescore.generated.SharedTables
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private fun movie(id: String, vararg genres: String, votes: Long = 100) =
    MovieSummary(imdbId = id, titleKind = TitleKind.MOVIE, title = "Title $id", genreNames = genres.toList(), voteCount = votes)

private fun entry(id: String, status: WatchStatus, rating: Double? = null, vararg genres: String) =
    LibraryEntry(movie(id, *genres), status, rating, updatedAt = "2026-01-01T00:00:00.000Z")

class SavedSearchTest {
    private var ids = 0
    private fun next() = "id${++ids}"

    @Test
    fun savingTheSameSearchAgainMovesItUpInsteadOfCopyingIt() {
        val a = DiscoverFilters(query = "alien")
        val b = DiscoverFilters(query = "heat")
        val saved = emptyList<SavedSearch>().upsert(a, "t1", ::next).upsert(b, "t2", ::next).upsert(a.copy(query = " alien "), "t3", ::next)
        assertEquals(listOf("alien", "heat"), saved.map { it.filters.query })
        assertEquals("id1", saved.first().id)
        assertEquals("t3", saved.first().savedAt)
        assertEquals("id1", saved.matching(DiscoverFilters(query = "alien "))?.id)
        assertNull(saved.matching(DiscoverFilters(query = "alien", hideWatched = !a.hideWatched)))
    }

    @Test
    fun keepsOnlyTheNewestSearches() {
        var saved = emptyList<SavedSearch>()
        repeat(SharedTables.SEARCH_HISTORY_LIMIT + 3) { saved = saved.upsert(DiscoverFilters(query = "q$it"), "t$it", ::next) }
        assertEquals(SharedTables.SEARCH_HISTORY_LIMIT, saved.size)
        assertEquals("q${SharedTables.SEARCH_HISTORY_LIMIT + 2}", saved.first().filters.query)
    }

    @Test
    fun yearsAreLabelledAsTheDesktopLabelsThem() {
        assertEquals("Any year", yearsLabel(null, null, 2026))
        assertEquals("Up to 1999", yearsLabel(null, 1999, 2026))
        assertEquals("2000 – 2026", yearsLabel(2000, 2026, 2026))
        assertEquals("1994", yearsLabel(1994, 1994, 2026))
        assertEquals("1990 – 1999", yearsLabel(1990, 1999, 2026))
    }

    @Test
    fun yearPresetsComeFromTheCore() {
        val presets = SharedData.generated().yearPresets.associate { it.label to it.range(2026) }
        assertEquals(null to null, presets["Any year"])
        assertEquals(2000 to 2026, presets["2000 on"])
        assertEquals(2022 to 2026, presets["Last 5 years"])
    }
}

class LibraryParityTest {
    @Test
    fun statsCountRatingsByScore() {
        val stats = libraryStats(
            listOf(
                entry("tt1", WatchStatus.WATCHED, 8.0, "Drama", "Crime"),
                entry("tt2", WatchStatus.WATCHED, 6.5, "Drama"),
                entry("tt3", WatchStatus.WATCHLIST, null, "Comedy"),
            ),
        )
        assertEquals(1, stats.histogram[7])
        assertEquals(1, stats.histogram[6])
        assertEquals(2, stats.ratedCount)
        assertEquals(7.25, stats.average!!, 1e-9)
        assertNull(libraryStats(emptyList()).average)
    }

    @Test
    fun aShelfSortsByMatchOrByVotes() {
        val entries = listOf(entry("tt1", WatchStatus.WATCHLIST), entry("tt2", WatchStatus.WATCHLIST))
        val byMatch = sortShelf(entries, "match", mapOf("tt1" to 40.0, "tt2" to 90.0))
        assertEquals(listOf("tt2", "tt1"), byMatch.map { it.movie.imdbId })
    }

    @Test
    fun discoverHidesSkippedTitlesAlwaysAndWatchedOnesWhenAsked() {
        val results = listOf("tt1", "tt2", "tt3", "tt4").map { RankedMovie(movie(it)) }
        val library = mapOf(
            "tt1" to entry("tt1", WatchStatus.SKIPPED),
            "tt2" to entry("tt2", WatchStatus.WATCHED),
            "tt3" to entry("tt3", WatchStatus.WATCHLIST),
        )
        val ids = { filters: DiscoverFilters -> visibleResults(results, library, filters).map { it.movie.imdbId } }
        assertEquals(listOf("tt3", "tt4"), ids(DiscoverFilters(hideWatched = true, hideWatchlist = false)))
        assertEquals(listOf("tt2", "tt4"), ids(DiscoverFilters(hideWatched = false, hideWatchlist = true)))
    }
}

class AccentTest {
    @Test
    fun onlyHexColoursAreAccents() {
        assertEquals("#4C8DF0", parseAccent(" #4c8df0 "))
        assertEquals("#44CC88", parseAccent("4c8"))
        assertNull(parseAccent("#4c8d"))
        assertNull(parseAccent("blue"))
    }

    @Test
    fun accentTextAndInkStayReadable() {
        for (swatch in ACCENT_SWATCHES) {
            val accent = accentRgb(swatch)
            for (dark in listOf(true, false)) {
                val text = accentText(accent, dark)
                val surface = if (dark) 0x161616 else 0xFFFFFF
                assertTrue("$swatch text on ${if (dark) "dark" else "light"}", contrast(text, surface) >= 4.5)
                assertTrue("$swatch ink", contrast(accentInk(text), text) >= 4.5)
            }
        }
    }
}
