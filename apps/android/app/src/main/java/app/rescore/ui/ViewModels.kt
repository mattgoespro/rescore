package app.rescore.ui

import android.content.ContentResolver
import android.net.Uri
import android.os.Build
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.rescore.AppContainer
import app.rescore.BuildConfig
import app.rescore.data.AppSettings
import app.rescore.data.ImportProgress
import app.rescore.data.ThemeMode
import app.rescore.data.parseImdbRatingsCsv
import app.rescore.data.serverAddress
import app.rescore.data.signIn
import app.rescore.domain.DiscoverFilters
import app.rescore.generated.CatalogHealth
import app.rescore.generated.MediaFill
import app.rescore.domain.Genre
import app.rescore.domain.LibraryEntry
import app.rescore.domain.MovieSummary
import app.rescore.domain.RankedMovie
import app.rescore.domain.RankingMode
import app.rescore.data.ForYouResult
import app.rescore.domain.WatchStatus
import app.rescore.domain.SavedSearch
import app.rescore.domain.defaultShelfSort
import app.rescore.domain.sortRanked
import app.rescore.domain.upsert
import app.rescore.domain.visibleResults
import app.rescore.domain.withScores
import app.rescore.generated.SharedTables
import app.rescore.generated.TitleReviews
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private fun Throwable.text(fallback: String): String = message?.takeIf { it.isNotBlank() } ?: fallback

/** Titles still waiting for a TMDb poster, filled in up to 40 at a time. */
private fun needsMedia(movies: List<RankedMovie>): List<String> =
    movies.filter { it.movie.posterPath == null && it.movie.posterStatus != "unavailable" }
        .map { it.movie.imdbId }
        .take(40)

private fun List<RankedMovie>.withMedia(fills: List<MediaFill>): List<RankedMovie> {
    if (fills.isEmpty()) return this
    val byId = fills.associateBy { it.id.lowercase() }
    return map { ranked ->
        val fill = byId[ranked.movie.imdbId] ?: return@map ranked
        ranked.copy(
            movie = ranked.movie.copy(
                posterPath = ranked.movie.posterPath ?: fill.posterUrl,
                posterStatus = when {
                    fill.posterUrl != null -> "available"
                    fill.hydrationComplete -> "unavailable"
                    else -> ranked.movie.posterStatus
                },
                overview = ranked.movie.overview.ifEmpty { fill.synopsis ?: "" },
                certification = ranked.movie.certification ?: fill.certification,
            ),
        )
    }
}

/** How long titles wait for their matches; past this they show without and the matches follow. */
private const val SCORE_WAIT_MS = 200L

data class DiscoverState(
    val filters: DiscoverFilters,
    val results: List<RankedMovie> = emptyList(),
    val loading: Boolean = false,
    val appending: Boolean = false,
    val canLoadMore: Boolean = false,
    val error: String = "",
    val searched: Boolean = false,
    /** Counts first pages received, so the screen can start each new search at the top. */
    val searches: Int = 0,
    /** Counts first pages whose matches came after them, which may have put them in a new order. */
    val rescored: Int = 0,
    /** Titles a search by name found outside the filters, when none inside them matched. */
    val beyond: List<RankedMovie> = emptyList(),
)

class DiscoverViewModel(private val app: AppContainer) : ViewModel() {
    private val _state = MutableStateFlow(DiscoverState(DiscoverFilters.defaults()))
    val state: StateFlow<DiscoverState> = _state.asStateFlow()
    private val _genres = MutableStateFlow<List<Genre>>(emptyList())
    val genres: StateFlow<List<Genre>> = _genres.asStateFlow()
    private var cursor: String? = null
    private var generation = 0
    private var job: Job? = null

    init {
        viewModelScope.launch {
            app.settings.filters.first()?.let { saved -> _state.update { it.copy(filters = saved) } }
            // A new catalogue, key or ranking mode answers differently.
            combine(app.repository.connection, app.rankingMode) { connection, mode ->
                connection to mode
            }.distinctUntilChanged().collect {
                search()
                loadGenres()
            }
        }
    }

