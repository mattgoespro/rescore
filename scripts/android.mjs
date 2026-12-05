// The Android app from npm: build and install it on a device, or run Gradle.
//
//   node scripts/android.mjs debug     build, install and launch the debug app
//   node scripts/android.mjs release   build and install the release app
//   node scripts/android.mjs gradle <task...>
//
// With more than one device connected, set ANDROID_SERIAL to choose one; the
// script will not install on every device at once. Gradle needs a JDK:
// JAVA_HOME wins, otherwise Android Studio's bundled one is used.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../apps/android/", import.meta.url));
const windows = process.platform === "win32";

/** The debug build installs beside the release one under its own id. */
const APPS = {
  debug: { task: ":app:installDebug", id: "app.rescore.debug" },
  release: { task: ":app:installRelease", id: "app.rescore" },
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

function javaHome() {
  const studio = windows
    ? [
        join(
          process.env.ProgramFiles ?? "C:\\Program Files",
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
  const home =
    process.env.JAVA_HOME ?? studio.find((dir) => existsSync(join(dir, "bin")));
  if (!home)
    fail(
      "No JDK found for the Android build. Install Android Studio or set JAVA_HOME.",
    );
  return home;
}

function gradle(tasks, env = {}) {
  const args = ["--console=plain", ...tasks];
  const options = {
    cwd: project,
    env: { ...process.env, JAVA_HOME: javaHome(), ...env },
    stdio: "inherit",
  };
  // A batch file runs through cmd.exe; the arguments are this script's own task names.
  const result = windows
    ? spawnSync(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/c", join(project, "gradlew.bat"), ...args],
        options,
      )
    : spawnSync(join(project, "gradlew"), args, options);
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function adbPath() {
  const sdks = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    windows ? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk") : null,
    process.platform === "darwin"
      ? join(process.env.HOME ?? "", "Library", "Android", "sdk")
      : join(process.env.HOME ?? "", "Android", "Sdk"),
  ];
  for (const sdk of sdks) {
    if (!sdk) continue;
    const adb = join(sdk, "platform-tools", windows ? "adb.exe" : "adb");
    if (existsSync(adb)) return adb;
  }
  return "adb";
}

function adb(args) {
  const result = spawnSync(adbPath(), args, { encoding: "utf8" });
  if (result.error)
    fail(
      `Cannot run adb (${result.error.message}). Install the Android SDK platform-tools.`,
    );
  return result;
}

/** The one device to install on: ANDROID_SERIAL, or the only one connected. */
function device() {
  const listed = adb(["devices"])
    .stdout.split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === "device")
    .map(([serial]) => serial);
  const chosen = process.env.ANDROID_SERIAL;
  if (chosen) {
    if (!listed.includes(chosen))
      fail(
        `Device ${chosen} (ANDROID_SERIAL) is not connected. Connected: ${listed.join(", ") || "none"}.`,
      );
    return chosen;
  }
  if (listed.length === 0)
    fail(
      "No device connected. Connect one over USB or Wi-Fi debugging, or start an emulator.",
    );
  if (listed.length > 1)
    fail(
      `Several devices connected (${listed.join(", ")}). Set ANDROID_SERIAL to the one to install on.`,
    );
  return listed[0];
}

const [command, ...rest] = process.argv.slice(2);
if (command === "gradle") {
  process.exitCode = gradle(rest);
} else if (command === "debug" || command === "release") {
  const app = APPS[command];
  const serial = device();
  console.log(`Building and installing the ${command} app on ${serial}…`);
  // Gradle's install tasks install only on ANDROID_SERIAL when it is set.
  const status = gradle([app.task], { ANDROID_SERIAL: serial });
  if (status !== 0) process.exit(status);
  if (command === "debug") {
    const launched = adb([
      "-s",
      serial,
      "shell",
      "am",
      "start",
      "-W",
      "-n",
      `${app.id}/app.rescore.MainActivity`,
    ]);
    process.stdout.write(launched.stdout);
    if (launched.status !== 0 || /Error/.test(launched.stdout))
      fail(
        `Installed, but could not launch ${app.id}: ${launched.stderr || launched.stdout}`,
      );
  }
  console.log(`Done: ${app.id} on ${serial}.`);
} else {
  fail("Usage: node scripts/android.mjs debug | release | gradle <task...>");
}
