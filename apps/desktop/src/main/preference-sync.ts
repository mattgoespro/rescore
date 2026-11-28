import type { PreferenceDto } from "@rescore/core/wire";
import type { RankingMode } from "@rescore/core/ranking-types";
import { CatalogError, type CatalogClient } from "./catalog-client";
import type { Settings } from "../shared/types";

const RANKING_MODES: readonly RankingMode[] = ["balanced", "same", "diverse"];

/** A ranking mode chosen before it had a time loses to any real choice. */
export const NEVER = "1970-01-01T00:00:00.000Z";

export type Reconciled =
  | { action: "adopt"; mode: RankingMode; editedAt: string }
  | { action: "send"; mode: RankingMode; editedAt: string }
  | { action: "none" };

/**
 * Whether this PC adopts the catalogue's ranking mode or sends its own: the
 * newer choice wins, and a catalogue without one takes this PC's. A value
 * the desktop does not know is ignored.
 */
export function reconcileRankingMode(
  local: Pick<Settings, "rankingMode" | "rankingModeEditedAt">,
  remote: PreferenceDto | undefined,
): Reconciled {
  const editedAt = local.rankingModeEditedAt ?? NEVER;
  if (!remote) return { action: "send", mode: local.rankingMode, editedAt };
  if (remote.editedAt > editedAt)
    return (RANKING_MODES as readonly string[]).includes(remote.value)
      ? {
          action: "adopt",
          mode: remote.value as RankingMode,
          editedAt: remote.editedAt,
        }
      : { action: "none" };
  if (remote.editedAt < editedAt && remote.value !== local.rankingMode)
    return { action: "send", mode: local.rankingMode, editedAt };
  return { action: "none" };
}

/**
 * Brings this PC's ranking mode and the catalogue's into line. Returns the
 * settings to store when the catalogue's choice wins, or null. A catalogue
 * without shared preferences (an older API) leaves the local choice alone.
 */
export async function syncRankingMode(
  client: Pick<CatalogClient, "preferences" | "setPreference">,
  local: Settings,
): Promise<Partial<Settings> | null> {
  let remote: PreferenceDto | undefined;
  try {
    remote = (await client.preferences()).find(
      (preference) => preference.key === "rankingMode",
    );
  } catch (error) {
    if (error instanceof CatalogError && error.status === 404) return null;
    throw error;
  }
  const step = reconcileRankingMode(local, remote);
  if (step.action === "adopt")
    return step.mode === local.rankingMode &&
      step.editedAt === local.rankingModeEditedAt
      ? null
      : { rankingMode: step.mode, rankingModeEditedAt: step.editedAt };
  if (step.action === "send") {
    try {
      await client.setPreference("rankingMode", step.mode, step.editedAt);
    } catch (error) {
      // Another device chose since; the next sync signal adopts its choice.
      if (!(error instanceof CatalogError && error.status === 409)) throw error;
    }
  }
  return null;
}