    private fun loadGenres() {
        viewModelScope.launch {
            runCatching { app.repository.genres() }.onSuccess { list -> _genres.value = list.sortedBy { it.name } }
        }
    }

    fun update(next: DiscoverFilters, debounce: Boolean = false) {
        if (next == _state.value.filters) return
        _state.update { it.copy(filters = next) }
        viewModelScope.launch { app.settings.setFilters(next) }
        search(if (debounce) 350 else 0)
    }

    fun reset() = update(DiscoverFilters.defaults())

    /** Searches the user starred, newest first. */
    val savedSearches: StateFlow<List<SavedSearch>> = app.settings.savedSearches
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    /** Results as a poster grid rather than a list. */
    val grid: StateFlow<Boolean> = app.settings.discoverGrid.stateIn(viewModelScope, SharingStarted.Eagerly, false)

    fun setGrid(grid: Boolean) {
        viewModelScope.launch { app.settings.setDiscoverGrid(grid) }
    }

    fun save() {
        val filters = _state.value.filters
        viewModelScope.launch { app.settings.updateSavedSearches { it.upsert(filters, Instant.now().toString()) } }
    }

    fun forget(search: SavedSearch) {
        viewModelScope.launch { app.settings.updateSavedSearches { list -> list.filter { it.id != search.id } } }
    }

    /** Puts a forgotten search back where it was. */
    fun restore(search: SavedSearch, index: Int) {
        viewModelScope.launch {
            app.settings.updateSavedSearches { list ->
                if (list.any { it.id == search.id }) list
                else list.toMutableList().apply { add(index.coerceIn(0, size), search) }.take(SharedTables.SEARCH_HISTORY_LIMIT)
            }
        }
    }

    fun apply(search: SavedSearch) = update(search.filters)

    fun search(delayMs: Long = 0) {
        val ticket = ++generation
        job?.cancel()
        job = viewModelScope.launch {
            if (delayMs > 0) delay(delayMs)
            // The app shows once connected; the client follows a moment later.
            if (!app.repository.connection.value.configured) {
                _state.update { it.copy(results = emptyList(), beyond = emptyList(), loading = false, error = "", searched = false) }
                return@launch
            }
            _state.update { it.copy(loading = true, error = "") }
            try {
                val mode = app.rankingMode.first()
                val filters = _state.value.filters
                val page = app.repository.discover(filters, null)
                // A title searched for by name should turn up even when a filter hides it.
                val missed = filters.query.isNotBlank() &&
                    visibleResults(page.results, app.repository.library.value, filters).isEmpty()
                val beyond = if (missed) app.repository.searchTitles(filters.query) else emptyList()
                val scoring = Scoring(filters, mode)
                val soon = withTimeoutOrNull(SCORE_WAIT_MS) { scoring.page(page.results) to scoring.score(beyond) }
                if (ticket != generation) return@launch
                cursor = page.nextCursor
                _state.update {
                    it.copy(
                        results = soon?.first ?: page.results,
                        beyond = soon?.second ?: beyond,
                        canLoadMore = page.canLoadMore,
                        loading = false,
                        searched = true,
                        searches = it.searches + 1,
                    )
                }
                launch { fill(ticket) }
                if (soon == null) {
                    val results = scoring.page(page.results)
                    val outside = scoring.score(beyond)
                    if (ticket == generation) _state.update {
                        it.copy(
                            results = it.results.withScores(results),
                            beyond = it.beyond.withScores(outside),
                            rescored = it.rescored + 1,
                        )
                    }
                }
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (ticket == generation)
                    _state.update { it.copy(loading = false, error = error.text("Search failed."), searched = true) }
            }
        }
    }

