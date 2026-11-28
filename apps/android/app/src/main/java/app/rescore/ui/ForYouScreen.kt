package app.rescore.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.AppContainer

@Composable
fun ForYouScreen(
    model: ForYouViewModel,
    app: AppContainer,
    openTitle: (String) -> Unit,
    openSettings: () -> Unit,
    reselect: Int,
) {
    val state by model.state.collectAsStateWithLifecycle()
    val list = rememberLazyListState()
    ScrollToTopOn(reselect, list)
    val library by app.repository.library.collectAsStateWithLifecycle()
    val connection by app.repository.connection.collectAsStateWithLifecycle()
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Ranked for you", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
            IconButton(onClick = model::load) { Icon(Icons.Filled.Refresh, contentDescription = "Refresh") }
        }
        ErrorText(state.error)
        if (!connection.configured) {
            Message("Pair this phone with your Rescore catalogue first.", action = "Open Settings" to openSettings)
            return@Column
        }
        RefreshBox(state.loading, model::load) {
        val result = state.result
        LazyColumn(Modifier.fillMaxSize(), state = list) {
            if (result != null) item {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    val profile = result.profile
                    Text(
                        "${profile.ratedCount} rated · ${profile.watchlistCount} on watchlist · ${profile.skippedCount} skipped",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (!profile.ready)
                        Text(
                            "Rate at least 3 titles to rank by taste; until then these are the most-voted titles.",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    result.insights.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
            items(result?.movies.orEmpty(), key = { it.movie.imdbId }) { ranked ->
                MovieRow(ranked, library[ranked.movie.imdbId]) { openTitle(ranked.movie.imdbId) }
                if (ranked.reasons.isNotEmpty())
                    Text(
                        ranked.reasons.take(2).joinToString(" · ") { "${it.label}: ${it.detail}" },
                        modifier = Modifier.padding(start = 88.dp, end = 16.dp, bottom = 8.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        }
    }
}
