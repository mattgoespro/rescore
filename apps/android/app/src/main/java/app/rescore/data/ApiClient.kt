package app.rescore.data

import app.rescore.generated.CatalogHealth
import app.rescore.generated.FacetsResponse
import app.rescore.generated.LibraryEntryDto
import app.rescore.generated.LibraryListResponse
import app.rescore.generated.MediaFill
import app.rescore.generated.MediaFillResponse
import app.rescore.generated.TitleDto
import app.rescore.generated.TitleListResponse
import app.rescore.generated.TitlePool
import app.rescore.generated.TitleResponse
import app.rescore.generated.TitleReviews
import app.rescore.generated.TitleReviewsResponse
import app.rescore.generated.SyncResponse
import kotlinx.coroutines.Job
import kotlinx.serialization.json.long
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Cache
import okhttp3.CacheControl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(message: String, val status: Int) : Exception(message)

/** Where the catalogue answers and the key this phone was paired with. */
data class Connection(val url: String, val key: String) {
    val baseUrl: HttpUrl? = url.trim().trimEnd('/').toHttpUrlOrNull()
    val configured: Boolean get() = baseUrl != null && key.isNotBlank()
}

/** What a proxy in front of the catalogue answers while the catalogue itself is down. */
private val GATEWAY_ERRORS = 502..504

private val JSON_TYPE = "application/json".toMediaType()

/**
 * The catalogue HTTP API, as the desktop's CatalogClient calls it. Every
 * request carries the device key; reads and idempotent writes are sent again
 * once after a dropped connection.
 */
class ApiClient(val connection: Connection, http: OkHttpClient, poolCache: Cache? = null) {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
    private val base = connection.baseUrl
    private val reads = http.newBuilder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()
    // A media fill waits on TMDb lookups for up to 40 titles.
    private val fills = reads.newBuilder().readTimeout(60, TimeUnit.SECONDS).build()
    // The pool is megabytes, so it is kept on disk and sent only when it changed.
    private val pools = reads.newBuilder().readTimeout(60, TimeUnit.SECONDS).cache(poolCache).build()
    private val events = reads.newBuilder().readTimeout(60, TimeUnit.SECONDS).build()

    /**
     * The catalogue's clock minus this phone's, from the last answer's Date
     * header, so edit times compare with the catalogue's own. Null until a
     * response carried one.
     */
    @Volatile
    var clockOffsetMs: Long? = null
        private set

    private fun noteServerTime(response: okhttp3.Response) {
        // An answer from this phone's cache has the time it was stored.
        val server = response.networkResponse?.headers?.getDate("Date") ?: return
        // The header has whole seconds; half a second centres the estimate.
        clockOffsetMs = server.time + 500 - System.currentTimeMillis()
    }

    private fun refused() = ApiException(
        "The catalogue refused this phone's key. Pair the phone again in Rescore desktop Settings.",
        401,
    )

    private fun unreachable() = ApiException("Cannot reach the catalogue at ${connection.url}.", 0)

    suspend fun health(): CatalogHealth = get("health")

    suspend fun titles(params: List<Pair<String, String>>): TitleListResponse = get("v1/titles", params)

    suspend fun title(id: String): TitleDto? = try {
        get<TitleResponse>("v1/titles/$id").data
    } catch (error: ApiException) {
        if (error.status == 404) null else throw error
    }

    /** What TMDb users say about a title; the catalogue may ask TMDb first, so it waits as a fill does. */
    suspend fun reviews(id: String): TitleReviews =
        send<TitleReviewsResponse>("GET", "v1/titles/${id.lowercase()}/reviews", null, fills).data

    suspend fun facets(): FacetsResponse = get("v1/facets")

    /**
     * Every title For You may recommend. [stored] reads only the copy on this
     * phone, and fails when there is none.
     */
    suspend fun titlePool(stored: Boolean): TitlePool =
        decode(execute("GET", "v1/for-you/pool", emptyList(), null, pools, if (stored) CacheControl.FORCE_CACHE else null))

    suspend fun library(): List<LibraryEntryDto> = get<LibraryListResponse>("v1/library").data

    /**
     * Saves a library entry as edited at [editedAt]. The catalogue answers
     * 409 when another device edited the title later, and keeps that edit.
     */
    suspend fun saveLibrary(id: String, status: String, rating: Double?, ratedAt: String?, editedAt: String, watchlistedAt: String? = null) {
        val body = buildJsonObject {
            put("status", status)
            if (rating != null) put("personalRating", rating)
            if (ratedAt != null) put("ratedAt", ratedAt)
            if (watchlistedAt != null) put("watchlistedAt", watchlistedAt)
            put("editedAt", editedAt)
        }
        send<JsonObject>("PUT", "v1/library/$id", body.toString().toRequestBody(JSON_TYPE))
    }

    suspend fun removeLibrary(id: String, editedAt: String) {
        try {
            send<Unit>("DELETE", "v1/library/$id", null, params = listOf("editedAt" to editedAt))
        } catch (error: ApiException) {
            // A retried delete finds the entry already gone.
            if (error.status != 404) throw error
        }
    }

