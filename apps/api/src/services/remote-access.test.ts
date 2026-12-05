import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../app.js";
import { CatalogDatabase } from "../catalog/database.js";
import { ClientKeys, pairingLink } from "./client-keys.js";
import { RatingsStore } from "./ratings-store.js";
import { createRemoteAccess, openWhenPaired } from "./remote-access.js";
import { clientKeyAuth, runtimeAuth } from "./runtime-auth.js";

function keysFile(): string {
  return join(mkdtempSync(join(tmpdir(), "rescore-clients-")), "clients.json");
}

async function listen(
  app: ReturnType<typeof createApp>,
): Promise<{ base: string; close(): void }> {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => server.close(),
  };
}

test("device keys are stored hashed and verify until revoked", () => {
  const file = keysFile();
  const keys = new ClientKeys(file);
  const { device, key } = keys.create("  Pixel  ");
  assert.equal(device.name, "Pixel");
  assert.match(key, /^rsk_[A-Za-z0-9_-]{43}$/);
  assert.ok(!readFileSync(file, "utf8").includes(key));
  assert.deepEqual(keys.verify(key), device);
  assert.equal(keys.verify(`${key}x`), null);
  assert.equal(keys.verify(key.slice(4)), null);
  assert.throws(() => keys.create("pixel"), /already exists/);
  assert.throws(() => keys.create(" "), /1 to 60/);
  // A second reader of the same file, such as the clients script, agrees.
  assert.deepEqual(new ClientKeys(file).verify(key), device);
  assert.equal(keys.revoke("PIXEL"), true);
  assert.equal(keys.verify(key), null);
  assert.equal(keys.revoke(device.id), false);
});

test("an unreadable keys file admits no device", () => {
  const file = keysFile();
  writeFileSync(file, "{ not json");
  const keys = new ClientKeys(file);
  assert.equal(keys.count(), 0);
  assert.equal(keys.verify("rsk_anything"), null);
});

test("the network listener admits paired devices only and cannot pair", async () => {
  const db = new CatalogDatabase(":memory:");
  const store = new RatingsStore(db);
  const keys = new ClientKeys(keysFile());
  const remote = createRemoteAccess({
    port: 0,
    host: "127.0.0.1",
    handler: () => createApp(store, db),
  });
  const token = "a".repeat(64);
  const local = await listen(
    createApp(store, db, {
      auth: runtimeAuth(token),
      devices: { keys, remote },
    }),
  );
  const network = await listen(
    createApp(store, db, { auth: clientKeyAuth(keys) }),
  );
  const owner = { Authorization: `Bearer ${token}` };
  try {
    // Pairing needs the local listener's own credential.
    assert.equal(
      (
        await fetch(`${local.base}/v1/devices`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Phone" }),
        })
      ).status,
      401,
    );
    const paired = await fetch(`${local.base}/v1/devices`, {
      method: "POST",
      headers: { ...owner, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Phone" }),
    });
    assert.equal(paired.status, 201);
    const created = (await paired.json()) as {
      data: { device: { id: string }; key: string };
      remote: { port: number };
    };
    const device = { Authorization: `Bearer ${created.data.key}` };

    assert.equal((await fetch(`${network.base}/health`)).status, 401);
    assert.equal(
      (await fetch(`${network.base}/health`, { headers: owner })).status,
      401,
    );
    assert.equal(
      (await fetch(`${network.base}/health`, { headers: device })).status,
      200,
    );
    assert.equal(
      (await fetch(`${network.base}/v1/library`, { headers: device })).status,
      200,
    );
    // A paired device can neither list nor add devices.
    assert.equal(
      (await fetch(`${network.base}/v1/devices`, { headers: device })).status,
      404,
    );
    const listed = (await (
      await fetch(`${local.base}/v1/devices`, { headers: owner })
    ).json()) as { data: Array<{ name: string; keyHash?: string }> };
    assert.deepEqual(
      listed.data.map((entry) => [entry.name, entry.keyHash]),
      [["Phone", undefined]],
    );

    assert.equal(
      (
        await fetch(`${local.base}/v1/devices/${created.data.device.id}`, {
          method: "DELETE",
          headers: owner,
        })
      ).status,
      204,
    );
    assert.equal(
      (await fetch(`${network.base}/health`, { headers: device })).status,
      401,
    );
  } finally {
    local.close();
    network.close();
    await remote.close();
    db.close();
  }
});

test("network access stays closed until opened and port 0 never opens", async () => {
  const off = createRemoteAccess({
    port: 0,
    host: "127.0.0.1",
    handler: () => () => undefined,
  });
  off.open();
  assert.deepEqual(off.status(), { port: 0, listening: false, urls: [] });
});

test("the network listener opens once the clients command pairs a device", async () => {
  const file = keysFile();
  const keys = new ClientKeys(file);
  let opened = 0;
  const remote = {
    open: () => void opened++,
    close: () => Promise.resolve(),
    status: () => ({ port: 1, listening: opened > 0, urls: [] }),
  };
  const stop = openWhenPaired(remote, file, () => keys.count(), 20);
  try {
    assert.equal(opened, 0);
    // Another process, as the command is, writes the file.
    new ClientKeys(file).create("Phone");
    const deadline = Date.now() + 3000;
    while (opened === 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(opened > 0);
  } finally {
    stop();
  }
});

test("a pairing link holds the address and the key", () => {
  const link = new URL(pairingLink("https://203-0-113-7.sslip.io", "rsk_a+b"));
  assert.equal(link.protocol, "rescore:");
  assert.equal(link.searchParams.get("url"), "https://203-0-113-7.sslip.io");
  assert.equal(link.searchParams.get("key"), "rsk_a+b");
});
