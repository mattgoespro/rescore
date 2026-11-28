package app.rescore.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RangeSlider
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.AppContainer
import app.rescore.domain.DiscoverFilters
import app.rescore.domain.Genre
import app.rescore.domain.SharedData
import app.rescore.domain.TitleKind
import app.rescore.domain.formatVotes
import app.rescore.domain.jsNumber
import java.time.Year
import kotlin.math.roundToInt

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
    val connection by app.repository.connection.collectAsStateWithLifecycle()
    val genres by model.genres.collectAsStateWithLifecycle()
    var showFilters by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf(state.filters.query) }
    val list = rememberLazyListState()
    ScrollToTopOn(reselect, list)

    val nearEnd by remember {
        derivedStateOf {
            val last = list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            last >= list.layoutInfo.totalItemsCount - 8
        }
    }
    LaunchedEffect(nearEnd, state.results.size) { if (nearEnd) model.loadMore() }

    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = {
                    query = it
                    model.update(state.filters.copy(query = it), debounce = true)
                },
                modifier = Modifier.weight(1f),
                singleLine = true,
                placeholder = { Text("Title or tt IMDb ID") },
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = {
                    if (query.isNotEmpty()) IconButton(onClick = {
                        query = ""
                        model.update(state.filters.copy(query = ""))
                    }) { Icon(Icons.Filled.Close, contentDescription = "Clear search") }
                },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            )
            IconButton(onClick = { showFilters = true }) { Icon(Icons.Filled.Tune, contentDescription = "Filters") }
        }
        Text(
            summary(state.filters, app.shared),
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        ErrorText(state.error)
        if (!connection.configured) Message(
            "Pair this phone with your Rescore catalogue to start browsing.",
            action = "Open Settings" to openSettings,
        )
        else RefreshBox(state.loading, { model.search() }) {
            LazyColumn(state = list, modifier = Modifier.fillMaxSize()) {
                if (state.searched && !state.loading && state.results.isEmpty() && state.error.isEmpty()) item {
                    Message("No titles match these filters.", action = "Reset filters" to {
                        query = ""
                        model.reset()
                    })
                }
                items(state.results, key = { it.movie.imdbId }) { ranked ->
                    MovieRow(ranked, library[ranked.movie.imdbId]) { openTitle(ranked.movie.imdbId) }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
                if (state.appending) item {
                    Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                }
            }
        }
    }

    if (showFilters) FilterSheet(
        filters = state.filters,
        genres = genres,
        shared = app.shared,
        onChange = { model.update(it.copy(query = query)) },
        onReset = {
            query = ""
            model.reset()
        },
        onDismiss = { showFilters = false },
    )
}

private fun summary(filters: DiscoverFilters, shared: SharedData): String = listOfNotNull(
    filters.titleKind.label,
    shared.sortOptions.firstOrNull { it.value == filters.sortBy }?.label,
    yearText(filters),
    filters.ratingMin.takeIf { it > 0 }?.let { "${jsNumber(it)}+ rating" },
    filters.voteCountMin.takeIf { it > 0 }?.let { "${formatVotes(it)}+ votes" },
    filters.genres.takeIf { it.isNotEmpty() }?.joinToString(", "),
    "hide watched".takeIf { filters.hideWatched },
).joinToString(" · ")

private fun yearText(filters: DiscoverFilters): String? = when {
    filters.yearMin != null && filters.yearMax != null -> "${filters.yearMin}–${filters.yearMax}"
    filters.yearMin != null -> "${filters.yearMin}+"
    filters.yearMax != null -> "to ${filters.yearMax}"
    else -> null
}

