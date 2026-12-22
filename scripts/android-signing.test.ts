import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  apksignerDigests,
  keytoolDigest,
  releaseKeystorePath,
  signerMismatch,
} from "./android-signing.ts";

const KEY = "112fd854846f96c3819295015ca6add5ae0dfee1ee3461ab05004c62ff6dac02";
const OTHER = "aa".repeat(32);

describe("keytoolDigest", () => {
  it("reads the SHA-256 line of keytool -list -v", () => {
    const output = [
      "Alias name: androiddebugkey",
      "Certificate fingerprints:",
      "\t SHA1: 01:02:03",
      "\t SHA256: 11:2F:D8:54:84:6F:96:C3:81:92:95:01:5C:A6:AD:D5:AE:0D:FE:E1:EE:34:61:AB:05:00:4C:62:FF:6D:AC:02",
    ].join("\n");
    assert.equal(keytoolDigest(output), KEY);
  });

  it("returns null without one", () => {
    assert.equal(keytoolDigest("keytool error: wrong password"), null);
  });
});

describe("apksignerDigests", () => {
  it("reads every signer's SHA-256 digest", () => {
    const output = [
      "Signer #1 certificate DN: C=US, O=Android, CN=Android Debug",
      `Signer #1 certificate SHA-256 digest: ${KEY}`,
      "Signer #1 certificate SHA-1 digest: 0102",
    ].join("\r\n");
    assert.deepEqual(apksignerDigests(output), [KEY]);
  });

  it("reads build-tools 37's V2 Signer lines", () => {
    const output = `V2 Signer: certificate SHA-256 digest: ${KEY}\nV2 Signer: certificate SHA-1 digest: 0102`;
    assert.deepEqual(apksignerDigests(output), [KEY]);
  });
});

describe("signerMismatch", () => {
  it("passes when the device's app has the release key", () => {
    assert.equal(
      signerMismatch({ installed: [KEY], releaseDigest: KEY, keystore: "k" }),
      null,
    );
  });

  it("passes when the app is not installed", () => {
    assert.equal(
      signerMismatch({ installed: [], releaseDigest: KEY, keystore: "k" }),
      null,
    );
  });

  it("stops on another key, naming both", () => {
    const error = signerMismatch({
      installed: [OTHER],
      releaseDigest: KEY,
      keystore: "C:/k.keystore",
    });
    assert.match(error ?? "", new RegExp(OTHER));
    assert.match(error ?? "", new RegExp(KEY));
    assert.match(error ?? "", /C:\/k\.keystore/);
  });
});

describe("releaseKeystorePath", () => {
  it("takes RESCORE_RELEASE_KEYSTORE when set", () => {
    assert.equal(
      releaseKeystorePath({ RESCORE_RELEASE_KEYSTORE: "D:/keys/r.jks" }),
      "D:/keys/r.jks",
    );
  });

  it("defaults to rescore-release.keystore in .android", () => {
    assert.match(
      releaseKeystorePath({}),
      /[\\/]\.android[\\/]rescore-release\.keystore$/,
    );
  });
});
