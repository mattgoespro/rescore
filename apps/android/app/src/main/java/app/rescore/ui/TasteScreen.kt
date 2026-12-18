package app.rescore.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.Remove
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.AppContainer
import app.rescore.domain.LibraryStats
import app.rescore.domain.PATTERN_RATINGS
import app.rescore.domain.formatRuntime
import app.rescore.domain.jsFixed
import app.rescore.domain.libraryStats
import app.rescore.domain.listed

/** How the user rates, and what the ranker has learned from it. */
@Composable
fun TasteScreen(model: ForYouViewModel, app: AppContainer, onBack: () -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    val library by app.repository.library.collectAsStateWithLifecycle()
    val stats = remember(library) { libraryStats(library.values) }
    Column(Modifier.fillMaxSize().belowStatusBar()) {
        ScreenHeader("Your taste", onBack)
        if (state.loading && state.result == null) LinearProgressIndicator(Modifier.fillMaxWidth())
        val average = stats.average
        if (average == null) {
            Message("Rate titles you have seen, and what you like appears here.")
            return@Column
        }
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .wrapContentWidth()
                .widthIn(max = CONTENT_MAX_WIDTH)
                .padding(bottom = 24.dp),
        ) {
            Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    jsFixed(average, 1),
                    modifier = Modifier.alignByBaseline(),
                    style = MaterialTheme.typography.displayMedium,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    "average across ${stats.ratedCount} ${if (stats.ratedCount == 1) "rating" else "ratings"}",
                    modifier = Modifier.alignByBaseline(),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Histogram(stats)

            SectionTitle("Genres you rate highest")
            stats.bestGenres.forEach { genre ->
                Row(
                    Modifier.padding(horizontal = 16.dp, vertical = 7.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(genre.name, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                    Text(
                        "${genre.count} rated",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(jsFixed(genre.average, 1), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Bold)
                }
            }
            Text(
                "Genres with under $PATTERN_RATINGS ratings are left out.",
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            val result = state.result?.takeIf { it.profile.ratedCount > 0 } ?: return@Column
            val profile = result.profile
            val decades = profile.topDecades.filter { it.weight > 0 }.take(2).map { it.name }
            val patterns: List<Triple<ImageVector, String, String?>> = listOfNotNull(
                result.chosen.takeIf { it.isNotEmpty() }?.let { Triple(Icons.Rounded.Add, "You tend to choose ${listed(it, "and")}", null) },
                result.passed.takeIf { it.isNotEmpty() }?.let { Triple(Icons.Rounded.Remove, "You tend to pass on ${listed(it, "and")}", null) },
                decades.takeIf { it.isNotEmpty() }?.let { Triple(Icons.Rounded.History, "You favour the ${listed(it, "and")}", null) },
                profile.topDirectors.firstOrNull()?.takeIf { it.count >= 2 && it.weight > 0 }?.let {
                    Triple(Icons.Rounded.Movie, it.name, "Average ${jsFixed(it.avg, 1)} across ${it.count} titles")
                },
                formatRuntime(profile.runtimeMean)?.let { Triple(Icons.Rounded.Schedule, "Usual length: $it", null) },
            )
            SectionTitle("Patterns")
            RowGroup {
                patterns.forEachIndexed { index, (icon, title, detail) ->
                    if (index > 0) RowDivider()
                    Row(
                        Modifier.heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(icon, contentDescription = null)
                        Column {
                            Text(title, style = MaterialTheme.typography.bodyLarge)
                            if (detail != null)
                                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

/** Ratings by score, 1 to 10. */
@Composable
private fun Histogram(stats: LibraryStats) {
    val tallest = stats.histogram.max().coerceAtLeast(1)
    val spoken = stats.histogram.withIndex().filter { it.value > 0 }.joinToString(", ") { "${it.value} rated ${it.index + 1}" }
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp).clearAndSetSemantics { contentDescription = spoken },
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        stats.histogram.forEachIndexed { index, count ->
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.fillMaxWidth().height(96.dp), contentAlignment = Alignment.BottomCenter) {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .fillMaxHeight(fraction = (count.toFloat() / tallest).coerceAtLeast(0.02f))
                            .background(
                                if (count > 0) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.outlineVariant,
                                RoundedCornerShape(topStart = 3.dp, topEnd = 3.dp),
                            ),
                    )
                }
                Text(
                    "${index + 1}",
                    modifier = Modifier.padding(top = 4.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}
