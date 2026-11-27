package app.rescore.data

import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** Port of apps/desktop/src/main/csv.ts: IMDb's ratings.csv export. */
data class ImdbCsvRow(
    val imdbId: String,
    val rating: Double,
    val dateRated: String?,
    val title: String,
)

fun parseImdbRatingsCsv(text: String): List<ImdbCsvRow> {
    val rows = parseCsv(text)
    if (rows.isEmpty()) return emptyList()
    val header = rows[0].map { it.trim() }
    val const = header.indexOfFirst { it.equals("const", ignoreCase = true) }
    val rating = header.indexOfFirst { it.contains("your rating", ignoreCase = true) }
    val date = header.indexOfFirst { it.contains("date rated", ignoreCase = true) }
    val title = header.indexOfFirst { it.equals("title", ignoreCase = true) }
    val type = header.indexOfFirst { it.contains("title type", ignoreCase = true) }
    require(const >= 0 && rating >= 0) {
        "This file does not look like an IMDb ratings export. Expected Const and Your Rating columns."
    }
    val supported = Regex("^(movie|tv ?movie|tv ?(mini ?)?series)$", RegexOption.IGNORE_CASE)
    return rows.drop(1).mapNotNull { row ->
        val imdbId = row.getOrNull(const)?.trim().orEmpty()
        val score = row.getOrNull(rating)?.trim()?.toDoubleOrNull()
        val titleType = (if (type >= 0) row.getOrNull(type) else "movie")?.trim()?.lowercase() ?: "movie"
        if (!Regex("^tt\\d+$", RegexOption.IGNORE_CASE).matches(imdbId) || score == null || !score.isFinite()) return@mapNotNull null
        if (titleType.isNotEmpty() && !supported.matches(titleType)) return@mapNotNull null
        ImdbCsvRow(
            imdbId = imdbId,
            rating = Math.round(score).coerceIn(1, 10).toDouble(),
            dateRated = if (date >= 0) parseRatingDate(row.getOrNull(date)) else null,
            title = if (title >= 0) row.getOrNull(title) ?: imdbId else imdbId,
        )
    }
}

private fun parseRatingDate(value: String?): String? {
    val raw = value?.trim() ?: return null
    if (!Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(raw)) return null
    return runCatching {
        LocalDate.parse(raw).atStartOfDay(ZoneOffset.UTC)
            .format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"))
    }.getOrNull()
}

private fun parseCsv(text: String): List<List<String>> {
    val rows = mutableListOf<List<String>>()
    var row = mutableListOf<String>()
    val field = StringBuilder()
    var inQuotes = false
    var i = 0
    while (i < text.length) {
        val ch = text[i]
        if (inQuotes) {
            if (ch == '"') {
                if (text.getOrNull(i + 1) == '"') {
                    field.append('"')
                    i++
                } else inQuotes = false
            } else field.append(ch)
        } else when (ch) {
            '"' -> inQuotes = true
            ',' -> { row += field.toString(); field.clear() }
            '\n' -> { row += field.toString(); field.clear(); rows += row; row = mutableListOf() }
            '\r' -> Unit
            else -> field.append(ch)
        }
        i++
    }
    if (field.isNotEmpty() || row.isNotEmpty()) {
        row += field.toString()
        rows += row
    }
    return rows.filter { cells -> cells.any { it.isNotBlank() } }
}
