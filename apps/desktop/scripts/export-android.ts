// Writes the tables and ranking fixture the Android app shares with desktop.
// Run after changing languages, age ratings, default filters or ranking:
//   npm run export:android --workspace=rescore
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { androidExports } from "../src/main/android-export";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
for (const file of androidExports()) {
  const target = join(root, file.path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.text, "utf8");
  console.log(`Wrote ${file.path}`);
}
