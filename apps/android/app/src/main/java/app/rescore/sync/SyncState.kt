package app.rescore.sync

import app.rescore.generated.LibraryEntryDto
import app.rescore.generated.PreferenceDto
import app.rescore.generated.SyncResponse
import app.rescore.generated.TitleDto
import kotlinx.serialization.Serializable

/*
 * The phone's copy of the library and its queue of edits, as plain data with
 * plain functions, so the sync rules run in JVM tests. SyncEngine owns one of
 * these, persists it after every change, and talks to the catalogue.
 *
 * The catalogue decides conflicts by edit time (newest wins per title, see
 * docs/cataloguing.md, Sync). The phone mirrors what the catalogue holds and
 * shows its own unsent edits on top, so an edit appears at once, online or
 * not, and the catalogue's answer replaces it once sent.
 */

/** Removes every entry edited no later than its time; queued under this id. */
const val CLEAR_ID = "*"

@Serializable
enum class EditKind { PUT, DELETE, CLEAR, PREFERENCE }

/** The queue id of a shared preference's edit. */
fun preferenceId(key: String) = "pref:$key"

/** An edit made on this phone that the catalogue has yet to accept. */
@Serializable
data class PendingEdit(
    /** The title id, or CLEAR_ID. */
    val id: String,
    val kind: EditKind,
    /** For PUT: watched, watchlist or skipped. For PREFERENCE: the value. */
    val status: String? = null,
    /** For PREFERENCE: the preference's key, such as rankingMode. */
    val key: String? = null,
    /** For PUT: the score, or null to keep the one the catalogue holds. */
    val rating: Double? = null,
    /** For PUT: when the score was first given, kept when a removal is undone. */
    val ratedAt: String? = null,
    /** For PUT: when it joined the watchlist, if the catalogue cannot know. */
    val watchlistedAt: String? = null,
    val editedAt: String,
    /** For PUT: the title as last seen, to show it before the catalogue answers. */
    val title: TitleDto? = null,
)

@Serializable
data class SyncState(
    /** The catalogue the mirror came from; another one means starting over. */
    val catalogId: String? = null,
    /** The last catalogue revision the mirror includes. */
    val revision: Long = 0,
    /** What the catalogue holds, by title id. */
    val mirror: Map<String, LibraryEntryDto> = emptyMap(),
    /** Unsent edits, at most one per id, oldest first. */
    val queue: List<PendingEdit> = emptyList(),
    /** Catalogue clock minus phone clock, from the last answer; edit times use it. */
    val clockOffsetMs: Long = 0,
    val lastSyncedAt: String? = null,
    /** Edits dropped because the phone switched to another catalogue. */
    val discarded: Int = 0,
    /** Genre names, for the taste profile while the catalogue is out of reach. */
    val genres: List<String> = emptyList(),
    /** The shared preferences the catalogue holds, by key. */
    val preferences: Map<String, PreferenceDto> = emptyMap(),
)

/** A shared preference as this phone shows it: an unsent choice, or the catalogue's. */
fun SyncState.preference(key: String): String? =
    queue.lastOrNull { it.kind == EditKind.PREFERENCE && it.key == key }?.status ?: preferences[key]?.value

/**
 * Queues an edit. A newer edit of the same title replaces the older one, and
 * a clear drops every edit it would wipe anyway.
 */
fun SyncState.enqueue(edit: PendingEdit): SyncState {
    val kept = if (edit.kind == EditKind.CLEAR) queue.filter { it.kind == EditKind.PREFERENCE || it.editedAt > edit.editedAt }
    else queue.filterNot { it.id == edit.id }
    // The catalogue never sees the replaced edit, which may be what put the
    // title on the watchlist, so this one carries the date.
    val next = if (edit.kind == EditKind.PUT && queue.any { it.id == edit.id && it.kind == EditKind.PUT })
        edit.copy(watchlistedAt = edit.watchlistedAt ?: view()[edit.id]?.watchlistedAt)
    else edit
    return copy(queue = (kept + next).sortedBy { it.editedAt })
}

/** Takes an edit off the queue once the catalogue answered it, unless a newer one replaced it. */
fun SyncState.settle(edit: PendingEdit): SyncState =
    copy(queue = queue.filterNot { it.id == edit.id && it.editedAt == edit.editedAt })

/**
 * Applies what the catalogue says changed. A different catalogue resets the
 * mirror and drops edits meant for the old one.
 */
fun SyncState.apply(delta: SyncResponse, syncedAt: String): SyncState {
    val switched = catalogId != null && catalogId != delta.catalogId
    val base = if (delta.reset || switched) emptyMap() else mirror
    val mirrored = base - delta.deleted.map { it.id }.toSet() +
        delta.library.associateBy { it.title.id.lowercase() }
    val preferenceBase = if (delta.reset || switched) emptyMap() else preferences
    return copy(
        catalogId = delta.catalogId,
        revision = delta.revision,
        mirror = mirrored,
        preferences = preferenceBase + delta.preferences.associateBy { it.key },
        queue = if (switched) emptyList() else queue,
        discarded = discarded + if (switched) queue.size else 0,
        lastSyncedAt = syncedAt,
    )
}

/** The library as this phone shows it: the mirror with unsent edits applied, by title id. */
fun SyncState.view(): Map<String, LibraryEntryDto> {
    val library = mirror.toMutableMap()
    for (edit in queue) when (edit.kind) {
        EditKind.CLEAR -> library.entries.removeAll { it.value.editedAt <= edit.editedAt }
        EditKind.DELETE -> library.remove(edit.id)
        EditKind.PREFERENCE -> Unit
        EditKind.PUT -> {
            val current = library[edit.id]
            val title = current?.title ?: edit.title ?: continue
            val rating = edit.rating ?: current?.personalRating
            library[edit.id] = LibraryEntryDto(
                title = title,
                status = edit.status ?: current?.status ?: "watched",
                personalRating = rating,
                ratedAt = edit.ratedAt
                    ?: if (edit.rating != null && edit.rating != current?.personalRating) edit.editedAt
                    else current?.ratedAt,
                note = current?.note,
                updatedAt = edit.editedAt,
                revision = current?.revision ?: 0,
                editedAt = edit.editedAt,
                watchlistedAt = edit.watchlistedAt
                    ?: if (edit.status == "watchlist" && current?.status != "watchlist") edit.editedAt
                    else current?.watchlistedAt,
            )
        }
    }
    return library
}
