package app.rescore.data

import app.rescore.domain.DiscoverFilters
import app.rescore.generated.CatalogHealth
import app.rescore.generated.MediaFill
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
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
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
 * Port of the desktop's library-taste workflow: one client per connection,
 * and the library, genres and taste model read once per library state.
 */
class Repository(private val http: OkHttpClient, val shared: SharedData) {
    private class Taste(val library: List<LibraryEntry>, val model: TasteModel, val entries: Map<String, LibraryEntry>)

    private val lock = Mutex()
    private var client: ApiClient? = null
    private var genres: List<Genre>? = null
    private var taste: Taste? = null
    private val _library = MutableStateFlow<Map<String, LibraryEntry>>(emptyMap())
    private val _connection = MutableStateFlow(Connection("", ""))

    /** The catalogue calls go to; screens reload when it changes. */
    val connection: StateFlow<Connection> = _connection.asStateFlow()

    /** The library by IMDb id, for status marks on any list. */
    val library: StateFlow<Map<String, LibraryEntry>> = _library.asStateFlow()

    /** Switches catalogue; anything read from the previous one is dropped. */
    suspend fun connect(connection: Connection) = lock.withLock {
        if (client?.connection == connection) return@withLock
        client = if (connection.configured) ApiClient(connection, http) else null
        genres = null
        taste = null
        _library.value = emptyMap()
        _connection.value = connection
    }

    private suspend fun api(): ApiClient = lock.withLock { client }
        ?: throw ApiException("Pair this phone with a Rescore catalogue in Settings.", 0)

    suspend fun health(): CatalogHealth = api().health()

    suspend fun genres(): List<Genre> {
        val api = api()
        lock.withLock { if (client === api) genres?.let { return it } }
        val loaded = api.facets().genres.map { Genre(genreId(it.value), it.value) }
        lock.withLock { if (client === api) genres = loaded }
        return loaded
    }

    private suspend fun taste(): Taste {
        val api = api()
        lock.withLock { if (client === api) taste?.let { return it } }
        val (rows, genres) = coroutineScope {
            val rows = async { api.library() }
            val genres = async { genres() }
            rows.await() to genres.await()
        }
        val library = rows.map(::libraryEntryFromDto)
        val next = Taste(library, buildProfile(library, genres), library.associateBy { it.movie.imdbId })
        lock.withLock {
            if (client === api) {
                taste = next
                _library.value = next.entries
            }
        }
        return next
    }

    private suspend fun invalidate() = lock.withLock { taste = null }

    suspend fun refreshLibrary(): List<LibraryEntry> {
        invalidate()
        return taste().library
    }

    suspend fun discover(filters: DiscoverFilters, cursor: String?, mode: RankingMode): DiscoverPage {
        val api = api()
        val response = api.titles(discoverQueryParams(filters, shared, cursor))
        val fetched = response.data.map { RankedMovie(movieFromTitle(it)) }
        val nextCursor = response.pagination.nextCursor
        val results = if (filters.sortBy == "match") {
            val taste = taste()
            tasteRanked(taste.model.ratedCount, fetched) { rows ->
                sortRanked(rows.map { scoreMovie(it.movie, taste.model, mode, taste.entries) }, "match")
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
            sortRanked(rows.map { scoreMovie(it.movie, taste.model, mode, taste.entries) }, "match")
        }.take(40)
        return ForYouResult(publicProfile(taste.model), describeProfile(taste.model), movies)
    }

    suspend fun title(id: String): MovieSummary? = api().title(id)?.let(::movieFromTitle)

    /** The match and reasons for one title, as the desktop inspector shows them. */
    suspend fun rank(movie: MovieSummary, mode: RankingMode): RankedMovie {
        val taste = taste()
        return scoreMovie(movie, taste.model, mode, taste.entries)
    }

    suspend fun fillMedia(ids: List<String>): List<MediaFill> = api().fillMedia(ids)

    suspend fun save(movie: MovieSummary, status: WatchStatus, rating: Double?) {
        api().saveLibrary(movie.imdbId, status.wire, if (status == WatchStatus.WATCHED) rating else null, null)
        refreshLibrary()
    }

    suspend fun remove(imdbId: String) {
        api().removeLibrary(imdbId)
        refreshLibrary()
    }

    suspend fun clearLibrary() {
        api().clearLibrary()
        refreshLibrary()
    }

    /** Imports a few rows at a time: each is a lookup and a save. */
    suspend fun importRatings(rows: List<ImdbCsvRow>, report: (ImportProgress) -> Unit): ImportProgress {
        val api = api()
        var progress = ImportProgress(total = rows.size)
        val progressLock = Mutex()
        val permits = Semaphore(6)
        try {
            coroutineScope {
                for (row in rows) launch {
                    permits.withPermit {
                        val outcome = runCatching {
                            if (api.title(row.imdbId.lowercase()) == null) false
                            else {
                                api.saveLibrary(row.imdbId.lowercase(), WatchStatus.WATCHED.wire, row.rating, row.dateRated)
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
        } finally {
            invalidate()
        }
        progress = progress.copy(done = true, title = "Import complete")
        report(progress)
        refreshLibrary()
        return progress
    }
}