    fun loadMore() {
        val current = _state.value
        if (!current.canLoadMore || current.appending || current.loading) return
        val ticket = generation
        viewModelScope.launch {
            _state.update { it.copy(appending = true) }
            try {
                val mode = app.rankingMode.first()
                val page = app.repository.discover(current.filters, cursor)
                if (ticket != generation) return@launch
                cursor = page.nextCursor
                val seen = _state.value.results.map { it.movie.imdbId }.toSet()
                val added = page.results.filter { it.movie.imdbId !in seen }
                val scoring = Scoring(current.filters, mode)
                val soon = withTimeoutOrNull(SCORE_WAIT_MS) { scoring.page(added) }
                if (ticket != generation) return@launch
                _state.update {
                    it.copy(
                        results = it.results + (soon ?: added),
                        canLoadMore = page.canLoadMore,
                        appending = false,
                    )
                }
                launch { fill(ticket) }
                if (soon == null) {
                    val results = scoring.page(added)
                    if (ticket == generation) _state.update { it.copy(results = it.results.withScores(results)) }
                }
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (ticket == generation) _state.update { it.copy(appending = false, error = error.text("Could not load more.")) }
            }
        }
    }

    /** Adds matches to titles found with [filters]. */
    private inner class Scoring(private val filters: DiscoverFilters, private val mode: RankingMode) {
        suspend fun score(titles: List<RankedMovie>): List<RankedMovie> =
            if (titles.isEmpty()) titles else app.repository.score(titles, mode)

        /** A page of results, best match first when that is the chosen order. */
        suspend fun page(titles: List<RankedMovie>): List<RankedMovie> =
            score(titles).let { if (filters.sortBy == "match") sortRanked(it, "match") else it }
    }

    private suspend fun fill(ticket: Int) {
        val ids = needsMedia(_state.value.run { results + beyond })
        if (ids.isEmpty()) return
        val fills = runCatching { app.repository.fillMedia(ids) }.getOrDefault(emptyList())
        if (ticket == generation) _state.update { it.copy(results = it.results.withMedia(fills), beyond = it.beyond.withMedia(fills)) }
    }
}

data class ForYouState(
    val result: ForYouResult? = null,
    val loading: Boolean = false,
    val error: String = "",
)

class ForYouViewModel(private val app: AppContainer) : ViewModel() {
    private val _state = MutableStateFlow(ForYouState())
    val state: StateFlow<ForYouState> = _state.asStateFlow()
    private var generation = 0

    /** The ranking mode both apps share. */
    val rankingMode: StateFlow<RankingMode> = app.rankingMode.stateIn(viewModelScope, SharingStarted.Eagerly, RankingMode.BALANCED)

    fun setRankingMode(mode: RankingMode) {
        viewModelScope.launch { app.chooseRankingMode(mode) }
    }

    init {
        viewModelScope.launch {
            combine(app.repository.connection, app.rankingMode) { connection, mode ->
                connection to mode
            }.distinctUntilChanged().collect { load() }
        }
        // A rating changes the profile, so the list follows the library.
        viewModelScope.launch { app.repository.library.drop(1).distinctUntilChanged().collect { load() } }
    }

    fun load() {
        val ticket = ++generation
        viewModelScope.launch {
            if (!app.repository.connection.value.configured) {
                _state.value = ForYouState()
                return@launch
            }
            _state.update { it.copy(loading = true, error = "") }
            try {
                val mode = app.rankingMode.first()
                val result = app.repository.forYou(mode)
                if (ticket != generation) return@launch
                _state.update { it.copy(result = result, loading = false) }
                val filling = launch { fill(ticket, result) }
                if (app.repository.refreshPool() == result.poolRevision) return@launch
                val newer = app.repository.forYou(mode)
                filling.join()
                if (ticket != generation) return@launch
                // Posters already on screen stay while the rest are asked for.
                val known = _state.value.result?.movies.orEmpty().associate { it.movie.imdbId to it.movie }
                val kept = newer.copy(movies = newer.movies.map { it.copy(movie = known[it.movie.imdbId] ?: it.movie) })
                _state.update { it.copy(result = kept) }
                fill(ticket, kept)
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (ticket == generation) _state.update { it.copy(loading = false, error = error.text("Could not rank titles.")) }
            }
        }
    }

    private suspend fun fill(ticket: Int, result: ForYouResult) {
        val ids = needsMedia(result.movies)
        if (ids.isEmpty()) return
        val fills = runCatching { app.repository.fillMedia(ids) }.getOrDefault(emptyList())
        if (ticket == generation)
            _state.update { state -> state.copy(result = state.result?.let { it.copy(movies = it.movies.withMedia(fills)) }) }
    }
}

