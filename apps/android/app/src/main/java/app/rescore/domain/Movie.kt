package app.rescore.domain

import app.rescore.generated.LibraryEntryDto
import app.rescore.generated.TitleDto
import java.net.URLEncoder

/** Port of packages/core/src/movie.ts. */
enum class WatchStatus(val wire: String, val label: String) {
    WATCHED("watched", "Watched"),
    WATCHLIST("watchlist", "Watchlist"),
    SKIPPED("skipped", "Not for me");

    companion object {
        fun from(wire: String): WatchStatus =
            entries.firstOrNull { it.wire == wire } ?: WATCHED
    }
}

enum class TitleKind(val wire: String, val label: String, val singular: String) {
    MOVIE("movie", "Movies", "Movie"),
    TV("tv", "TV series", "TV Series"),
    MINISERIES("miniseries", "Mini-series", "Mini-Series"),
}

enum class RankingMode(val wire: String, val label: String) {
    BALANCED("balanced", "Balanced: what you would pick and enjoy"),
    SAME("same", "More like this: lean towards genres you add most, lately above all"),
    DIVERSE("diverse", "Surprise me: lean towards genres you seldom add");

    /** "Surprise me", and what it does. */
    val title: String get() = label.substringBefore(": ")
    val description: String get() = label.substringAfter(": ").replaceFirstChar(Char::uppercase)

    companion object {
        fun from(wire: String?): RankingMode = entries.firstOrNull { it.wire == wire } ?: BALANCED
    }
}

data class Genre(val id: Long, val name: String)

data class MovieSummary(
    val imdbId: String,
    val titleKind: TitleKind,
    val title: String,
    val originalTitle: String? = null,
    val overview: String = "",
    val posterPath: String? = null,
    val posterStatus: String = "pending",
    val year: Int? = null,
    val genreIds: List<Long> = emptyList(),
    val genreNames: List<String> = emptyList(),
    val originalLanguage: String = "",
    val languages: List<String> = emptyList(),
    val voteAverage: Double = 0.0,
    val voteCount: Long = 0,
    val runtime: Int? = null,
    val certification: String? = null,
    val directorIds: List<Long> = emptyList(),
    val directorNames: List<String> = emptyList(),
    val castIds: List<Long> = emptyList(),
    val castNames: List<String> = emptyList(),
) {
    val releaseDate: String get() = year?.let { "$it-01-01" } ?: ""
    val isMovie: Boolean get() = titleKind == TitleKind.MOVIE
}

data class LibraryEntry(
    val movie: MovieSummary,
    val status: WatchStatus,
    val rating: Double? = null,
    val ratedAt: String? = null,
    val updatedAt: String,
    /** When it joined the watchlist; kept once it is watched. */
    val watchlistedAt: String? = null,
)

data class RankReason(val label: String, val detail: String, val weight: Double)

data class RankedMovie(
    val movie: MovieSummary,
    val match: Double = 0.0,
    val reasons: List<RankReason> = emptyList(),
    /** The chance the user would choose it, in percent; null until scored. */
    val interest: Double? = null,
    /** The rating the user would give it, out of 10; null until scored. */
    val predicted: Double? = null,
)

/** The desktop's name hash, so ids agree across both apps. */
fun genreId(name: String): Long {
    var hash = 7L
    val lower = name.lowercase()
    var index = 0
    while (index < lower.length) {
        val codePoint = lower.codePointAt(index)
        // JS spreads a string by code point and reads each one's first unit.
        hash = (hash * 31 + lower[index].code) and 0xFFFFFFFFL
        index += Character.charCount(codePoint)
    }
    return hash
}

fun movieFromTitle(title: TitleDto): MovieSummary {
    val kind = title.kind.lowercase()
    val titleKind = when {
        "mini" in kind -> TitleKind.MINISERIES
        "tv" in kind || "series" in kind -> TitleKind.TV
        else -> TitleKind.MOVIE
    }
    return MovieSummary(
        imdbId = title.id.lowercase(),
        titleKind = titleKind,
        title = title.title,
        originalTitle = title.originalTitle,
        overview = title.synopsis ?: "",
        posterPath = title.posterUrl,
        posterStatus = title.posterStatus ?: if (title.posterUrl != null) "available" else "pending",
        year = title.year,
        genreIds = title.genres.map(::genreId),
        genreNames = title.genres,
        originalLanguage = title.languages.firstOrNull() ?: "",
        languages = title.languages,
        voteAverage = title.imdbRating ?: 0.0,
        voteCount = title.imdbVotes ?: 0,
        runtime = title.runtimeMinutes,
        certification = title.certification?.ifEmpty { null },
        directorIds = title.directors.map(::genreId),
        directorNames = title.directors,
        castIds = title.cast.map(::genreId),
        castNames = title.cast,
    )
}

/**
 * The catalogue title a summary came from, for the phone's library copy to
 * show an entry before the catalogue confirms it. Maps back to the same
 * summary through movieFromTitle.
 */