private val VOTE_STEPS = listOf(0L, 100L, 1_000L, 5_000L, 10_000L, 25_000L, 50_000L, 100_000L, 250_000L, 500_000L)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun FilterSheet(
    filters: DiscoverFilters,
    genres: List<Genre>,
    shared: SharedData,
    onChange: (DiscoverFilters) -> Unit,
    onReset: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet) {
        Column(
            // Above the keyboard, so the field being typed in can scroll into view.
            Modifier.imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Filters", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                TextButton(onClick = onReset) { Text("Reset") }
            }
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                TitleKind.entries.forEachIndexed { index, kind ->
                    SegmentedButton(
                        selected = filters.titleKind == kind,
                        onClick = { onChange(filters.copy(titleKind = kind)) },
                        shape = SegmentedButtonDefaults.itemShape(index, TitleKind.entries.size),
                    ) { Text(kind.label) }
                }
            }
            SortField(filters, shared, onChange)

            val thisYear = Year.now().value
            val from = filters.yearMin ?: 1900
            val to = filters.yearMax ?: thisYear
            Label("Years $from–$to")
            RangeSlider(
                value = from.toFloat()..to.toFloat(),
                onValueChange = { range ->
                    val low = range.start.roundToInt()
                    val high = range.endInclusive.roundToInt()
                    onChange(
                        filters.copy(
                            yearMin = low.takeIf { it > 1900 },
                            yearMax = high.takeIf { it < thisYear } ?: thisYear,
                        ),
                    )
                },
                valueRange = 1900f..thisYear.toFloat(),
            )

            Label(if (filters.ratingMin > 0) "IMDb rating ${jsNumber(filters.ratingMin)} or more" else "Any IMDb rating")
            Slider(
                value = filters.ratingMin.toFloat(),
                onValueChange = { onChange(filters.copy(ratingMin = (it * 2).roundToInt() / 2.0)) },
                valueRange = 0f..10f,
                steps = 19,
            )

            val voteIndex = VOTE_STEPS.indexOfLast { it <= filters.voteCountMin }.coerceAtLeast(0)
            Label(if (filters.voteCountMin > 0) "${formatVotes(filters.voteCountMin)} votes or more" else "Any number of votes")
            Slider(
                value = voteIndex.toFloat(),
                onValueChange = { onChange(filters.copy(voteCountMin = VOTE_STEPS[it.roundToInt()])) },
                valueRange = 0f..(VOTE_STEPS.size - 1).toFloat(),
                steps = VOTE_STEPS.size - 2,
            )

            val runFrom = filters.runtimeMin ?: 0
            val runTo = filters.runtimeMax ?: 240
            Label(
                if (filters.runtimeMin == null && filters.runtimeMax == null) "Any runtime"
                else "Runtime ${runFrom}–${if (filters.runtimeMax == null) "240+" else runTo} min",
            )
            RangeSlider(
                value = runFrom.toFloat()..runTo.toFloat(),
                onValueChange = { range ->
                    onChange(
                        filters.copy(
                            runtimeMin = (range.start.roundToInt() / 5 * 5).takeIf { it > 0 },
                            runtimeMax = (range.endInclusive.roundToInt() / 5 * 5).takeIf { it < 240 },
                        ),
                    )
                },
                valueRange = 0f..240f,
            )

            if (genres.isNotEmpty()) {
                Label("Genres: tap to require, tap again to exclude")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    genres.forEach { genre ->
                        val included = genre.name in filters.genres
                        val excluded = genre.name in filters.withoutGenres
                        FilterChip(
                            selected = included || excluded,
                            onClick = {
                                onChange(
                                    when {
                                        included -> filters.copy(
                                            genres = filters.genres - genre.name,
                                            withoutGenres = filters.withoutGenres + genre.name,
                                        )
                                        excluded -> filters.copy(withoutGenres = filters.withoutGenres - genre.name)
                                        else -> filters.copy(genres = filters.genres + genre.name)
                                    },
                                )
                            },
                            label = { Text(if (excluded) "Not ${genre.name}" else genre.name) },
                        )
                    }
                }
            }

            Label("Age rating")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                shared.ageRatings.forEach { rating ->
                    val on = rating.id in filters.ageRatings
                    FilterChip(
                        selected = on,
                        onClick = {
                            onChange(filters.copy(ageRatings = if (on) filters.ageRatings - rating.id else filters.ageRatings + rating.id))
                        },
                        label = { Text(rating.id) },
                    )
                }
            }

            LanguageField("Original language", filters.languages, shared) { onChange(filters.copy(languages = it)) }
            LanguageField("Hide languages", filters.excludeLanguages, shared) { onChange(filters.copy(excludeLanguages = it)) }

            Toggle("Hide watched", filters.hideWatched) { onChange(filters.copy(hideWatched = it)) }
            Toggle("Hide watchlist", filters.hideWatchlist) { onChange(filters.copy(hideWatchlist = it)) }
            Toggle("Hide titles without a poster", filters.hideMissingPoster) { onChange(filters.copy(hideMissingPoster = it)) }
            Toggle("Hide titles without a synopsis", filters.hideMissingSynopsis) { onChange(filters.copy(hideMissingSynopsis = it)) }
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
private fun SortField(filters: DiscoverFilters, shared: SharedData, onChange: (DiscoverFilters) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth()) {
            Text("Sort: " + (shared.sortOptions.firstOrNull { it.value == filters.sortBy }?.label ?: filters.sortBy))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            shared.sortOptions.forEach { option ->
                DropdownMenuItem(text = { Text(option.label) }, onClick = {
                    open = false
                    onChange(filters.copy(sortBy = option.value))
                })
            }
        }
    }
}

/** Chosen languages shown before "Show all"; Discover excludes 68 by default. */
private const val LANGUAGE_PREVIEW = 12

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LanguageField(label: String, chosen: Set<String>, shared: SharedData, onChange: (Set<String>) -> Unit) {
    var search by remember { mutableStateOf("") }
    var expanded by remember { mutableStateOf(false) }
    val sorted = chosen.sortedBy { shared.languageName(it) }
    val shown = if (expanded) sorted else sorted.take(LANGUAGE_PREVIEW)
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Label(if (chosen.isEmpty()) "$label: any" else "$label (${chosen.size})", Modifier.weight(1f))
            if (chosen.isNotEmpty()) TextButton(onClick = { onChange(emptySet()) }) { Text("Clear") }
        }
        if (shown.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            shown.forEach { code ->
                val name = shared.languageName(code)
                InputChip(
                    selected = true,
                    onClick = { onChange(chosen - code) },
                    label = { Text(name) },
                    trailingIcon = { Icon(Icons.Filled.Close, contentDescription = "Remove $name") },
                )
            }
        }
        if (sorted.size > LANGUAGE_PREVIEW)
            TextButton(onClick = { expanded = !expanded }) {
                Text(if (expanded) "Show fewer" else "Show all ${sorted.size}")
            }
        // Matches sit above the field, where the keyboard cannot cover them.
        val matches = shared.searchLanguages(search, 6).filter { it.id !in chosen }
        if (matches.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            matches.forEach { option ->
                AssistChip(
                    onClick = {
                        onChange(chosen + option.id)
                        search = ""
                    },
                    label = { Text(option.name) },
                    leadingIcon = { Icon(Icons.Filled.Add, contentDescription = null) },
                )
            }
        }
        OutlinedTextField(
            value = search,
            onValueChange = { search = it },
            singleLine = true,
            placeholder = { Text("Add a language") },
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text),
        )
    }
}

@Composable
private fun Toggle(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked = checked, onCheckedChange = onChange)
        Text(label)
    }
}

@Composable
fun Label(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier = modifier, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
