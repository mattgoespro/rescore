import { AGE_RATINGS, EQUIVALENT_RATINGS } from "../certifications.js";
import { DISCOVER_PAGE_SIZE } from "../discover.js";
import {
  defaultFilters,
  SEARCH_HISTORY_LIMIT,
  SORT_OPTIONS,
  YEAR_PRESETS,
} from "../filters.js";
import { LANGUAGES, languageQueryCodes } from "../languages.js";
import { RANKING } from "../ranking.js";
import { TASTE_MODEL } from "../taste-model.js";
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

    /** Saved searches kept on the phone, newest first. */
    const val SEARCH_HISTORY_LIMIT = ${SEARCH_HISTORY_LIMIT}

    /** Release-year presets: label, first year (null for none), or the last N years. */
    val yearPresets: List<Triple<String, Int?, Int?>> = ${list(
      YEAR_PRESETS.map(
        (preset) =>
          `Triple(${kString(preset.label)}, ${preset.yearMin ?? "null"}, ${preset.lastYears ?? "null"})`,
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
  const { modeStrength } = RANKING;
  return `${GENERATED_HEADER("packages/core/src (ranking, taste-model)")}
package ${PACKAGE}

object RankingConstants {
    const val TASTE_READY_COUNT = ${RANKING.tasteReadyCount}
    const val UNSEEN_COUNT = ${RANKING.unseenCount}
    const val RECENT_HALF_LIFE_DAYS = ${kDouble(RANKING.recentHalfLifeDays)}
    const val RECENT_PRIOR = ${kDouble(RANKING.recentPrior)}
    const val STRENGTH_BALANCED = ${kDouble(modeStrength.balanced)}
    const val STRENGTH_SAME = ${kDouble(modeStrength.same)}
    const val STRENGTH_DIVERSE = ${kDouble(modeStrength.diverse)}

    const val CAST_USED = ${TASTE_MODEL.castUsed}
    const val SWEEPS = ${TASTE_MODEL.sweeps}
    const val NEWTON_STEPS = ${TASTE_MODEL.newtonSteps}
    const val SETTLED = ${kDouble(TASTE_MODEL.settled)}
    const val TUNING_FOLDS = ${TASTE_MODEL.tuningFolds}
    val PENALTIES: List<Double> = listOf(${TASTE_MODEL.penalties.map(kDouble).join(", ")})
    const val UNSEEN_SHARE = ${kDouble(TASTE_MODEL.unseenShare)}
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
