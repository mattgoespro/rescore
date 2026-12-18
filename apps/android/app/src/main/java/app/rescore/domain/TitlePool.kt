package app.rescore.domain

import app.rescore.generated.RankingConstants
import app.rescore.generated.TitleDto
import app.rescore.generated.TitlePool

/* Port of packages/core/src/title-pool.ts. */

/** The pool's titles. Posters and synopses are not in it; screens fill them in. */
fun poolMovies(pool: TitlePool): List<MovieSummary> {
    // Names repeat across thousands of titles, so each is hashed once.
    val genreIds = pool.genres.map(::genreId)
    val personIds = pool.people.map(::genreId)
    return pool.titles.map { title ->
        movieFromTitle(
            TitleDto(
                id = title.id,
                title = title.title,
                kind = title.kind,
                year = title.year,
                runtimeMinutes = title.runtimeMinutes,
                imdbRating = title.imdbRating,
                imdbVotes = title.imdbVotes,
                languages = listOfNotNull(title.language),
            ),
        ).copy(
            genreIds = title.genres.map { genreIds[it] },
            genreNames = title.genres.map { pool.genres[it] },
            directorIds = title.directors.map { personIds[it] },
            directorNames = title.directors.map { pool.people[it] },
            castIds = title.cast.map { personIds[it] },
            castNames = title.cast.map { pool.people[it] },
        )
    }
}

/**
 * The unseen titles taste learns from: an even pick by a hash of the id, so
 * the same titles are picked on every device.
 */
fun unseenSample(movies: List<MovieSummary>, inLibrary: (String) -> Boolean): List<MovieSummary> {
    val stride = maxOf(1, movies.size / RankingConstants.UNSEEN_COUNT)
    return movies.filter { genreId(it.imdbId) % stride == 0L && !inLibrary(it.imdbId) }
}