/** How the phone's library stands against the catalogue, for one line of text. */
data class SyncStatus(
    val pending: Int = 0,
    val lastSyncedAt: String? = null,
    val error: String = "",
    val discarded: Int = 0,
    val missingTitles: List<String> = emptyList(),
    val refusedTitles: List<String> = emptyList(),
)

fun AppContainer.syncStatus(): kotlinx.coroutines.flow.Flow<SyncStatus> =
    combine(sync.state, sync.problem) { state, problem ->
        SyncStatus(state.queue.size, state.lastSyncedAt, problem.error, state.discarded, problem.missingTitles, problem.refusedTitles)
    }

class LibraryViewModel(private val app: AppContainer) : ViewModel() {
    val library: StateFlow<Map<String, LibraryEntry>> = app.repository.library

    /** Each shelf's order. */
    val sorts: Map<WatchStatus, StateFlow<String>> = WatchStatus.entries.associateWith { status ->
        app.settings.shelfSort(status).stateIn(viewModelScope, SharingStarted.Eagerly, defaultShelfSort(status))
    }

    fun setSort(status: WatchStatus, sort: String) {
        viewModelScope.launch { app.settings.setShelfSort(status, sort) }
    }

    /** The shelves as poster grids rather than lists. */
    val grid: StateFlow<Boolean> = app.settings.libraryGrid.stateIn(viewModelScope, SharingStarted.Eagerly, false)

    fun setGrid(grid: Boolean) {
        viewModelScope.launch { app.settings.setLibraryGrid(grid) }
    }

    /** Each title's taste match in the current ranking mode, for the best-match order. */
    @OptIn(ExperimentalCoroutinesApi::class)
    val matches: StateFlow<Map<String, Double>> = combine(app.repository.library, app.rankingMode) { library, mode -> library to mode }
        .mapLatest { (library, mode) -> runCatching { app.repository.matches(library.values, mode) }.getOrDefault(emptyMap()) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyMap())

    fun remove(entry: LibraryEntry) {
        viewModelScope.launch { app.repository.remove(entry.movie.imdbId) }
    }

    fun restore(entry: LibraryEntry) {
        viewModelScope.launch { app.repository.restore(entry) }
    }
    private val _loading = MutableStateFlow(false)
    val loading: StateFlow<Boolean> = _loading.asStateFlow()
    val sync: StateFlow<SyncStatus> = app.syncStatus().stateIn(viewModelScope, SharingStarted.Eagerly, SyncStatus())

    init {
        viewModelScope.launch {
            app.repository.connection.collect { refresh() }
        }
    }

    fun refresh() {
        viewModelScope.launch {
            if (!app.repository.connection.value.configured) {
                return@launch
            }
            // The library is on the phone; a failed sync only leaves it as it was.
            _loading.value = true
            app.repository.refreshLibrary()
            _loading.value = false
        }
    }
}

data class TitleState(
    val ranked: RankedMovie? = null,
    val loading: Boolean = true,
    val busy: Boolean = false,
    val error: String = "",
    /** What TMDb users say; null while loading or after [reviewsError]. */
    val reviews: TitleReviews? = null,
    val reviewsError: String = "",
)

/**
 * The title shown in one tab's detail pane. The pane shows one title at a
 * time, so one of these per tab follows whichever title is open.
 */
