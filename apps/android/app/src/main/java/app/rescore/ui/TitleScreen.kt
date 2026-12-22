package app.rescore.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.ArrowDropDown
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkAdd
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.domain.LibraryEntry
import app.rescore.domain.MovieSummary
import app.rescore.domain.RankedMovie
import app.rescore.domain.SharedData
import app.rescore.domain.WatchStatus
import app.rescore.domain.formatVotes
import app.rescore.domain.imdbUrl
import app.rescore.domain.jsFixed
import app.rescore.domain.jsNumber
import app.rescore.domain.plain
import app.rescore.generated.TitleReview
import app.rescore.generated.TitleReviews
import kotlin.math.abs

@Composable
fun TitleScreen(model: TitleViewModel, showBack: Boolean, onBack: () -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    val entry by model.entry.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val notices = LocalNotices.current
    val ranked = state.ranked
    val scroll = rememberScrollState()
    // Clear over the poster, solid once the page has scrolled under it.
    val barShown = with(LocalDensity.current) { (scroll.value / 160.dp.toPx()).coerceIn(0f, 1f) }
    Box(Modifier.fillMaxSize()) {
        if (ranked != null) Column(Modifier.fillMaxWidth().verticalScroll(scroll)) {
            Hero(ranked.movie)
            Column(Modifier.fillMaxWidth().wrapContentWidth().widthIn(max = CONTENT_MAX_WIDTH).padding(bottom = 24.dp)) {
                ErrorText(state.error)
                YourTitle(
                    ranked = ranked,
                    entry = entry,
                    busy = state.busy,
                    onStatus = { model.setStatus(ranked.movie, it) },
                    onRate = { model.rate(ranked.movie, it) },
                    onRemove = { removed ->
                        model.remove()
                        notices.show("Removed ${ranked.movie.title}.") { model.restore(removed) }
                    },
                )
                About(ranked.movie)
                Why(ranked)
                Reviews(state.reviews, state.reviewsError, onRetry = model::loadReviews) { url ->
                    context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
                }
            }
        }
        // Stays put while the page scrolls under it.
        Column(Modifier.background(MaterialTheme.colorScheme.background.copy(alpha = barShown)).belowStatusBar()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (showBack) FloatingAction(Icons.AutoMirrored.Rounded.ArrowBack, "Back", onBack)
                Text(
                    ranked?.movie?.title.orEmpty(),
                    // The heading below already says it; this one is for the eye, once that is out of sight.
                    modifier = Modifier.weight(1f).padding(horizontal = 8.dp).alpha(barShown).clearAndSetSemantics {},
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (ranked != null) FloatingAction(Icons.AutoMirrored.Rounded.OpenInNew, "Open on IMDb") {
                    context.startActivity(Intent(Intent.ACTION_VIEW, imdbUrl(ranked.movie.imdbId).toUri()))
                }
            }
            if (state.loading || state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (ranked == null) ErrorText(state.error)
        }
    }
}

/** A button over a poster or scrolled text, on a patch of the page's colour so it always reads. */
@Composable
private fun FloatingAction(icon: ImageVector, label: String, onClick: () -> Unit) = IconButton(
    onClick = onClick,
    colors = IconButtonDefaults.iconButtonColors(containerColor = MaterialTheme.colorScheme.background.copy(alpha = 0.7f)),
) { Icon(icon, contentDescription = label) }

@Composable
private fun Hero(movie: MovieSummary) {
    Box(Modifier.fillMaxWidth()) {
        Backdrop(movie, Modifier.matchParentSize(), fade = true)
        Row(
            Modifier
                .fillMaxWidth()
                .wrapContentWidth()
                .widthIn(max = CONTENT_MAX_WIDTH)
                .fillMaxWidth()
                .belowStatusBar()
                .padding(start = 16.dp, end = 16.dp, top = 60.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            Poster(movie, 124.dp, size = "w500")
            Column(Modifier.weight(1f).padding(bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    movie.title,
                    modifier = Modifier.padding(bottom = 3.dp).semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall,
                )
                movie.originalTitle?.takeIf { it != movie.title }?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                Text(metaLine(movie), style = MaterialTheme.typography.bodyLarge)
                if (movie.genreNames.isNotEmpty())
                    Text(movie.genreNames.joinToString(", "), style = MaterialTheme.typography.bodySmall)
                if (movie.directorNames.isNotEmpty())
                    Text(movie.directorNames.joinToString(", "), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

/** The three scores, then what the user has done with the title, or can do. */
@Composable
private fun YourTitle(
    ranked: RankedMovie,
    entry: LibraryEntry?,
    busy: Boolean,
    onStatus: (WatchStatus) -> Unit,
    onRate: (Int) -> Unit,
    onRemove: (LibraryEntry) -> Unit,
) {
    val movie = ranked.movie
    // Opened by Rate, for a title not marked watched yet.
    var rating by rememberSaveable(movie.imdbId) { mutableStateOf(false) }
    val watched = entry?.status == WatchStatus.WATCHED
    Row(Modifier.padding(horizontal = 16.dp, vertical = 14.dp).height(IntrinsicSize.Min)) {
        Figure(
            if (ranked.match > 0) "${jsNumber(Math.round(ranked.match).toDouble())}%" else "–",
            "Your match",
            if (ranked.match > 0) MaterialTheme.colorScheme.primary else Color.Unspecified,
        )
        VerticalDivider()
        Figure(
            if (movie.voteCount > 0) jsFixed(movie.voteAverage, 1) else "–",
            if (movie.voteCount > 0) "IMDb, ${formatVotes(movie.voteCount)} votes" else "IMDb",
        )
        VerticalDivider()
        val own = entry?.rating?.takeIf { watched }
        Figure(own?.let(::jsNumber) ?: "Rate", "Your rating", onClick = if (watched) null else ({ rating = !rating }))
    }
    if (entry == null) Row(Modifier.padding(horizontal = 16.dp).height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val each = Modifier.weight(1f).fillMaxHeight()
        BigButton("Watchlist", each, main = true, icon = Icons.Rounded.BookmarkAdd, enabled = !busy) { onStatus(WatchStatus.WATCHLIST) }
        BigButton("Watched", each, icon = Icons.Rounded.Check, enabled = !busy) { onStatus(WatchStatus.WATCHED) }
        BigButton("Not for me", each, icon = Icons.Rounded.Block, enabled = !busy) { onStatus(WatchStatus.SKIPPED) }
    }
    if (entry != null || rating) Surface(
        Modifier.padding(horizontal = 16.dp).padding(top = if (entry == null) 12.dp else 0.dp).fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Column(Modifier.padding(16.dp)) {
            if (entry != null) StatusRow(entry, busy, onStatus, onRemove)
            if (watched || rating) {
                Text(
                    entry?.rating?.takeIf { watched }?.let { "Your rating: ${jsNumber(it)}" }
                        ?: if (watched) "Not rated yet" else "Rating it marks it watched",
                    modifier = Modifier.padding(top = if (entry != null) 8.dp else 0.dp, bottom = 8.dp),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                RatingGrid(entry?.rating?.takeIf { watched }, !busy) {
                    rating = false
                    onRate(it)
                }
            }
        }
    }
}

@Composable
private fun RowScope.Figure(value: String, label: String, color: Color = Color.Unspecified, onClick: (() -> Unit)? = null) {
    Column(
        Modifier
            .weight(1f)
            .clip(RoundedCornerShape(8.dp))
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .heightIn(min = 48.dp)
            .padding(horizontal = 4.dp)
            .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(value, style = MaterialTheme.typography.titleLarge, color = color)
        Text(
            label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
}

/** Where the title stands, and a menu to move or remove it. */
@Composable
private fun StatusRow(entry: LibraryEntry, busy: Boolean, onStatus: (WatchStatus) -> Unit, onRemove: (LibraryEntry) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(
            when (entry.status) {
                WatchStatus.WATCHED -> Icons.Rounded.CheckCircle
                WatchStatus.WATCHLIST -> Icons.Rounded.Bookmark
                WatchStatus.SKIPPED -> Icons.Rounded.Block
            },
            contentDescription = null,
        )
        Text(
            if (entry.status == WatchStatus.WATCHLIST) "On your watchlist" else entry.status.label,
            modifier = Modifier.weight(1f).padding(start = 12.dp),
            style = MaterialTheme.typography.titleMedium,
        )
        Box {
            Row(
                Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(enabled = !busy, role = Role.DropdownList) { open = true }
                    .heightIn(min = 48.dp)
                    .padding(start = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Change", style = MaterialTheme.typography.labelLarge)
                Icon(Icons.Rounded.ArrowDropDown, contentDescription = null)
            }
            Menu(open, { open = false }) {
                WatchStatus.entries.filter { it != entry.status }.forEach { status ->
                    val (label, icon) = when (status) {
                        WatchStatus.WATCHED -> "Mark as watched" to Icons.Rounded.Check
                        WatchStatus.WATCHLIST -> "Move to watchlist" to Icons.Rounded.Bookmark
                        WatchStatus.SKIPPED -> "Not for me" to Icons.Rounded.Block
                    }
                    DropdownMenuItem(
                        text = { Text(label) },
                        leadingIcon = { Icon(icon, contentDescription = null) },
                        onClick = {
                            open = false
                            onStatus(status)
                        },
                    )
                }
                DropdownMenuItem(
                    text = {
                        Column {
                            Text("Remove from library")
                            Text(
                                "You can undo this",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    },
                    leadingIcon = { Icon(Icons.Rounded.Delete, contentDescription = null) },
                    onClick = {
                        open = false
                        onRemove(entry)
                    },
                )
            }
        }
    }
}

/** 1 to 10 in two rows of five, each a full touch target. */
@Composable
private fun RatingGrid(rating: Double?, enabled: Boolean, onRate: (Int) -> Unit) {
    Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        (1..10).chunked(5).forEach { scores ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                scores.forEach { score ->
                    val on = rating == score.toDouble()
                    Box(
                        Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(
                                if (on) MaterialTheme.colorScheme.onBackground else MaterialTheme.colorScheme.surfaceContainerHighest,
                            )
                            .selectable(selected = on, enabled = enabled, role = Role.RadioButton) { if (!on) onRate(score) }
                            .semantics { contentDescription = "Rate $score out of 10" },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            "$score",
                            style = MaterialTheme.typography.titleMedium,
                            color = if (on) MaterialTheme.colorScheme.background else MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun About(movie: MovieSummary) {
    if (movie.overview.isNotEmpty()) {
        var whole by rememberSaveable(movie.imdbId) { mutableStateOf(false) }
        var cut by remember(movie.imdbId) { mutableStateOf(false) }
        Text(
            movie.overview,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp),
            style = MaterialTheme.typography.bodyLarge,
            maxLines = if (whole) Int.MAX_VALUE else 4,
            overflow = TextOverflow.Ellipsis,
            onTextLayout = { if (!whole) cut = it.hasVisualOverflow },
        )
        if (cut) QuietAction(if (whole) "Read less" else "Read more", Modifier.padding(start = 4.dp)) { whole = !whole }
    }
    if (movie.castNames.isNotEmpty()) Detail("Cast", movie.castNames.take(12).joinToString(", "))
    if (movie.languages.isNotEmpty()) {
        val shared = remember { SharedData.generated() }
        Detail("Languages", movie.languages.joinToString(", ", transform = shared::languageName))
    }
}

@Composable
private fun Detail(label: String, value: String) {
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Label(label)
        Text(value, style = MaterialTheme.typography.bodyLarge)
    }
}

/** What moved the match, each in words with a bar for how far and which way. */
@Composable
private fun Why(ranked: RankedMovie) {
    if (ranked.reasons.isEmpty()) return
    SectionTitle("Why ${jsNumber(Math.round(ranked.match).toDouble())}%", Modifier.padding(top = 4.dp))
    val predicted = ranked.predicted
    val interest = ranked.interest
    if (predicted != null && interest != null)
        Text(
            "You would rate it about ${jsFixed(predicted, 1)}, and there is a ${Math.round(interest)}% chance you would pick it.",
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    val strongest = ranked.reasons.maxOf { abs(it.weight) }
    ranked.reasons.forEach { reason ->
        val (text, detail) = reason.plain()
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).semantics(mergeDescendants = true) {},
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1.4f)) {
                Text(text, style = MaterialTheme.typography.bodyMedium)
                if (detail.isNotEmpty())
                    Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            WeightBar(
                (reason.weight / strongest).toFloat(),
                Modifier.weight(1f).semantics { contentDescription = if (reason.weight > 0) "Raises the match" else "Lowers the match" },
            )
        }
    }
    Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Spacer(Modifier.weight(1.4f))
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.SpaceBetween) {
            listOf("Lowers", "Raises").forEach {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

/** Reviews shown before "Show more". */
private const val FIRST_REVIEWS = 5

/** What TMDb users say, beside the IMDb score; loaded after the rest of the page. */
@Composable
private fun Reviews(reviews: TitleReviews?, error: String, onRetry: () -> Unit, onOpen: (String) -> Unit) {
    SectionTitle("Reviews", Modifier.padding(top = 4.dp))
    if (reviews == null) {
        if (error.isEmpty()) {
            Text(
                "Loading TMDb reviews…",
                modifier = Modifier.padding(horizontal = 16.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            ErrorText(error)
            QuietAction("Try again", Modifier.padding(start = 4.dp), onClick = onRetry)
        }
        return
    }
    val tmdbUrl = reviews.tmdbUrl
    val summary = if (tmdbUrl == null) "TMDb has no record of this title." else listOfNotNull(
        reviews.tmdbRating?.let { "TMDb ${jsFixed(it, 1)} from ${formatVotes(reviews.tmdbVotes ?: 0L)} ${if (reviews.tmdbVotes == 1L) "vote" else "votes"}" },
        if (reviews.totalReviews == 1L) "1 review" else "${reviews.totalReviews} reviews",
        if (reviews.totalReviews > reviews.reviews.size) "${reviews.reviews.size} shown" else null,
    ).joinToString(" · ")
    Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            summary,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (tmdbUrl != null) IconButton(onClick = { onOpen(tmdbUrl) }) {
            Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = "Open reviews on TMDb")
        }
    }
    var all by rememberSaveable(reviews.id) { mutableStateOf(false) }
    val shown = if (all) reviews.reviews else reviews.reviews.take(FIRST_REVIEWS)
    shown.forEach { review -> ReviewCard(review, onOpen) }
    val hidden = reviews.reviews.size - shown.size
    if (hidden > 0) QuietAction("Show $hidden more", Modifier.padding(start = 4.dp)) { all = true }
}

@Composable
private fun ReviewCard(review: TitleReview, onOpen: (String) -> Unit) {
    var whole by rememberSaveable(review.url, review.createdAt) { mutableStateOf(false) }
    var cut by remember(review.url, review.createdAt) { mutableStateOf(false) }
    val date = runCatching {
        java.time.format.DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM)
            .format(java.time.OffsetDateTime.parse(review.createdAt))
    }.getOrNull()
    val card = MaterialTheme.colorScheme.surfaceContainerLow
    val edge = MaterialTheme.colorScheme.outlineVariant
    val shape = RoundedCornerShape(8.dp)
    // As IMDb lays a review out: the score and text in a card whose tail points down at the author.
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth()) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(card)
                .border(1.dp, edge, shape)
                .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = if (cut) 0.dp else 12.dp),
        ) {
            val scored = review.rating != null
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                val tint = if (scored) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant
                Icon(Icons.Rounded.Star, contentDescription = null, modifier = Modifier.size(16.dp), tint = tint)
                Text(
                    review.rating?.let { "${jsNumber(it)}/10" } ?: "No score",
                    style = MaterialTheme.typography.bodyMedium,
                    color = tint,
                )
            }
            Text(
                review.content,
                modifier = Modifier
                    .padding(top = 8.dp, end = 8.dp)
                    .then(if (cut && !whole) Modifier.fadeOut() else Modifier),
                style = MaterialTheme.typography.bodyMedium,
                maxLines = if (whole) Int.MAX_VALUE else 6,
                overflow = TextOverflow.Clip,
                onTextLayout = { if (!whole) cut = it.hasVisualOverflow },
            )
            if (cut) QuietAction(if (whole) "Read less" else "Read all", Modifier.offset(x = (-12).dp)) { whole = !whole }
        }
        // The tail, overlapping the card's bottom edge so its border opens into it.
        Box(
            Modifier
                .padding(start = 18.dp)
                .offset(y = (-1).dp)
                .size(width = 14.dp, height = 8.dp)
                .drawBehind {
                    val tail = Path().apply {
                        moveTo(0f, 0f)
                        lineTo(size.width / 2, size.height)
                        lineTo(size.width, 0f)
                    }
                    drawPath(tail, card)
                    drawPath(tail, edge, style = Stroke(width = 1.dp.toPx()))
                    drawLine(card, Offset(1.dp.toPx(), 0f), Offset(size.width - 1.dp.toPx(), 0f), strokeWidth = 1.dp.toPx())
                },
        )
        Row(Modifier.padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(24.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceContainerHighest),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    review.author.take(1).uppercase(),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            Text(
                review.author,
                modifier = Modifier.weight(1f, fill = false).padding(start = 8.dp),
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (date != null) Text(
                " · $date",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
            if (review.url.startsWith("https://")) TextButton(
                onClick = { onOpen(review.url) },
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.primary),
            ) { Text("On TMDb", style = MaterialTheme.typography.bodySmall) }
        }
    }
}

/** Fades the bottom of cut-short text out, as IMDb does before "Read all". */
private fun Modifier.fadeOut(): Modifier = this
    .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
    .drawWithContent {
        drawContent()
        drawRect(Brush.verticalGradient(0.6f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
    }

/** A bar from the middle: right in the accent for what raises the match, left in grey for what lowers it. */
@Composable
private fun WeightBar(share: Float, modifier: Modifier = Modifier) {
    val length = abs(share).coerceIn(0.04f, 1f)
    Row(
        modifier.height(10.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceContainerHigh),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
            if (share < 0) Box(Modifier.fillMaxWidth(length).fillMaxHeight().background(MaterialTheme.colorScheme.outline))
        }
        Box(Modifier.width(1.dp).fillMaxHeight().background(MaterialTheme.colorScheme.outline))
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (share > 0) Box(Modifier.fillMaxWidth(length).fillMaxHeight().background(MaterialTheme.colorScheme.primary))
        }
    }
}
