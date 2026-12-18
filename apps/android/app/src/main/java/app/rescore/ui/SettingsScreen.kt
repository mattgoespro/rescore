package app.rescore.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.data.ThemeMode
import app.rescore.data.cleartextLeavesLan
import app.rescore.data.parsePairingUri
import app.rescore.domain.RankingMode
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import java.text.NumberFormat

@Composable
fun SettingsScreen(model: SettingsViewModel, reselect: Int) {
    val scroll = rememberScrollState()
    val seen = remember { mutableIntStateOf(reselect) }
    LaunchedEffect(reselect) {
        if (reselect != seen.intValue) scroll.animateScrollTo(0)
        seen.intValue = reselect
    }
    val settings by model.settings.collectAsStateWithLifecycle()
    val state by model.state.collectAsStateWithLifecycle()
    val sync by model.sync.collectAsStateWithLifecycle()
    val rankingMode by model.rankingMode.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var url by rememberSaveable { mutableStateOf("") }
    var key by rememberSaveable { mutableStateOf("") }
    var edited by rememberSaveable { mutableStateOf(false) }
    var scanError by rememberSaveable { mutableStateOf("") }
    var confirmClear by rememberSaveable { mutableStateOf(false) }
    // Health is read when Settings opens and again when the catalogue stops or
    // resumes answering, so an old warning or error does not linger.
    LaunchedEffect(sync.error) { model.check() }
    LaunchedEffect(settings.apiUrl, settings.apiKey) {
        if (!edited) {
            url = settings.apiUrl
            key = settings.apiKey
        }
    }
    val scan = rememberLauncherForActivityResult(ScanContract()) { result ->
        val text = result.contents ?: return@rememberLauncherForActivityResult
        val pairing = parsePairingUri(text)
        if (pairing == null) {
            scanError = "That code is not a Rescore pairing code."
        } else {
            scanError = ""
            url = pairing.url
            key = pairing.key
            edited = false
            model.saveConnection(pairing.url, pairing.key)
        }
    }
    val pickCsv = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) model.importCsv(context.contentResolver, uri)
    }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(scroll)
            .wrapContentWidth()
            .widthIn(max = CONTENT_MAX_WIDTH)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Settings", style = MaterialTheme.typography.headlineSmall)

        Section("Catalogue connection")
        Text(
            "Rescore on your PC hosts the catalogue. In Rescore desktop, open Settings, pair this phone, " +
                "then scan the code. A catalogue on a web server works the same way with its address and a key it issued.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Button(onClick = {
            scan.launch(
                ScanOptions()
                    .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt("Scan the pairing code in Rescore desktop Settings")
                    .setBeepEnabled(false)
                    .setOrientationLocked(false),
            )
        }) { Text("Scan pairing code") }
        ErrorText(scanError, Modifier.padding(0.dp))
        OutlinedTextField(
            value = url,
            onValueChange = { url = it; edited = true },
            label = { Text("Catalogue address") },
            placeholder = { Text("http://192.168.1.20:3848") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        )
        OutlinedTextField(
            value = key,
            onValueChange = { key = it; edited = true },
            label = { Text("Device key") },
            placeholder = { Text("rsk_…") },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        )
        if (cleartextLeavesLan(url))
            Text(
                "This address uses plain HTTP outside your local network, so the key travels readable. Use https:// for a web server.",
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
            )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = {
                edited = false
                model.saveConnection(url, key)
            }) { Text("Save") }
            OutlinedButton(onClick = model::check) { Text("Test connection") }
        }
        if (state.checking) LinearProgressIndicator(Modifier.fillMaxWidth())
        ErrorText(state.connectionError, Modifier.padding(0.dp))
        state.health?.let { health ->
            val count = NumberFormat.getIntegerInstance().format(health.titleCount)
            Text(
                health.catalogMessage.takeIf { it.isNotBlank() }
                    ?: if (health.catalogUsable) "Connected. $count titles." else "Connected. The catalogue is still building.",
                style = MaterialTheme.typography.bodyMedium,
                color = if (health.catalogError != null) MaterialTheme.colorScheme.error else OkColor,
            )
            health.tmdbHydration.takeIf { !it.complete && it.total > 0 }?.let {
                Text(
                    "Posters and synopses: ${it.percent.toInt()}% of ${NumberFormat.getIntegerInstance().format(it.total)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            health.serverWarnings.orEmpty().forEach {
                Text(it.message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
        }

        HorizontalDivider()
        Section("Sync")
        Text(
            sync.lastSyncedAt.let { synced ->
                when {
                    sync.pending > 0 -> "${changes(sync.pending)} waiting to sync."
                    synced != null && sync.error.isNotEmpty() -> "Last synced ${syncedAgo(synced)}."
                    synced != null -> "Up to date. Last synced ${syncedAgo(synced)}."
                    else -> "Not synced yet."
                }
            },
            style = MaterialTheme.typography.bodyMedium,
        )
        Text(
            "Ratings and changes you make here save on this phone at once and reach the catalogue " +
                "when it is reachable. The newest edit of a title wins, on this phone or another device.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (sync.error.isNotEmpty()) ErrorText(sync.error, Modifier.padding(0.dp))
        if (sync.discarded > 0)
            Text(
                "${changes(sync.discarded)} made for a previous catalogue were not sent.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        if (sync.missingTitles.isNotEmpty())
            Text(
                "Not in this catalogue, so not saved: ${sync.missingTitles.joinToString(", ")}.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        if (sync.refusedTitles.isNotEmpty())
            Text(
                "The catalogue refused these edits, so they were not saved: ${sync.refusedTitles.joinToString(", ")}.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
            )
        if (sync.missingTitles.isNotEmpty() || sync.refusedTitles.isNotEmpty())
            TextButton(onClick = model::dismissMissing) { Text("Dismiss") }
        OutlinedButton(onClick = model::syncNow) { Text("Sync now") }

        HorizontalDivider()
        Section("Ranking")
        RankingMode.entries.forEach { mode ->
            Row(
                Modifier.fillMaxWidth().selectable(
                    selected = rankingMode == mode,
                    onClick = { model.setRankingMode(mode) },
                    role = Role.RadioButton,
                ),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = rankingMode == mode, onClick = null)
                Text(mode.label, modifier = Modifier.padding(start = 8.dp), style = MaterialTheme.typography.bodyMedium)
            }
        }

        HorizontalDivider()
        Section("Appearance")
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            ThemeMode.entries.forEachIndexed { index, mode ->
                SegmentedButton(
                    selected = settings.themeMode == mode,
                    onClick = { model.setThemeMode(mode) },
                    shape = SegmentedButtonDefaults.itemShape(index, ThemeMode.entries.size),
                ) { Text(mode.label) }
            }
        }

        HorizontalDivider()
        Section("Library")
        Text(
            "Import IMDb's ratings.csv as watched titles with your scores. The library lives in the catalogue, so the desktop sees the same one.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = { pickCsv.launch(arrayOf("text/csv", "text/comma-separated-values", "text/plain", "application/octet-stream")) },
                enabled = !state.importing,
            ) { Text(if (state.importing) "Importing…" else "Import ratings.csv") }
            OutlinedButton(onClick = { confirmClear = true }) { Text("Clear library") }
        }
        state.progress?.takeIf { it.total > 0 }?.let { progress ->
            LinearProgressIndicator(
                progress = { progress.current.toFloat() / progress.total },
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                "${progress.current}/${progress.total} ${progress.title} · imported ${progress.imported} · " +
                    "skipped ${progress.skipped} · errors ${progress.errors}",
                style = MaterialTheme.typography.bodySmall,
            )
        }
        if (state.message.isNotEmpty()) Text(state.message, style = MaterialTheme.typography.bodyMedium)
    }

    if (confirmClear) AlertDialog(
        onDismissRequest = { confirmClear = false },
        title = { Text("Clear library?") },
        text = { Text("This removes every rating, watchlist entry and skip from the catalogue, for the desktop too.") },
        confirmButton = {
            TextButton(onClick = {
                confirmClear = false
                model.clearLibrary()
            }) { Text("Clear", color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
    )
}

@Composable
private fun Section(text: String) {
    Text(text, style = MaterialTheme.typography.titleMedium)
}

/** "2 minutes ago" for a sync time, or the time itself for an old one. */
private fun syncedAgo(iso: String): String {
    val then = runCatching { java.time.Instant.parse(iso) }.getOrNull() ?: return iso
    val minutes = java.time.Duration.between(then, java.time.Instant.now()).toMinutes()
    return when {
        minutes < 1 -> "just now"
        minutes == 1L -> "1 minute ago"
        minutes < 60 -> "$minutes minutes ago"
        else -> java.time.format.DateTimeFormatter.ofLocalizedDateTime(java.time.format.FormatStyle.SHORT)
            .withZone(java.time.ZoneId.systemDefault()).format(then)
    }
}

