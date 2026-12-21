import assert from "node:assert/strict";
import { test } from "node:test";
import { signInToCatalog } from "./catalog-sign-in";

function serverAnswering(status: number, body: unknown) {
  const requests: { readonly url: string; readonly body: unknown }[] = [];
  const send: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return Response.json(body, { status });
  };
  return { send, requests };
}

const attempt = {
  address: "rescore.example.com",
  password: "correct horse",
  deviceName: "DESKTOP",
};

test("the password brings back this PC's key", async () => {
  const { send, requests } = serverAnswering(201, {
    device: { id: "1", name: "DESKTOP", createdAt: "2026-01-01T00:00:00Z" },
    key: "rsk_new",
  });
  assert.deepEqual(await signInToCatalog({ ...attempt, send }), {
    remoteApiUrl: "https://rescore.example.com",
    remoteApiKey: "rsk_new",
  });
  assert.deepEqual(requests, [
    {
      url: "https://rescore.example.com/v1/sign-in",
      body: { password: "correct horse", name: "DESKTOP" },
    },
  ]);
});

test("a refusal gives the server's reason", async () => {
  const wrong = serverAnswering(403, { error: "Wrong password." });
  await assert.rejects(
    signInToCatalog({ ...attempt, send: wrong.send }),
    /^Error: Wrong password\.$/,
  );
  const old = serverAnswering(401, { error: "Unauthorized" });
  await assert.rejects(
    signInToCatalog({ ...attempt, send: old.send }),
    /Update its API/,
  );
  const other = serverAnswering(200, { hello: "world" });
  await assert.rejects(
    signInToCatalog({ ...attempt, send: other.send }),
    /not a Rescore API/,
  );
});

test("a password is never sent readable over the internet", async () => {
  const { send, requests } = serverAnswering(201, {});
  await assert.rejects(
    signInToCatalog({
      ...attempt,
      address: "http://rescore.example.com",
      send,
    }),
    /plain HTTP/,
  );
  assert.equal(requests.length, 0);
});
