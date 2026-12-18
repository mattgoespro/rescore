package app.rescore.sync

import app.rescore.data.ApiClient
import app.rescore.data.ApiException
import app.rescore.generated.TitleDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** What Settings shows about syncing; the rest comes from SyncState. */
data class SyncProblem(
    /** Why the last sync stopped, such as an unreachable catalogue; empty when it finished. */
    val error: String = "",
    /** Titles a queued edit named that this catalogue does not have. */
    val missingTitles: List<String> = emptyList(),
    /** Titles whose queued edit the catalogue refused as invalid, so it was dropped. */
    val refusedTitles: List<String> = emptyList(),
)

/** ISO-8601 with milliseconds, as the catalogue writes times, so they compare as text. */
private val EDIT_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

/**
 * Keeps the phone's library in step with the catalogue. Edits go into the
 * queue and show at once; a sync reads what changed, sends the queue oldest
 * first, and reads again if it sent anything. One sync runs at a time.
 *
 * @param api the catalogue to sync with, or null while none is paired.
 * @param save writes the state durably; called after every change.
 * @param retryLater asks for a sync once a network is available, for edits
 *   left queued when the app may be closed.
 */
class SyncEngine(
    initial: SyncState,
    private val scope: CoroutineScope,
    private val api: suspend () -> ApiClient?,
    private val save: suspend (SyncState) -> Unit,
    private val retryLater: () -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val _state = MutableStateFlow(initial)
    val state: StateFlow<SyncState> = _state.asStateFlow()
    private val _problem = MutableStateFlow(SyncProblem())
    val problem: StateFlow<SyncProblem> = _problem.asStateFlow()
    private val syncing = Mutex()
    private val writing = Mutex()

    private suspend fun update(change: (SyncState) -> SyncState) = writing.withLock {
        val next = change(_state.value)
        if (next == _state.value) return@withLock
        _state.value = next
        save(next)
    }

    /** Now, as the catalogue's clock reads it. */
    fun editTime(): String = EDIT_TIME.format(Instant.ofEpochMilli(now() + _state.value.clockOffsetMs))

    /**
     * Sets a title's status, and its score when [rating] is not null. [ratedAt]
     * and [watchlistedAt] keep earlier dates, as when a removal is undone.
     */
    suspend fun put(
        title: TitleDto,
        status: String,
        rating: Double?,
        ratedAt: String? = null,
        watchlistedAt: String? = null,
    ) = edit(
        PendingEdit(
            id = title.id.lowercase(),
            kind = EditKind.PUT,
            status = status,
            rating = rating,
            ratedAt = ratedAt,
            watchlistedAt = watchlistedAt,
            editedAt = editTime(),
            title = title,
        ),
    )

    suspend fun remove(id: String) = edit(PendingEdit(id.lowercase(), EditKind.DELETE, editedAt = editTime()))

    suspend fun clear() = edit(PendingEdit(CLEAR_ID, EditKind.CLEAR, editedAt = editTime()))

    /** Chooses a shared preference here; the catalogue keeps the newest choice. */
    suspend fun setPreference(key: String, value: String) =
        edit(PendingEdit(preferenceId(key), EditKind.PREFERENCE, status = value, key = key, editedAt = editTime()))

    private suspend fun edit(edit: PendingEdit) {
        update { it.enqueue(edit) }
        scope.launch { sync() }
    }

    suspend fun rememberGenres(names: List<String>) = update { it.copy(genres = names) }

    /**
     * Brings the library up to date and sends queued edits. Returns false when
     * the catalogue could not be reached or refused this phone; queued edits
     * then wait for the next sync.
     */
    suspend fun sync(): Boolean = syncing.withLock {
        val client = api() ?: return@withLock false
        try {
            pull(client)
            if (flush(client)) pull(client)
            _problem.value = _problem.value.copy(error = "")
            true
        } catch (error: CancellationException) {
            throw error
        } catch (error: ApiException) {
            _problem.value = _problem.value.copy(error = error.message ?: "Sync failed.")
            if (_state.value.queue.isNotEmpty()) retryLater()
            false
        } catch (error: Exception) {
            // An answer that is not the catalogue's, such as a proxy's error page.
            _problem.value = _problem.value.copy(error = UNEXPECTED_ANSWER)
            if (_state.value.queue.isNotEmpty()) retryLater()
            false
        }
    }

    private suspend fun pull(client: ApiClient) {
        val delta = client.sync(_state.value.revision)
        val offset = client.clockOffsetMs
        update { state ->
            state.apply(delta, EDIT_TIME.format(Instant.ofEpochMilli(now())))
                .let { if (offset != null) it.copy(clockOffsetMs = offset) else it }
        }
    }

    /** Sends the queue oldest first; true when the catalogue accepted or answered anything. */
    private suspend fun flush(client: ApiClient): Boolean {
        var sent = false
        for (edit in _state.value.queue) {
            try {
                when (edit.kind) {
                    EditKind.PUT -> client.saveLibrary(
                        edit.id, edit.status ?: "watched", edit.rating, edit.ratedAt, edit.editedAt, edit.watchlistedAt,
                    )
                    EditKind.DELETE -> client.removeLibrary(edit.id, edit.editedAt)
                    EditKind.CLEAR -> client.clearLibrary(edit.editedAt)
                    EditKind.PREFERENCE -> client.setPreference(edit.key ?: continue, edit.status ?: continue, edit.editedAt)
                }
            } catch (error: ApiException) {
                when (error.status) {
                    // Another device's later edit stands; the next read shows it.
                    409 -> Unit
                    // The title is not in this catalogue, so the edit can never land.
                    404 -> _problem.value = _problem.value.copy(
                        missingTitles = (_problem.value.missingTitles + (edit.title?.title ?: edit.id)).distinct(),
                    )
                    // The edit is invalid and can never land; say so rather than drop it unseen.
                    400 -> _problem.value = _problem.value.copy(
                        refusedTitles = (_problem.value.refusedTitles + (edit.title?.title ?: edit.id)).distinct(),
                    )
                    else -> throw error
                }
            }
            update { it.settle(edit) }
            sent = true
        }
        return sent
    }

    /**
     * Syncs, then follows the catalogue's sync events until cancelled,
     * syncing whenever another device changes something. Reconnects with a
     * growing pause while the catalogue is out of reach.
     */
    suspend fun follow() {
        var pause = 1_000L
        while (true) {
            try {
                val client = api()
                if (client != null) {
                    sync()
                    client.followSyncEvents { revision ->
                        if (revision != _state.value.revision) sync()
                        pause = 1_000L
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: ApiException) {
                _problem.value = _problem.value.copy(error = error.message ?: "Sync failed.")
            } catch (error: Exception) {
                _problem.value = _problem.value.copy(error = UNEXPECTED_ANSWER)
            }
            delay(pause)
            pause = (pause * 2).coerceAtMost(30_000L)
        }
    }

    /** Forgets titles reported missing once Settings has shown them. */
    fun dismissMissing() {
        _problem.value = _problem.value.copy(missingTitles = emptyList(), refusedTitles = emptyList())
    }

    private companion object {
        const val UNEXPECTED_ANSWER = "The catalogue server sent an answer Rescore could not read."
    }
}
