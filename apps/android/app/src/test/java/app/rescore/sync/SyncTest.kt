package app.rescore.sync

import app.rescore.data.ApiClient
import app.rescore.data.Connection
import app.rescore.generated.DeletedEntry
import app.rescore.generated.LibraryEntryDto
import app.rescore.generated.PreferenceDto
import app.rescore.generated.SyncResponse
import app.rescore.generated.TitleDto
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

private fun at(minute: Int) = "2026-01-01T00:%02d:00.000Z".format(minute)

private fun title(id: String) = TitleDto(id = id, title = "Title $id", kind = "movie")

private fun entry(id: String, status: String, rating: Double?, editedAt: String, revision: Long = 1) =
    LibraryEntryDto(title(id), status, rating, null, null, editedAt, revision, editedAt)

class SyncStateTest {
    @Test
    fun aNewerEditOfATitleReplacesTheQueuedOneAndAClearDropsWhatItWipes() {
        val state = SyncState()
            .enqueue(PendingEdit("tt1", EditKind.PUT, status = "watched", rating = 7.0, editedAt = at(1), title = title("tt1")))
            .enqueue(PendingEdit("tt2", EditKind.PUT, status = "watchlist", rating = null, editedAt = at(2), title = title("tt2")))
            .enqueue(PendingEdit("tt1", EditKind.PUT, status = "watched", rating = 9.0, editedAt = at(3), title = title("tt1")))
        assertEquals(listOf("tt2" to at(2), "tt1" to at(3)), state.queue.map { it.id to it.editedAt })
        val cleared = state.enqueue(PendingEdit(CLEAR_ID, EditKind.CLEAR, editedAt = at(4)))
        assertEquals(listOf(CLEAR_ID), cleared.queue.map { it.id })
    }

    @Test
    fun thePhoneShowsItsUnsentEditsOverWhatTheCatalogueHolds() {
        val state = SyncState(
            mirror = mapOf(
                "tt1" to entry("tt1", "watched", 8.0, at(1)),
                "tt2" to entry("tt2", "watched", 6.0, at(1)),
                "tt3" to entry("tt3", "watchlist", null, at(9)),
            ),
        )
            // A status change without a score keeps the score the catalogue has.
            .enqueue(PendingEdit("tt1", EditKind.PUT, status = "skipped", rating = null, editedAt = at(5), title = title("tt1")))
            .enqueue(PendingEdit("tt2", EditKind.DELETE, editedAt = at(5)))
            .enqueue(PendingEdit("tt4", EditKind.PUT, status = "watched", rating = 10.0, editedAt = at(6), title = title("tt4")))
        val view = state.view()
        assertEquals("skipped", view["tt1"]?.status)
        assertEquals(8.0, view["tt1"]?.personalRating)
        assertNull(view["tt2"])
        assertEquals(10.0, view["tt4"]?.personalRating)
        assertEquals(at(6), view["tt4"]?.ratedAt)

        // A clear hides what it predates and keeps what was edited after it.
        val cleared = state.enqueue(PendingEdit(CLEAR_ID, EditKind.CLEAR, editedAt = at(7))).view()
        assertEquals(setOf("tt3"), cleared.keys)
    }

    @Test
    fun theWatchlistDateOutlivesBeingWatchedEvenBeforeTheCatalogueHearsOfIt() {
        fun put(status: String, minute: Int) =
            PendingEdit("tt1", EditKind.PUT, status = status, editedAt = at(minute), title = title("tt1"))
        val state = SyncState().enqueue(put("watchlist", 1)).enqueue(put("watched", 2))
        assertEquals(at(1), state.view()["tt1"]?.watchlistedAt)
        assertEquals(at(1), state.queue.single().watchlistedAt)
        // The catalogue dates an addition it is told of itself.
        assertNull(SyncState().enqueue(put("watchlist", 1)).queue.single().watchlistedAt)
        assertNull(SyncState().enqueue(put("watched", 1)).view()["tt1"]?.watchlistedAt)
    }

