import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  pickDevice,
  readyDevices,
  type DeviceChoice,
} from "./android-device.ts";

function errorOf(choice: DeviceChoice): string {
  assert.ok(
    "error" in choice,
    `expected an error, got ${JSON.stringify(choice)}`,
  );
  return choice.error;
}

describe("pickDevice", () => {
  it("prefers a connected phone over an emulator", () => {
    assert.deepEqual(pickDevice(["emulator-5554", "10ADAS26G1003QH"]), {
      serial: "10ADAS26G1003QH",
    });
  });

  it("counts a Wi-Fi debugging phone as a real device", () => {
    assert.deepEqual(pickDevice(["emulator-5554", "192.168.1.20:37099"]), {
      serial: "192.168.1.20:37099",
    });
  });

  it("falls back to the emulator when no phone is connected", () => {
    assert.deepEqual(pickDevice(["emulator-5554"]), {
      serial: "emulator-5554",
    });
  });

  it("lets ANDROID_SERIAL choose the emulator over a phone", () => {
    assert.deepEqual(
      pickDevice(["10ADAS26G1003QH", "emulator-5554"], "emulator-5554"),
      { serial: "emulator-5554" },
    );
  });

  it("refuses an ANDROID_SERIAL that is not connected", () => {
    assert.match(
      errorOf(pickDevice(["emulator-5554"], "10ADAS26G1003QH")),
      /not connected/,
    );
  });

  it("refuses to choose between two phones or two emulators", () => {
    assert.match(
      errorOf(pickDevice(["phone-a", "phone-b", "emulator-5554"])),
      /Several devices connected \(phone-a, phone-b\)/,
    );
    assert.match(
      errorOf(pickDevice(["emulator-5554", "emulator-5556"])),
      /Several emulators/,
    );
  });

  it("says so when nothing is connected", () => {
    assert.match(errorOf(pickDevice([])), /No device connected/);
  });
});

describe("readyDevices", () => {
  it("lists ready devices only, skipping the header", () => {
    const output =
      "List of devices attached\r\n10ADAS26G1003QH\tdevice\r\nemulator-5554\toffline\r\nabc\tunauthorized\r\nemulator-5556\tdevice\r\n\r\n";
    assert.deepEqual(readyDevices(output), [
      "10ADAS26G1003QH",
      "emulator-5556",
    ]);
  });
});
