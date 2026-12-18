package app.rescore.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val THIS_YEAR = 2026
private val shared = SharedData.generated()

class ActiveFiltersTest {
    @Test
    fun everyFilterAtWorkHasAChip() {
        val filters = DiscoverFilters(
            titleKind = TitleKind.TV,
            genres = setOf("Horror"),
            withoutGenres = setOf("Musical"),
            languages = setOf("en"),
            excludeLanguages = setOf("hi", "ta"),
            ageRatings = setOf("R"),
            yearMin = 2000,
            yearMax = THIS_YEAR,
            ratingMin = 6.5,
            voteCountMin = 1_000,
            runtimeMax = 90,
            hideWatched = true,
            hideWatchlist = true,
            hideMissingPoster = true,
            hideMissingSynopsis = true,
        )
        assertEquals(
            listOf(
                "TV series", "Horror", "No Musical", "R", "English", "6.5+", "2000 to now", "Under 90 min", "1k+ votes",
                "2 languages hidden", "Hide watched", "Hide watchlist", "Has poster", "Has synopsis",
            ),
            activeFilters(filters, shared, THIS_YEAR).map { it.label },
        )
        assertEquals(listOf("Movies"), activeFilters(DiscoverFilters(), shared, THIS_YEAR).map { it.label })
    }

    @Test
    fun genresSayWhatTheyDo() {
        assertEquals("Titles of every genre.", genreSentence(DiscoverFilters()))
        // Any one of several included genres is enough for the catalogue.
        assertEquals(
            "Only titles with Comedy or Horror. No Musical titles.",
            genreSentence(DiscoverFilters(genres = setOf("Horror", "Comedy"), withoutGenres = setOf("Musical"))),
        )
    }

    @Test
    fun aGenreIsIncludedOrExcludedButNotBoth() {
        val included = DiscoverFilters().tapGenre("Horror", include = true)
        assertEquals(setOf("Horror"), included.genres)
        val excluded = included.tapGenre("Horror", include = false)
        assertEquals(emptySet<String>() to setOf("Horror"), excluded.genres to excluded.withoutGenres)
        assertEquals(DiscoverFilters(), excluded.tapGenre("Horror", include = false))
    }

    @Test
    fun decadesKeepOneUnbrokenRange() {
        val byLabel = decades(THIS_YEAR).associateBy { it.label }
        assertEquals(listOf("2020s", "2010s", "2000s", "1990s", "Older"), byLabel.keys.toList())
        fun DiscoverFilters.tap(label: String) = tapDecade(byLabel.getValue(label), THIS_YEAR)
        fun DiscoverFilters.on() = decades(THIS_YEAR).filter { hasDecade(it, THIS_YEAR) }.map { it.label }

        val recent = DiscoverFilters().tap("2020s")
        assertEquals("2020 to now", yearsText(recent, THIS_YEAR))
        // The years between come along.
        val wide = recent.tap("2000s")
        assertEquals(listOf("2020s", "2010s", "2000s"), wide.on())
        assertEquals(listOf("2020s", "2010s"), wide.tap("2000s").on())
        assertEquals(listOf("2010s"), wide.tap("2010s").on())
        assertEquals(ANY, yearsText(recent.tap("2020s"), THIS_YEAR))
        assertEquals("Up to 1989", yearsText(DiscoverFilters().tap("Older"), THIS_YEAR))
        assertFalse(DiscoverFilters().hasDecade(byLabel.getValue("2020s"), THIS_YEAR))
    }

    @Test
    fun yearsStayInOrderAndInRange() {
        assertEquals("2010 to 2012", yearsText(DiscoverFilters().withYears(2010, 2012, THIS_YEAR), THIS_YEAR))
        assertEquals("2012", yearsText(DiscoverFilters().withYears(2012, 2010, THIS_YEAR), THIS_YEAR))
        assertEquals(null to null, DiscoverFilters().withYears(1800, 3000, THIS_YEAR).let { it.yearMin to it.yearMax })
    }

    @Test
    fun aHiddenTitleSaysWhy() {
        val movie = MovieSummary(
            imdbId = "tt1", titleKind = TitleKind.MOVIE, title = "Paddington", genreNames = listOf("Comedy"), year = 1990,
            originalLanguage = "en", languages = listOf("en"), voteAverage = 5.0, voteCount = 100, runtime = 95, certification = "PG",
            posterPath = "/p.jpg", overview = "A bear.",
        )
        assertEquals(emptyList<String>(), hiddenBecause(movie, null, DiscoverFilters(), shared))
        assertEquals(
            listOf("not Horror", "before 2000", "rated under 6.5", "under 1k votes", "rated PG", "over 90 min"),
            hiddenBecause(
                movie,
                null,
                DiscoverFilters(
                    genres = setOf("Horror"), yearMin = 2000, ratingMin = 6.5, voteCountMin = 1_000, ageRatings = setOf("R"), runtimeMax = 90,
                ),
                shared,
            ),
        )
        assertEquals(listOf("marked Not for me"), hiddenBecause(movie, WatchStatus.SKIPPED, DiscoverFilters(), shared))
        assertEquals(emptyList<String>(), hiddenBecause(movie, WatchStatus.WATCHED, DiscoverFilters(), shared))
        assertEquals(listOf("watched"), hiddenBecause(movie, WatchStatus.WATCHED, DiscoverFilters(hideWatched = true), shared))
    }

