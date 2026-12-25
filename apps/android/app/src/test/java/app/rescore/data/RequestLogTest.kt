package app.rescore.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RequestLogTest {
    @get:Rule
    val folder = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob())

    @After
    fun stop() = scope.cancel()

    private suspend fun RequestLog.until(done: (String) -> Boolean): String = withTimeout(5_000) {
        while (!done(read())) delay(10)
        read()
    }

    @Test
    fun requestsAreTimedWithoutWhatWasSearchedFor() = runBlocking {
        val log = RequestLog(folder.root.resolve("requests.log"), scope, network = { "wifi" })
        val http = OkHttpClient.Builder().eventListenerFactory(log).build()
        val server = MockWebServer()
        server.start()
        server.enqueue(MockResponse.Builder().body("""{"data":[],"pagination":{"page":1,"pageSize":40}}""").build())
        val client = ApiClient(Connection(server.url("/").toString(), "rsk_secret"), http)
        client.titles(listOf("query" to "heat"))
        server.close()
        runCatching { client.health() }
        val text = log.until { "/health" in it }
        assertTrue(text, Regex("GET · /v1/titles · 200 · new connection \\d+ms · answer \\d+ms · total \\d+ms · \\d+B · wifi").containsMatchIn(text))
        assertTrue(text, Regex("GET · /health · .*failed: ").containsMatchIn(text))
        assertFalse(text, "heat" in text || "rsk_secret" in text)
    }

    @Test
    fun theLogKeepsTheFileBeforeThisOneAndNoMore() = runBlocking {
        val log = RequestLog(folder.root.resolve("requests.log"), scope, maxBytes = 200)
        repeat(40) { log.note("line $it") }
        val text = log.until { "line 39" in it }
        assertFalse(text, "line 0\n" in text)
        assertTrue(text, text.length < 600)
    }
}
