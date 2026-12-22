package app.rescore.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.rescore.data.AppSettings
import java.text.NumberFormat

/** Stands in for the whole app until this phone is connected, because every screen needs a catalogue. */
@Composable
fun ConnectionGate(model: SettingsViewModel) {
    val state by model.state.collectAsStateWithLifecycle()
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))) {
            SettingsPage("Catalogue configuration", onBack = null) {
                ConnectionForm("", "", state, model::clearSignInError, model::connect)
            }
        }
    }
}

/** The connection as Settings shows it: the same form, and how the saved server answers. */
@Composable
internal fun ConnectionPage(model: SettingsViewModel, settings: AppSettings, state: SettingsState, onBack: () -> Unit) {
    SettingsPage("Connection", onBack) {
        ConnectionForm(settings.apiUrl, settings.apiKey, state, model::clearSignInError, model::connect)
        Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            BigButton("Test connection", Modifier.fillMaxWidth(), enabled = !state.checking, onClick = model::check)
            if (state.checking) LinearProgressIndicator(Modifier.fillMaxWidth())
            ErrorText(state.connectionError, Modifier.padding(0.dp))
            state.health?.let { health ->
                Text(
                    health.catalogMessage.takeIf { it.isNotBlank() }
                        ?: if (health.catalogUsable) "Connected. ${NumberFormat.getIntegerInstance().format(health.titleCount)} titles."
                        else "Connected. The catalogue is still building.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (health.catalogError != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                )
            }
            Text(
                "Ratings and changes you make here save on this phone at once and reach the catalogue " +
                    "when it is reachable. The newest edit of a title wins, on this phone or another device.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** The server's address and its password. */
@Composable
private fun ConnectionForm(
    savedUrl: String,
    savedKey: String,
    state: SettingsState,
    onClearError: () -> Unit,
    onConnect: (address: String, password: String) -> Unit,
) {
    var address by rememberSaveable { mutableStateOf(savedUrl) }
    // Not saveable: it stays out of the saved instance state. Connecting, which saves a new key, clears it.
    var password by remember(savedKey) { mutableStateOf("") }
    LaunchedEffect(savedKey) { onClearError() }
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(
            "Connect to the Rescore server that hosts your catalogue and library, with the password set on that server.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedTextField(
            value = address,
            onValueChange = { address = it },
            label = { Text("Server address") },
            placeholder = { Text("rescore.example.com") },
            singleLine = true,
            enabled = !state.signingIn,
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        )
        OutlinedTextField(
            value = password,
            onValueChange = { password = it },
            label = { Text("Password") },
            singleLine = true,
            enabled = !state.signingIn,
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            supportingText = { Text("Set with npx tsx scripts/server.ts password") },
        )
        ErrorText(state.signInError, Modifier.padding(0.dp))
        BigButton(
            if (state.signingIn) "Connecting…" else "Connect",
            Modifier.fillMaxWidth(),
            main = true,
            enabled = !state.signingIn && address.isNotBlank() && password.isNotEmpty(),
        ) { onConnect(address, password) }
    }
}