    suspend fun clearLibrary(editedAt: String) {
        send<JsonObject>("DELETE", "v1/library", null, params = listOf("editedAt" to editedAt))
    }

    /** 409 when another device chose later; the catalogue keeps that choice. */
    suspend fun setPreference(key: String, value: String, editedAt: String) {
        val body = buildJsonObject {
            put("value", value)
            put("editedAt", editedAt)
        }
        send<JsonObject>("PUT", "v1/preferences/$key", body.toString().toRequestBody(JSON_TYPE))
    }

    /** What changed in the library after [since]; see SyncResponse. */
    suspend fun sync(since: Long): SyncResponse = get("v1/sync", listOf("since" to since.toString()))

    /**
     * Follows GET /v1/sync/events, calling [onRevision] for each revision
     * the catalogue announces, until the stream ends or the caller is
     * cancelled. Heartbeats arrive every 15 seconds, so a silent minute
     * means the connection is gone.
     */
    suspend fun followSyncEvents(onRevision: suspend (Long) -> Unit) = withContext(Dispatchers.IO) {
        val root = base ?: throw ApiException("Set the catalogue address in Settings.", 0)
        val request = Request.Builder()
            .url(root.newBuilder().addPathSegments("v1/sync/events").build())
            .header("Accept", "text/event-stream")
            .header("Authorization", "Bearer ${connection.key}")
            .build()
        val call = events.newCall(request)
        val job = coroutineContext[Job]
        val cancel = job?.invokeOnCompletion { call.cancel() }
        try {
            call.execute().use { response ->
                if (response.code == 401) throw refused()
                if (response.code in GATEWAY_ERRORS) throw unreachable()
                if (!response.isSuccessful) throw ApiException("Sync events unavailable (${response.code})", response.code)
                noteServerTime(response)
                val source = response.body.source()
                var event = ""
                val data = StringBuilder()
                while (true) {
                    val line = source.readUtf8Line() ?: break
                    when {
                        line.isEmpty() -> {
                            if (event == "sync") runCatching {
                                json.parseToJsonElement(data.toString()).jsonObject["revision"]?.jsonPrimitive?.long
                            }.getOrNull()?.let { onRevision(it) }
                            event = ""
                            data.clear()
                        }
                        line.startsWith(":") -> Unit
                        line.startsWith("event:") -> event = line.removePrefix("event:").trim()
                        line.startsWith("data:") -> data.append(line.removePrefix("data:").trimStart())
                    }
                }
            }
        } catch (error: IOException) {
            if (job?.isCancelled != true) throw unreachable()
        } finally {
            cancel?.dispose()
        }
    }

    suspend fun fillMedia(ids: List<String>): List<MediaFill> {
        val unique = ids.map { it.lowercase() }.distinct().take(40)
        if (unique.isEmpty()) return emptyList()
        val body = buildJsonObject { putJsonArray("ids") { unique.forEach { add(JsonPrimitive(it)) } } }
        return send<MediaFillResponse>("POST", "v1/catalog/fill", body.toString().toRequestBody(JSON_TYPE), fills).data
    }

    private suspend inline fun <reified T> get(path: String, params: List<Pair<String, String>> = emptyList()): T =
        decode(execute("GET", path, params, null, reads))

    private suspend inline fun <reified T> send(
        method: String,
        path: String,
        body: RequestBody?,
        client: OkHttpClient = reads,
        params: List<Pair<String, String>> = emptyList(),
    ): T = decode(execute(method, path, params, body, client))

    private inline fun <reified T> decode(text: String): T =
        if (T::class == Unit::class) Unit as T else json.decodeFromString(text)

    private suspend fun execute(
        method: String,
        path: String,
        params: List<Pair<String, String>>,
        body: RequestBody?,
        client: OkHttpClient,
        cacheControl: CacheControl? = null,
    ): String = withContext(Dispatchers.IO) {
        val root = base ?: throw ApiException("Set the catalogue address in Settings.", 0)
        val url = root.newBuilder().apply {
            path.split('/').forEach { addPathSegment(it) }
            params.forEach { (key, value) -> addQueryParameter(key, value) }
        }.build()
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("Authorization", "Bearer ${connection.key}")
            .method(method, body)
            .apply { if (cacheControl != null) cacheControl(cacheControl) }
            .build()
        var attempt = 0
        var text: String? = null
        while (text == null) {
            try {
                text = client.newCall(request).execute().use { response ->
                    val body = response.body.string()
                    noteServerTime(response)
                    if (response.code == 401) throw refused()
                    if (!response.isSuccessful) {
                        val message = runCatching {
                            json.parseToJsonElement(body).jsonObject["error"]?.jsonPrimitive?.contentOrNull
                        }.getOrNull()
                        if (message == null && response.code in GATEWAY_ERRORS) throw unreachable()
                        throw ApiException(message ?: "Catalogue request failed (${response.code})", response.code)
                    }
                    body
                }
            } catch (error: IOException) {
                if (++attempt >= 2)
                    throw unreachable()
                delay(400)
            }
        }
        text
    }
}
