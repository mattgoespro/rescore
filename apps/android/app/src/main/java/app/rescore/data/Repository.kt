package app.rescore.data

import app.rescore.domain.DiscoverFilters
import app.rescore.domain.ForYouHints
import app.rescore.domain.Genre
import app.rescore.domain.LibraryEntry
import app.rescore.domain.MovieSummary
import app.rescore.domain.RankedMovie
import app.rescore.domain.RankingMode
import app.rescore.domain.SharedData
import app.rescore.domain.TasteModel
import app.rescore.domain.TasteProfile
import app.rescore.domain.WatchStatus
import app.rescore.domain.buildProfile
import app.rescore.domain.describeProfile
import app.rescore.domain.discoverHasAnotherPage
import app.rescore.domain.discoverQueryParams
import app.rescore.domain.forYouHints
import app.rescore.domain.genreId
import app.rescore.domain.libraryEntryFromDto
import app.rescore.domain.movieFromTitle
import app.rescore.domain.publicProfile
import app.rescore.domain.scoreMovie
import app.rescore.domain.sortRanked
import app.rescore.domain.tasteRanked
import app.rescore.domain.titleDtoOf
import app.rescore.generated.CatalogHealth
import app.rescore.generated.MediaFill
import app.rescore.sync.SyncEngine
import app.rescore.sync.view
import kotlinx.coroutines.CoroutineScope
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
import okhttp3.OkHttpClient

data class DiscoverPage(val results: List<RankedMovie>, val nextCursor: String?, val canLoadMore: Boolean)

data class ForYouResult(val profile: TasteProfile, val insights: List<String>, val movies: List<RankedMovie>)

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
    val shared: SharedData,
    private val sync: SyncEngine,
    private val currentConnection: suspend () -> Connection,
    scope: CoroutineScope,
) {
    private class Taste(val source: Map<String, LibraryEntry>, val genres: List<Genre>, val model: TasteModel)

    private val lock = Mutex()
    private var client: ApiClient? = null
    private var genres: List<Genre>? = null
    private var taste: Taste? = null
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
        client = if (connection.configured) ApiClient(connection, http) else null
        genres = null
        taste = null
        _connection.value = connection
    }

    /** The client for the paired catalogue, connecting first if settings changed. */
    suspend fun syncClient(): ApiClient? {
        connect(currentConnection())
        return lock.withLock { client }
    }

    private suspend fun api(): ApiClient = lock.withLock { client }
        ?: throw ApiException("Pair this phone with a Rescore catalogue in Settings.", 0)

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

    private suspend fun taste(): Taste {
        val library = library.value
        lock.withLock { taste?.takeIf { it.source === library }?.let { return it } }
        val genres = runCatching { genres() }.getOrDefault(emptyList())
        val next = Taste(library, genres, buildProfile(library.values.toList(), genres))
        lock.withLock { taste = next }
        return next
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
        val results = if (filters.sortBy == "match") {
            val taste = taste()
            tasteRanked(taste.model.ratedCount, fetched) { rows ->
                sortRanked(rows.map { scoreMovie(it.movie, taste.model, mode, taste.source) }, "match")
            }
        } else fetched
        return DiscoverPage(results, nextCursor, discoverHasAnotherPage(fetched.size, nextCursor))
    }

    suspend fun forYou(mode: RankingMode): ForYouResult {
        val api = api()
        val taste = taste()
        val hints: ForYouHints = forYouHints(taste.model)
        val candidates = api.forYou(80, hints.genres, hints.directors, hints.decades).candidates
            .map { RankedMovie(movieFromTitle(it)) }
        val movies = tasteRanked(taste.model.ratedCount, candidates) { rows ->
            sortRanked(rows.map { scoreMovie(it.movie, taste.model, mode, taste.source) }, "match")
        }.take(40)
        return ForYouResult(publicProfile(taste.model), describeProfile(taste.model), movies)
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
        return scoreMovie(movie, taste.model, mode, taste.source)
    }

    suspend fun fillMedia(ids: List<String>): List<MediaFill> = api().fillMedia(ids)

    /** Saves at once on this phone; the catalogue gets it when reachable. */
    suspend fun save(movie: MovieSummary, status: WatchStatus, rating: Double?) =
        sync.put(titleDtoOf(movie), status.wire, if (status == WatchStatus.WATCHED) rating else null)

    suspend fun remove(imdbId: String) = sync.remove(imdbId)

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
