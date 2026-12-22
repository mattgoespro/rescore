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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

private const val HEALTH = """{"ok":true,"ready":true,"building":false,"catalogPhase":"ready","catalogMessage":"",
    "catalogError":null,"titleCount":5,"catalogUsable":true,"tmdbHydration":{"processed":0,
    "total":0,"percent":0,"complete":true,"message":""},"ratingsCount":5}"""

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
            MockResponse.Builder().body(HEALTH).build(),
        )
        val health = client().health()
        assertEquals(5L, health.titleCount)
        assertEquals("Bearer rsk_test", server.takeRequest().headers["Authorization"])
    }

    @Test
    fun aRefusedKeySaysToConnectAgain() = runTest {
        server.enqueue(MockResponse.Builder().code(401).body("""{"error":"Unauthorized"}""").build())
        try {
            client().health()
            fail("expected a refusal")
        } catch (error: ApiException) {
            assertEquals(401, error.status)
            assertTrue(error.message!!.contains("Connect again"))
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
    fun thePasswordBringsBackThisPhonesKey() = runTest {
        server.enqueue(
            MockResponse.Builder().code(201)
                .body("""{"device":{"id":"1","name":"Pixel","createdAt":"2026-01-01T00:00:00.000Z"},"key":"rsk_new"}""").build(),
        )
        val address = "http://${server.hostName}:${server.port}"
        val connection = signIn(OkHttpClient(), address, "correct horse", "Pixel")
        assertEquals(Connection(address, "rsk_new"), connection)
        val request = server.takeRequest()
        assertEquals("/v1/sign-in", request.url.encodedPath)
        assertEquals("""{"password":"correct horse","name":"Pixel"}""", request.body!!.utf8())
    }

    @Test
    fun aWrongPasswordShowsTheServersReason() = runTest {
        server.enqueue(MockResponse.Builder().code(403).body("""{"error":"Wrong password."}""").build())
        try {
            signIn(OkHttpClient(), server.url("/").toString(), "nope", "Pixel")
            fail("expected a refusal")
        } catch (error: ApiException) {
            assertEquals("Wrong password.", error.message)
        }
    }

    @Test
    fun eachSignInOpensItsOwnConnection() = runTest {
        // The server may close an idle connection while a wrong password is retyped.
        val http = OkHttpClient()
        repeat(2) {
            server.enqueue(MockResponse.Builder().code(403).body("""{"error":"Wrong password."}""").build())
            runCatching { signIn(http, server.url("/").toString(), "nope", "Pixel") }
        }
        assertEquals(listOf(0, 1), List(2) { server.takeRequest().connectionIndex })
    }

    @Test
    fun aServerWithNoPasswordSaysHowToSetOne() = runTest {
        server.enqueue(MockResponse.Builder().code(404).body("""{"error":"No password; pair this device."}""").build())
        try {
            signIn(OkHttpClient(), server.url("/").toString(), "secret", "Pixel")
            fail("expected a refusal")
        } catch (error: ApiException) {
            assertEquals("This server has no password yet. Set one with npx tsx scripts/server.ts password.", error.message)
        }
    }

    @Test
    fun aServerAddressIsHttps() {
        assertEquals("https://rescore.example.com", serverAddress(" rescore.example.com/ "))
        assertEquals("https://rescore.example.com:8443", serverAddress("https://rescore.example.com:8443"))
        for (refused in listOf("http://192.168.1.20:3848", "http://rescore.example.com", "", "not a host")) {
            try {
                serverAddress(refused)
                fail("expected a refusal of $refused")
            } catch (error: ApiException) {
                assertEquals(0, error.status)
            }
        }
        assertEquals("http://10.0.2.2:3848", serverAddress("http://10.0.2.2:3848", allowHttp = true))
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