    @Test
    fun aDeltaUpdatesTheMirrorAndAnotherCatalogueStartsOver() {
        val state = SyncState(
            catalogId = "a",
            revision = 3,
            mirror = mapOf("tt1" to entry("tt1", "watched", 8.0, at(1)), "tt2" to entry("tt2", "watched", 6.0, at(1))),
            queue = listOf(PendingEdit("tt9", EditKind.DELETE, editedAt = at(2))),
        )
        val next = state.apply(
            SyncResponse(
                catalogId = "a",
                revision = 5,
                reset = false,
                library = listOf(entry("tt1", "watched", 9.0, at(3), 4)),
                deleted = listOf(DeletedEntry("tt2", 5, at(3))),
            ),
            at(10),
        )
        assertEquals(5L, next.revision)
        assertEquals(setOf("tt1"), next.mirror.keys)
        assertEquals(9.0, next.mirror["tt1"]?.personalRating)
        assertEquals(1, next.queue.size)

        val switched = next.apply(
            SyncResponse(catalogId = "b", revision = 2, reset = true, library = listOf(entry("tt5", "watched", 5.0, at(1)))),
            at(11),
        )
        assertEquals(setOf("tt5"), switched.mirror.keys)
        assertTrue(switched.queue.isEmpty())
        assertEquals(1, switched.discarded)
    }

    @Test
    fun aRankingModeChosenHereShowsUntilTheCatalogueHasItAndAClearLeavesItQueued() {
        val synced = SyncState().apply(
            SyncResponse("a", 2, true, preferences = listOf(PreferenceDto("rankingMode", "same", 2, at(1)))),
            at(2),
        )
        assertEquals("same", synced.preference("rankingMode"))
        val chosen = synced
            .enqueue(PendingEdit(preferenceId("rankingMode"), EditKind.PREFERENCE, status = "diverse", key = "rankingMode", editedAt = at(3)))
            .enqueue(PendingEdit(CLEAR_ID, EditKind.CLEAR, editedAt = at(4)))
        assertEquals("diverse", chosen.preference("rankingMode"))
        assertEquals(2, chosen.queue.size)
        val updated = synced.apply(
            SyncResponse("a", 3, false, preferences = listOf(PreferenceDto("rankingMode", "balanced", 3, at(5)))),
            at(6),
        )
        assertEquals("balanced", updated.preference("rankingMode"))
    }

    @Test
    fun anAnsweredEditLeavesTheQueueOnlyIfNoNewerOneReplacedIt() {
        val first = PendingEdit("tt1", EditKind.PUT, status = "watched", rating = 7.0, editedAt = at(1), title = title("tt1"))
        val second = first.copy(rating = 9.0, editedAt = at(2))
        val state = SyncState().enqueue(first).enqueue(second)
        assertEquals(listOf(second), state.settle(first).queue)
        assertTrue(state.settle(second).queue.isEmpty())
    }

    @Test
    fun anUndoneRemovalPutsBackWhenTheTitleWasRated() {
        val restored = PendingEdit(
            "tt1", EditKind.PUT, status = "watched", rating = 8.0, ratedAt = at(1), editedAt = at(9), title = title("tt1"),
        )
        assertEquals(at(1), SyncState().enqueue(restored).view()["tt1"]?.ratedAt)
    }
}

class SyncEngineTest {
    private val server = MockWebServer()
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
    private val requests = CopyOnWriteArrayList<RecordedRequest>()
    private var library = mutableMapOf<String, LibraryEntryDto>()
    private var preferences = mutableMapOf<String, PreferenceDto>()
    private var revision = 0L
    private var online = true
    private var proxyPage = false
    private var gatewayError = false
    private var refuseEdits = false

    @After
    fun stop() = server.close()