fun titleDtoOf(movie: MovieSummary): TitleDto = TitleDto(
    id = movie.imdbId,
    title = movie.title,
    originalTitle = movie.originalTitle,
    kind = when (movie.titleKind) {
        TitleKind.MOVIE -> "movie"
        TitleKind.TV -> "tvSeries"
        TitleKind.MINISERIES -> "tvMiniSeries"
    },
    year = movie.year,
    runtimeMinutes = movie.runtime,
    synopsis = movie.overview.ifEmpty { null },
    posterUrl = movie.posterPath,
    posterStatus = movie.posterStatus,
    certification = movie.certification,
    imdbRating = movie.voteAverage.takeIf { movie.voteCount > 0 },
    imdbVotes = movie.voteCount.takeIf { it > 0 },
    genres = movie.genreNames,
    directors = movie.directorNames,
    cast = movie.castNames,
    languages = movie.languages,
)

fun libraryEntryFromDto(row: LibraryEntryDto): LibraryEntry = LibraryEntry(
    movie = movieFromTitle(row.title),
    status = WatchStatus.from(row.status),
    rating = row.personalRating,
    ratedAt = row.ratedAt,
    updatedAt = row.updatedAt,
    watchlistedAt = row.watchlistedAt,
)

private fun ratingTenths(value: Double): Long = Math.round(value * 10)

/** The desktop's sortMovies comparators. */
fun sortRanked(movies: List<RankedMovie>, sortBy: String): List<RankedMovie> {
    val byId = compareBy<RankedMovie> { it.movie.imdbId }
    val comparator: Comparator<RankedMovie> = when (sortBy) {
        "match" -> compareByDescending<RankedMovie> { it.match }
            .thenByDescending { it.movie.voteAverage }
            .thenByDescending { it.movie.voteCount }
            .then(byId)
        "vote_average.desc" -> compareByDescending<RankedMovie> { ratingTenths(it.movie.voteAverage) }
            .thenByDescending { it.movie.voteCount }
            .thenByDescending { it.movie.voteAverage }
            .then(byId)
        "vote_count.desc" -> compareByDescending<RankedMovie> { it.movie.voteCount }
            .thenByDescending { it.movie.voteAverage }
            .then(byId)
        "popularity.desc" -> compareByDescending<RankedMovie> { it.movie.voteCount }.then(byId)
        "primary_release_date.desc" -> compareByDescending<RankedMovie> { it.movie.releaseDate }.then(byId)
        "primary_release_date.asc" -> compareBy<RankedMovie> { it.movie.releaseDate }.then(byId)
        else -> return movies
    }
    return movies.sortedWith(comparator)
}

/**
 * This list with [scored] in the places its titles hold now, in [scored]'s
 * order. Posters and synopses filled in meanwhile stay.
 */
fun List<RankedMovie>.withScores(scored: List<RankedMovie>): List<RankedMovie> {
    val shown = associateBy { it.movie.imdbId }
    val next = scored.filter { it.movie.imdbId in shown }.iterator()
    val places = scored.mapTo(HashSet()) { it.movie.imdbId }
    return map { ranked ->
        if (ranked.movie.imdbId !in places) ranked
        else next.next().let { it.copy(movie = shown.getValue(it.movie.imdbId).movie) }
    }
}

fun formatRuntime(minutes: Int?): String? {
    if (minutes == null || minutes <= 0) return null
    val hours = minutes / 60
    val mins = minutes % 60
    return when {
        hours > 0 && mins > 0 -> "${hours}h ${mins}m"
        hours > 0 -> "${hours}h"
        else -> "${mins}m"
    }
}

fun formatVotes(n: Long): String = when {
    n >= 1_000_000 -> "${jsFixed(n / 1_000_000.0, 1)}M"
    n >= 1_000 -> "${jsNumber(Math.round(n / 100.0) / 10.0)}k"
    else -> "$n"
}

fun imdbUrl(imdbId: String): String = "https://www.imdb.com/title/$imdbId/"

/**
 * A TMDb poster at the given size, loaded through the catalogue's media
 * route, which caches it and keeps TMDb calls on the API.
 */
fun posterUrl(path: String?, apiUrl: String, size: String = "w342"): String? {
    if (path.isNullOrBlank() || apiUrl.isBlank()) return null
    val tmdb = Regex("^https://(?:image|media)\\.tmdb\\.org/t/p/[^/]+(/.+)$").find(path)
    val remote = when {
        tmdb != null -> "https://image.tmdb.org/t/p/$size${tmdb.groupValues[1]}"
        path.startsWith("http://") || path.startsWith("https://") -> return path
        path.startsWith("/") -> "https://image.tmdb.org/t/p/$size$path"
        else -> return null
    }
    return "${apiUrl.trimEnd('/')}/v1/media?src=${URLEncoder.encode(remote, "UTF-8")}"
}
