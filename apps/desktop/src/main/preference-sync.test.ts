import assert from "node:assert/strict";
import { test } from "node:test";
import type { PreferenceDto } from "@rescore/core/wire";
import { CatalogError } from "./catalog-client";
import {
  NEVER,
  reconcileRankingMode,
  syncRankingMode,
} from "./preference-sync";
import { defaultSettings } from "../shared/types";

const at = (minute: number): string =>
  new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const remote = (value: string, minute: number): PreferenceDto => ({
  key: "rankingMode",
  value,
  revision: 1,
  editedAt: at(minute),
});

test("the newer ranking mode choice wins, whichever device made it", () => {
  const local = { rankingMode: "same" as const, rankingModeEditedAt: at(5) };
  assert.deepEqual(reconcileRankingMode(local, remote("diverse", 9)), {
    action: "adopt",
    mode: "diverse",
    editedAt: at(9),
  });
  assert.deepEqual(reconcileRankingMode(local, remote("diverse", 1)), {
    action: "send",
    mode: "same",
    editedAt: at(5),
  });
  assert.deepEqual(reconcileRankingMode(local, remote("same", 1)), {
    action: "none",
  });
  // A value this desktop does not know is left alone.
  assert.deepEqual(reconcileRankingMode(local, remote("loud", 9)), {
    action: "none",
  });
});

test("a catalogue without a choice takes this PC's, and an untimed choice loses to any timed one", () => {
  assert.deepEqual(
    reconcileRankingMode({ rankingMode: "diverse" }, undefined),
    {
      action: "send",
      mode: "diverse",
      editedAt: NEVER,
    },
  );
  assert.equal(
    reconcileRankingMode({ rankingMode: "diverse" }, remote("same", 0)).action,
    "adopt",
  );
});

test("syncing adopts a newer choice, sends an older catalogue one, and leaves an older API alone", async () => {
  const sent: unknown[][] = [];
  const settings = {
    ...defaultSettings(),
    rankingMode: "same" as const,
    rankingModeEditedAt: at(5),
  };
  const client = (preferences: PreferenceDto[] | Error) => ({
    preferences: async () => {
      if (preferences instanceof Error) throw preferences;
      return preferences;
    },
    setPreference: async (...args: unknown[]) => {
      sent.push(args);
    },
  });
  assert.deepEqual(
    await syncRankingMode(client([remote("diverse", 9)]), settings),
    { rankingMode: "diverse", rankingModeEditedAt: at(9) },
  );
  assert.equal(
    await syncRankingMode(client([remote("balanced", 1)]), settings),
    null,
  );
  assert.deepEqual(sent, [["rankingMode", "same", at(5)]]);
  assert.equal(
    await syncRankingMode(client(new CatalogError("Not found", 404)), settings),
    null,
  );
  await assert.rejects(
    syncRankingMode(client(new CatalogError("boom", 500)), settings),
  );
});
