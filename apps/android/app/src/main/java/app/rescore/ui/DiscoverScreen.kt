package app.rescore.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StarBorder
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.AppContainer
import app.rescore.domain.ActiveFilter
import app.rescore.domain.FilterPage
import app.rescore.domain.RankedMovie
import app.rescore.domain.SavedSearch
import app.rescore.domain.SharedData
import app.rescore.domain.activeFilters
import app.rescore.domain.describe
import app.rescore.domain.hiddenBecause
import app.rescore.domain.matching
import app.rescore.domain.visibleResults
import app.rescore.domain.whyLine

@Composable
fun DiscoverScreen(
    model: DiscoverViewModel,
    app: AppContainer,
    openTitle: (String) -> Unit,
    openSettings: () -> Unit,
    reselect: Int,
) {
    val state by model.state.collectAsStateWithLifecycle()
    val library by app.repository.library.collectAsStateWithLifecycle()
    val genres by model.genres.collectAsStateWithLifecycle()
    val savedSearches by model.savedSearches.collectAsStateWithLifecycle()
    val grid by model.grid.collectAsStateWithLifecycle()
    val notices = LocalNotices.current
    val focus = LocalFocusManager.current
    var sheet by rememberSaveable { mutableStateOf<FilterPage?>(null) }
    var showSaved by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf(state.filters.query) }
    var typing by remember { mutableStateOf(false) }
    val searching = typing || query.isNotEmpty()
    val list = rememberLazyListState()
    val gridState = rememberLazyGridState()
    if (grid) ScrollToTopOn(reselect, gridState) else ScrollToTopOn(reselect, list)
    // A new search starts at the top. Otherwise the list stays on a title both
    // searches share, with the new search's better matches above it out of sight.
    val searchesSeen = remember { state.searches }
    val rescoredSeen = remember { state.rescored }
    var scrolled by remember { mutableStateOf(false) }
    val dragged by (if (grid) gridState.interactionSource else list.interactionSource).collectIsDraggedAsState()
    LaunchedEffect(dragged) { if (dragged) scrolled = true }
    LaunchedEffect(state.searches) { scrolled = false }
    LaunchedEffect(state.searches, state.rescored) {
        if (state.searches == searchesSeen && state.rescored == rescoredSeen) return@LaunchedEffect
        // Matches that came late reorder the page; someone already reading it keeps their place.
        if (scrolled) return@LaunchedEffect
        // Only the view on screen: the other has no layout, and scrolling it waits for one.
        if (grid) gridState.scrollToItem(0) else list.scrollToItem(0)
    }
    // As the library stands now, so a title marked a moment ago leaves at once.
    val results = remember(state.results, library, state.filters) { visibleResults(state.results, library, state.filters) }
    val beyond = if (results.isEmpty()) state.beyond else emptyList()
    val saved = savedSearches.matching(state.filters)

    val nearEnd by remember(grid) {
        derivedStateOf {
            val (last, total) = if (grid) (gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) to gridState.layoutInfo.totalItemsCount
            else (list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) to list.layoutInfo.totalItemsCount
            last >= total - 8
        }
    }
    LaunchedEffect(nearEnd, state.results.size) { if (nearEnd) model.loadMore() }

    fun search(text: String, debounce: Boolean) {
        query = text
        model.update(state.filters.copy(query = text), debounce)
    }

    fun leaveSearch() {
        focus.clearFocus()
        search("", debounce = false)
    }

    fun forget(search: SavedSearch) {
        val index = savedSearches.indexOfFirst { it.id == search.id }
        model.forget(search)
        notices.show("Saved search removed.") { model.restore(search, index) }
    }

    BackHandler(enabled = searching) { leaveSearch() }

    Column(Modifier.fillMaxSize().belowStatusBar()) {
        AnimatedVisibility(!searching) { ScreenHeader("Discover") { SettingsAction(openSettings) } }
        SearchField(
            query = query,
            onQuery = { search(it, debounce = it.isNotEmpty()) },
            placeholder = "Search titles",
            modifier = Modifier
                .padding(start = 16.dp, end = 16.dp, top = if (searching) 8.dp else 0.dp, bottom = 4.dp)
                .onFocusChanged { typing = it.isFocused },
            onBack = if (searching) ({ leaveSearch() }) else null,
        )
        if (beyond.isEmpty()) {
            FilterChips(activeFilters(state.filters, app.shared)) { sheet = it }
            Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                SortButton(app.shared.sortOptions, state.filters.sortBy) { model.update(state.filters.copy(sortBy = it)) }
                Spacer(Modifier.weight(1f))
                IconAction(
                    if (saved != null) Icons.Rounded.Star else Icons.Rounded.StarBorder,
                    if (saved != null) "Saved searches; this one is saved" else "Saved searches",
                ) { showSaved = true }
                GridToggle(grid, model::setGrid)
            }
        }
        ErrorText(state.error)
        RefreshBox(state.loading, { model.search() }) {
            val empty = state.searched && !state.loading && results.isEmpty() && state.error.isEmpty()
            when {
                beyond.isNotEmpty() -> BeyondFilters(
                    titles = beyond,
                    why = { hiddenBecause(it.movie, library[it.movie.imdbId]?.status, state.filters, app.shared) },
                    openTitle = openTitle,
                    onBack = { leaveSearch() },
                )
                empty -> LazyColumn(Modifier.fillMaxSize()) {
                    item {
                        if (query.isNotBlank()) Message("No title matches “${query.trim()}”.", action = "Clear search" to { leaveSearch() })
                        else Message("No titles match these filters.", action = "Reset filters" to model::reset)
                    }
                }
                grid -> LazyVerticalGrid(
                    columns = POSTER_COLUMNS,
                    state = gridState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = POSTER_PADDING,
                ) {
                    gridItems(results, key = { it.movie.imdbId }) { ranked ->
                        MovieCard(
                            ranked.movie,
                            Modifier.clip(RoundedCornerShape(8.dp)).clickable { openTitle(ranked.movie.imdbId) },
                            library[ranked.movie.imdbId],
                        ) { MatchBadge(ranked.match) }
                    }
                    if (state.appending) item(span = { GridItemSpan(maxLineSpan) }) { Appending() }
                }
                else -> LazyColumn(state = list, modifier = Modifier.fillMaxSize()) {
                    items(results, key = { it.movie.imdbId }) { ranked ->
                        MovieRow(
                            ranked.movie,
                            Modifier.clickable { openTitle(ranked.movie.imdbId) },
                            note = whyLine(ranked),
                            entry = library[ranked.movie.imdbId],
                        ) { MatchBadge(ranked.match) }
                    }
                    if (state.appending) item { Appending() }
                }
            }
        }
    }

    sheet?.let { page ->
        FilterSheet(
            start = page,
            filters = state.filters,
            genres = genres,
            shared = app.shared,
            // Waits a moment, so holding a year's button asks once.
            onChange = { model.update(it.copy(query = query), debounce = true) },
            onReset = {
                query = ""
                model.reset()
            },
            onDismiss = { sheet = null },
        )
    }

    if (showSaved) SavedSearchSheet(
        searches = savedSearches,
        current = saved,
        shared = app.shared,
        onSave = {
            showSaved = false
            model.save()
            notices.show("Search saved.")
        },
        onApply = { search ->
            query = search.filters.query
            model.apply(search)
            showSaved = false
        },
        // Closes, so the Undo notice is not hidden behind the sheet.
        onForget = { search ->
            showSaved = false
            forget(search)
        },
        onDismiss = { showSaved = false },
    )
}

