import { Router } from "express";
import { z } from "zod";
import { CLIENT_NAME_MAX, type ClientKeys } from "../services/client-keys.js";
import type { RemoteAccess } from "../services/remote-access.js";
import type { DeviceListResponse, PairingResponse } from "@rescore/core/wire";

const createBody = z
  .object({ name: z.string().trim().min(1).max(CLIENT_NAME_MAX) })
  .strict();

/**
 * Pairing for the devices that connect over the network. Mounted on the local
 * listener only, so a paired device cannot pair or revoke others.
 */
export function devicesRouter(keys: ClientKeys, remote: RemoteAccess): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json({
      data: keys.list(),
      remote: remote.status(),
    } satisfies DeviceListResponse);
  });
  router.post("/", (req, res) => {
    const { name } = createBody.parse(req.body ?? {});
    const created = keys.create(name);
    remote.open();
    res.status(201).json({
      data: created,
      remote: remote.status(),
    } satisfies PairingResponse);
  });
  router.delete("/:id", (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    if (!keys.revoke(id))
      return res.status(404).json({ error: "Device not found" });
    return res.status(204).end();
  });
  return router;
}
