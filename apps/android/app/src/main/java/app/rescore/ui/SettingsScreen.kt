package app.rescore.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.Colorize
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Dns
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.UploadFile
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.data.ThemeMode
import app.rescore.domain.ACCENT_SWATCHES
import app.rescore.domain.DEFAULT_ACCENT
import app.rescore.domain.LibraryEntry
import app.rescore.domain.WatchStatus
import app.rescore.domain.accentInk
import app.rescore.domain.accentName
import app.rescore.domain.accentRgb
import app.rescore.domain.parseAccent
import java.text.NumberFormat
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

private enum class SettingsSheet { RANKING, APPEARANCE }

@Composable
fun SettingsScreen(model: SettingsViewModel, onBack: () -> Unit) {
    val settings by model.settings.collectAsStateWithLifecycle()
    val state by model.state.collectAsStateWithLifecycle()
    val sync by model.sync.collectAsStateWithLifecycle()
    val library by model.library.collectAsStateWithLifecycle()
    val rankingMode by model.rankingMode.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val notices = LocalNotices.current
    var connecting by rememberSaveable { mutableStateOf(false) }
    var sheet by rememberSaveable { mutableStateOf<SettingsSheet?>(null) }
    var confirmClear by rememberSaveable { mutableStateOf(false) }
    // Health is read when Settings opens and again when the catalogue stops or
    // resumes answering, so an old warning or error does not linger.
    LaunchedEffect(sync.error) { model.check() }
    val pickCsv = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) model.importCsv(context.contentResolver, uri)
    }
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri != null) model.exportLibrary(context.contentResolver, uri) { notices.show(it) }
    }
    val exportLog = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        if (uri != null) model.exportRequestLog(context.contentResolver, uri) { notices.show(it) }
    }
    val exportLibrary = { export.launch("rescore-library.json") }

    if (connecting) {
        val close = { connecting = false }
        BackHandler(onBack = close)
        ConnectionPage(model, settings, state, close)
        return
    }

    SettingsPage("Settings", onBack) {
        StatusCard(state, sync) {
            model.syncNow()
            model.check()
        }
        Warnings(state, sync, model::dismissMissing)
        if (settings.apiUrl.startsWith("http://"))
            Note("This phone uses a catalogue on a PC, which is deprecated. Connect to a server instead.", error = true)

        SectionTitle("Catalogue")
        RowGroup {
            ActionRow("Connection", settings.apiUrl.substringAfter("://"), Icons.Rounded.Dns) { connecting = true }
            RowDivider()
            ActionRow("Export request log", "Text file", Icons.Rounded.Download) { exportLog.launch("rescore-requests.txt") }
        }

        SectionTitle("App")
        RowGroup {
            ActionRow("Ranking", rankingMode.title, Icons.Rounded.AutoAwesome) { sheet = SettingsSheet.RANKING }
            RowDivider()
            ActionRow("Theme", settings.themeMode.label, Icons.Rounded.DarkMode) { sheet = SettingsSheet.APPEARANCE }
            RowDivider()
            ActionRow("Accent colour", accentName(settings.accentColor), Icons.Rounded.Palette, end = {
                Box(Modifier.size(26.dp).clip(CircleShape).background(swatchColor(settings.accentColor)))
            }) { sheet = SettingsSheet.APPEARANCE }
        }

        SectionTitle("Library")
        RowGroup {
            ActionRow(
                "Import ratings from IMDb",
                if (state.importing) "Importing…" else "ratings.csv",
                Icons.Rounded.UploadFile,
                enabled = !state.importing,
            ) { pickCsv.launch(arrayOf("text/csv", "text/comma-separated-values", "text/plain", "application/octet-stream")) }
            RowDivider()
            ActionRow("Export library", "JSON file", Icons.Rounded.Download, onClick = exportLibrary)
            RowDivider()
            ActionRow("Clear library", icon = Icons.Rounded.Delete, danger = true, end = null, enabled = library.isNotEmpty()) {
                confirmClear = true
            }
        }
        state.progress?.takeIf { it.total > 0 }?.let { progress ->
            LinearProgressIndicator(
                progress = { progress.current.toFloat() / progress.total },
                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp),
            )
            Note(
                "${progress.current}/${progress.total} ${progress.title} · imported ${progress.imported} · " +
                    "skipped ${progress.skipped} · errors ${progress.errors}",
            )
        }
        if (state.message.isNotEmpty()) Note(state.message)
    }

    when (sheet) {
        SettingsSheet.RANKING -> RankingSheet(rankingMode, model::setRankingMode) { sheet = null }
        SettingsSheet.APPEARANCE ->
            AppearanceSheet(settings.themeMode, settings.accentColor, model::setThemeMode, model::setAccentColor) { sheet = null }
        null -> {}
    }

    if (confirmClear) ClearDialog(library.values, exportLibrary, onDismiss = { confirmClear = false }) {
        confirmClear = false
        model.clearLibrary()
    }
}

