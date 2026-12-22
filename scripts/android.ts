/**
 * The Android app from npm: build and install it on a device, or run Gradle.
 *
 *   tsx scripts/android.ts debug     build, install and launch the debug app
 *   tsx scripts/android.ts release   build and install the release app
 *   tsx scripts/android.ts gradle <task...>
 *
 * It installs on the connected phone or tablet, or on the emulator when no real
 * device is connected. ANDROID_SERIAL chooses another; with two phones or two
 * emulators and no ANDROID_SERIAL, it stops rather than guess. Gradle needs a JDK:
 * JAVA_HOME wins, otherwise Android Studio's bundled one is used.
 *
 * release signs with the key in android-signing.ts and first checks that the
 * app already on the device was signed with it, since Android will not update
 * an app signed with another key.
 */
import {
  spawnSync,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
} from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pickDevice, readyDevices } from "./android-device.ts";
import {
  RELEASE_KEY,
  apksignerDigests,
  keytoolDigest,
  releaseKeystorePath,
  signerMismatch,
} from "./android-signing.ts";
import { fail } from "./ssh.ts";

const project = fileURLToPath(new URL("../apps/android/", import.meta.url));
const IS_WINDOWS = process.platform === "win32";

// The debug build installs beside the release one under its own id.
const APPS = {
  debug: { task: ":app:installDebug", id: "app.rescore.debug" },
  release: { task: ":app:installRelease", id: "app.rescore" },
} as const;

function javaHome(): string {
  const studio = IS_WINDOWS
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
  if (!home) {
    fail(
      "No JDK found for the Android build. Install Android Studio or set JAVA_HOME.",
    );
  }
  return home;
}

// A batch file on Windows has to go through cmd.exe.
function runScript(
  file: string,
  args: readonly string[],
  options: SpawnSyncOptions,
): SpawnSyncReturns<string | Buffer> {
  return IS_WINDOWS
    ? spawnSync(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/c", file, ...args],
        options,
      )
    : spawnSync(file, args, options);
}

function gradle(
  tasks: readonly string[],
  env: Readonly<Record<string, string>> = {},
): number {
  const result = runScript(
    join(project, IS_WINDOWS ? "gradlew.bat" : "gradlew"),
    ["--console=plain", ...tasks],
    {
      cwd: project,
      env: { ...process.env, JAVA_HOME: javaHome(), ...env },
      stdio: "inherit",
    },
  );
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

function sdkDirs(): string[] {
  return [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    IS_WINDOWS ? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk") : null,
    process.platform === "darwin"
      ? join(process.env.HOME ?? "", "Library", "Android", "sdk")
      : join(process.env.HOME ?? "", "Android", "Sdk"),
  ].filter((dir): dir is string => typeof dir === "string" && dir !== "");
}

function adbPath(): string {
  for (const sdk of sdkDirs()) {
    const adb = join(sdk, "platform-tools", IS_WINDOWS ? "adb.exe" : "adb");
    if (existsSync(adb)) {
      return adb;
    }
  }
  return "adb";
}

// From the newest SDK build-tools.
function apksignerPath(): string | null {
  for (const sdk of sdkDirs()) {
    const tools = join(sdk, "build-tools");
    if (!existsSync(tools)) {
      continue;
    }
    const versions = readdirSync(tools).sort((a, b) =>
      b.localeCompare(a, undefined, { numeric: true }),
    );
    for (const version of versions) {
      const apksigner = join(
        tools,
        version,
        IS_WINDOWS ? "apksigner.bat" : "apksigner",
      );
      if (existsSync(apksigner)) {
        return apksigner;
      }
    }
  }
  return null;
}

function adb(args: readonly string[]): SpawnSyncReturns<string> {
  const result = spawnSync(adbPath(), args, { encoding: "utf8" });
  if (result.error) {
    fail(
      `Cannot run adb (${result.error.message}). Install the Android SDK platform-tools.`,
    );
  }
  return result;
}

function device(): string {
  const choice = pickDevice(
    readyDevices(adb(["devices"]).stdout),
    process.env.ANDROID_SERIAL,
  );
  if ("error" in choice) {
    fail(choice.error);
  }
  return choice.serial;
}

function releaseKeyDigest(keystore: string): string {
  if (!existsSync(keystore)) {
    fail(
      [
        `No release keystore at ${keystore}.`,
        "Restore your backup of it there, or set RESCORE_RELEASE_KEYSTORE to where it is.",
        "A new key cannot update the Rescore already on your phone: that needs an",
        "uninstall, which loses its connection (apps/android/README.md, Release key).",
      ].join("\n"),
    );
  }
  const keytool = join(
    javaHome(),
    "bin",
    IS_WINDOWS ? "keytool.exe" : "keytool",
  );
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
  if (!digest) {
    fail(
      `Cannot read the release key in ${keystore}: ${listed.stderr || listed.stdout || listed.error?.message}`,
    );
  }
  return digest;
}

// Digests of the certificates that signed the app on the device; [] when it is absent.
function installedSigners(serial: string, id: string): string[] {
  const listed = adb(["-s", serial, "shell", "pm", "path", id]).stdout ?? "";
  const base = /^package:(.*base\.apk)\s*$/m.exec(listed)?.[1];
  if (!base) {
    return [];
  }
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
    if (pulled.status !== 0) {
      fail(
        `Cannot read the installed ${id}: ${pulled.stderr || pulled.stdout}`,
      );
    }
    const printed = runScript(apksigner, ["verify", "--print-certs", apk], {
      encoding: "utf8",
      env: { ...process.env, JAVA_HOME: javaHome() },
    });
    const digests = apksignerDigests(String(printed.stdout ?? ""));
    if (digests.length === 0) {
      fail(
        `Cannot read the signing key of the installed ${id}: ${String(printed.stderr || printed.stdout)}`,
      );
    }
    return digests;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Stops before Gradle when the device's app was signed with another key.
function checkReleaseKey(serial: string, id: string): void {
  const keystore = releaseKeystorePath();
  const error = signerMismatch({
    installed: installedSigners(serial, id),
    releaseDigest: releaseKeyDigest(keystore),
    keystore,
  });
  if (error) {
    fail(error);
  }
}

function install(command: keyof typeof APPS): void {
  const app = APPS[command];
  const serial = device();
  if (command === "release") {
    checkReleaseKey(serial, app.id);
  }
  console.log(`Building and installing the ${command} app on ${serial}…`);

  // Gradle's install tasks install only on ANDROID_SERIAL when it is set.
  const status = gradle([app.task], { ANDROID_SERIAL: serial });
  if (status !== 0) {
    process.exit(status);
  }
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
    if (launched.status !== 0 || /Error/.test(launched.stdout)) {
      fail(
        `Installed, but could not launch ${app.id}: ${launched.stderr || launched.stdout}`,
      );
    }
  }
  console.log(`Done: ${app.id} on ${serial}.`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "gradle") {
  process.exitCode = gradle(rest);
} else if (command === "debug" || command === "release") {
  install(command);
} else {
  fail("Usage: tsx scripts/android.ts debug | release | gradle <task...>");
}
