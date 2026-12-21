package app.rescore.data

import app.rescore.domain.DiscoverFilters
import app.rescore.domain.Genre
import app.rescore.domain.LibraryEntry
import app.rescore.domain.MovieSummary
import app.rescore.domain.RankedMovie
import app.rescore.domain.RankingMode
import app.rescore.domain.SharedData
import app.rescore.domain.Taste
import app.rescore.domain.TasteProfile
import app.rescore.domain.WatchStatus
import app.rescore.domain.buildTaste
import app.rescore.domain.discoverHasAnotherPage
import app.rescore.domain.discoverQueryParams
import app.rescore.domain.genreId
import app.rescore.domain.genreLeanings
import app.rescore.domain.libraryEntryFromDto
import app.rescore.domain.movieFromTitle
import app.rescore.domain.poolMovies
import app.rescore.domain.publicProfile
import app.rescore.domain.rankTitles
import app.rescore.domain.scoreTitle
import app.rescore.domain.sortRanked
import app.rescore.domain.tasteReady
import app.rescore.domain.titleDtoOf
import app.rescore.domain.titleSearchParams
import app.rescore.domain.unseenSample
import app.rescore.generated.CatalogHealth
import app.rescore.generated.LibraryEntryDto
import app.rescore.generated.MediaFill
import app.rescore.generated.TitleReviews
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import app.rescore.sync.SyncEngine
import app.rescore.sync.view
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.Cache
import okhttp3.OkHttpClient

/** Titles For You shows. */
private const val FOR_YOU_COUNT = 40

/** The catalogue rebuilds its pool this often, as ratings move a little a day. */
private const val POOL_FRESH_MS = 6 * 60 * 60_000L

private val exportFormat = Json { prettyPrint = true }

data class DiscoverPage(val results: List<RankedMovie>, val nextCursor: String?, val canLoadMore: Boolean)

data class ForYouResult(
    val profile: TasteProfile,
    /** The genres the user tends to choose, and to pass on. */
    val chosen: List<String>,
    val passed: List<String>,
    val movies: List<RankedMovie>,
)

data class ImportProgress(
    val current: Int = 0,
    val total: Int = 0,
    val title: String = "",
    val imported: Int = 0,
    val skipped: Int = 0,
    val errors: Int = 0,
    val done: Boolean = false,
)

/**
 * Port of the desktop's library-taste workflow over the phone's synced
 * library: the library and taste model come from the local copy, which works
 * offline, and searches go to the catalogue.
 */
