import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeSettings, remoteCatalog } from "./settings";

test("drops stored TMDb keys from settings", () => {
  const settings = normalizeSettings({
    tmdbApiKey: "legacy-key",
    tmdbApiKeys: ["first-key", "second-key"],
  });
  assert.equal("tmdbApiKey" in settings, false);
  assert.equal("tmdbApiKeys" in settings, false);
});

test("drops unsupported region and IMDb endpoint settings when loading old profiles", () => {
  const settings = normalizeSettings({
    region: "ZA",
    imdbApiUrl: "https://obsolete.example",
  });
  assert.equal("region" in settings, false);
  assert.equal("imdbApiUrl" in settings, false);
});

test("a remote catalogue needs the remote choice, an address and a key", () => {
  const remote = normalizeSettings({
    catalogSource: "remote",
    remoteApiUrl: " https://rescore.example.com/api/ ",
    remoteApiKey: " rsk_key ",
  });
  assert.deepEqual(remoteCatalog(remote), {
    url: "https://rescore.example.com/api",
    key: "rsk_key",
  });
  assert.equal(remoteCatalog({ ...remote, catalogSource: "this-pc" }), null);
  assert.equal(remoteCatalog({ ...remote, remoteApiKey: "" }), null);
  assert.equal(remoteCatalog({ ...remote, remoteApiUrl: "ftp://x" }), null);
  assert.equal(remoteCatalog({ ...remote, remoteApiUrl: "not a url" }), null);
  assert.equal(
    normalizeSettings({ catalogSource: "elsewhere" as never }).catalogSource,
    "this-pc",
  );
});
