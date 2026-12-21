import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRemoteConnection } from "./remote-connection";

const url = "https://rescore.example.com";
const form = {
  address: "rescore.example.com",
  credential: "password",
  secret: "correct horse",
  saved: { remoteApiUrl: "", remoteApiKey: "" },
  signIn: async (address: string, password: string) => ({
    remoteApiUrl: address,
    remoteApiKey: `key for ${password}`,
  }),
} as const;

test("a password signs in, and a key is used as it is", async () => {
  assert.deepEqual(await resolveRemoteConnection(form), {
    remoteApiUrl: url,
    remoteApiKey: "key for correct horse",
  });
  assert.deepEqual(
    await resolveRemoteConnection({
      ...form,
      credential: "key",
      secret: " rsk_key ",
    }),
    { remoteApiUrl: url, remoteApiKey: "rsk_key" },
  );
});

test("a blank password keeps the saved key for the same server only", async () => {
  const saved = { remoteApiUrl: url, remoteApiKey: "rsk_saved" };
  assert.deepEqual(
    await resolveRemoteConnection({ ...form, secret: "", saved }),
    saved,
  );
  await assert.rejects(
    resolveRemoteConnection({
      ...form,
      address: "other.example.com",
      secret: "",
      saved,
    }),
    /password/,
  );
});

test("an unusable address is reported before anything is sent", async () => {
  await assert.rejects(
    resolveRemoteConnection({ ...form, address: "not a url" }),
    /address/,
  );
});
