package app.rescore.data

import app.rescore.generated.CatalogHealth
import app.rescore.generated.FacetsResponse
import app.rescore.generated.ForYouResponse
import app.rescore.generated.LibraryEntryDto
import app.rescore.generated.LibraryListResponse
import app.rescore.generated.MediaFill
import app.rescore.generated.MediaFillResponse
import app.rescore.generated.TitleDto
import app.rescore.generated.TitleListResponse
import app.rescore.generated.TitleResponse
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

private val JSON_TYPE = "application/json".toMediaType()

/**
 * The catalogue HTTP API, as the desktop's CatalogClient calls it. Every
 * request carries the device key; reads and idempotent writes are sent again
 * once after a dropped connection.
 */
class ApiClient(val connection: Connection, http: OkHttpClient) {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
    private val base = connection.baseUrl
    private val reads = http.newBuilder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()
    // A media fill waits on TMDb lookups for up to 40 titles.
    private val fills = reads.newBuilder().readTimeout(60, TimeUnit.SECONDS).build()

    suspend fun health(): CatalogHealth = get("health")

    suspend fun titles(params: List<Pair<String, String>>): TitleListResponse = get("v1/titles", params)

    suspend fun title(id: String): TitleDto? = try {
        get<TitleResponse>("v1/titles/$id").data
    } catch (error: ApiException) {
        if (error.status == 404) null else throw error
    }

    suspend fun facets(): FacetsResponse = get("v1/facets")

    suspend fun forYou(limit: Int, genres: List<String>, directors: List<String>, decades: List<Int>): ForYouResponse =
        get(
            "v1/for-you",
            listOf("limit" to limit.toString()) +
                genres.map { "genre" to it } +
                directors.map { "director" to it } +
                decades.map { "decade" to it.toString() },
        )

    suspend fun library(): List<LibraryEntryDto> = get<LibraryListResponse>("v1/library").data

    suspend fun saveLibrary(id: String, status: String, rating: Double?, ratedAt: String?) {
        val body = buildJsonObject {
            put("status", status)
            if (rating != null) put("personalRating", rating)
            if (ratedAt != null) put("ratedAt", ratedAt)
        }
        send<JsonObject>("PUT", "v1/library/$id", body.toString().toRequestBody(JSON_TYPE))
    }

    suspend fun removeLibrary(id: String) {
        try {
            send<Unit>("DELETE", "v1/library/$id", null)
        } catch (error: ApiException) {
            // A retried delete finds the entry already gone.
            if (error.status != 404) throw error
        }
    }

    suspend fun clearLibrary() {
        send<JsonObject>("DELETE", "v1/library", null)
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
    ): T = decode(execute(method, path, emptyList(), body, client))

    private inline fun <reified T> decode(text: String): T =
        if (T::class == Unit::class) Unit as T else json.decodeFromString(text)

    private suspend fun execute(
        method: String,
        path: String,
        params: List<Pair<String, String>>,
        body: RequestBody?,
        client: OkHttpClient,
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
            .build()
        var attempt = 0
        var text: String? = null
        while (text == null) {
            try {
                text = client.newCall(request).execute().use { response ->
                    val body = response.body.string()
                    if (response.code == 401)
                        throw ApiException(
                            "The catalogue refused this phone's key. Pair the phone again in Rescore desktop Settings.",
                            401,
                        )
                    if (!response.isSuccessful) {
                        val message = runCatching {
                            json.parseToJsonElement(body).jsonObject["error"]?.jsonPrimitive?.contentOrNull
                        }.getOrNull()
                        throw ApiException(message ?: "Catalogue request failed (${response.code})", response.code)
                    }
                    body
                }
            } catch (error: IOException) {
                if (++attempt >= 2)
                    throw ApiException("Cannot reach the catalogue at ${connection.url}.", 0)
                delay(400)
            }
        }
        text
    }
}
