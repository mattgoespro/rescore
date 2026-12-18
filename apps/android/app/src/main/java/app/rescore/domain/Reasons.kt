package app.rescore.domain

import app.rescore.generated.SharedTables

/** One of the ranker's reasons in plain words: what it says, and what it is about. */
data class PlainReason(val text: String, val detail: String)

private const val RARELY = ", rarely your pick"

/** "121 min" as "2h 1m" and "EN" as "English"; any other detail as it is. */
private fun RankReason.subject(): String {
    val plain = detail.removeSuffix(RARELY)
    return when (label) {
        "Runtime" -> formatRuntime(plain.removeSuffix(" min").toIntOrNull()) ?: plain
        "Language" -> SharedTables.languages.firstOrNull { it.first == plain.lowercase() }?.second ?: plain
        else -> plain
    }
}

fun RankReason.plain(): PlainReason {
    val subject = subject()
    val several = ", " in subject
    val habit = if (weight > 0) "you go for" else "you rarely pick"
    return when (label) {
        "Genre" -> PlainReason(if (several) "Genres $habit" else "A genre $habit", subject)
        "Era" -> PlainReason("A decade $habit", subject)
        "Director" -> PlainReason(if (several) "Directors $habit" else "A director $habit", subject)
        "Cast" -> PlainReason("Cast $habit", subject)
        "Language" -> PlainReason("A language $habit", subject)
        "Type" -> PlainReason("A format $habit", subject)
        "Runtime" -> PlainReason("A length $habit", subject)
        "Predicted rating" -> PlainReason(
            if (weight > 0) "You would rate it above your average" else "You would rate it below your average",
            subject,
        )
        else -> PlainReason(detail, "")
    }
}

/** The order For you picks its one reason in: taste first, then habit. */
private val TELLING = listOf("Director", "Cast", "Genre", "Era", "Your usual", "Skips", "Predicted rating")

/** The one reason a recommendation shows, or null when nothing speaks for it. */
fun whyLine(ranked: RankedMovie): String? {
    val reason = ranked.reasons.filter { it.weight > 0 && it.label in TELLING }.minByOrNull { TELLING.indexOf(it.label) } ?: return null
    // The strongest alone, so the line stays one line.
    val subject = reason.subject().split(", ").first()
    return when (reason.label) {
        "Director" -> "From $subject, a director you go for"
        "Cast" -> "With $subject, who you go for"
        "Genre" -> "$subject, a genre you go for"
        "Era" -> "From the $subject, a decade you go for"
        else -> reason.plain().text
    }
}
