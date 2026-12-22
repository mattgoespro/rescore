package app.rescore.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import app.rescore.domain.accentInk
import app.rescore.domain.accentRgb
import app.rescore.domain.accentText
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.font.FontWeight
import app.rescore.data.ThemeMode

/*
 * The desktop's --imd-* tokens for each theme. Each colour has one job: the
 * accent marks a match and the main action, the ink fills what is selected, a
 * neutral tile holds the user's own rating and status, and red deletes,
 * excludes or reports an error.
 */
private val Dark = darkColorScheme(
    primary = Color(0xFFCEAA34),
    onPrimary = Color(0xFF1A0C06),
    secondary = Color(0xFFECECEC),
    onSecondary = Color(0xFF161616),
    background = Color(0xFF161616),
    onBackground = Color(0xFFECECEC),
    surface = Color(0xFF1C1C1C),
    onSurface = Color(0xFFECECEC),
    surfaceVariant = Color(0xFF232323),
    onSurfaceVariant = Color(0xFFB0B0B0),
    surfaceContainerLowest = Color(0xFF121212),
    surfaceContainerLow = Color(0xFF1F1F1F),
    surfaceContainer = Color(0xFF1C1C1C),
    surfaceContainerHigh = Color(0xFF262626),
    surfaceContainerHighest = Color(0xFF2B2B2B),
    secondaryContainer = Color(0xFF3A3A3A),
    onSecondaryContainer = Color(0xFFECECEC),
    outline = Color(0xFF737373),
    outlineVariant = Color(0xFF333333),
    // The desktop's --imd-warn: review scores.
    tertiary = Color(0xFFE3A63B),
    error = Color(0xFFE0716A),
    onError = Color(0xFF161616),
    errorContainer = Color(0xFF3D2322),
    onErrorContainer = Color(0xFFF0A09A),
    // Snackbars: the light theme's ink and canvas.
    inverseSurface = Color(0xFFECECEC),
    inverseOnSurface = Color(0xFF161616),
)

private val Light = lightColorScheme(
    primary = Color(0xFF80671D),
    onPrimary = Color.White,
    secondary = Color(0xFF161616),
    onSecondary = Color(0xFFF4F4F4),
    background = Color(0xFFF4F4F4),
    onBackground = Color(0xFF161616),
    surface = Color(0xFFECECEC),
    onSurface = Color(0xFF161616),
    surfaceVariant = Color(0xFFFFFFFF),
    onSurfaceVariant = Color(0xFF4A4A4A),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFFAFAFA),
    surfaceContainer = Color(0xFFECECEC),
    surfaceContainerHigh = Color(0xFFE6E6E6),
    surfaceContainerHighest = Color(0xFFDCDCDC),
    secondaryContainer = Color(0xFFD2D2D2),
    onSecondaryContainer = Color(0xFF161616),
    outline = Color(0xFF808080),
    outlineVariant = Color(0xFFD6D6D6),
    tertiary = Color(0xFF8F5A08),
    error = Color(0xFFB3352F),
    onError = Color.White,
    errorContainer = Color(0xFFF6DAD7),
    onErrorContainer = Color(0xFF8C2721),
    // Snackbars: the dark theme's sheet and ink.
    inverseSurface = Color(0xFF232323),
    inverseOnSurface = Color(0xFFECECEC),
)

/** Whether the app draws dark, which the phone's own setting decides only in System mode. */
@Composable
fun isDark(mode: ThemeMode): Boolean = when (mode) {
    ThemeMode.SYSTEM -> isSystemInDarkTheme()
    ThemeMode.DARK -> true
    ThemeMode.LIGHT -> false
}

/** Readable line lengths on wide windows: content stops growing here. */
val CONTENT_MAX_WIDTH = 720.dp

/**
 * The theme with the user's accent, as text can read it on this theme, on the
 * match and the main action. Selections stay neutral (see the colours above).
 */
@Composable
fun RescoreTheme(mode: ThemeMode, accent: String, content: @Composable () -> Unit) {
    val dark = isDark(mode)
    val scheme = remember(dark, accent) {
        val base = if (dark) Dark else Light
        val rgb = accentRgb(accent)
        val text = accentText(rgb, dark)
        val primary = Color(0xFF000000 or text.toLong())
        val ink = Color(0xFF000000 or accentInk(text).toLong())
        base.copy(
            primary = primary,
            onPrimary = ink,
            // The snackbar's Undo sits on the other theme's colours.
            inversePrimary = Color(0xFF000000 or accentText(rgb, !dark).toLong()),
        )
    }
    MaterialTheme(colorScheme = scheme, typography = RescoreType, content = content)
}

/** Material's type roles on their own sizes, with the headings heavier and no loose tracking in small text. */
private val RescoreType = Typography().run {
    copy(
        headlineSmall = headlineSmall.copy(fontWeight = FontWeight.Bold),
        titleLarge = titleLarge.copy(fontWeight = FontWeight.Bold),
        titleMedium = titleMedium.copy(letterSpacing = 0.sp),
        titleSmall = titleSmall.copy(letterSpacing = 0.sp),
        bodyLarge = bodyLarge.copy(letterSpacing = 0.sp),
        bodyMedium = bodyMedium.copy(letterSpacing = 0.sp),
        bodySmall = bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp, letterSpacing = 0.sp),
        labelLarge = labelLarge.copy(letterSpacing = 0.sp),
        labelMedium = labelMedium.copy(letterSpacing = 0.sp),
    )
}