class TitleViewModel(private val app: AppContainer) : ViewModel() {
    private val _state = MutableStateFlow(TitleState())
    val state: StateFlow<TitleState> = _state.asStateFlow()
    private val imdbId = MutableStateFlow("")
    val entry: StateFlow<LibraryEntry?> = combine(app.repository.library, imdbId) { library, id -> library[id] }
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)
    private var loading: Job? = null
    private var reviewing: Job? = null

    /** Shows [id], loading it unless it is already the title on show. */
    fun show(id: String) {
        val key = id.lowercase()
        if (key == imdbId.value && _state.value.error.isEmpty() && (_state.value.ranked != null || _state.value.loading)) return
        imdbId.value = key
        _state.value = TitleState()
        load()
        loadReviews()
    }

    fun load() {
        val id = imdbId.value
        if (id.isEmpty()) return
        loading?.cancel()
        loading = viewModelScope.launch {
            _state.update { it.copy(loading = true, error = "") }
            try {
                val movie = app.repository.title(id)
                    ?: throw IllegalStateException("This title is not in the catalogue.")
                val mode = app.rankingMode.first()
                val soon = withTimeoutOrNull(SCORE_WAIT_MS) { app.repository.rank(movie, mode) }
                if (imdbId.value != id) return@launch
                _state.update { it.copy(ranked = soon ?: RankedMovie(movie), loading = false) }
                if (movie.posterPath == null && movie.posterStatus != "unavailable") launch {
                    val fills = runCatching { app.repository.fillMedia(listOf(id)) }.getOrDefault(emptyList())
                    if (imdbId.value == id)
                        _state.update { state -> state.copy(ranked = state.ranked?.let { listOf(it).withMedia(fills).first() }) }
                }
                if (soon == null) {
                    val ranked = app.repository.rank(movie, mode)
                    if (imdbId.value == id)
                        _state.update { state -> state.copy(ranked = ranked.copy(movie = state.ranked?.movie ?: movie)) }
                }
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (imdbId.value == id)
                    _state.update { it.copy(loading = false, error = error.text("Could not load this title.")) }
            }
        }
    }

    /** Reviews load apart from the title, which shows without waiting for TMDb. */
    fun loadReviews() {
        val id = imdbId.value
        if (id.isEmpty()) return
        reviewing?.cancel()
        reviewing = viewModelScope.launch {
            _state.update { it.copy(reviews = null, reviewsError = "") }
            try {
                val reviews = app.repository.reviews(id)
                if (imdbId.value == id) _state.update { it.copy(reviews = reviews) }
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (imdbId.value == id)
                    _state.update { it.copy(reviewsError = error.text("TMDb reviews could not be loaded.")) }
            }
        }
    }

    private fun write(action: suspend () -> Unit) {
        if (_state.value.busy) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = "") }
            try {
                action()
                val movie = _state.value.ranked?.movie
                if (movie != null) {
                    val ranked = app.repository.rank(movie, app.rankingMode.first())
                    _state.update { it.copy(ranked = ranked) }
                }
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                _state.update { it.copy(error = error.text("Could not save.")) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun setStatus(movie: MovieSummary, status: WatchStatus) =
        write { app.repository.save(movie, status, if (status == WatchStatus.WATCHED) entry.value?.rating else null) }

    fun rate(movie: MovieSummary, rating: Int) = write { app.repository.save(movie, WatchStatus.WATCHED, rating.toDouble()) }

    fun remove() = write { app.repository.remove(imdbId.value) }

    fun restore(entry: LibraryEntry) = write { app.repository.restore(entry) }
}

data class SettingsState(
    val health: CatalogHealth? = null,
    val checking: Boolean = false,
    val connectionError: String = "",
    val signingIn: Boolean = false,
    val signInError: String = "",
    val progress: ImportProgress? = null,
    val importing: Boolean = false,
    val message: String = "",
)

class SettingsViewModel(private val app: AppContainer) : ViewModel() {
    val settings: StateFlow<AppSettings> = app.settings.settings
        .stateIn(viewModelScope, SharingStarted.Eagerly, AppSettings())
    val library: StateFlow<Map<String, LibraryEntry>> = app.repository.library
    val sync: StateFlow<SyncStatus> = app.syncStatus().stateIn(viewModelScope, SharingStarted.Eagerly, SyncStatus())

    fun syncNow() {
        viewModelScope.launch { app.sync.sync() }
    }

    fun dismissMissing() = app.sync.dismissMissing()
    private val _state = MutableStateFlow(SettingsState())
    val state: StateFlow<SettingsState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            app.repository.connection.collect { check() }
        }
    }

    fun check() {
        viewModelScope.launch {
            if (!app.repository.connection.value.configured) {
                _state.update { it.copy(health = null, connectionError = "", checking = false) }
                return@launch
            }
            _state.update { it.copy(checking = true, connectionError = "") }
            runCatching { app.repository.health() }
                .onSuccess { health -> _state.update { it.copy(health = health, checking = false) } }
                .onFailure { error ->
                    _state.update { it.copy(health = null, checking = false, connectionError = error.text("Cannot reach the catalogue.")) }
                }
        }
    }

    fun clearSignInError() = _state.update { it.copy(signInError = "") }

    /** Connects with the server's password. Saved only once the server accepts it. */
    fun connect(address: String, password: String) {
        if (_state.value.signingIn) return
        _state.update { it.copy(signingIn = true, signInError = "") }
        viewModelScope.launch {
            runCatching {
                val url = serverAddress(address, allowHttp = BuildConfig.DEBUG)
                signIn(app.http, url, password, "${Build.MANUFACTURER} ${Build.MODEL}")
            }
                .onSuccess { connection ->
                    app.settings.setConnection(connection.url, connection.key)
                    _state.update { it.copy(signingIn = false) }
                }
                .onFailure { error -> _state.update { it.copy(signingIn = false, signInError = error.text("Cannot connect.")) } }
        }
    }

    /** The ranking mode both apps share. */
    val rankingMode: StateFlow<RankingMode> = app.rankingMode
        .stateIn(viewModelScope, SharingStarted.Eagerly, RankingMode.BALANCED)

    fun setRankingMode(mode: RankingMode) {
        viewModelScope.launch { app.chooseRankingMode(mode) }
    }

    fun setThemeMode(mode: ThemeMode) {
        viewModelScope.launch { app.settings.setThemeMode(mode) }
    }

    fun setAccentColor(hex: String) {
        viewModelScope.launch { app.settings.setAccentColor(hex) }
    }

    /** Writes the library to a file the user chose; [done] hears how it went. */
    fun exportLibrary(resolver: ContentResolver, uri: Uri, done: (String) -> Unit) =
        export(resolver, uri, "Library exported.", "Could not export the library.", done) {
            app.repository.exportJson(Instant.now().toString())
        }

    private fun export(
        resolver: ContentResolver,
        uri: Uri,
        exported: String,
        failed: String,
        done: (String) -> Unit,
        text: suspend () -> String,
    ) {
        viewModelScope.launch {
            val message = try {
                val content = text()
                withContext(Dispatchers.IO) {
                    resolver.openOutputStream(uri, "wt")?.bufferedWriter()?.use { it.write(content) }
                } ?: throw IllegalStateException("Could not open that file.")
                exported
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                error.text(failed)
            }
            done(message)
        }
    }

    /** Writes the request log to a file the user chose; [done] hears how it went. */
    fun exportRequestLog(resolver: ContentResolver, uri: Uri, done: (String) -> Unit) =
        export(resolver, uri, "Request log exported.", "Could not export the request log.", done) { app.requestLog.read() }

    fun importCsv(resolver: ContentResolver, uri: Uri) {
        if (_state.value.importing) return
        viewModelScope.launch {
            _state.update { it.copy(importing = true, message = "", progress = ImportProgress()) }
            try {
                val text = withContext(Dispatchers.IO) {
                    resolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
                } ?: throw IllegalStateException("Could not open that file.")
                val rows = parseImdbRatingsCsv(text)
                var sentAt = 0L
                val result = app.repository.importRatings(rows) { progress ->
                    val now = System.currentTimeMillis()
                    if (progress.done || now - sentAt >= 100) {
                        sentAt = now
                        _state.update { it.copy(progress = progress) }
                    }
                }
                _state.update { it.copy(progress = result) }
            } catch (error: Throwable) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                _state.update { it.copy(message = error.text("Import failed.")) }
            } finally {
                _state.update { it.copy(importing = false) }
            }
        }
    }

    fun clearLibrary() {
        viewModelScope.launch {
            runCatching { app.repository.clearLibrary() }
                .onSuccess { _state.update { it.copy(message = "Library cleared.") } }
                .onFailure { error -> _state.update { it.copy(message = error.text("Could not clear the library.")) } }
        }
    }
}
