package app.rescore.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Connection as HttpConnection
import okhttp3.EventListener
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.time.Instant

/** The log starts a new file at this size and keeps the one before it. */
private const val FILE_MAX_BYTES = 256 * 1024L

/** Posters come by the dozen, so only one this slow, or one that failed, is logged. */
private const val SLOW_POSTER_MS = 1_000L

/**
 * What each request to the catalogue took as this phone saw it, and what the
 * phone then spent on the answer. The server's log cannot show a request that
 * never arrived or an answer that was slow on its way. Paths only: a query
 * holds what was searched for.
 */
class RequestLog(
    private val file: File,
    scope: CoroutineScope,
    /** The kind of network in use, such as wifi. */
    private val network: () -> String = { "" },
    private val maxBytes: Long = FILE_MAX_BYTES,
) : EventListener.Factory {
    private val older = File(file.path + ".1")
    private val lines = Channel<String>(500, BufferOverflow.DROP_OLDEST)
    private val writing = Mutex()

    init {
        scope.launch(Dispatchers.IO) {
            for (line in lines) writing.withLock { runCatching { append(line) } }
        }
    }

    private fun append(line: String) {
        if (file.length() >= maxBytes) {
            older.delete()
            file.renameTo(older)
        }
        file.appendText(line + "\n")
    }

    fun note(text: String) {
        lines.trySend("${Instant.now()} $text")
    }

    /** Everything kept, oldest first. */
    suspend fun read(): String = withContext(Dispatchers.IO) {
        writing.withLock { listOf(older, file).filter { it.exists() }.joinToString("") { it.readText() } }
    }

    override fun create(call: Call): EventListener = Timing()

    private inner class Timing : EventListener() {
        private val started = System.nanoTime()
        private var connected: Long? = null
        private var opened = false
        private var answered: Long? = null
        private var status = 0
        private var bytes = 0L

        private fun elapsed() = (System.nanoTime() - started) / 1_000_000

        override fun connectStart(call: Call, inetSocketAddress: java.net.InetSocketAddress, proxy: java.net.Proxy) {
            opened = true
        }

        override fun connectionAcquired(call: Call, connection: HttpConnection) {
            connected = elapsed()
        }

        override fun responseHeadersEnd(call: Call, response: Response) {
            answered = elapsed()
            status = response.code
        }

        override fun responseBodyEnd(call: Call, byteCount: Long) {
            bytes = byteCount
        }

        override fun callEnd(call: Call) = finish(call, null)

        override fun callFailed(call: Call, ioe: IOException) = finish(call, ioe)

        private fun finish(call: Call, error: IOException?) {
            val total = elapsed()
            val request = call.request()
            val path = request.url.encodedPath
            // Nothing went out: the answer came from this phone's own copy.
            if (error == null && status == 0) return
            if (path == "/v1/media" && (call.isCanceled() || (error == null && total < SLOW_POSTER_MS))) return
            note(
                listOfNotNull(
                    request.method,
                    path,
                    if (status > 0) "$status" else null,
                    connected?.let { "${if (opened) "new" else "kept"} connection ${it}ms" } ?: "no connection",
                    answered?.let { "answer ${it}ms" },
                    "total ${total}ms",
                    if (bytes > 0) "${bytes}B" else null,
                    if (error == null) null else if (call.isCanceled()) "cancelled" else "failed: ${error.javaClass.simpleName} ${error.message.orEmpty()}",
                    network().ifEmpty { null },
                ).joinToString(" · "),
            )
        }
    }
}
