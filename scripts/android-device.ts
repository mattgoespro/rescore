// Which connected Android device `npm run android:*` installs on.

export type DeviceChoice =
  { readonly serial: string } | { readonly error: string };

function isEmulator(serial: string): boolean {
  return serial.startsWith("emulator-");
}

export function readyDevices(adbDevicesOutput: string): string[] {
  return adbDevicesOutput
    .split(/\r?\n/)
    .slice(1)
    .flatMap((line) => {
      const [serial, state] = line.trim().split(/\s+/);
      return serial && state === "device" ? [serial] : [];
    });
}

/**
 * ANDROID_SERIAL when set; otherwise the connected phone or tablet, and an
 * emulator only when no real device is connected.
 */
export function pickDevice(
  listed: readonly string[],
  chosen?: string,
): DeviceChoice {
  if (chosen) {
    return listed.includes(chosen)
      ? { serial: chosen }
      : {
          error: `Device ${chosen} (ANDROID_SERIAL) is not connected. Connected: ${listed.join(", ") || "none"}.`,
        };
  }
  const real = listed.filter((serial) => !isEmulator(serial));
  const candidates = real.length > 0 ? real : listed;
  const [only, ...others] = candidates;
  if (only === undefined) {
    return {
      error:
        "No device connected. Connect one over USB or Wi-Fi debugging, or start an emulator.",
    };
  }
  if (others.length > 0) {
    return {
      error: `Several ${real.length > 0 ? "devices" : "emulators"} connected (${candidates.join(", ")}). Set ANDROID_SERIAL to the one to install on.`,
    };
  }
  return { serial: only };
}
