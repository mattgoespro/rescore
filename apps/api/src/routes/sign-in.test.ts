import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../app.js";
import { CatalogDatabase } from "../catalog/database.js";
import { AccessPassword } from "../services/access-password.js";
import { createAttemptLimit } from "../services/attempt-limit.js";
import { ClientKeys } from "../services/client-keys.js";
import { RatingsStore } from "../services/ratings-store.js";
import { clientKeyAuth } from "../services/runtime-auth.js";

const PASSWORD = "correct horse battery";

async function startNetworkListener() {
  const folder = mkdtempSync(join(tmpdir(), "rescore-sign-in-"));
  const passwordFile = join(folder, "password.json");
  const db = new CatalogDatabase(":memory:");
  const keys = new ClientKeys(join(folder, "clients.json"));
  const password = new AccessPassword(passwordFile);
  const app = createApp(new RatingsStore(db), db, {
    auth: clientKeyAuth(keys),
    signIn: { keys, password },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    keys,
    password,
    passwordFile,
    signIn: (body: unknown, forwardedFor = "198.51.100.1") =>
      fetch(`${base}/v1/sign-in`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": forwardedFor,
        },
        body: JSON.stringify(body),
      }),
    close: () => {
      server.close();
      db.close();
    },
  };
}

test("the password gets a device its own key, which opens the catalogue", async () => {
  const network = await startNetworkListener();
  try {
    await network.password.set(PASSWORD);
    assert.ok(!readFileSync(network.passwordFile, "utf8").includes(PASSWORD));
    const response = await network.signIn({ password: PASSWORD, name: "PC" });
    assert.equal(response.status, 201);
    const { key } = (await response.json()) as { key: string };
    const health = await fetch(`${network.base}/health`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    assert.equal(health.status, 200);

    // A reinstalled PC signs in under the name its old key still holds.
    await network.signIn({ password: PASSWORD, name: "pc" });
    assert.deepEqual(
      network.keys.list().map((device) => device.name),
      ["PC", "pc (2)"],
    );
  } finally {
    network.close();
  }
});

test("sign-in refuses without a password set, a wrong one, and a bad request", async () => {
  const network = await startNetworkListener();
  try {
    const attempt = { password: PASSWORD, name: "PC" };
    assert.equal((await network.signIn(attempt)).status, 404);
    await network.password.set(PASSWORD);
    assert.equal(
      (await network.signIn({ ...attempt, password: "nope" })).status,
      403,
    );
    assert.equal((await network.signIn({ password: PASSWORD })).status, 400);
    assert.equal((await fetch(`${network.base}/health`)).status, 401);
    await network.password.clear();
    assert.equal((await network.signIn(attempt)).status, 404);
    assert.equal(network.keys.count(), 0);
  } finally {
    network.close();
  }
});

test("wrong passwords lock out their own address, whatever else it claims", async () => {
  const network = await startNetworkListener();
  try {
    await network.password.set(PASSWORD);
    const wrong = { password: "wrong password", name: "PC" };
    const guesses = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        network.signIn(wrong, `203.0.113.${n}, 198.51.100.9`),
      ),
    );
    assert.deepEqual(
      guesses.map((response) => response.status).sort(),
      [403, 403, 403, 403, 403, 429],
    );
    const right = { password: PASSWORD, name: "PC" };
    const refused = await network.signIn(right, "198.51.100.9");
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers.get("retry-after")) > 0);
    assert.equal((await network.signIn(right, "198.51.100.10")).status, 201);
  } finally {
    network.close();
  }
});

test("the limit forgives successes, caps all addresses together and expires", () => {
  let now = 0;
  const take = createAttemptLimit({
    perAddress: 2,
    total: 3,
    windowMs: 1000,
    now: () => now,
  });
  for (let i = 0; i < 5; i++) {
    const attempt = take("a");
    assert.equal(attempt.kind, "allowed");
    if (attempt.kind === "allowed") {
      attempt.forgive();
    }
  }
  take("a");
  take("a");
  assert.equal(take("a").kind, "refused");
  assert.equal(take("b").kind, "allowed");
  assert.deepEqual(take("c"), { kind: "refused", retryAfterSeconds: 1 });
  now = 1000;
  assert.equal(take("a").kind, "allowed");
});

test("a short password is not accepted", async () => {
  const network = await startNetworkListener();
  try {
    await assert.rejects(network.password.set("short"), /10 to 200/);
    assert.equal(network.password.isSet(), false);
  } finally {
    network.close();
  }
});
