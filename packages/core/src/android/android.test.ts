import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { androidOutputs } from "./index.js";
import { kDouble, kString } from "./kotlin.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

test("the Android app's generated Kotlin and ranking fixture match the core", () => {
  for (const file of androidOutputs()) {
    const committed = readFileSync(join(root, file.path), "utf8").replace(
      /\r\n/g,
      "\n",
    );
    assert.equal(
      committed,
      file.text,
      `${file.path} is stale. Run npm run generate-kotlin -w packages/core.`,
    );
  }
});

test("Kotlin literals keep their text and their double", () => {
  assert.equal(kString('a "b" $c \\d'), '"a \\"b\\" \\$c \\\\d"');
  assert.equal(kDouble(8), "8.0");
  assert.equal(kDouble(0.1 + 0.2), "0.30000000000000004");
  assert.equal(kDouble(-0.25), "-0.25");
});
