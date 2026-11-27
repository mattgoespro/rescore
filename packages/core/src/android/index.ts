import { AGE_RATINGS, EQUIVALENT_RATINGS } from "../certifications.js";
import { DISCOVER_PAGE_SIZE } from "../discover.js";
import { defaultFilters, SORT_OPTIONS } from "../filters.js";
import { LANGUAGES, languageQueryCodes } from "../languages.js";
import { PERSONAL_WEIGHT_SUM, RANKING } from "../ranking.js";
import { WIRE_TYPES } from "../wire.js";
import { rankingParityFixture } from "./fixture.js";
import {
  GENERATED_HEADER,
  kDouble,
  kString,
  kotlinWireTypes,
} from "./kotlin.js";

/*
 * Everything the Android app takes from the shared core, written as files in
 * apps/android. The Android app keeps no hand copy of the API's shapes, the
 * Discover tables or the ranker's tunables; android.test.ts fails when a
 * committed file falls behind its source.
 */

const ANDROID = "apps/android/app/src";
const GENERATED = `${ANDROID}/main/java/app/rescore/generated`;
const PACKAGE = "app.rescore.generated";

function list(items: string[], indent = "        "): string {
  return `listOf(\n${items.map((item) => `${indent}${item},`).join("\n")}\n${indent.slice(4)})`;
}

function sharedTables(): string {
  const filters = defaultFilters();
  const aliases = LANGUAGES.map((language) => language.id)
    .map((id) => [id, languageQueryCodes([id])] as const)
    .filter(([id, codes]) => codes.join() !== id);
  return `${GENERATED_HEADER("packages/core/src (filters, languages, certifications, discover)")}
package ${PACKAGE}

object SharedTables {
    const val DISCOVER_PAGE_SIZE = ${DISCOVER_PAGE_SIZE}

    /** Language codes and names, in the order the desktop offers them. */
    val languages: List<Pair<String, String>> = ${list(
      LANGUAGES.map(({ id, name }) => `${kString(id)} to ${kString(name)}`),
    )}

    /** Codes a language also matches in the catalogue, such as Cantonese's cn and yue. */
    val languageAliases: Map<String, List<String>> = mapOf(
${aliases.map(([id, codes]) => `        ${kString(id)} to listOf(${codes.map(kString).join(", ")}),`).join("\n")}
    )

    /** Each age-rating choice and every certification text it stands for. */
    val ageRatings: List<Pair<String, List<String>>> = ${list(
      AGE_RATINGS.map(
        (rating) =>
          `${kString(rating)} to listOf(${EQUIVALENT_RATINGS[rating].map(kString).join(", ")})`,
      ),
    )}

    val sortOptions: List<Pair<String, String>> = ${list(
      SORT_OPTIONS.map(
        ({ value, label }) => `${kString(value)} to ${kString(label)}`,
      ),
    )}

    object Defaults {
        const val TITLE_KIND = ${kString(filters.titleKind)}
        val YEAR_MIN: Int? = ${filters.yearMin ?? "null"}
        const val RATING_MIN = ${kDouble(filters.ratingMin)}
        const val VOTE_COUNT_MIN = ${filters.voteCountMin}L
        const val SORT_BY = ${kString(filters.sortBy)}
        const val HIDE_WATCHED = ${filters.hideWatched}
        val EXCLUDE_LANGUAGES: List<String> = listOf(${filters.excludeLanguages.map(kString).join(", ")})
    }
}
`;
}

function rankingConstants(): string {
  const w = RANKING.weights;
  return `${GENERATED_HEADER("packages/core/src/ranking.ts (RANKING)")}
package ${PACKAGE}

object RankingConstants {
    const val W_GENRE = ${kDouble(w.genre)}
    const val W_DIRECTOR = ${kDouble(w.director)}
    const val W_CAST = ${kDouble(w.cast)}
    const val W_DECADE = ${kDouble(w.decade)}
    const val W_RUNTIME = ${kDouble(w.runtime)}
    const val W_LANGUAGE = ${kDouble(w.language)}
    const val W_PATTERN = ${kDouble(w.pattern)}
    /** The weights' sum as JavaScript adds them, so both rankers divide by the same double. */
    const val PERSONAL_WEIGHT_SUM = ${kDouble(PERSONAL_WEIGHT_SUM)}
    const val GENRE_VETO_THRESHOLD = ${kDouble(RANKING.genreVetoThreshold)}
    const val GENRE_VETO_PULL = ${kDouble(RANKING.genreVetoPull)}
    const val RATING_DELTA = ${kDouble(RANKING.ratingDelta)}
    const val PRIOR_STRENGTH = ${kDouble(RANKING.priorStrength)}
    const val BAYES_VOTES = ${kDouble(RANKING.bayesVotes)}
    const val BAYES_MEAN = ${kDouble(RANKING.bayesMean)}
    const val TASTE_READY_COUNT = ${RANKING.tasteReadyCount}
}
`;
}

/** Each generated file, as it should read on disk, by its path from the repository root. */
export function androidOutputs(): Array<{ path: string; text: string }> {
  return [
    {
      path: `${GENERATED}/Wire.kt`,
      text: kotlinWireTypes(WIRE_TYPES, PACKAGE),
    },
    { path: `${GENERATED}/SharedTables.kt`, text: sharedTables() },
    { path: `${GENERATED}/RankingConstants.kt`, text: rankingConstants() },
    {
      path: `${ANDROID}/test/resources/ranking-parity.json`,
      text: `${JSON.stringify(rankingParityFixture(), null, 2)}\n`,
    },
  ];
}
