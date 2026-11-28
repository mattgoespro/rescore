package app.rescore.data

import app.rescore.domain.DiscoverFilters
import app.rescore.domain.SharedData
import app.rescore.domain.discoverQueryParams
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class ClientTest {
    private val server = MockWebServer()

    @Before
    fun start() = server.start()

    @After
    fun stop() = server.close()

    private fun client(key: String = "rsk_test") =
        ApiClient(Connection(server.url("/").toString(), key), OkHttpClient())

    @Test
    fun everyRequestCarriesTheDeviceKey() = runTest {
        server.enqueue(
            MockResponse.Builder().body(
                """{"ok":true,"ready":true,"building":false,"catalogPhase":"ready","catalogMessage":"",
                "catalogError":null,"titleCount":5,"catalogUsable":true,"tmdbHydration":{"processed":0,
                "total":0,"percent":0,"complete":true,"message":""},"ratingsCount":5}""",
            ).build(),
        )
        val health = client().health()
        assertEquals(5L, health.titleCount)
        assertEquals("Bearer rsk_test", server.takeRequest().headers["Authorization"])
    }

    @Test
    fun aRefusedKeySaysToPairAgain() = runTest {
        server.enqueue(MockResponse.Builder().code(401).body("""{"error":"Unauthorized"}""").build())
        try {
            client().health()
            fail("expected a refusal")
        } catch (error: ApiException) {
            assertEquals(401, error.status)
            assertTrue(error.message!!.contains("Pair the phone again"))
        }
    }

    @Test
    fun aDeleteAnsweredWith204Succeeds() = runTest {
        server.enqueue(MockResponse.Builder().code(204).build())
        client().removeLibrary("tt1", "2026-01-01T00:00:00.000Z")
        val request = server.takeRequest()
        assertEquals("DELETE", request.method)
        assertEquals("/v1/library/tt1", request.url.encodedPath)
        assertEquals("2026-01-01T00:00:00.000Z", request.url.queryParameter("editedAt"))
    }

    @Test
    fun aMissingTitleIsNull() = runTest {
        server.enqueue(MockResponse.Builder().code(404).body("""{"error":"Title not found"}""").build())
        assertNull(client().title("tt404"))
    }

    @Test
    fun pairingCodesCarryTheAddressAndKey() {
        val pairing = parsePairingUri("rescore://pair?url=http%3A%2F%2F192.168.1.20%3A3848&key=rsk_abc-_1")
        assertEquals(Connection("http://192.168.1.20:3848", "rsk_abc-_1"), pairing)
        assertNull(parsePairingUri("https://example.com/?url=x&key=y"))
        assertNull(parsePairingUri("rescore://pair?url=http%3A%2F%2Fhost"))
    }

    @Test
    fun plainHttpWarnsOnlyOffTheLocalNetwork() {
        assertFalse(cleartextLeavesLan("http://192.168.1.20:3848"))
        assertFalse(cleartextLeavesLan("http://100.101.102.103:3848"))
        assertFalse(cleartextLeavesLan("http://desktop.local:3848"))
        assertFalse(cleartextLeavesLan("https://rescore.example.com"))
        assertTrue(cleartextLeavesLan("http://rescore.example.com"))
        assertTrue(cleartextLeavesLan("http://8.8.8.8:3848"))
    }

    @Test
    fun discoverQueriesMatchTheDesktopParameters() {
        val shared = SharedData.generated()
        val filters = DiscoverFilters.defaults().copy(
            query = " heat ",
            genres = setOf("Drama", "Crime"),
            languages = setOf("cn"),
            ageRatings = setOf("PG-13"),
            yearMax = 2020,
        )
        val params = discoverQueryParams(filters, shared, "next").toMap()
        assertEquals("heat", params["query"])
        assertEquals("movie", params["kind"])
        assertEquals("Crime,Drama", params["genre"])
        assertEquals("cn,yue", params["language"])
        assertTrue(params["certification"]!!.split(",").contains("PG-13"))
        assertTrue(params["withoutLanguage"]!!.split(",").contains("hi"))
        assertEquals("7", params["ratingMin"])
        assertEquals("1000", params["votesMin"])
        assertEquals("votes", params["sort"])
        assertEquals("desc", params["order"])
        assertEquals("true", params["hideWatched"])
        assertEquals("next", params["cursor"])
        assertEquals("40", params["limit"])
        assertNull(params["ratingMax"])
    }

    @Test
    fun ratingsCsvRowsBecomeWatchedScores() {
        val rows = parseImdbRatingsCsv(
            "Const,Your Rating,Date Rated,Title,Title Type\r\n" +
                "tt0111161,10,2024-02-03,\"Shawshank, The\",Movie\r\n" +
                "tt0000002,7.6,,Episode,TV Episode\r\n" +
                "bad,8,,Nope,Movie\r\n",
        )
        assertEquals(1, rows.size)
        assertEquals("tt0111161", rows[0].imdbId)
        assertEquals(10.0, rows[0].rating, 0.0)
        assertEquals("2024-02-03T00:00:00.000Z", rows[0].dateRated)
        assertEquals("Shawshank, The", rows[0].title)
    }
}
