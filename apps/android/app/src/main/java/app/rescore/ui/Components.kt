package app.rescore.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.Block
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.rescore.domain.LibraryEntry
import app.rescore.domain.MovieSummary
import app.rescore.domain.RankedMovie
import app.rescore.domain.WatchStatus
import app.rescore.domain.formatRuntime
import app.rescore.domain.formatVotes
import app.rescore.domain.jsFixed
import app.rescore.domain.jsNumber
import app.rescore.domain.posterUrl
import coil3.compose.AsyncImage

/** The current catalogue address, for poster URLs. */
val LocalApiUrl = androidx.compose.runtime.staticCompositionLocalOf { "" }

@Composable
fun Poster(movie: MovieSummary, width: Dp, modifier: Modifier = Modifier, size: String = "w342") {
    val shape = RoundedCornerShape(4.dp)
    Box(
        modifier
            .width(width)
            .height(width * 1.5f)
            .clip(shape)
            .background(MaterialTheme.colorScheme.surfaceVariant),
        contentAlignment = Alignment.Center,
    ) {
        val url = posterUrl(movie.posterPath, LocalApiUrl.current, size)
        if (url != null) {
            AsyncImage(
                model = url,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            Text(
                movie.title.take(1),
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

fun metaLine(movie: MovieSummary): String = listOfNotNull(
    movie.year?.toString(),
    movie.titleKind.singular.takeIf { !movie.isMovie },
    formatRuntime(movie.runtime),
    movie.certification,
).joinToString(" · ")

fun ratingLine(movie: MovieSummary): String =
    if (movie.voteCount > 0) "★ ${jsFixed(movie.voteAverage, 1)} (${formatVotes(movie.voteCount)})" else "No IMDb rating"

@Composable
fun StatusMark(entry: LibraryEntry?) {
    if (entry == null) return
    val (icon, label) = when (entry.status) {
        WatchStatus.WATCHED -> Icons.Filled.CheckCircle to (entry.rating?.let { "Rated ${jsNumber(it)}" } ?: "Watched")
        WatchStatus.WATCHLIST -> Icons.Filled.Bookmark to "Watchlist"
        WatchStatus.SKIPPED -> Icons.Filled.Block to "Not for me"
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(14.dp))
        Spacer(Modifier.width(4.dp))
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
    }
}

@Composable
fun MovieRow(ranked: RankedMovie, entry: LibraryEntry?, onOpen: () -> Unit) {
    val movie = ranked.movie
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Poster(movie, 60.dp, size = "w185")
        Column(Modifier.weight(1f)) {
            Text(
                movie.title,
                style = MaterialTheme.typography.titleMedium,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(metaLine(movie), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(ratingLine(movie), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (movie.genreNames.isNotEmpty())
                Text(
                    movie.genreNames.joinToString(", "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            StatusMark(entry)
        }
        if (ranked.match > 0) MatchBadge(ranked.match)
    }
}

@Composable
fun MatchBadge(match: Double) {
    val percent = jsNumber(Math.round(match).toDouble())
    Surface(
        color = MaterialTheme.colorScheme.secondaryContainer,
        shape = RoundedCornerShape(4.dp),
        modifier = Modifier.clearAndSetSemantics { contentDescription = "$percent% match for your taste" },
    ) {
        Text(
            "$percent%",
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.primary,
        )
    }
}

@Composable
fun Message(text: String, modifier: Modifier = Modifier, action: Pair<String, () -> Unit>? = null) {
    Column(
        modifier.fillMaxWidth().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (action != null) Button(onClick = action.second) { Text(action.first) }
    }
}

@Composable
fun ErrorText(text: String, modifier: Modifier = Modifier) {
    if (text.isEmpty()) return
    Text(
        text,
        modifier = modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/**
 * Pull-to-refresh around a list. A load the user pulled for shows the pull
 * spinner; any other load shows the thin bar along the top. The content must
 * scroll (a LazyColumn), even when it holds only a message.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RefreshBox(loading: Boolean, onRefresh: () -> Unit, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    var pulled by remember { mutableStateOf(false) }
    LaunchedEffect(loading) { if (!loading) pulled = false }
    PullToRefreshBox(
        isRefreshing = pulled && loading,
        onRefresh = {
            pulled = true
            onRefresh()
        },
        modifier = modifier.fillMaxSize(),
    ) {
        content()
        if (loading && !pulled) LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}

/** Scrolls [list] back to its top each time [reselect] grows: the tab was tapped again. */
@Composable
fun ScrollToTopOn(reselect: Int, list: LazyListState) {
    val seen = remember { mutableIntStateOf(reselect) }
    LaunchedEffect(reselect) {
        if (reselect != seen.intValue) list.animateScrollToItem(0)
        seen.intValue = reselect
    }
}

