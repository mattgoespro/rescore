package app.rescore.data

import kotlinx.serialization.Serializable

/** The catalogue API's wire shapes (apps/desktop/src/shared/catalog-dto.ts). */
@Serializable
data class TitleDto(
    val id: String,
    val title: String,
    val originalTitle: String? = null,
    val kind: String = "movie",
    val year: Int? = null,
    val runtimeMinutes: Int? = null,
    val synopsis: String? = null,
    val posterUrl: String? = null,
    val posterStatus: String? = null,
    val certification: String? = null,
    val imdbRating: Double? = null,
    val imdbVotes: Long? = null,
    val genres: List<String> = emptyList(),
    val directors: List<String> = emptyList(),
    val cast: List<String> = emptyList(),
    val languages: List<String> = emptyList(),
)

@Serializable
data class Pagination(
    val page: Int = 1,
    val pageSize: Int = 0,
    val total: Long? = null,
    val totalPages: Int? = null,
    val nextCursor: String? = null,
)

@Serializable
data class TitleListResponse(val data: List<TitleDto>, val pagination: Pagination)

@Serializable
data class TitleResponse(val data: TitleDto)

@Serializable
data class FacetValue(val value: String, val count: Long = 0)

@Serializable
data class FacetsResponse(val genres: List<FacetValue> = emptyList())

@Serializable
data class LibraryEntryDto(
    val title: TitleDto,
    val status: String,
    val personalRating: Double? = null,
    val ratedAt: String? = null,
    val note: String? = null,
    val updatedAt: String,
)

@Serializable
data class LibraryListResponse(val data: List<LibraryEntryDto>)

@Serializable
data class ForYouResponse(val candidates: List<TitleDto>)

@Serializable
data class MediaFill(
    val id: String,
    val synopsis: String? = null,
    val posterUrl: String? = null,
    val certification: String? = null,
    val hydrationComplete: Boolean = false,
)

@Serializable
data class MediaFillResponse(val data: List<MediaFill>)

@Serializable
data class TmdbHydration(
    val processed: Long = 0,
    val total: Long = 0,
    val percent: Double = 0.0,
    val complete: Boolean = false,
    val message: String = "",
)

@Serializable
data class HealthResponse(
    val ready: Boolean = false,
    val building: Boolean = false,
    val catalogPhase: String? = null,
    val catalogMessage: String? = null,
    val catalogError: String? = null,
    val titleCount: Long = 0,
    val titlesReady: Boolean? = null,
    val creditsReady: Boolean? = null,
    val catalogUsable: Boolean = false,
    val tmdbHydration: TmdbHydration? = null,
)
