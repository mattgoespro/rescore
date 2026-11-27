import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { androidExports } from "./android-export";

test("the Android app's shared tables and ranking fixture match desktop", () => {
  const root = join(__dirname, "../../../..");
  for (const file of androidExports()) {
    const committed = readFileSync(join(root, file.path), "utf8").replace(
      /\r\n/g,
      "\n",
    );
    assert.equal(
      committed,
      file.text,
      `${file.path} is stale. Run npm run export:android --workspace=rescore.`,
    );
  }
});