class Repository(
    private val http: OkHttpClient,
    private val poolCache: Cache,
    val shared: SharedData,
    private val sync: SyncEngine,
    private val currentConnection: suspend () -> Connection,
    scope: CoroutineScope,
) {
    /** A taste, with the library and the number of pool titles it came from. */
    private class Learned(val source: Map<String, LibraryEntry>, val poolSize: Int, val taste: Taste)

    private class Pool(val movies: List<MovieSummary>, val readAt: Long)

    private val lock = Mutex()
    private var client: ApiClient? = null
    private var genres: List<Genre>? = null
    private var learned: Learned? = null
    private var pool: Pool? = null

    /** One screen learns at a time; the others wait and use what it learned. */
    private val learning = Mutex()
    private val _connection = MutableStateFlow(Connection("", ""))

    /** The catalogue calls go to; screens reload when it changes. */
    val connection: StateFlow<Connection> = _connection.asStateFlow()

    /** The library by IMDb id as this phone shows it, unsent edits included. */
    val library: StateFlow<Map<String, LibraryEntry>> = sync.state
        .map { state -> state.view().mapValues { libraryEntryFromDto(it.value) } }
        .distinctUntilChanged()
        .stateIn(scope, SharingStarted.Eagerly, sync.state.value.view().mapValues { libraryEntryFromDto(it.value) })

    /** Switches catalogue. Whether the library carries over is the sync's call (catalogue id). */
    suspend fun connect(connection: Connection) = lock.withLock {
        if (client?.connection == connection) return@withLock
        client = if (connection.configured) ApiClient(connection, http, poolCache) else null
        genres = null
        learned = null
        pool = null
        _connection.value = connection
    }

    /** The client for the paired catalogue, connecting first if settings changed. */
    suspend fun syncClient(): ApiClient? {
        connect(currentConnection())
        return lock.withLock { client }
    }

    private suspend fun api(): ApiClient = lock.withLock { client }
        ?: throw ApiException("Connect this phone to your Rescore catalogue in Settings.", 0)

    suspend fun health(): CatalogHealth = api().health()

    /** The catalogue's genres; the last ones seen while it is out of reach. */
    suspend fun genres(): List<Genre> {
        lock.withLock { genres?.let { return it } }
        val loaded = try {
            api().facets().genres.map { it.value }.also { sync.rememberGenres(it) }
        } catch (error: ApiException) {
            sync.state.value.genres.ifEmpty { throw error }
        }
        val list = loaded.map { Genre(genreId(it), it) }
        lock.withLock { genres = list }
        return list
    }

    /**
     * Every title For You may recommend. Any copy on this phone will do unless
     * [fresh], which asks the catalogue and falls back to the copy while it is
     * out of reach.
     */
    private suspend fun pool(fresh: Boolean): List<MovieSummary> {
        val held = lock.withLock { pool }
        if (held != null && (!fresh || System.currentTimeMillis() - held.readAt < POOL_FRESH_MS)) return held.movies
        val api = api()
        var asked = fresh
        val read = try {
            api.titlePool(stored = !fresh)
        } catch (error: ApiException) {
            if (fresh && error.status != 0) throw error
            asked = !fresh
            try {
                api.titlePool(stored = fresh)
            } catch (_: ApiException) {
                throw error
            }
        }
        val movies = withContext(Dispatchers.Default) { poolMovies(read) }
        lock.withLock { if (client === api) pool = Pool(movies, if (asked) System.currentTimeMillis() else 0) }
        return movies
    }

    /**
     * The taste learned from the library as it is now. Without the pool, as on
     * a phone that never reached the catalogue, the library alone has to do.
     */
    private suspend fun taste(): Taste = learning.withLock {
        val library = library.value
        // Learned without the pool, taste is learned again once there is one.
        val (held, poolSize) = lock.withLock { learned to pool?.movies?.size }
        if (held != null && held.source === library && (poolSize == null || held.poolSize == poolSize))
            return@withLock held.taste
        val movies = try {
            pool(fresh = false)
        } catch (_: ApiException) {
            emptyList()
        }
        val genres = try {
            genres()
        } catch (_: ApiException) {
            emptyList()
        }
        // Enough arithmetic to freeze the screen if it ran on the main thread.
        val taste = withContext(Dispatchers.Default) {
            buildTaste(library.values.toList(), genres, unseenSample(movies, library::containsKey), System.currentTimeMillis())
        }
        lock.withLock { learned = Learned(library, movies.size, taste) }
        taste
    }

    /** Brings the library up to date with the catalogue; the local copy stands if it is out of reach. */
    suspend fun refreshLibrary(): List<LibraryEntry> {
        sync.sync()
        return library.value.values.toList()
    }

    suspend fun discover(filters: DiscoverFilters, cursor: String?, mode: RankingMode): DiscoverPage {
        val api = api()
        val response = api.titles(discoverQueryParams(filters, shared, cursor))
        val fetched = response.data.map { RankedMovie(movieFromTitle(it)) }
        val nextCursor = response.pagination.nextCursor
        val scored = score(fetched, mode)
        val results = if (filters.sortBy == "match") sortRanked(scored, "match") else scored
        return DiscoverPage(results, nextCursor, discoverHasAnotherPage(fetched.size, nextCursor))
    }

    /** The titles a search by name finds in the whole catalogue, past every filter. */
    suspend fun searchTitles(query: String, mode: RankingMode): List<RankedMovie> =
        score(api().titles(titleSearchParams(query)).data.map { RankedMovie(movieFromTitle(it)) }, mode)

    /** Each title with its match and reasons, once there are enough ratings to predict from. */
    private suspend fun score(titles: List<RankedMovie>, mode: RankingMode): List<RankedMovie> {
        val taste = taste()
        if (!tasteReady(taste.profile.ratedCount)) return titles
        return withContext(Dispatchers.Default) { titles.map { scoreTitle(it.movie, taste, mode) } }
    }

    suspend fun forYou(mode: RankingMode): ForYouResult {
        val titles = try {
            pool(fresh = true)
        } catch (error: ApiException) {
            if (error.status != 404) throw error
            throw ApiException(
                "The catalogue server is older than this app and cannot list titles for For You. Update the server.",
                404,
            )
        }
        val taste = taste()
        return withContext(Dispatchers.Default) {
            val (chosen, passed) = genreLeanings(taste)
            val library = library.value
            // Watchlist titles stay: they are unwatched and worth a reminder.
            val open = titles.filter { movie -> library[movie.imdbId].let { it == null || it.status == WatchStatus.WATCHLIST } }
            val movies = if (tasteReady(taste.profile.ratedCount)) rankTitles(open, taste, mode, FOR_YOU_COUNT)
            else open.take(FOR_YOU_COUNT).map { RankedMovie(it) }
            ForYouResult(publicProfile(taste.profile), chosen, passed, movies)
        }
    }

    /** A title from the catalogue, or from the library while the catalogue is out of reach. */
    suspend fun title(id: String): MovieSummary? = try {
        api().title(id)?.let(::movieFromTitle)
    } catch (error: ApiException) {
        if (error.status != 0) throw error
        library.value[id.lowercase()]?.movie ?: throw error
    }

    /** The match and reasons for one title, as the desktop inspector shows them. */
    suspend fun rank(movie: MovieSummary, mode: RankingMode): RankedMovie {
        val taste = taste()
        // Before there are enough ratings a prediction would mean little.
        return if (tasteReady(taste.profile.ratedCount)) scoreTitle(movie, taste, mode) else RankedMovie(movie)
    }

    /** Each library title's taste match, for the Library's best-match order. Works offline. */
    suspend fun matches(entries: Collection<LibraryEntry>, mode: RankingMode): Map<String, Double> {
        val taste = taste()
        return withContext(Dispatchers.Default) {
            entries.associate { it.movie.imdbId to scoreTitle(it.movie, taste, mode).match }
        }
    }

    suspend fun fillMedia(ids: List<String>): List<MediaFill> = api().fillMedia(ids)

    suspend fun reviews(id: String): TitleReviews = api().reviews(id)

    /** Saves at once on this phone; the catalogue gets it when reachable. */
    suspend fun save(movie: MovieSummary, status: WatchStatus, rating: Double?) =
        sync.put(titleDtoOf(movie), status.wire, if (status == WatchStatus.WATCHED) rating else null)

    suspend fun remove(imdbId: String) = sync.remove(imdbId)

    /** Puts a removed entry back as it was, dates included. */
    suspend fun restore(entry: LibraryEntry) =
        sync.put(titleDtoOf(entry.movie), entry.status.wire, entry.rating, entry.ratedAt, entry.watchlistedAt)

    /**
     * The library as JSON, as the desktop exports it: when, and every entry
     * as the catalogue holds it, edits not yet sent included.
     */
    fun exportJson(now: String): String {
        val entries = sync.state.value.view().values.sortedBy { it.title.id }
        return exportFormat.encodeToString(
            JsonObject.serializer(),
            buildJsonObject {
                put("exportedAt", now)
                put("library", JsonArray(entries.map { exportFormat.encodeToJsonElement(LibraryEntryDto.serializer(), it) }))
            },
        )
    }

    suspend fun clearLibrary() = sync.clear()

    /** Imports a few rows at a time: each is a lookup and a save, so it needs the catalogue. */
    suspend fun importRatings(rows: List<ImdbCsvRow>, report: (ImportProgress) -> Unit): ImportProgress {
        val api = api()
        var progress = ImportProgress(total = rows.size)
        val progressLock = Mutex()
        val permits = Semaphore(6)
        coroutineScope {
            for (row in rows) launch {
                permits.withPermit {
                    val outcome = runCatching {
                        if (api.title(row.imdbId.lowercase()) == null) false
                        else {
                            api.saveLibrary(
                                row.imdbId.lowercase(),
                                WatchStatus.WATCHED.wire,
                                row.rating,
                                row.dateRated,
                                sync.editTime(),
                            )
                            true
                        }
                    }
                    progressLock.withLock {
                        progress = progress.copy(
                            current = progress.current + 1,
                            title = row.title,
                            imported = progress.imported + if (outcome.getOrNull() == true) 1 else 0,
                            skipped = progress.skipped + if (outcome.getOrNull() == false) 1 else 0,
                            errors = progress.errors + if (outcome.isFailure) 1 else 0,
                        )
                        report(progress)
                    }
                }
            }
        }
        progress = progress.copy(done = true, title = "Import complete")
        report(progress)
        sync.sync()
        return progress
    }
}
