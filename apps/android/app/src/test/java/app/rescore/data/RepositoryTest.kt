package app.rescore.data

import app.rescore.domain.DiscoverFilters
import app.rescore.domain.RankingMode
import app.rescore.domain.SharedData
import app.rescore.sync.SyncEngine
import app.rescore.sync.SyncState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Cache
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch

private const val TITLES = """{"data":[{"id":"tt1","title":"One","kind":"movie"}],
    "pagination":{"page":1,"pageSize":40}}"""

private fun poolOf(vararg ids: String) = ids.joinToString(",", """{"genres":[],"people":[],"titles":[""", "]}") {
    """{"id":"$it","title":"$it","kind":"movie","year":2000,"runtimeMinutes":90,"imdbRating":7.0,"imdbVotes":9000,
        "language":null,"genres":[],"directors":[],"cast":[]}"""
}

class RepositoryTest {
    @get:Rule
    val folder = TemporaryFolder()
    private val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob())
    private val asked = CopyOnWriteArrayList<String>()

    /** The pool the catalogue holds, and what holds up its answer. */
    @Volatile
    private var pool = poolOf("tt1")
    private var gate = CountDownLatch(0)

    @Before
    fun start() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.url.encodedPath
                asked += path
                if (path == "/v1/titles") return MockResponse.Builder().body(TITLES).build()
                if (path != "/v1/for-you/pool") return MockResponse.Builder().code(404).build()
                gate.await()
                val etag = "\"${pool.hashCode()}\""
                val answer = MockResponse.Builder().setHeader("ETag", etag).setHeader("Cache-Control", "private, max-age=0")
                return if (request.headers["If-None-Match"] == etag) answer.code(304).build() else answer.body(pool).build()
            }
        }
        server.start()
    }

    @After
    fun stop() {
        gate.countDown()
        scope.cancel()
        server.close()
    }

    /** The app as it starts: nothing in memory, the pool cache as the last run left it. */
    private fun <T> launched(block: suspend (Repository) -> T): T = runBlocking {
        val cache = Cache(folder.root.resolve("pool"), 1_000_000)
        val sync = SyncEngine(SyncState(genres = listOf("Drama")), scope, { null }, {}, {})
        val connection = Connection(server.url("/").toString(), "rsk_test")
        val repository = Repository(OkHttpClient(), cache, SharedData.generated(), sync, { connection }, scope)
        repository.connect(connection)
        block(repository).also { cache.close() }
    }

    @Test
    fun aPageOfTitlesDoesNotWaitForThePool() {
        gate = CountDownLatch(1)
        launched { repository ->
            val page = repository.discover(DiscoverFilters.defaults(), null)
            assertEquals(listOf("tt1"), page.results.map { it.movie.imdbId })
            assertNull(withTimeoutOrNull(200) { repository.score(page.results, RankingMode.BALANCED) })
            gate.countDown()
            // Learning went on after the wait was given up, and asked for the pool once.
            assertEquals(1, repository.score(page.results, RankingMode.BALANCED).size)
            assertEquals(1, asked.count { it == "/v1/for-you/pool" })
        }
    }

    @Test
    fun forYouOpensFromTheStoredPoolAndThenTakesTheNewerOne() {
        launched { it.forYou(RankingMode.BALANCED) }
        asked.clear()
        pool = poolOf("tt1", "tt2")
        launched { repository ->
            val stored = repository.forYou(RankingMode.BALANCED)
            assertEquals(listOf("tt1"), stored.movies.map { it.movie.imdbId })
            assertTrue(asked.isEmpty())
            assertNotEquals(stored.poolRevision, repository.refreshPool())
            assertEquals(listOf("tt1", "tt2"), repository.forYou(RankingMode.BALANCED).movies.map { it.movie.imdbId }.sorted())
        }
    }

    @Test
    fun anUnchangedPoolLeavesForYouAsItIs() {
        launched { it.forYou(RankingMode.BALANCED) }
        asked.clear()
        launched { repository ->
            val stored = repository.forYou(RankingMode.BALANCED)
            assertEquals(stored.poolRevision, repository.refreshPool())
            // Asked a moment ago, so not again.
            assertEquals(stored.poolRevision, repository.refreshPool())
            assertEquals(1, asked.size)
        }
    }
}
