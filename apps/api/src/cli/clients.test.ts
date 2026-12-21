import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AccessPassword } from "../services/access-password.js";

const script = fileURLToPath(new URL("./clients.ts", import.meta.url));

function setPassword(input: string) {
  const folder = mkdtempSync(join(tmpdir(), "rescore-clients-cli-"));
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", script, "password"],
    {
      input,
      encoding: "utf8",
      env: {
        ...process.env,
        RESCORE_CLIENTS_FILE: join(folder, "clients.json"),
      },
    },
  );
  return { ...result, passwordFile: join(folder, "password.json") };
}

test("a piped password is set with or without a final newline", async () => {
  for (const ending of ["", "\n", "\r\n"]) {
    const { status, passwordFile } = setPassword(`correct horse${ending}`);
    assert.equal(status, 0);
    assert.equal(
      await new AccessPassword(passwordFile).verify("correct horse"),
      true,
    );
  }
});

test("closed input sets nothing and says why", () => {
  const { status, stderr, passwordFile } = setPassword("");
  assert.equal(status, 1);
  assert.match(stderr, /^A password is 10 to 200 characters\.\s*$/);
  assert.equal(existsSync(passwordFile), false);
});