    @Test
    fun aSearchPastTheFiltersCarriesNoneOfThem() {
        val keys = titleSearchParams(" paddington ").toMap()
        assertEquals("paddington", keys["query"])
        assertEquals(setOf("page", "pageSize", "limit", "query", "sort", "order", "includeTotal"), keys.keys)
    }
}

class ReasonsTest {
    private fun ranked(vararg reasons: RankReason) =
        RankedMovie(MovieSummary("tt1", TitleKind.MOVIE, "Title"), match = 70.0, reasons = reasons.toList())

    @Test
    fun reasonsReadAsSentences() {
        assertEquals(PlainReason("Genres you go for", "Animation, Comedy"), RankReason("Genre", "Animation, Comedy", 1.0).plain())
        assertEquals(PlainReason("A genre you rarely pick", "War"), RankReason("Genre", "War, rarely your pick", -1.0).plain())
        assertEquals(PlainReason("A length you go for", "2h 1m"), RankReason("Runtime", "121 min", 0.5).plain())
        assertEquals(
            PlainReason("You would rate it above your average", "8.1 against your average 7.4"),
            RankReason("Predicted rating", "8.1 against your average 7.4", 0.4).plain(),
        )
    }

    @Test
    fun aRecommendationShowsItsMostTellingReason() {
        val genre = RankReason("Genre", "Animation, Comedy", 2.0)
        assertEquals("Animation, a genre you go for", whyLine(ranked(genre)))
        assertEquals("From Pete Docter, a director you go for", whyLine(ranked(genre, RankReason("Director", "Pete Docter", 0.2))))
        // Nothing in its favour says nothing, rather than why not.
        assertEquals(null, whyLine(ranked(RankReason("Genre", "War, rarely your pick", -2.0))))
    }
}

class ShelfTest {
    private fun entry(id: String, status: WatchStatus, rating: Double? = null, at: String = "2026-01-01", title: String = id, genre: String = "Drama") =
        LibraryEntry(
            MovieSummary(id, TitleKind.MOVIE, title, genreNames = listOf(genre), directorNames = listOf("Pete Docter")),
            status,
            rating,
            ratedAt = at.takeIf { status == WatchStatus.WATCHED },
            updatedAt = "2025-01-01",
            watchlistedAt = at.takeIf { status == WatchStatus.WATCHLIST },
        )

    private fun List<LibraryEntry>.ids() = map { it.movie.imdbId }

    @Test
    fun watchedSortsByTheUsersRatingAndThenTheMatch() {
        val entries = listOf(
            entry("tt1", WatchStatus.WATCHED, 8.0),
            entry("tt2", WatchStatus.WATCHED),
            entry("tt3", WatchStatus.WATCHED, 9.0),
            entry("tt4", WatchStatus.WATCHED, 8.0),
        )
        assertEquals(listOf("tt3", "tt4", "tt1", "tt2"), sortShelf(entries, SORT_YOUR_RATING, mapOf("tt4" to 80.0)).ids())
    }

    @Test
    fun recentlyAddedGoesByWhenATitleJoinedItsShelf() {
        val entries = listOf(entry("tt1", WatchStatus.WATCHLIST, at = "2026-01-01"), entry("tt2", WatchStatus.WATCHLIST, at = "2026-03-01"))
        assertEquals(listOf("tt2", "tt1"), sortShelf(entries, SORT_ADDED, emptyMap()).ids())
    }

    @Test
    fun onlyWatchedSortsByYourRatingAndEveryDefaultIsOffered() {
        for (status in WatchStatus.entries) {
            val offered = shelfSorts(status).map { it.value }
            assertTrue(defaultShelfSort(status) in offered)
            assertEquals(status == WatchStatus.WATCHED, SORT_YOUR_RATING in offered)
        }
    }

    @Test
    fun aLibrarySearchLooksInNamesAndPeople() {
        val up = entry("tt1", WatchStatus.WATCHED, title = "Up")
        assertTrue(up.answers(" up"))
        assertTrue(up.answers("docter"))
        assertTrue(up.answers(""))
        assertFalse(up.answers("heat"))
    }

    @Test
    fun aGenreNeedsFiveRatingsToRankAmongTheBest() {
        val dramas = (1..5).map { entry("tt$it", WatchStatus.WATCHED, 7.0) }
        val war = entry("tt9", WatchStatus.WATCHED, 10.0, genre = "War")
        assertEquals(listOf(RatedGenre("Drama", 7.0, 5)), libraryStats(dramas + war).bestGenres)
    }
}
