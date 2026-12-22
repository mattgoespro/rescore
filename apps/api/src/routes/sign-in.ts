import type { SignInResponse } from "@rescore/core/wire";
import express, { Router, type Request } from "express";
import { z } from "zod";
import {
  PASSWORD_MAX,
  type AccessPassword,
} from "../services/access-password.js";
import {
  createAttemptLimit,
  type AttemptLimit,
} from "../services/attempt-limit.js";
import { CLIENT_NAME_MAX, type ClientKeys } from "../services/client-keys.js";

const SignInSchema = z
  .object({
    password: z.string().min(1).max(PASSWORD_MAX),
    name: z.string().trim().min(1).max(CLIENT_NAME_MAX),
  })
  .strict()
  .readonly();

const LOOPBACK = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/;

/**
 * On a server every request arrives from Caddy on loopback, which appends the
 * address it saw. Any other sender could write that header itself.
 */
function callerAddress(req: Request): string {
  const peer = req.socket.remoteAddress ?? "";
  if (!LOOPBACK.test(peer)) {
    return peer;
  }
  return req.get("x-forwarded-for")?.split(",").at(-1)?.trim() || peer;
}

export type SignInOptions = {
  readonly keys: ClientKeys;
  readonly password: AccessPassword;
  readonly limit?: AttemptLimit;
};

/**
 * Trades the password for a device key. Mounted on the network listener ahead
 * of the key check, so it is the one route a stranger can reach. A wrong
 * password answers 403: a 401 is what an API without this route answers.
 */
export function signInRouter({
  keys,
  password,
  limit = createAttemptLimit({
    perAddress: 5,
    total: 50,
    windowMs: 15 * 60 * 1000,
  }),
}: SignInOptions): Router {
  const router = Router();
  router.post("/", express.json({ limit: "4kb" }), async (req, res) => {
    const input = SignInSchema.parse(req.body ?? {});
    if (!password.isSet()) {
      res.status(404).json({
        error:
          "This catalogue has no password yet. On a server, set one with npx tsx scripts/server.ts password; on a PC, pair this device in Rescore Settings.",
      });
      return;
    }
    const attempt = limit(callerAddress(req));
    if (attempt.kind === "refused") {
      const minutes = Math.ceil(attempt.retryAfterSeconds / 60);
      res
        .status(429)
        .set("Retry-After", String(attempt.retryAfterSeconds))
        .json({
          error: `Too many wrong passwords. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
        });
      return;
    }
    if (!(await password.verify(input.password))) {
      res.status(403).json({ error: "Wrong password." });
      return;
    }
    attempt.forgive();
    res.status(201).json(keys.issue(input.name) satisfies SignInResponse);
  });
  return router;
}
