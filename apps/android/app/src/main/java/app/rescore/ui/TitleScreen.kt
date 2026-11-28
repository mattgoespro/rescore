package app.rescore.ui

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.domain.WatchStatus
import app.rescore.domain.imdbUrl
import app.rescore.domain.jsNumber

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun TitleScreen(model: TitleViewModel, showBack: Boolean, onBack: () -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    val entry by model.entry.collectAsStateWithLifecycle()
    val context = LocalContext.current
    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text(state.ranked?.movie?.title ?: "", maxLines = 1, overflow = TextOverflow.Ellipsis) },
            // The scaffold around the screens already keeps clear of the status bar.
            windowInsets = WindowInsets(0),
            navigationIcon = {
                if (showBack)
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back") }
            },
        )
        if (state.loading || state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        ErrorText(state.error)
        val ranked = state.ranked ?: return@Column
        val movie = ranked.movie
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .wrapContentWidth()
                .widthIn(max = CONTENT_MAX_WIDTH)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                Poster(movie, 130.dp, size = "w500")
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(movie.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                    movie.originalTitle?.takeIf { it != movie.title }?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text(metaLine(movie), style = MaterialTheme.typography.bodyMedium)
                    Text(ratingLine(movie), style = MaterialTheme.typography.bodyMedium)
                    if (ranked.match > 0) MatchBadge(ranked.match)
                    StatusMark(entry)
                }
            }

            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                WatchStatus.entries.forEachIndexed { index, status ->
                    SegmentedButton(
                        selected = entry?.status == status,
                        onClick = { if (entry?.status != status) model.setStatus(movie, status) },
                        enabled = !state.busy,
                        shape = SegmentedButtonDefaults.itemShape(index, WatchStatus.entries.size),
                    ) { Text(status.label, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
            }
            Label("Your rating")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                (1..10).forEach { score ->
                    val chosen = entry?.status == WatchStatus.WATCHED && entry?.rating == score.toDouble()
                    // 48dp is the smallest comfortable touch target.
                    val spoken = Modifier.size(48.dp).semantics {
                        contentDescription = "Rate $score out of 10"
                        selected = chosen
                    }
                    if (chosen) FilledTonalButton(onClick = {}, modifier = spoken, contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp)) {
                        Text("$score")
                    } else OutlinedButton(
                        onClick = { model.rate(movie, score) },
                        enabled = !state.busy,
                        modifier = spoken,
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp),
                    ) { Text("$score") }
                }
            }
            if (entry != null) TextButton(onClick = model::remove, enabled = !state.busy) {
                Text("Remove from library", color = MaterialTheme.colorScheme.error)
            }

            if (movie.overview.isNotEmpty()) Text(movie.overview, style = MaterialTheme.typography.bodyMedium)
            if (movie.genreNames.isNotEmpty()) Detail("Genres", movie.genreNames.joinToString(", "))
            if (movie.directorNames.isNotEmpty()) Detail("Directed by", movie.directorNames.joinToString(", "))
            if (movie.castNames.isNotEmpty()) Detail("Cast", movie.castNames.take(12).joinToString(", "))
            if (movie.languages.isNotEmpty()) Detail("Languages", movie.languages.joinToString(", ") { it.uppercase() })

            if (ranked.reasons.isNotEmpty()) {
                Label("Why it scores ${jsNumber(Math.round(ranked.match).toDouble())}%")
                ranked.reasons.forEach { reason ->
                    Text(
                        "${reason.label}: ${reason.detail} (${if (reason.weight > 0) "+" else ""}${jsNumber(reason.weight)})",
                        style = MaterialTheme.typography.bodySmall,
                        color = if (reason.weight >= 0) OkColor else MaterialTheme.colorScheme.error,
                    )
                }
            }
            TextButton(onClick = {
                context.startActivity(Intent(Intent.ACTION_VIEW, imdbUrl(movie.imdbId).toUri()))
            }) {
                Text("Open on IMDb")
                Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.padding(start = 6.dp).size(16.dp))
            }
        }
    }
}

@Composable
private fun Detail(label: String, value: String) {
    Column {
        Label(label)
        Text(value, style = MaterialTheme.typography.bodyMedium)
    }
}
