package app.rescore.domain

import app.rescore.generated.TitleDto
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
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
    private val profile = buildProfile(library, genres)

    @Test
    fun genreIdsMatchTheDesktopHash() {
        for (genre in genres) assertEquals(genre.name, genre.id, genreId(genre.name))
    }

    @Test
    fun profileMatchesTheDesktop() {
        val expected = fixture["profile"]!!.jsonObject
        val actual = publicProfile(profile)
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
        assertEquals(expected.longs("recentGenreIds"), actual.recentGenreIds)
    }

    @Test
    fun insightsAndHintsMatchTheDesktop() {
        assertEquals(fixture.strings("insights"), describeProfile(profile))
        assertEquals(fixture.strings("emptyInsights"), describeProfile(buildProfile(emptyList(), emptyList())))
        val hints = fixture["hints"]!!.jsonObject
        assertEquals(
            ForYouHints(
                genres = hints.strings("genres"),
                directors = hints.strings("directors"),
                decades = hints["decades"]!!.jsonArray.map { it.jsonPrimitive.int },
            ),
            forYouHints(profile),
        )
    }

    @Test
    fun matchesAndReasonsMatchTheDesktopInEveryMode() {
        val candidates = fixture["candidates"]!!.jsonArray
            .map { json.decodeFromJsonElement<TitleDto>(it) }
            .map(::movieFromTitle)
        val entries = library.associateBy { it.movie.imdbId }
        val ranked = fixture["ranked"]!!.jsonObject
        for (mode in RankingMode.entries) {
            val expected = (ranked[mode.wire] as JsonArray).map { it.jsonObject }
            val actual = sortRanked(candidates.map { scoreMovie(it, profile, mode, entries) }, "match")
            assertEquals(mode.wire, expected.map { it["imdbId"]!!.str() }, actual.map { it.movie.imdbId })
            expected.zip(actual).forEach { (want, got) ->
                val label = "${mode.wire} ${got.movie.imdbId}"
                assertEquals(label, want["match"]!!.jsonPrimitive.double, got.match, 0.0)
                assertEquals(
                    label,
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
    }
}
