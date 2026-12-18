package app.rescore.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.staticCompositionLocalOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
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
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.rescore.domain.LibraryEntry
import app.rescore.domain.MovieSummary
import app.rescore.domain.WatchStatus
import app.rescore.domain.formatRuntime
import app.rescore.domain.jsFixed
import app.rescore.domain.jsNumber
import app.rescore.domain.posterUrl
import coil3.compose.AsyncImage

/** The current catalogue address, for poster URLs. */
val LocalApiUrl = androidx.compose.runtime.staticCompositionLocalOf { "" }

@Composable
fun Poster(movie: MovieSummary, width: Dp, modifier: Modifier = Modifier, size: String = "w342") {
    val shape = RoundedCornerShape(6.dp)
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

fun metaLine(movie: MovieSummary, certification: Boolean = true, rating: Boolean = false): String = listOfNotNull(
    movie.year?.toString(),
    movie.titleKind.singular.takeIf { !movie.isMovie },
    formatRuntime(movie.runtime),
    movie.certification.takeIf { certification },
    starRating(movie).takeIf { rating },
).joinToString(" · ")

/** "★ 7.8"; the title page adds how many voted. */
fun starRating(movie: MovieSummary): String? =
    if (movie.voteCount > 0) "★ ${jsFixed(movie.voteAverage, 1)}" else null

private fun statusIcon(status: WatchStatus): ImageVector = when (status) {
    WatchStatus.WATCHED -> Icons.Rounded.CheckCircle
    WatchStatus.WATCHLIST -> Icons.Rounded.Bookmark
    WatchStatus.SKIPPED -> Icons.Rounded.Block
}

private fun statusText(entry: LibraryEntry): String = when (entry.status) {
    WatchStatus.WATCHED -> entry.rating?.let { "You rated it ${jsNumber(it)}" } ?: "Watched"
    WatchStatus.WATCHLIST -> "On your watchlist"
    WatchStatus.SKIPPED -> "Not for me"
}

/**
 * A title in a list: poster, name, one line of facts, then whatever the
 * screen adds under them ([note]) and at the end ([end]).
 */
@Composable
fun MovieRow(
    movie: MovieSummary,
    modifier: Modifier = Modifier,
    posterWidth: Dp = 64.dp,
    meta: String = metaLine(movie, rating = true),
    note: String? = null,
    noteColor: Color = Color.Unspecified,
    entry: LibraryEntry? = null,
    end: @Composable () -> Unit = {},
) {
    Row(
        modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Poster(movie, posterWidth, size = "w185")
        Column(Modifier.weight(1f)) {
            Text(movie.title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(meta, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (note != null)
                Text(
                    note,
                    modifier = Modifier.padding(top = 4.dp),
                    color = noteColor,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            if (entry != null)
                Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        statusIcon(entry.status),
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(14.dp),
                    )
                    Spacer(Modifier.width(4.dp))
                    Text(statusText(entry), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
        }
        end()
    }
}

/**
 * A title as a poster in a grid. Every card is the same height, so rows line
 * up: one line of title, one of facts, and any status on the poster.
 */
@Composable
fun MovieCard(
    movie: MovieSummary,
    modifier: Modifier = Modifier,
    entry: LibraryEntry? = null,
    badge: @Composable () -> Unit = {},
) {
    Column(modifier.padding(horizontal = 5.dp, vertical = 7.dp)) {
        BoxWithConstraints {
            Poster(movie, maxWidth)
            Box(Modifier.align(Alignment.TopEnd).padding(6.dp)) { badge() }
            if (entry != null)
                Surface(
                    color = MaterialTheme.colorScheme.background.copy(alpha = 0.85f),
                    shape = RoundedCornerShape(6.dp),
                    modifier = Modifier.align(Alignment.BottomStart).padding(6.dp),
                ) {
                    Icon(statusIcon(entry.status), contentDescription = statusText(entry), modifier = Modifier.padding(4.dp).size(16.dp))
                }
        }
        Text(
            movie.title,
            modifier = Modifier.padding(top = 6.dp),
            style = MaterialTheme.typography.titleSmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            listOfNotNull(movie.year?.toString(), starRating(movie)).joinToString(" · "),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
        )
    }
}

/**
 * Short notices at the foot of the app, some with Undo. They run in the app's
 * scope, so one still shows after the screen that raised it has gone.
 */
class Notices(private val host: SnackbarHostState, private val scope: CoroutineScope) {
    fun show(message: String, undo: (() -> Unit)? = null) {
        scope.launch {
            host.currentSnackbarData?.dismiss()
            val result = host.showSnackbar(
                message,
                actionLabel = if (undo != null) "Undo" else null,
                withDismissAction = undo == null,
                duration = SnackbarDuration.Short,
            )
            if (result == SnackbarResult.ActionPerformed) undo?.invoke()
        }
    }
}

val LocalNotices = staticCompositionLocalOf<Notices> { error("No Notices provided") }

/** The match, in the accent; nothing before there are ratings to predict from. */
@Composable
fun MatchBadge(match: Double) {
    if (match <= 0) return
    val percent = jsNumber(Math.round(match).toDouble())
    Surface(
        color = MaterialTheme.colorScheme.primary,
        contentColor = MaterialTheme.colorScheme.onPrimary,
        shape = RoundedCornerShape(6.dp),
        modifier = Modifier.clearAndSetSemantics { contentDescription = "$percent% match for your taste" },
    ) {
        Text(
            "$percent%",
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 1.dp),
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Bold,
        )
    }
}

/** The score the user gave, on the neutral tile that marks what is theirs. */
@Composable
fun YourRating(rating: Double, size: Dp = 44.dp) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        shape = RoundedCornerShape(size / 4.4f),
        modifier = Modifier.defaultMinSize(size, size).clearAndSetSemantics { contentDescription = "You rated it ${jsNumber(rating)}" },
    ) {
        Box(Modifier.padding(horizontal = 6.dp), contentAlignment = Alignment.Center) {
            Text(
                jsNumber(rating),
                style = if (size < 40.dp) MaterialTheme.typography.labelLarge else MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
        }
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
fun ScrollToTopOn(reselect: Int, list: LazyListState) = ScrollToTopOn(reselect) { list.animateScrollToItem(0) }

@Composable
fun ScrollToTopOn(reselect: Int, grid: LazyGridState) = ScrollToTopOn(reselect) { grid.animateScrollToItem(0) }

@Composable
private fun ScrollToTopOn(reselect: Int, scrollToTop: suspend () -> Unit) {
    val seen = remember { mutableIntStateOf(reselect) }
    LaunchedEffect(reselect) {
        if (reselect != seen.intValue) scrollToTop()
        seen.intValue = reselect
    }
}


/**
 * The poster behind its title: blurred and dimmed to the page's colour, so
 * text over it reads in either theme. Before Android 12, which cannot blur,
 * the smallest poster is stretched instead.
 */
@Composable
fun Backdrop(movie: MovieSummary, modifier: Modifier = Modifier, fade: Boolean = false) {
    val page = MaterialTheme.colorScheme.background
    Box(modifier.clipToBounds().background(MaterialTheme.colorScheme.surfaceContainerHigh)) {
        posterUrl(movie.posterPath, LocalApiUrl.current, "w92")?.let { url ->
            AsyncImage(
                model = url,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().scale(1.2f).blur(24.dp),
            )
        }
        Box(Modifier.fillMaxSize().background(page.copy(alpha = 0.66f)))
        if (fade) Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.4f to Color.Transparent, 1f to page)))
    }
}