    /** A catalogue that keeps the newer edit of a title, as the API does. */
    private fun startCatalogue() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (!online) return MockResponse.Builder().code(503).body("""{"error":"down"}""").build()
                // A proxy in front of the catalogue answering with its own page.
                if (proxyPage) return MockResponse.Builder().body("<html>Bad gateway</html>").build()
                // The same proxy while the catalogue behind it is down.
                if (gatewayError) return MockResponse.Builder().code(502).body("").build()
                requests += request
                val path = request.url.encodedPath
                return when {
                    path == "/v1/sync" -> MockResponse.Builder().body(
                        json.encodeToString(
                            SyncResponse.serializer(),
                            SyncResponse(
                                "cat",
                                revision,
                                request.url.queryParameter("since") == "0",
                                library.values.toList(),
                                preferences = preferences.values.toList(),
                            ),
                        ),
                    ).build()
                    refuseEdits && path.startsWith("/v1/library/") ->
                        MockResponse.Builder().code(400).body("""{"error":"Invalid rating"}""").build()
                    path.startsWith("/v1/library/") && request.method == "PUT" -> {
                        val id = path.removePrefix("/v1/library/")
                        val body = json.parseToJsonElement(request.body!!.utf8()).toString()
                        val editedAt = Regex("\"editedAt\":\"([^\"]+)\"").find(body)!!.groupValues[1]
                        val current = library[id]
                        if (current != null && current.editedAt > editedAt)
                            MockResponse.Builder().code(409).body("""{"error":"A newer edit of this item exists."}""").build()
                        else {
                            val rating = Regex("\"personalRating\":([0-9.]+)").find(body)?.groupValues?.get(1)?.toDouble()
                            val status = Regex("\"status\":\"([a-z]+)\"").find(body)!!.groupValues[1]
                            library[id] = entry(id, status, rating ?: current?.personalRating, editedAt, ++revision)
                            MockResponse.Builder().body("{}").build()
                        }
                    }
                    path.startsWith("/v1/preferences/") -> {
                        val key = path.removePrefix("/v1/preferences/")
                        val body = request.body!!.utf8()
                        val value = Regex("\"value\":\"([a-z]+)\"").find(body)!!.groupValues[1]
                        val editedAt = Regex("\"editedAt\":\"([^\"]+)\"").find(body)!!.groupValues[1]
                        val current = preferences[key]
                        if (current != null && current.editedAt > editedAt)
                            MockResponse.Builder().code(409).body("""{"error":"newer"}""").build()
                        else {
                            preferences[key] = PreferenceDto(key, value, ++revision, editedAt)
                            MockResponse.Builder().body("{}").build()
                        }
                    }
                    else -> MockResponse.Builder().code(404).body("""{"error":"no"}""").build()
                }
            }
        }
        server.start()
    }

    private fun TestScope.engine(retries: MutableList<Unit>, clock: Long): SyncEngine {
        val client = ApiClient(Connection(server.url("/").toString(), "rsk_test"), OkHttpClient())
        return SyncEngine(
            initial = SyncState(),
            scope = TestScope(StandardTestDispatcher(testScheduler)),
            api = { client },
            save = {},
            retryLater = { retries += Unit },
            now = { clock },
        )
    }

    @Test
    fun anEditMadeOfflineWaitsAndReachesTheCatalogueOnTheNextSync() = runTest {
        startCatalogue()
        library["tt1"] = entry("tt1", "watched", 6.0, at(0))
        val retries = mutableListOf<Unit>()
        val engine = engine(retries, clock = java.time.Instant.parse(at(30)).toEpochMilli())
        assertTrue(engine.sync())
        assertEquals(6.0, engine.state.value.view()["tt1"]?.personalRating)

        online = false
        engine.put(title("tt1"), "watched", 9.0)
        // The phone shows the edit at once, catalogue or not.
        assertEquals(9.0, engine.state.value.view()["tt1"]?.personalRating)
        assertFalse(engine.sync())
        assertEquals(1, engine.state.value.queue.size)
        assertEquals(1, retries.size)
        assertTrue(engine.problem.value.error.isNotEmpty())

        online = true
        assertTrue(engine.sync())
        assertTrue(engine.state.value.queue.isEmpty())
        assertEquals(9.0, library["tt1"]?.personalRating)
        assertEquals(9.0, engine.state.value.mirror["tt1"]?.personalRating)
        assertEquals("", engine.problem.value.error)
    }

    @Test
    fun anAnswerThatIsNotTheCataloguesKeepsTheEditQueuedAndSaysSo() = runTest {
        startCatalogue()
        val retries = mutableListOf<Unit>()
        val engine = engine(retries, clock = java.time.Instant.parse(at(30)).toEpochMilli())
        assertTrue(engine.sync())
        proxyPage = true
        engine.put(title("tt1"), "watched", 8.0)
        assertFalse(engine.sync())
        assertEquals(1, engine.state.value.queue.size)
        assertTrue(engine.problem.value.error.contains("could not read"))
        proxyPage = false
        assertTrue(engine.sync())
        assertEquals(8.0, library["tt1"]?.personalRating)
    }

    @Test
    fun aGatewayErrorCountsAsAnUnreachableCatalogue() = runTest {
        startCatalogue()
        val engine = engine(mutableListOf(), clock = java.time.Instant.parse(at(30)).toEpochMilli())
        assertTrue(engine.sync())
        gatewayError = true
        engine.put(title("tt1"), "watched", 8.0)
        assertFalse(engine.sync())
        assertEquals(1, engine.state.value.queue.size)
        assertTrue(engine.problem.value.error.startsWith("Cannot reach the catalogue"))
    }

    @Test
    fun anEditTheCatalogueRefusesIsDroppedAndNamed() = runTest {
        startCatalogue()
        val engine = engine(mutableListOf(), clock = java.time.Instant.parse(at(30)).toEpochMilli())
        assertTrue(engine.sync())
        refuseEdits = true
        engine.put(title("tt1"), "watched", 8.0)
        assertTrue(engine.sync())
        assertTrue(engine.state.value.queue.isEmpty())
        assertEquals(listOf("Title tt1"), engine.problem.value.refusedTitles)
        engine.dismissMissing()
        assertTrue(engine.problem.value.refusedTitles.isEmpty())
    }

    @Test
    fun anEditAnotherDeviceOvertookIsDroppedAndTheNewerOneShown() = runTest {
        startCatalogue()
        val engine = engine(mutableListOf(), clock = java.time.Instant.parse(at(10)).toEpochMilli())
        assertTrue(engine.sync())
        online = false
        engine.put(title("tt1"), "watched", 7.0)
        // Meanwhile the desktop rates the title later.
        library["tt1"] = entry("tt1", "watched", 4.0, at(20), ++revision)
        online = true
        assertTrue(engine.sync())
        assertTrue(engine.state.value.queue.isEmpty())
        assertEquals(4.0, engine.state.value.view()["tt1"]?.personalRating)
        assertEquals(4.0, library["tt1"]?.personalRating)
    }

    @Test
    fun aRankingModeChosenOfflineReachesTheCatalogueUnlessAnotherDeviceChoseLater() = runTest {
        startCatalogue()
        val engine = engine(mutableListOf(), clock = java.time.Instant.parse(at(10)).toEpochMilli())
        assertTrue(engine.sync())
        online = false
        engine.setPreference("rankingMode", "diverse")
        assertEquals("diverse", engine.state.value.preference("rankingMode"))
        online = true
        assertTrue(engine.sync())
        assertEquals("diverse", preferences["rankingMode"]?.value)

        online = false
        engine.setPreference("rankingMode", "same")
        preferences["rankingMode"] = PreferenceDto("rankingMode", "balanced", ++revision, at(30))
        online = true
        assertTrue(engine.sync())
        assertTrue(engine.state.value.queue.isEmpty())
        assertEquals("balanced", engine.state.value.preference("rankingMode"))
    }
}
