package app.rescore.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.Category
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import app.rescore.domain.ANY
import app.rescore.domain.DiscoverFilters
import app.rescore.domain.FIRST_YEAR
import app.rescore.domain.FilterPage
import app.rescore.domain.Genre
import app.rescore.domain.LanguageOption
import app.rescore.domain.SharedData
import app.rescore.domain.TitleKind
import app.rescore.domain.ageText
import app.rescore.domain.decades
import app.rescore.domain.formatVotes
import app.rescore.domain.genreSentence
import app.rescore.domain.genresText
import app.rescore.domain.hasDecade
import app.rescore.domain.jsNumber
import app.rescore.domain.languagesText
import app.rescore.domain.runtimeText
import app.rescore.domain.tapDecade
import app.rescore.domain.tapGenre
import app.rescore.domain.votesText
import app.rescore.domain.withYears
import app.rescore.domain.yearsText
import java.time.Year
import kotlinx.coroutines.delay

private val RATINGS = listOf(0.0, 6.0, 6.5, 7.0, 7.5, 8.0)
private val VOTES = listOf(0L, 1_000L, 10_000L, 50_000L, 100_000L)
private val RUNTIMES: List<Pair<String, Pair<Int?, Int?>>> = listOf(
    ANY to (null to null),
    "Under 90 min" to (null to 90),
    "90 to 120 min" to (90 to 120),
    "Over 2 hours" to (120 to null),
)

/** The offered steps, with any other value a saved search holds among them. */
private fun <T : Comparable<T>> List<T>.withCurrent(value: T): List<T> = if (value in this) this else (this + value).sorted()