/** A settings page: its header, then content that scrolls. */
@Composable
internal fun SettingsPage(title: String, onBack: (() -> Unit)?, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxSize().belowStatusBar()) {
        ScreenHeader(title, onBack)
        Column(
            Modifier
                .fillMaxWidth()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .wrapContentWidth()
                .widthIn(max = CONTENT_MAX_WIDTH)
                .padding(top = 4.dp, bottom = 32.dp),
            content = content,
        )
    }
}

@Composable
private fun Note(text: String, error: Boolean = false) = Text(
    text,
    modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp),
    style = MaterialTheme.typography.bodySmall,
    color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
)

/** Whether the catalogue answers and has every change, in one line and a detail. */
@Composable
private fun StatusCard(state: SettingsState, sync: SyncStatus, onSync: () -> Unit) {
    val health = state.health
    val problem = state.connectionError.ifEmpty { sync.error }
    val synced = sync.lastSyncedAt?.let { "synced ${syncedAgo(it)}" } ?: "not synced yet"
    val waiting = if (sync.pending > 0) "${changes(sync.pending)} waiting" else null
    val (title, detail) = when {
        problem.isNotEmpty() -> "Cannot reach the catalogue" to listOfNotNull(waiting, synced).joinToString(" · ").replaceFirstChar(Char::uppercase)
        health == null -> "Checking the catalogue…" to synced.replaceFirstChar(Char::uppercase)
        health.catalogError != null -> "The catalogue has a problem" to (health.catalogMessage.ifBlank { health.catalogError })
        !health.catalogUsable -> "Connected; the catalogue is still building" to health.catalogMessage
        else -> (if (sync.pending > 0) "Syncing ${changes(sync.pending)}" else "Connected and up to date") to
            "${NumberFormat.getIntegerInstance().format(health.titleCount)} titles · $synced"
    }
    val broken = problem.isNotEmpty() || health?.catalogError != null
    RowGroup {
        Row(
            Modifier.padding(start = 16.dp, end = 4.dp, top = 12.dp, bottom = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                when {
                    broken -> Icons.Rounded.CloudOff
                    health == null || sync.pending > 0 -> Icons.Rounded.CloudSync
                    else -> Icons.Rounded.CloudDone
                },
                contentDescription = null,
                tint = if (broken) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
            )
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleMedium)
                if (detail.isNotEmpty())
                    Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (problem.isNotEmpty())
                    Text(problem, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
            QuietAction(if (broken) "Retry" else "Sync", enabled = !state.checking, onClick = onSync)
        }
        if (state.checking) LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}

/** What went wrong without stopping the app: on the server, and to edits it would not take. */
@Composable
private fun Warnings(state: SettingsState, sync: SyncStatus, onDismiss: () -> Unit) {
    state.health?.tmdbHydration?.takeIf { !it.complete && it.total > 0 }?.let {
        Note("Posters and synopses: ${it.percent.toInt()}% of ${NumberFormat.getIntegerInstance().format(it.total)}")
    }
    // Failures on the server that leave it answering, such as stopped backups.
    state.health?.serverWarnings.orEmpty().forEach { Note(it.message, error = true) }
    if (sync.discarded > 0) Note("${changes(sync.discarded)} made for a previous catalogue were not sent.", error = true)
    if (sync.missingTitles.isNotEmpty())
        Note("Not in this catalogue, so not saved: ${sync.missingTitles.joinToString(", ")}.", error = true)
    if (sync.refusedTitles.isNotEmpty())
        Note("The catalogue refused these edits, so they were not saved: ${sync.refusedTitles.joinToString(", ")}.", error = true)
    if (sync.missingTitles.isNotEmpty() || sync.refusedTitles.isNotEmpty())
        QuietAction("Dismiss", Modifier.padding(start = 4.dp), onClick = onDismiss)
}

private fun swatchColor(hex: String): Color = Color(0xFF000000 or accentRgb(hex).toLong())

/** Theme and accent together, in a sheet so the change shows behind it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AppearanceSheet(
    theme: ThemeMode,
    accent: String,
    onTheme: (ThemeMode) -> Unit,
    onAccent: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.imePadding().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            SectionTitle("Theme")
            Segments(ThemeMode.entries, theme, { it.label }, onSelect = onTheme)
            SectionTitle("Accent colour")
            AccentPicker(accent, onAccent)
        }
    }
}

/** Swatches five to a row, then a dropper for any other colour, which opens the hex field. */
@Composable
private fun AccentPicker(accent: String, onChange: (String) -> Unit) {
    val custom = ACCENT_SWATCHES.none { it.equals(accent, ignoreCase = true) }
    var typing by rememberSaveable { mutableStateOf(custom) }
    val outline = MaterialTheme.colorScheme.outline
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        (ACCENT_SWATCHES + null).chunked(5).forEach { swatches ->
            Row(Modifier.fillMaxWidth()) {
                swatches.forEach { swatch ->
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        if (swatch != null) {
                            val chosen = swatch.equals(accent, ignoreCase = true)
                            Box(
                                Modifier
                                    .size(48.dp)
                                    .clip(CircleShape)
                                    .background(swatchColor(swatch))
                                    .selectable(selected = chosen, role = Role.RadioButton) { onChange(swatch) }
                                    .semantics { contentDescription = accentName(swatch) },
                                contentAlignment = Alignment.Center,
                            ) {
                                if (chosen) Icon(
                                    Icons.Rounded.Check,
                                    contentDescription = null,
                                    tint = Color(0xFF000000 or accentInk(accentRgb(swatch)).toLong()),
                                )
                            }
                        } else Box(
                            Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .background(if (custom) swatchColor(accent) else Color.Transparent)
                                .drawBehind {
                                    drawCircle(
                                        outline,
                                        radius = size.minDimension / 2 - 1.dp.toPx(),
                                        center = Offset(size.width / 2, size.height / 2),
                                        style = Stroke(1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(5.dp.toPx(), 4.dp.toPx()))),
                                    )
                                }
                                .clickable(role = Role.Button) { typing = !typing },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                Icons.Rounded.Colorize,
                                contentDescription = "Another colour",
                                tint = if (custom) Color(0xFF000000 or accentInk(accentRgb(accent)).toLong()) else MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
                repeat(5 - swatches.size) { Box(Modifier.weight(1f)) }
            }
        }
        if (typing) {
            var hex by rememberSaveable(accent) { mutableStateOf(accent) }
            val parsed = parseAccent(hex)
            OutlinedTextField(
                value = hex,
                onValueChange = { text ->
                    hex = text
                    parseAccent(text)?.let(onChange)
                },
                label = { Text("Hex colour") },
                singleLine = true,
                isError = parsed == null,
                supportingText = { if (parsed == null) Text("Use a colour like $DEFAULT_ACCENT.") },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

/** The one step that cannot be undone: says what goes, offers a backup, and waits for a typed word. */
@Composable
private fun ClearDialog(library: Collection<LibraryEntry>, onExport: () -> Unit, onDismiss: () -> Unit, onClear: () -> Unit) {
    var typed by rememberSaveable { mutableStateOf("") }
    fun count(status: WatchStatus) = library.count { it.status == status }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Clear your whole library?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    "This deletes ${count(WatchStatus.WATCHED)} watched, ${count(WatchStatus.WATCHLIST)} watchlist and " +
                        "${count(WatchStatus.SKIPPED)} not-for-me titles on every device, including the desktop. It can't be undone.",
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.secondaryContainer) {
                    ActionRow("Export a backup first", icon = Icons.Rounded.Download, onClick = onExport)
                }
                OutlinedTextField(
                    value = typed,
                    onValueChange = { typed = it },
                    label = { Text("Type CLEAR to confirm") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false),
                )
            }
        },
        confirmButton = {
            val enabled = typed.trim() == "CLEAR"
            val red = MaterialTheme.colorScheme.error
            OutlinedButton(
                onClick = onClear,
                enabled = enabled,
                modifier = Modifier.heightIn(min = 48.dp),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = red),
                border = ButtonDefaults.outlinedButtonBorder(enabled).let { if (enabled) it.copy(brush = androidx.compose.ui.graphics.SolidColor(red)) else it },
            ) { Text("Clear library") }
        },
        dismissButton = { BigButton("Cancel", onClick = onDismiss) },
    )
}

/** "2 minutes ago" for a sync time, or the time itself for an old one. */
private fun syncedAgo(iso: String): String {
    val then = runCatching { Instant.parse(iso) }.getOrNull() ?: return iso
    val minutes = Duration.between(then, Instant.now()).toMinutes()
    return when {
        minutes < 1 -> "just now"
        minutes == 1L -> "1 minute ago"
        minutes < 60 -> "$minutes minutes ago"
        else -> DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(then)
    }
}
