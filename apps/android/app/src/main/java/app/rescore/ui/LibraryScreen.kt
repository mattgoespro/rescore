package app.rescore.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.domain.RankedMovie
import app.rescore.domain.WatchStatus

@Composable
fun LibraryScreen(model: LibraryViewModel, openTitle: (String) -> Unit, openSettings: () -> Unit, reselect: Int) {
    val list = rememberLazyListState()
    ScrollToTopOn(reselect, list)
    val library by model.library.collectAsStateWithLifecycle()
    val loading by model.loading.collectAsStateWithLifecycle()
    val error by model.error.collectAsStateWithLifecycle()
    val sync by model.sync.collectAsStateWithLifecycle()
    var tab by rememberSaveable { mutableIntStateOf(0) }
    // Each visit shows what the desktop or this phone saved since.
    LaunchedEffect(Unit) { model.refresh() }
    val status = WatchStatus.entries[tab]
    val entries = remember(library, status) {
        library.values
            .filter { it.status == status }
            .sortedWith(
                if (status == WatchStatus.WATCHED)
                    compareByDescending<app.rescore.domain.LibraryEntry> { it.rating ?: 0.0 }.thenByDescending { it.updatedAt }
                else compareByDescending { it.updatedAt },
            )
    }
    Column(Modifier.fillMaxSize()) {
        // Scrolls sideways rather than squeezing the labels at large text sizes.
        PrimaryScrollableTabRow(selectedTabIndex = tab, edgePadding = 0.dp) {
            WatchStatus.entries.forEachIndexed { index, value ->
                val count = library.values.count { it.status == value }
                Tab(selected = tab == index, onClick = { tab = index }, text = { Text("${value.label} ($count)") })
            }
        }
        ErrorText(error)
        SyncLine(sync)
        if (error.isNotEmpty() && library.isEmpty()) {
            Message("Check the catalogue connection in Settings.", action = "Open Settings" to openSettings)
            return@Column
        }
        RefreshBox(loading, model::refresh) {
            LazyColumn(Modifier.fillMaxSize(), state = list) {
                if (!loading && entries.isEmpty()) item {
                    Message(
                        when (status) {
                            WatchStatus.WATCHED -> "Rate titles you have seen to train your ranking."
                            WatchStatus.WATCHLIST -> "Titles you save for later appear here."
                            WatchStatus.SKIPPED -> "Titles you mark as not for you appear here."
                        },
                    )
                }
                items(entries, key = { it.movie.imdbId }) { entry ->
                    MovieRow(RankedMovie(entry.movie), entry) { openTitle(entry.movie.imdbId) }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
            }
        }
    }
}

/** Says when the library is the phone's own copy, ahead of or behind the catalogue. */
@Composable
fun SyncLine(sync: SyncStatus) {
    val text = when {
        sync.error.isNotEmpty() && sync.pending > 0 ->
            "Cannot reach the catalogue server. ${changes(sync.pending)} waiting to sync; your library here is up to date."
        sync.error.isNotEmpty() -> "Cannot reach the catalogue server. Showing your library as last synced."
        sync.pending > 0 -> "Syncing ${changes(sync.pending)}…"
        else -> return
    }
    androidx.compose.material3.Text(
        text,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

fun changes(count: Int): String = if (count == 1) "1 change" else "$count changes"

