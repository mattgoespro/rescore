import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultSettings,
  needsCatalogConnection,
  normalizeSettings,
  remoteApiAddress,
  remoteCatalog,
  sameCatalogConnection,
} from "./settings";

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

test("an address may leave out its scheme", () => {
  for (const [typed, address] of [
    ["rescore.example.com/", "https://rescore.example.com"],
    ["192.168.1.20:3848", "http://192.168.1.20:3848"],
    ["localhost:3848", "http://localhost:3848"],
    ["desktop-abc:3848", "http://desktop-abc:3848"],
    ["mypc.lan:3848", "http://mypc.lan:3848"],
    ["[fe80::1]:3848", "http://[fe80::1]:3848"],
    ["[2001:db8::1]", "https://[2001:db8::1]"],
    ["172.32.0.1", "https://172.32.0.1"],
    ["http://rescore.example.com", "http://rescore.example.com"],
    ["", null],
    ["not a url", null],
  ] as const) {
    assert.equal(remoteApiAddress(typed), address);
  }
});

test("a new profile has no catalogue until one is chosen", () => {
  const fresh = normalizeSettings();
  assert.equal(fresh.catalogSource, "remote");
  assert.equal(needsCatalogConnection(fresh), true);
  assert.equal(
    needsCatalogConnection({ ...fresh, catalogSource: "this-pc" }),
    false,
  );
  assert.equal(
    needsCatalogConnection({
      ...fresh,
      remoteApiUrl: "https://rescore.example.com",
      remoteApiKey: "rsk_key",
    }),
    false,
  );
});

test("a profile saved before the source was a choice stays on this PC", () => {
  const old = normalizeSettings({ rankingMode: "balanced" });
  assert.equal(old.catalogSource, "this-pc");
  assert.equal(needsCatalogConnection(old), false);
});

test("choosing this PC or another remote is a new connection; a theme is not", () => {
  const fresh = defaultSettings();
  const remote = {
    ...fresh,
    remoteApiUrl: "https://rescore.example.com",
    remoteApiKey: "rsk_key",
  };
  assert.equal(
    sameCatalogConnection(fresh, { ...fresh, catalogSource: "this-pc" }),
    false,
  );
  assert.equal(sameCatalogConnection(fresh, remote), false);
  assert.equal(
    sameCatalogConnection(remote, { ...remote, remoteApiKey: "rsk_other" }),
    false,
  );
  assert.equal(
    sameCatalogConnection(
      remote,
      normalizeSettings({ ...remote, themeMode: "light" }),
    ),
    true,
  );
});
