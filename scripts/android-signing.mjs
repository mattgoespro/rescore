// The key `npm run android:release` signs with, and whether the phone's Rescore
// was signed with it. Android refuses an update signed with another key, and
// uninstalling to get past that loses the app's pairing.
import { homedir } from "node:os";
import { join } from "node:path";

/** Must match the release signing config in apps/android/app/build.gradle.kts. */
export const RELEASE_KEY = {
  alias: "androiddebugkey",
  password: "android",
};

/** RESCORE_RELEASE_KEYSTORE, or the keystore beside debug.keystore. */
export function releaseKeystorePath(env = process.env) {
  return (
    env.RESCORE_RELEASE_KEYSTORE ??
    join(homedir(), ".android", "rescore-release.keystore")
  );
}

const normalize = (digest) => digest.replace(/:/g, "").toLowerCase();

/** The SHA-256 certificate digest from `keytool -list -v`, or null. */
export function keytoolDigest(output) {
  const match = /^\s*SHA256:\s*([0-9A-Fa-f:]+)\s*$/m.exec(output);
  return match ? normalize(match[1]) : null;
}

/** Every signer's SHA-256 certificate digest from `apksigner verify --print-certs`. */
export function apksignerDigests(output) {
  return [
    ...output.matchAll(/certificate SHA-256 digest:\s*([0-9A-Fa-f:]+)/g),
  ].map((match) => normalize(match[1]));
}

/**
 * Returns { error } when the installed app was signed with a key other than the
 * release key, so the install would fail; otherwise {}.
 */
export function compareSigners(installed, releaseDigest, keystore) {
  if (installed.length === 0 || installed.includes(releaseDigest)) return {};
  return {
    error: [
      "The Rescore on this device was signed with a different key than the release key:",
      `  on the device:  ${installed.join(", ")}`,
      `  release key:    ${releaseDigest} (${keystore})`,
      "Android will not update it, and uninstalling it loses its pairing.",
      "Point RESCORE_RELEASE_KEYSTORE at the keystore that signed the installed app,",
      "or restore that keystore to the path above. Uninstall only if that key is lost.",
    ].join("\n"),
  };
}
