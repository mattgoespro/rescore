// Runs the Android project's Gradle wrapper from npm scripts. Gradle needs a
// JDK; JAVA_HOME wins, otherwise Android Studio's bundled one is used.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../apps/android/", import.meta.url));
const studioJdks =
  process.platform === "win32"
    ? [
        join(
          process.env.ProgramFiles ?? "C:\Program Files",
          "Android",
          "Android Studio",
          "jbr",
        ),
        join(
          process.env.LOCALAPPDATA ?? "",
          "Programs",
          "Android Studio",
          "jbr",
        ),
      ]
    : process.platform === "darwin"
      ? ["/Applications/Android Studio.app/Contents/jbr/Contents/Home"]
      : [
          "/opt/android-studio/jbr",
          join(process.env.HOME ?? "", "android-studio", "jbr"),
        ];
const javaHome =
  process.env.JAVA_HOME ??
  studioJdks.find((dir) => existsSync(join(dir, "bin")));
if (!javaHome) {
  console.error(
    "No JDK found for the Android build. Install Android Studio or set JAVA_HOME.",
  );
  process.exit(1);
}
const args = ["--console=plain", ...process.argv.slice(2)];
const env = { ...process.env, JAVA_HOME: javaHome };
// A batch file runs through cmd.exe; the arguments are this script's own task names.
const result =
  process.platform === "win32"
    ? spawnSync(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/c", join(project, "gradlew.bat"), ...args],
        { cwd: project, env, stdio: "inherit" },
      )
    : spawnSync(join(project, "gradlew"), args, {
        cwd: project,
        env,
        stdio: "inherit",
      });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
