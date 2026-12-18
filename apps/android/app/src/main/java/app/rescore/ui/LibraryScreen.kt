package app.rescore.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxState
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.activity.compose.BackHandler
import app.rescore.domain.LibraryEntry
import app.rescore.domain.WatchStatus
import app.rescore.domain.answers
import app.rescore.domain.shelfSorts
import app.rescore.domain.sortShelf

/** The shelves in tab order: what to watch next comes first. */
private val SHELVES = listOf(WatchStatus.WATCHLIST, WatchStatus.WATCHED, WatchStatus.SKIPPED)

@Composable
fun LibraryScreen(model: LibraryViewModel, openTitle: (String) -> Unit, openSettings: () -> Unit, reselect: Int) {
    val library by model.library.collectAsStateWithLifecycle()
    val loading by model.loading.collectAsStateWithLifecycle()
    val error by model.error.collectAsStateWithLifecycle()
    val sync by model.sync.collectAsStateWithLifecycle()
    val matches by model.matches.collectAsStateWithLifecycle()
    val grid by model.grid.collectAsStateWithLifecycle()
    val notices = LocalNotices.current
    var status by rememberSaveable { mutableStateOf(SHELVES.first()) }
    var searching by rememberSaveable { mutableStateOf(false) }
    var search by rememberSaveable { mutableStateOf("") }
    val sortBy by model.sorts.getValue(status).collectAsStateWithLifecycle()
    // Each shelf keeps its own place.
    val lists = SHELVES.map { rememberLazyListState() }
    val grids = SHELVES.map { rememberLazyGridState() }
    val list = lists[SHELVES.indexOf(status)]
    val gridState = grids[SHELVES.indexOf(status)]
    if (grid) ScrollToTopOn(reselect, gridState) else ScrollToTopOn(reselect, list)
    TopOnNewOrder(status, sortBy, search, if (grid) null else list, if (grid) gridState else null)
    // Each visit shows what the desktop or this phone saved since.
    LaunchedEffect(Unit) { model.refresh() }
    val found = remember(library, search) { library.values.filter { it.answers(search) }.groupBy { it.status } }
    val entries = remember(found, status, sortBy, matches) { sortShelf(found[status].orEmpty(), sortBy, matches) }
    // The list holds on to its first title when the order shifts, which at the top
    // would leave a title that Undo brings back above it, out of sight.
    DisposableEffect(entries) {
        if (!list.canScrollBackward) list.requestScrollToItem(0)
        if (!gridState.canScrollBackward) gridState.requestScrollToItem(0)
        onDispose {}
    }

    fun remove(entry: LibraryEntry) {
        model.remove(entry)
        notices.show("Removed ${entry.movie.title}.") { model.restore(entry) }
    }

    fun leaveSearch() {
        searching = false
        search = ""
    }

    BackHandler(enabled = searching) { leaveSearch() }

    Column(Modifier.fillMaxSize().belowStatusBar()) {
        if (searching) {
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { if (search.isEmpty()) focus.requestFocus() }
            SearchField(
                search,
                { search = it },
                "Title, director or cast",
                Modifier.padding(horizontal = 16.dp, vertical = 6.dp).focusRequester(focus),
                onBack = { leaveSearch() },
            )
        } else ScreenHeader("Library") {
            IconAction(Icons.Rounded.Search, "Search your library") { searching = true }
            SettingsAction(openSettings)
        }
        Shelves(status, { found[it].orEmpty().size }) { status = it }
        ErrorText(error)
        SyncLine(sync)
        if (error.isNotEmpty() && library.isEmpty()) {
            Message("Check the catalogue connection in Settings.", action = "Open Settings" to openSettings)
            return@Column
        }
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            SortButton(shelfSorts(status), sortBy) { model.setSort(status, it) }
            Spacer(Modifier.weight(1f))
            GridToggle(grid, model::setGrid)
        }
        RefreshBox(loading, model::refresh) {
            if (entries.isEmpty()) LazyColumn(Modifier.fillMaxSize()) {
                if (!loading) item {
                    Message(
                        if (search.isNotBlank()) "Nothing here matches “${search.trim()}”."
                        else when (status) {
                            WatchStatus.WATCHED -> "Rate titles you have seen to train your ranking."
                            WatchStatus.WATCHLIST -> "Titles you save for later appear here."
                            WatchStatus.SKIPPED -> "Titles you mark as not for you appear here."
                        },
                    )
                }
            }
            else if (grid) LazyVerticalGrid(POSTER_COLUMNS, Modifier.fillMaxSize(), gridState, POSTER_PADDING) {
                gridItems(entries, key = { it.movie.imdbId }) { entry ->
                    Removable(entry, { openTitle(entry.movie.imdbId) }, { remove(entry) }, RoundedCornerShape(8.dp)) { modifier ->
                        MovieCard(entry.movie, modifier) { OwnScore(entry, matches[entry.movie.imdbId], 32.dp) }
                    }
                }
            }
            else LazyColumn(Modifier.fillMaxSize(), state = list) {
                items(entries, key = { it.movie.imdbId }) { entry ->
                    SwipeToRemove({ remove(entry) }) {
                        Removable(entry, { openTitle(entry.movie.imdbId) }, { remove(entry) }) { modifier ->
                            MovieRow(entry.movie, modifier, posterWidth = 48.dp, meta = metaLine(entry.movie)) {
                                OwnScore(entry, matches[entry.movie.imdbId], 44.dp)
                            }
                        }
                    }
                }
            }
        }
    }
}

