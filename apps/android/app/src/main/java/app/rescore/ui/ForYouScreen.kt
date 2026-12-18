package app.rescore.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowDropDown
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.AppContainer
import app.rescore.domain.RankedMovie
import app.rescore.domain.RankingMode
import app.rescore.domain.whyLine

@Composable
fun ForYouScreen(
    model: ForYouViewModel,
    app: AppContainer,
    openTitle: (String) -> Unit,
    openSettings: () -> Unit,
    openTaste: () -> Unit,
    reselect: Int,
) {
    val state by model.state.collectAsStateWithLifecycle()
    val library by app.repository.library.collectAsStateWithLifecycle()
    val connection by app.repository.connection.collectAsStateWithLifecycle()
    val mode by model.rankingMode.collectAsStateWithLifecycle()
    var choosing by rememberSaveable { mutableStateOf(false) }
    val list = rememberLazyListState()
    ScrollToTopOn(reselect, list)

    Column(Modifier.fillMaxSize().belowStatusBar()) {
        ScreenHeader("For you") { SettingsAction(openSettings) }
        if (!connection.configured) {
            Message("Pair this phone with your Rescore catalogue first.", action = "Open Settings" to openSettings)
            return@Column
        }
        Row(
            Modifier.horizontalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ChoiceChip(mode.title, selected = true, trailing = Icons.Rounded.ArrowDropDown, onClick = { choosing = true })
            ChoiceChip("Your taste", selected = false, trailing = Icons.Rounded.ChevronRight, onClick = openTaste)
        }
        ErrorText(state.error)
        RefreshBox(state.loading, model::load) {
            val result = state.result
            val movies = result?.movies.orEmpty()
            val ready = result?.profile?.ready == true
            LazyColumn(Modifier.fillMaxSize(), state = list) {
                if (result != null && !ready) item {
                    Text(
                        "Rate at least 3 titles to rank by taste; until then these are the most-voted titles.",
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                if (ready && movies.isNotEmpty()) item(key = "top") {
                    val top = movies.first()
                    TopPick(top) { openTitle(top.movie.imdbId) }
                }
                if (result != null && !state.loading && movies.isEmpty()) item { Message("Nothing new to rank yet.") }
                items(if (ready) movies.drop(1) else movies, key = { it.movie.imdbId }) { ranked ->
                    MovieRow(
                        ranked.movie,
                        Modifier.clickable { openTitle(ranked.movie.imdbId) },
                        note = whyLine(ranked),
                        entry = library[ranked.movie.imdbId],
                    ) { MatchBadge(ranked.match) }
                }
            }
        }
    }

    if (choosing) RankingSheet(mode, model::setRankingMode) { choosing = false }
}

/** The best match, larger than the rest, over its own poster. */
@Composable
private fun TopPick(ranked: RankedMovie, onOpen: () -> Unit) {
    val movie = ranked.movie
    Box(
        Modifier
            .padding(start = 16.dp, end = 16.dp, bottom = 10.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onOpen),
    ) {
        Backdrop(movie, Modifier.matchParentSize())
        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
            Poster(movie, 150.dp, size = "w342")
            Column(Modifier.weight(1f)) {
                Text("Top pick", style = MaterialTheme.typography.bodyMedium)
                Text(
                    movie.title,
                    modifier = Modifier.padding(top = 8.dp, bottom = 6.dp),
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    metaLine(movie, certification = false, rating = true),
                    modifier = Modifier.padding(bottom = 10.dp),
                    style = MaterialTheme.typography.bodySmall,
                )
                MatchBadge(ranked.match)
            }
        }
    }
}

/** The ways to rank, each with what it does. For you and Settings both open it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RankingSheet(mode: RankingMode, onMode: (RankingMode) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Text(
                "Rank For you by",
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp),
                style = MaterialTheme.typography.titleLarge,
            )
            RankingMode.entries.forEach { option ->
                val on = option == mode
                Row(
                    Modifier
                        .fillMaxWidth()
                        .background(if (on) MaterialTheme.colorScheme.surfaceContainerHighest else Color.Transparent)
                        .selectable(selected = on, role = Role.RadioButton) {
                            onMode(option)
                            onDismiss()
                        }
                        .heightIn(min = 64.dp)
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(option.title, style = MaterialTheme.typography.titleMedium)
                        Text(
                            option.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (on) Icon(Icons.Rounded.Check, contentDescription = null)
                }
            }
        }
    }
}
