// Writes the Kotlin and test fixture the Android app takes from the core.
// Run after changing wire schemas, Discover tables or the ranker:
//   npm run generate-kotlin -w packages/core
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { androidOutputs } from "../src/android/index.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
for (const file of androidOutputs()) {
  const target = join(root, file.path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.text, "utf8");
  console.log(`Wrote ${file.path}`);
}