/** The tabs, each with how many it holds. Scrolls sideways rather than squeezing them at large text sizes. */
@Composable
private fun Shelves(status: WatchStatus, count: (WatchStatus) -> Int, onStatus: (WatchStatus) -> Unit) {
    val ink = MaterialTheme.colorScheme.onBackground
    val index = SHELVES.indexOf(status)
    PrimaryScrollableTabRow(
        selectedTabIndex = index,
        edgePadding = 4.dp,
        containerColor = MaterialTheme.colorScheme.background,
        contentColor = ink,
        minTabWidth = 72.dp,
        indicator = {
            TabRowDefaults.PrimaryIndicator(Modifier.tabIndicatorOffset(index, matchContentSize = true), width = Dp.Unspecified, color = ink)
        },
    ) {
        SHELVES.forEach { shelf ->
            Tab(
                selected = shelf == status,
                onClick = { onStatus(shelf) },
                selectedContentColor = ink,
                unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                text = {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            shelf.label,
                            modifier = Modifier.alignByBaseline(),
                            fontWeight = if (shelf == status) FontWeight.Bold else FontWeight.Medium,
                        )
                        Text(
                            "${count(shelf)}",
                            modifier = Modifier.alignByBaseline(),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
            )
        }
    }
}

/** Starts at the top when a shelf's order or the search changes, not when the shelf does. */
@Composable
private fun TopOnNewOrder(status: WatchStatus, sortBy: String, search: String, list: LazyListState?, grid: LazyGridState?) {
    val seen = remember { mutableStateMapOf<WatchStatus, String>() }
    LaunchedEffect(status, sortBy, search) {
        val order = "$sortBy $search"
        if (seen.put(status, order).let { it != null && it != order }) {
            list?.scrollToItem(0)
            grid?.scrollToItem(0)
        }
    }
}

/** What a shelf shows at a title's end: the user's score once watched, the match while it waits. */
@Composable
private fun OwnScore(entry: LibraryEntry, match: Double?, size: Dp) {
    when (entry.status) {
        WatchStatus.WATCHED -> entry.rating?.let { YourRating(it, size) }
        WatchStatus.WATCHLIST -> MatchBadge(match ?: 0.0)
        WatchStatus.SKIPPED -> {}
    }
}

/** Opens on a tap, and offers to remove the title on a long press. */
@Composable
private fun Removable(
    entry: LibraryEntry,
    onOpen: () -> Unit,
    onRemove: () -> Unit,
    shape: RoundedCornerShape = RoundedCornerShape(0.dp),
    content: @Composable (Modifier) -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    Box {
        content(
            Modifier.clip(shape).combinedClickable(
                onClick = onOpen,
                onLongClickLabel = "Remove ${entry.movie.title}",
                onLongClick = { menu = true },
            ),
        )
        Menu(menu, { menu = false }) {
            DropdownMenuItem(
                text = { Text("Remove from library") },
                leadingIcon = { Icon(Icons.Rounded.Delete, contentDescription = null) },
                onClick = {
                    menu = false
                    onRemove()
                },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SwipeToRemove(onRemove: () -> Unit, content: @Composable () -> Unit) {
    // Not saved with the list: Undo brings the same title back, and it must not return swiped away.
    val state = remember { SwipeToDismissBoxState(SwipeToDismissBoxValue.Settled) { width -> width * 0.4f } }
    SwipeToDismissBox(
        state = state,
        enableDismissFromStartToEnd = false,
        onDismiss = { onRemove() },
        backgroundContent = {
            if (state.dismissDirection == SwipeToDismissBoxValue.EndToStart) Column(
                Modifier.fillMaxSize().background(MaterialTheme.colorScheme.errorContainer).padding(end = 24.dp),
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.Center,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    val ink = MaterialTheme.colorScheme.onErrorContainer
                    Icon(Icons.Rounded.Delete, contentDescription = null, tint = ink)
                    Text("Remove", style = MaterialTheme.typography.labelMedium, color = ink)
                }
            }
        },
    ) {
        Box(Modifier.background(MaterialTheme.colorScheme.background)) { content() }
    }
}

/** Says when the library is the phone's own copy, ahead of or behind the catalogue. */
@Composable
private fun SyncLine(sync: SyncStatus) {
    val text = when {
        sync.error.isNotEmpty() && sync.pending > 0 ->
            "Cannot reach the catalogue server. ${changes(sync.pending)} waiting to sync; your library here is up to date."
        sync.error.isNotEmpty() -> "Cannot reach the catalogue server. Showing your library as last synced."
        sync.pending > 0 -> "Syncing ${changes(sync.pending)}…"
        else -> return
    }
    Text(
        text,
        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

fun changes(count: Int): String = if (count == 1) "1 change" else "$count changes"