/**
 * The filters, each applied as it is tapped. Opens on the overview, or on one
 * filter's page when its chip was tapped; Back goes to the overview only when
 * the page was reached from there.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FilterSheet(
    start: FilterPage,
    filters: DiscoverFilters,
    genres: List<Genre>,
    shared: SharedData,
    onChange: (DiscoverFilters) -> Unit,
    onReset: () -> Unit,
    onDismiss: () -> Unit,
) {
    var page by rememberSaveable { mutableStateOf(start) }
    val nested = page != start
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !nested),
    ) {
        BackHandler(enabled = nested) { page = start }
        Column(Modifier.imePadding()) {
            Row(
                Modifier.fillMaxWidth().padding(start = if (nested) 4.dp else 16.dp, end = 4.dp, bottom = 4.dp).heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (nested) BackButton { page = start }
                Text(page.title, modifier = Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
                if (page == FilterPage.ALL) QuietAction("Reset", onClick = onReset)
            }
            if (page == FilterPage.LANGUAGES) LanguagePage(filters, shared, onChange)
            else Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(bottom = 20.dp)) {
                when (page) {
                    FilterPage.ALL -> Overview(filters, shared, onChange) { page = it }
                    FilterPage.GENRES -> GenrePage(filters, genres, onChange)
                    FilterPage.YEARS -> YearPage(filters, onChange)
                    FilterPage.RUNTIME -> RuntimePage(filters, onChange)
                    FilterPage.VOTES -> Choices {
                        VOTES.withCurrent(filters.voteCountMin).forEach { votes ->
                            ChoiceChip(
                                if (votes > 0) "${formatVotes(votes)}+" else ANY,
                                filters.voteCountMin == votes,
                                { onChange(filters.copy(voteCountMin = votes)) },
                            )
                        }
                    }
                    FilterPage.AGE -> AgePage(filters, shared, onChange)
                    FilterPage.LANGUAGES -> {}
                }
            }
            if (page == FilterPage.ALL) {
                RowDivider()
                BigButton(
                    "Show titles",
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                    main = true,
                    onClick = onDismiss,
                )
            }
        }
    }
}

@Composable
private fun Choices(content: @Composable () -> Unit) = FlowRow(
    Modifier.fillMaxWidth().padding(horizontal = 16.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
) { content() }

@Composable
private fun Overview(
    filters: DiscoverFilters,
    shared: SharedData,
    onChange: (DiscoverFilters) -> Unit,
    onOpen: (FilterPage) -> Unit,
) {
    Segments(TitleKind.entries, filters.titleKind, { it.label }) { onChange(filters.copy(titleKind = it)) }
    Label("IMDb rating", Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp))
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        RATINGS.withCurrent(filters.ratingMin).forEach { rating ->
            ChoiceChip(
                if (rating > 0) "${jsNumber(rating)}+" else ANY,
                filters.ratingMin == rating,
                { onChange(filters.copy(ratingMin = rating)) },
            )
        }
    }
    Spacer(Modifier.height(12.dp))
    RowGroup(color = MaterialTheme.colorScheme.surfaceContainerHighest) {
        listOf(
            Triple(FilterPage.GENRES, Icons.Rounded.Category, genresText(filters)),
            Triple(FilterPage.YEARS, Icons.Rounded.CalendarMonth, yearsText(filters)),
            Triple(FilterPage.RUNTIME, Icons.Rounded.Schedule, runtimeText(filters)),
            Triple(FilterPage.VOTES, Icons.Rounded.Groups, votesText(filters)),
            Triple(FilterPage.AGE, Icons.Rounded.Shield, ageText(filters, shared) ?: ANY),
            Triple(FilterPage.LANGUAGES, Icons.Rounded.Translate, languagesText(filters, shared)),
        ).forEachIndexed { index, (page, icon, value) ->
            if (index > 0) RowDivider()
            ActionRow(page.title, value, icon) { onOpen(page) }
        }
    }
    Label("Hide", Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp))
    Choices {
        ChoiceChip("Watched", filters.hideWatched, { onChange(filters.copy(hideWatched = !filters.hideWatched)) })
        ChoiceChip("Watchlist", filters.hideWatchlist, { onChange(filters.copy(hideWatchlist = !filters.hideWatchlist)) })
        ChoiceChip("No poster", filters.hideMissingPoster, { onChange(filters.copy(hideMissingPoster = !filters.hideMissingPoster)) })
        ChoiceChip("No synopsis", filters.hideMissingSynopsis, { onChange(filters.copy(hideMissingSynopsis = !filters.hideMissingSynopsis)) })
    }
}

@Composable
private fun AgePage(filters: DiscoverFilters, shared: SharedData, onChange: (DiscoverFilters) -> Unit) = Choices {
    ChoiceChip(ANY, filters.ageRatings.isEmpty(), { onChange(filters.copy(ageRatings = emptySet())) })
    shared.ageRatings.forEach { rating ->
        val on = rating.id in filters.ageRatings
        ChoiceChip(rating.id, on, {
            onChange(filters.copy(ageRatings = if (on) filters.ageRatings - rating.id else filters.ageRatings + rating.id))
        })
    }
}

@Composable
private fun GenrePage(filters: DiscoverFilters, genres: List<Genre>, onChange: (DiscoverFilters) -> Unit) {
    var include by rememberSaveable { mutableStateOf(true) }
    Segments(listOf(true, false), include, { if (it) "Include" else "Exclude" }) { include = it }
    Text(
        genreSentence(filters),
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    if (genres.isEmpty()) Message("The genres have not loaded yet.")
    Choices {
        genres.forEach { genre ->
            val tap = { onChange(filters.tapGenre(genre.name, include)) }
            when (genre.name) {
                in filters.withoutGenres -> ExcludedChip(genre.name, tap)
                in filters.genres -> ChoiceChip(genre.name, selected = true, leading = Icons.Rounded.Check, onClick = tap)
                else -> ChoiceChip(genre.name, selected = false, onClick = tap)
            }
        }
    }
}

/** Red, struck through and marked, so it is not read by colour alone. */
@Composable
private fun ExcludedChip(name: String, onClick: () -> Unit) = FilterChip(
    selected = true,
    onClick = onClick,
    label = { Text(name, textDecoration = TextDecoration.LineThrough) },
    modifier = Modifier.semantics { contentDescription = "$name, excluded" },
    leadingIcon = { Icon(Icons.Rounded.Block, contentDescription = null, modifier = Modifier.size(18.dp)) },
    shape = RoundedCornerShape(10.dp),
    colors = FilterChipDefaults.filterChipColors(
        selectedContainerColor = MaterialTheme.colorScheme.errorContainer,
        selectedLabelColor = MaterialTheme.colorScheme.onErrorContainer,
        selectedLeadingIconColor = MaterialTheme.colorScheme.onErrorContainer,
    ),
)

@Composable
private fun YearPage(filters: DiscoverFilters, onChange: (DiscoverFilters) -> Unit) {
    val thisYear = Year.now().value
    val from = filters.yearMin ?: FIRST_YEAR
    val to = filters.yearMax ?: thisYear
    Choices {
        ChoiceChip(ANY, yearsText(filters, thisYear) == ANY, { onChange(filters.withYears(FIRST_YEAR, thisYear, thisYear)) })
        decades(thisYear).forEach { decade ->
            ChoiceChip(decade.label, filters.hasDecade(decade, thisYear), { onChange(filters.tapDecade(decade, thisYear)) })
        }
    }
    Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        YearStepper("From", from, FIRST_YEAR..to, Modifier.weight(1f)) { onChange(filters.withYears(it, to, thisYear)) }
        YearStepper("To", to, from..thisYear, Modifier.weight(1f)) { onChange(filters.withYears(from, it, thisYear)) }
    }
}

