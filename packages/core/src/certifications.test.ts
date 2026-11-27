import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGE_RATINGS,
  EQUIVALENT_RATINGS,
  equivalentRatings,
} from "./certifications.js";

// The catalogue's comparison (certificationKey in the API).
const key = (rating: string) =>
  rating.replace(/[ -]/g, "").replace(/[a-z]+/g, (s) => s.toUpperCase());

test("each rating belongs to one age rating, in one spelling", () => {
  const owner = new Map<string, string>();
  for (const age of AGE_RATINGS) {
    for (const rating of EQUIVALENT_RATINGS[age]) {
      assert.ok(!rating.includes(","), `${rating} would split the query`);
      assert.equal(owner.get(key(rating)), undefined, `${age}: ${rating}`);
      owner.set(key(rating), age);
    }
  }
});

test("choosing every age rating stays within the API's list limit", () => {
  assert.ok(equivalentRatings(AGE_RATINGS).length <= 400);
});
