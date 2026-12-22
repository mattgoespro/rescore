/**
 * The key `npm run android:release` signs with, and whether the phone's Rescore
 * was signed with it. Android refuses an update signed with another key, and
 * uninstalling to get past that loses the app's connection.
 */
import { homedir } from "node:os";
import { join } from "node:path";

// Must match the release signing config in apps/android/app/build.gradle.kts.
export const RELEASE_KEY = {
  alias: "androiddebugkey",
  password: "android",
} as const;

export type SignerCheck = {
  readonly installed: readonly string[];
  readonly releaseDigest: string;
  readonly keystore: string;
};

export function releaseKeystorePath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (
    env.RESCORE_RELEASE_KEYSTORE ??
    join(homedir(), ".android", "rescore-release.keystore")
  );
}

function normalize(digest: string): string {
  return digest.replace(/:/g, "").toLowerCase();
}

// The SHA-256 line of `keytool -list -v`.
export function keytoolDigest(output: string): string | null {
  const digest = /^\s*SHA256:\s*([0-9A-Fa-f:]+)\s*$/m.exec(output)?.[1];
  return digest === undefined ? null : normalize(digest);
}

// Every signer's digest from `apksigner verify --print-certs`.
export function apksignerDigests(output: string): string[] {
  return [
    ...output.matchAll(/certificate SHA-256 digest:\s*([0-9A-Fa-f:]+)/g),
  ].flatMap((match) => (match[1] === undefined ? [] : [normalize(match[1])]));
}

// Why the install would fail, when the installed app has another signer.
export function signerMismatch({
  installed,
  releaseDigest,
  keystore,
}: SignerCheck): string | null {
  if (installed.length === 0 || installed.includes(releaseDigest)) {
    return null;
  }
  return [
    "The Rescore on this device was signed with a different key than the release key:",
    `  on the device:  ${installed.join(", ")}`,
    `  release key:    ${releaseDigest} (${keystore})`,
    "Android will not update it, and uninstalling it loses its connection.",
    "Point RESCORE_RELEASE_KEYSTORE at the keystore that signed the installed app,",
    "or restore that keystore to the path above. Uninstall only if that key is lost.",
  ].join("\n");
}