@Composable
private fun YearStepper(label: String, year: Int, range: IntRange, modifier: Modifier = Modifier, onYear: (Int) -> Unit) {
    Surface(modifier, shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainerHighest) {
        Row(Modifier.heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
            StepButton(Icons.Rounded.Remove, "$label: a year earlier", year > range.first) { onYear(year - 1) }
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text("$year", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            }
            StepButton(Icons.Rounded.Add, "$label: a year later", year < range.last) { onYear(year + 1) }
        }
    }
}

/** Steps once for a tap, and keeps stepping while held. */
@Composable
private fun StepButton(icon: ImageVector, label: String, enabled: Boolean, onStep: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val step by rememberUpdatedState(onStep)
    val canStep by rememberUpdatedState(enabled)
    var held by remember { mutableStateOf(false) }
    LaunchedEffect(pressed) {
        if (!pressed) return@LaunchedEffect
        held = false
        delay(400)
        held = true
        while (canStep) {
            step()
            delay(70)
        }
    }
    IconButton(
        // The release that ends a hold is not one more step.
        onClick = { if (held) held = false else onStep() },
        enabled = enabled,
        interactionSource = source,
    ) { Icon(icon, contentDescription = label) }
}

@Composable
private fun RuntimePage(filters: DiscoverFilters, onChange: (DiscoverFilters) -> Unit) = Choices {
    val current = filters.runtimeMin to filters.runtimeMax
    RUNTIMES.forEach { (label, range) ->
        ChoiceChip(label, current == range, { onChange(filters.copy(runtimeMin = range.first, runtimeMax = range.second)) })
    }
    if (RUNTIMES.none { it.second == current }) ChoiceChip(runtimeText(filters), selected = true, onClick = {})
}

/**
 * Languages to show only, and languages to hide. The list holds the hidden
 * ones until a search, or Add, opens it to every language.
 */
@Composable
private fun ColumnScope.LanguagePage(filters: DiscoverFilters, shared: SharedData, onChange: (DiscoverFilters) -> Unit) {
    var search by rememberSaveable { mutableStateOf("") }
    var adding by rememberSaveable { mutableStateOf(false) }
    val hidden = filters.excludeLanguages
    val everyLanguage = remember(shared) { shared.languages.distinctBy { it.name }.sortedBy { it.name } }
    val shown: List<LanguageOption> = when {
        search.isNotBlank() -> shared.searchLanguages(search, 30)
        adding -> everyLanguage
        else -> hidden.map { LanguageOption(it, shared.languageName(it)) }.sortedBy { it.name }
    }
    SearchField(search, { search = it }, "Find a language", Modifier.padding(horizontal = 16.dp))
    LazyColumn(Modifier.weight(1f, fill = false).fillMaxWidth()) {
        item {
            Label("Only show", Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp))
            Choices {
                filters.languages.sortedBy(shared::languageName).forEach { code ->
                    ChoiceChip(
                        shared.languageName(code),
                        selected = true,
                        trailing = Icons.Rounded.Close,
                        onClick = { onChange(filters.copy(languages = filters.languages - code)) },
                    )
                }
                ChoiceChip(
                    if (adding) "Choose below" else "Add",
                    selected = false,
                    leading = if (adding) Icons.Rounded.Close else Icons.Rounded.Add,
                    onClick = { adding = !adding },
                )
            }
            Row(Modifier.padding(start = 16.dp, end = 4.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Label(
                    when {
                        adding -> "Show only titles in"
                        search.isNotBlank() -> "Tap to hide or show"
                        else -> "Hidden: ${hidden.size}"
                    },
                    Modifier.weight(1f),
                )
                if (hidden.isNotEmpty() && !adding && search.isBlank())
                    QuietAction("Show all again") { onChange(filters.copy(excludeLanguages = emptySet())) }
            }
        }
        if (shown.isEmpty()) item {
            Message(if (search.isNotBlank()) "No language matches “${search.trim()}”." else "Find a language to hide its titles.")
        }
        items(shown, key = { it.id }) { language ->
            val isHidden = language.id in hidden
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button) {
                        onChange(
                            when {
                                adding -> filters.copy(languages = filters.languages + language.id, excludeLanguages = hidden - language.id)
                                isHidden -> filters.copy(excludeLanguages = hidden - language.id)
                                else -> filters.copy(excludeLanguages = hidden + language.id, languages = filters.languages - language.id)
                            },
                        )
                        if (adding) {
                            adding = false
                            search = ""
                        }
                    }
                    .heightIn(min = 52.dp)
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(language.name, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                if (!adding) Icon(
                    if (isHidden) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                    contentDescription = if (isHidden) "Hidden" else "Shown",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            RowDivider()
        }
    }
}
