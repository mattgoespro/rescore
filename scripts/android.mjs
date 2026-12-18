// The Android app from npm: build and install it on a device, or run Gradle.
//
//   node scripts/android.mjs debug     build, install and launch the debug app
//   node scripts/android.mjs release   build and install the release app
//   node scripts/android.mjs gradle <task...>
//
// It installs on the connected phone or tablet, or on the emulator when no real
// device is connected. ANDROID_SERIAL chooses another; with two phones or two
// emulators and no ANDROID_SERIAL, it stops rather than guess. Gradle needs a JDK:
// JAVA_HOME wins, otherwise Android Studio's bundled one is used.
//
// release signs with the key in android-signing.mjs and first checks that the
// app already on the device was signed with it, since Android will not update
// an app signed with another key.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pickDevice, readyDevices } from "./android-device.mjs";
import {
  RELEASE_KEY,
  apksignerDigests,
  compareSigners,
  keytoolDigest,
  releaseKeystorePath,
} from "./android-signing.mjs";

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

/** Runs a tool that is a batch file on Windows, which goes through cmd.exe. */
function runScript(file, args, options) {
  return windows
    ? spawnSync(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/c", file, ...args],
        options,
      )
    : spawnSync(file, args, options);
}

function gradle(tasks, env = {}) {
  // The arguments are this script's own task names.
  const result = runScript(
    join(project, windows ? "gradlew.bat" : "gradlew"),
    ["--console=plain", ...tasks],
    {
      cwd: project,
      env: { ...process.env, JAVA_HOME: javaHome(), ...env },
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function sdkDirs() {
  return [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    windows ? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk") : null,
    process.platform === "darwin"
      ? join(process.env.HOME ?? "", "Library", "Android", "sdk")
      : join(process.env.HOME ?? "", "Android", "Sdk"),
  ].filter(Boolean);
}

function adbPath() {
  for (const sdk of sdkDirs()) {
    const adb = join(sdk, "platform-tools", windows ? "adb.exe" : "adb");
    if (existsSync(adb)) return adb;
  }
  return "adb";
}

/** apksigner from the newest SDK build-tools, or null. */
function apksignerPath() {
  for (const sdk of sdkDirs()) {
    const tools = join(sdk, "build-tools");
    if (!existsSync(tools)) continue;
    const versions = readdirSync(tools).sort((a, b) =>
      b.localeCompare(a, undefined, { numeric: true }),
    );
    for (const version of versions) {
      const apksigner = join(
        tools,
        version,
        windows ? "apksigner.bat" : "apksigner",
      );
      if (existsSync(apksigner)) return apksigner;
    }
  }
  return null;
}

function adb(args) {
  const result = spawnSync(adbPath(), args, { encoding: "utf8" });
  if (result.error)
    fail(
      `Cannot run adb (${result.error.message}). Install the Android SDK platform-tools.`,
    );
  return result;
}

/** The one device to install on (android-device.mjs says which). */
function device() {
  const { serial, error } = pickDevice(
    readyDevices(adb(["devices"]).stdout),
    process.env.ANDROID_SERIAL,
  );
  if (error) fail(error);
  return serial;
}

/** The release key's SHA-256 digest; stops when its keystore is missing. */
function releaseKeyDigest(keystore) {
  if (!existsSync(keystore))
    fail(
      [
        `No release keystore at ${keystore}.`,
        "Restore your backup of it there, or set RESCORE_RELEASE_KEYSTORE to where it is.",
        "A new key cannot update the Rescore already on your phone: that needs an",
        "uninstall, which loses its pairing (apps/android/README.md, Release key).",
      ].join("\n"),
    );
  const keytool = join(javaHome(), "bin", windows ? "keytool.exe" : "keytool");
  const listed = spawnSync(
    keytool,
    [
      "-list",
      "-v",
      "-keystore",
      keystore,
      "-alias",
      RELEASE_KEY.alias,
      "-storepass",
      RELEASE_KEY.password,
    ],
    { encoding: "utf8" },
  );
  const digest = keytoolDigest(listed.stdout ?? "");
  if (!digest)
    fail(
      `Cannot read the release key in ${keystore}: ${listed.stderr || listed.stdout || listed.error?.message}`,
    );
  return digest;
}

/** SHA-256 digests of the certificates that signed the app on the device; [] if absent. */
function installedSigners(serial, id) {
  const listed = adb(["-s", serial, "shell", "pm", "path", id]).stdout ?? "";
  const base = /^package:(.*base\.apk)\s*$/m.exec(listed)?.[1];
  if (!base) return [];
  const apksigner = apksignerPath();
  if (!apksigner) {
    console.warn(
      "No apksigner in the Android SDK build-tools: skipping the signing-key check.",
    );
    return [];
  }
  const dir = mkdtempSync(join(tmpdir(), "rescore-installed-"));
  try {
    const apk = join(dir, "base.apk");
    const pulled = adb(["-s", serial, "pull", base, apk]);
    if (pulled.status !== 0)
      fail(
        `Cannot read the installed ${id}: ${pulled.stderr || pulled.stdout}`,
      );
    const printed = runScript(apksigner, ["verify", "--print-certs", apk], {
      encoding: "utf8",
      env: { ...process.env, JAVA_HOME: javaHome() },
    });
    const digests = apksignerDigests(printed.stdout ?? "");
    if (digests.length === 0)
      fail(
        `Cannot read the signing key of the installed ${id}: ${printed.stderr || printed.stdout}`,
      );
    return digests;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Stops before Gradle when the device's app was signed with another key. */
function checkReleaseKey(serial, id) {
  const keystore = releaseKeystorePath();
  const { error } = compareSigners(
    installedSigners(serial, id),
    releaseKeyDigest(keystore),
    keystore,
  );
  if (error) fail(error);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "gradle") {
  process.exitCode = gradle(rest);
} else if (command === "debug" || command === "release") {
  const app = APPS[command];
  const serial = device();
  if (command === "release") checkReleaseKey(serial, app.id);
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
