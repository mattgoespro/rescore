package app.rescore.domain

import app.rescore.generated.TitleDto
import org.junit.Assert.assertEquals
import org.junit.Test

class WithScoresTest {
    private fun title(id: String, match: Double = 0.0, poster: String? = null) =
        RankedMovie(movieFromTitle(TitleDto(id = id, title = id, kind = "movie")).copy(posterPath = poster), match)

    @Test
    fun lateScoresReorderOnlyTheirOwnPageAndKeepItsPosters() {
        val shown = listOf(title("tt1"), title("tt2", poster = "/p.jpg"), title("tt3"))
        val scored = listOf(title("tt2", 90.0), title("tt1", 40.0), title("tt9", 30.0))
        val result = shown.withScores(scored)
        assertEquals(listOf("tt2" to 90.0, "tt1" to 40.0, "tt3" to 0.0), result.map { it.movie.imdbId to it.match })
        assertEquals("/p.jpg", result[0].movie.posterPath)
    }
}
