// Which connected Android device `npm run android:*` installs on.

/** Emulators list themselves as emulator-<port>; anything else is a real device. */
const isEmulator = (serial) => serial.startsWith("emulator-");

/** The serials `adb devices` lists as ready, in its order. */
export function readyDevices(adbDevicesOutput) {
  return adbDevicesOutput
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === "device")
    .map(([serial]) => serial);
}

/**
 * ANDROID_SERIAL when set; otherwise the connected phone or tablet, and an
 * emulator only when no real device is connected. Returns { serial } or
 * { error } when the choice is not clear.
 */
export function pickDevice(listed, chosen) {
  if (chosen) {
    return listed.includes(chosen)
      ? { serial: chosen }
      : {
          error: `Device ${chosen} (ANDROID_SERIAL) is not connected. Connected: ${listed.join(", ") || "none"}.`,
        };
  }
  if (listed.length === 0)
    return {
      error:
        "No device connected. Connect one over USB or Wi-Fi debugging, or start an emulator.",
    };
  const real = listed.filter((serial) => !isEmulator(serial));
  const candidates = real.length > 0 ? real : listed;
  if (candidates.length > 1)
    return {
      error: `Several ${real.length > 0 ? "devices" : "emulators"} connected (${candidates.join(", ")}). Set ANDROID_SERIAL to the one to install on.`,
    };
  return { serial: candidates[0] };
}
