import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import type { ClientKeys } from "./client-keys.js";

export function runtimeAuth(token: string): RequestHandler {
  return (req, res, next) => {
    const supplied = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${token}`);
    if (
      !token ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };
}

/** Admits only a request carrying the key of a paired device. */
export function clientKeyAuth(keys: ClientKeys): RequestHandler {
  return (req, res, next) => {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    const device = match ? keys.verify(match[1]!) : null;
    if (!device) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };
}