@Composable
private fun Appending() {
    Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
}

/** All the filters, then each one at work; a tap changes it. */
@Composable
private fun FilterChips(active: List<ActiveFilter>, onOpen: (FilterPage) -> Unit) {
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        ChoiceChip("Filters", selected = false, leading = Icons.Rounded.Tune, onClick = { onOpen(FilterPage.ALL) })
        active.forEach { filter -> ChoiceChip(filter.label, selected = true, onClick = { onOpen(filter.page) }) }
    }
}

/** What a search by name found where the filters do not look, and why each was left out. */
@Composable
private fun BeyondFilters(
    titles: List<RankedMovie>,
    why: (RankedMovie) -> List<String>,
    openTitle: (String) -> Unit,
    onBack: () -> Unit,
) {
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            Surface(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
            ) {
                Column(Modifier.padding(14.dp)) {
                    Text("No matches in your filters", style = MaterialTheme.typography.titleMedium)
                    Text(
                        "Showing all titles. Your filters are still set.",
                        modifier = Modifier.padding(top = 2.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        items(titles, key = { it.movie.imdbId }) { ranked ->
            val reasons = why(ranked)
            MovieRow(
                ranked.movie,
                Modifier.clickable { openTitle(ranked.movie.imdbId) },
                posterWidth = 56.dp,
                note = if (reasons.isEmpty()) null else "Outside your filters: ${reasons.joinToString(", ")}",
                noteColor = MaterialTheme.colorScheme.onSurfaceVariant,
            ) { MatchBadge(ranked.match) }
        }
        item { BigButton("Back to filtered results", Modifier.fillMaxWidth().padding(16.dp), onClick = onBack) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SavedSearchSheet(
    searches: List<SavedSearch>,
    current: SavedSearch?,
    shared: SharedData,
    onSave: () -> Unit,
    onApply: (SavedSearch) -> Unit,
    onForget: (SavedSearch) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Text("Saved searches", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(horizontal = 16.dp))
        LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
            if (current == null) item {
                BigButton(
                    "Save this search",
                    Modifier.fillMaxWidth().padding(16.dp),
                    main = true,
                    icon = Icons.Rounded.StarBorder,
                    onClick = onSave,
                )
            }
            if (searches.isEmpty()) item { Message("Searches you save appear here, on this phone only.") }
            items(searches, key = { it.id }) { search ->
                val (title, details) = search.describe(shared)
                Row(
                    Modifier.fillMaxWidth().clickable { onApply(search) }.heightIn(min = 64.dp).padding(start = 16.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            if (search.id == current?.id) "$title (this search)" else title,
                            style = MaterialTheme.typography.titleMedium,
                        )
                        Text(details, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    IconAction(Icons.Rounded.Close, "Forget $title") { onForget(search) }
                }
            }
        }
    }
}
