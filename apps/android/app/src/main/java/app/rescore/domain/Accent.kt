package app.rescore.domain

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/*
 * The accent colour the user picks, and the colours derived from it so text
 * stays readable. Port of the desktop's apps/desktop/src/shared/appearance.ts.
 * Colours are 0xRRGGBB.
 */

const val DEFAULT_ACCENT = "#CEAA34"

/** A few accents to pick with one tap; any other is typed as hex. */
val ACCENT_SWATCHES = listOf("#CEAA34", "#E8A33D", "#E2725B", "#D45D8C", "#9B7BE0", "#4C8DF0", "#2FB3A6", "#5FBF7F")

private val ACCENT_NAMES = listOf("Gold", "Amber", "Coral", "Pink", "Purple", "Blue", "Teal", "Green")

/** "Gold" for a swatch, the hex itself for any other. */
fun accentName(hex: String): String =
    ACCENT_NAMES.getOrNull(ACCENT_SWATCHES.indexOfFirst { it.equals(hex, ignoreCase = true) }) ?: hex

/** The canvas and the sheets an accent may sit on, per theme (the desktop's tokens). */
private val DARK_SURFACES = listOf(0x161616, 0x1C1C1C, 0x232323, 0x2B2B2B, 0x17171B)
private val LIGHT_SURFACES = listOf(0xF4F4F4, 0xECECEC, 0xFFFFFF, 0xE2E2E2)
private const val DARK_INK = 0xECECEC
private const val LIGHT_INK = 0x161616

/** "#abc", "abc" or "#AABBCC" as "#AABBCC", or null when it is not a colour. */
fun parseAccent(value: String): String? {
    val raw = value.trim().removePrefix("#")
    if (!Regex("^([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$").matches(raw)) return null
    val six = if (raw.length == 3) raw.map { "$it$it" }.joinToString("") else raw
    return "#${six.uppercase()}"
}

fun accentRgb(hex: String): Int = (parseAccent(hex) ?: DEFAULT_ACCENT).substring(1).toInt(16)

private fun channel(value: Int): Double {
    val scaled = value / 255.0
    return if (scaled <= 0.03928) scaled / 12.92 else ((scaled + 0.055) / 1.055).pow(2.4)
}

private fun luminance(rgb: Int): Double =
    0.2126 * channel(rgb shr 16 and 0xFF) + 0.7152 * channel(rgb shr 8 and 0xFF) + 0.0722 * channel(rgb and 0xFF)

fun contrast(a: Int, b: Int): Double {
    val la = luminance(a)
    val lb = luminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
}

/** [from] moved [amount] (0 to 1) of the way to [to]. */
fun mixRgb(from: Int, to: Int, amount: Double): Int {
    fun part(shift: Int): Int {
        val a = from shr shift and 0xFF
        val b = to shr shift and 0xFF
        return (a * (1 - amount) + b * amount).roundToInt() and 0xFF
    }
    return (part(16) shl 16) or (part(8) shl 8) or part(0)
}

/** Text on an accent fill: dark or light, whichever reads; black or white failing both. */
fun accentInk(accent: Int): Int {
    val dark = 0x1A0C06
    val light = 0xFFF8F2
    val chosen = if (contrast(dark, accent) >= contrast(light, accent)) dark else light
    if (contrast(chosen, accent) >= 4.5) return chosen
    return if (contrast(0x000000, accent) >= contrast(0xFFFFFF, accent)) 0x000000 else 0xFFFFFF
}

/**
 * The accent as text: moved toward the theme's ink until it reads at 4.5:1 on
 * the canvas, every sheet, and an accent-tinted selection.
 */
fun accentText(accent: Int, dark: Boolean): Int {
    val ink = if (dark) DARK_INK else LIGHT_INK
    val backgrounds = (if (dark) DARK_SURFACES else LIGHT_SURFACES).flatMap { listOf(it, mixRgb(it, accent, 0.14)) }
    for (step in 0..100) {
        val candidate = mixRgb(accent, ink, step / 100.0)
        if (backgrounds.all { contrast(candidate, it) >= 4.5 }) return candidate
    }
    return ink
}
