package app.rescore.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import app.rescore.data.ThemeMode

// The desktop's --imd-* tokens for each theme.
private val Dark = darkColorScheme(
    primary = Color(0xFFCEAA34),
    onPrimary = Color(0xFF1A0C06),
    secondary = Color(0xFFCEAA34),
    onSecondary = Color(0xFF1A0C06),
    background = Color(0xFF161616),
    onBackground = Color(0xFFECECEC),
    surface = Color(0xFF1C1C1C),
    onSurface = Color(0xFFECECEC),
    surfaceVariant = Color(0xFF232323),
    onSurfaceVariant = Color(0xFFB0B0B0),
    surfaceContainer = Color(0xFF1C1C1C),
    surfaceContainerHigh = Color(0xFF232323),
    surfaceContainerHighest = Color(0xFF2B2B2B),
    secondaryContainer = Color(0xFF3A3220),
    onSecondaryContainer = Color(0xFFECECEC),
    outline = Color(0xFF737373),
    outlineVariant = Color(0xFF333333),
    error = Color(0xFFE0716A),
)

private val Light = lightColorScheme(
    primary = Color(0xFF80671D),
    onPrimary = Color.White,
    secondary = Color(0xFF80671D),
    background = Color(0xFFF4F4F4),
    onBackground = Color(0xFF161616),
    surface = Color(0xFFECECEC),
    onSurface = Color(0xFF161616),
    surfaceVariant = Color(0xFFFFFFFF),
    onSurfaceVariant = Color(0xFF4A4A4A),
    surfaceContainer = Color(0xFFECECEC),
    surfaceContainerHigh = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFEDE3C4),
    outline = Color(0xFF808080),
    outlineVariant = Color(0xFFD6D6D6),
    error = Color(0xFFB3352F),
)

/** The match and success marks, which Material has no slot for. */
val OkColor = Color(0xFF5FBF7F)

/** Whether the app draws dark, which the phone's own setting decides only in System mode. */
@Composable
fun isDark(mode: ThemeMode): Boolean = when (mode) {
    ThemeMode.SYSTEM -> isSystemInDarkTheme()
    ThemeMode.DARK -> true
    ThemeMode.LIGHT -> false
}

/** Readable line lengths on wide windows: content stops growing here. */
val CONTENT_MAX_WIDTH = 720.dp

@Composable
fun RescoreTheme(mode: ThemeMode, content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isDark(mode)) Dark else Light, content = content)
}
