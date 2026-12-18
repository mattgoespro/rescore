package app.rescore.domain

import app.rescore.generated.PoolTitle
import app.rescore.generated.TitleDto
import app.rescore.generated.TitlePool
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant

/**
 * The shared TypeScript ranker wrote ranking-parity.json (npm run
 * generate:android); this port must give the same matches, reasons and profile.
 */
class RankingParityTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val fixture: JsonObject = javaClass.classLoader!!
        .getResource("ranking-parity.json")!!
        .readText()
        .let { json.parseToJsonElement(it).jsonObject }

    private fun JsonElement.str(): String? =
        (this as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun JsonObject.longs(key: String): List<Long> =
        this[key]?.jsonArray?.map { it.jsonPrimitive.long } ?: emptyList()

    private fun JsonObject.strings(key: String): List<String> =
        this[key]?.jsonArray?.map { it.jsonPrimitive.content } ?: emptyList()

    private fun libraryEntry(row: JsonObject): LibraryEntry {
        val kind = row["titleKind"]!!.str()!!
        return LibraryEntry(
            movie = MovieSummary(
                imdbId = row["imdbId"]!!.str()!!,
                titleKind = TitleKind.entries.first { it.wire == kind },
                title = row["title"]!!.str()!!,
                year = row["year"]?.jsonPrimitive?.int,
                genreIds = row.longs("genreIds"),
                originalLanguage = row["originalLanguage"]?.str() ?: "",
                voteAverage = row["voteAverage"]!!.jsonPrimitive.double,
                voteCount = row["voteCount"]!!.jsonPrimitive.long,
                runtime = row["runtime"]?.jsonPrimitive?.int,
                directorIds = row.longs("directorIds"),
                directorNames = row.strings("directorNames"),
                castIds = row.longs("castIds"),
                castNames = row.strings("castNames"),
            ),
            status = WatchStatus.from(row["status"]!!.str()!!),
            rating = row["rating"]?.jsonPrimitive?.double,
            ratedAt = row["ratedAt"]?.str(),
            updatedAt = row["updatedAt"]!!.str()!!,
            watchlistedAt = row["watchlistedAt"]?.str(),
        )
    }

    private fun affinities(element: JsonElement?): List<Affinity> =
        element!!.jsonArray.map {
            val row = it.jsonObject
            Affinity(
                id = row["id"]!!.str()!!,
                name = row["name"]!!.str()!!,
                weight = row["weight"]!!.jsonPrimitive.double,
                count = row["count"]!!.jsonPrimitive.int,
                avg = row["avg"]!!.jsonPrimitive.double,
            )
        }

    private val library = fixture["library"]!!.jsonArray.map { libraryEntry(it.jsonObject) }
    private val genres = fixture["genres"]!!.jsonArray.map {
        Genre(it.jsonObject["id"]!!.jsonPrimitive.long, it.jsonObject["name"]!!.str()!!)
    }

    private fun titles(key: String): List<MovieSummary> = fixture[key]!!.jsonArray
        .map { movieFromTitle(json.decodeFromJsonElement<TitleDto>(it)) }

    private val nowMs = Instant.parse(fixture["now"]!!.str()!!).toEpochMilli()

    // Reversed, as the order a device stores titles in must not matter.
    private val taste = buildTaste(library.reversed(), genres, titles("unseen").reversed(), nowMs)

    @Test
    fun genreIdsMatchTheDesktopHash() {
        for (genre in genres) assertEquals(genre.name, genre.id, genreId(genre.name))
    }

    @Test
    fun profileMatchesTheDesktop() {
        val expected = fixture["profile"]!!.jsonObject
        val actual = publicProfile(taste.profile)
        assertEquals(expected["ratedCount"]!!.jsonPrimitive.int, actual.ratedCount)
        assertEquals(expected["watchedCount"]!!.jsonPrimitive.int, actual.watchedCount)
        assertEquals(expected["watchlistCount"]!!.jsonPrimitive.int, actual.watchlistCount)
        assertEquals(expected["skippedCount"]!!.jsonPrimitive.int, actual.skippedCount)
        assertEquals(expected["globalAvg"]!!.jsonPrimitive.double, actual.globalAvg, 0.0)
        assertEquals(expected["runtimeMean"]!!.jsonPrimitive.int, actual.runtimeMean)
        assertEquals(affinities(expected["topGenres"]), actual.topGenres)
        assertEquals(affinities(expected["topDecades"]), actual.topDecades)
        assertEquals(affinities(expected["topDirectors"]), actual.topDirectors)
        assertEquals(affinities(expected["topCast"]), actual.topCast)
        assertEquals(affinities(expected["topLanguages"]), actual.topLanguages)
    }

    @Test
    fun insightsMatchTheDesktop() {
        assertEquals(fixture.strings("insights"), describeTaste(taste))
        assertEquals(
            fixture.strings("emptyInsights"),
            describeTaste(buildTaste(emptyList(), emptyList(), emptyList(), nowMs)),
        )
    }

    private fun assertRanked(label: String, expected: JsonElement, actual: List<RankedMovie>) {
        val rows = expected.jsonArray.map { it.jsonObject }
        assertEquals(label, rows.map { it["imdbId"]!!.str() }, actual.map { it.movie.imdbId })
        rows.zip(actual).forEach { (want, got) ->
            val title = "$label ${got.movie.imdbId}"
            assertEquals(title, want["match"]!!.jsonPrimitive.double, got.match, 0.0)
            assertEquals(title, want["interest"]!!.jsonPrimitive.double, got.interest!!, 0.0)
            assertEquals(title, want["predicted"]!!.jsonPrimitive.double, got.predicted!!, 0.0)
            assertEquals(
                title,
                want["reasons"]!!.jsonArray.map {
                    val reason = it.jsonObject
                    RankReason(
                        reason["label"]!!.str()!!,
                        reason["detail"]!!.str()!!,
                        reason["weight"]!!.jsonPrimitive.double,
                    )
                },
                got.reasons,
            )
        }
    }

    @Test
    fun scoresAndReasonsMatchTheDesktopInEveryMode() {
        val ranked = fixture["ranked"]!!.jsonObject
        for (mode in RankingMode.entries)
            assertRanked(
                mode.wire,
                ranked[mode.wire]!!,
                sortRanked(titles("candidates").map { scoreTitle(it, taste, mode) }, "match"),
            )
    }

    @Test
    fun theBestOfManyTitlesMatchTheDesktop() {
        val many = titles("candidates") + titles("unseen")
        assertRanked("best", fixture["best"]!!, rankTitles(many, taste, RankingMode.BALANCED, 12))
    }

    @Test
    fun poolTitlesComeBackWithTheirNamesAndIds() {
        val title = PoolTitle(
            id = "tt1", title = "One", kind = "movie", language = "en",
            genres = listOf(0), directors = listOf(1), cast = listOf(0),
        )
        val movie = poolMovies(TitlePool(listOf("Drama"), listOf("Ann Lee", "Bo Park"), listOf(title))).single()
        assertEquals(listOf(genreId("Drama")), movie.genreIds)
        assertEquals(listOf("Bo Park"), movie.directorNames)
        assertEquals(listOf(genreId("Ann Lee")), movie.castIds)
        assertEquals("en", movie.originalLanguage)
    }
}
