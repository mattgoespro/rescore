import assert from "node:assert/strict";
import { test } from "node:test";
import { pairingUri } from "./devices.js";

test("a pairing code holds the address and the key", () => {
  const uri = new URL(pairingUri("https://203-0-113-7.sslip.io", "rsk_k+/"));
  assert.equal(uri.protocol, "rescore:");
  assert.equal(uri.searchParams.get("url"), "https://203-0-113-7.sslip.io");
  assert.equal(uri.searchParams.get("key"), "rsk_k+/");
});
