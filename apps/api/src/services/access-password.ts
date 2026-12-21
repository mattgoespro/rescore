import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;

const HASH_BYTES = 32;
const SCRYPT_OPTIONS = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

const PasswordFileSchema = z
  .object({
    version: z.literal(1),
    salt: z.string().regex(/^[a-f0-9]{32}$/),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .readonly();

function hashPassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      HASH_BYTES,
      SCRYPT_OPTIONS,
      (error, hash) => {
        if (error) {
          reject(error);
        } else {
          resolve(hash);
        }
      },
    );
  });
}

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return `A password is ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.`;
  }
  return null;
}

/**
 * The password a new device signs in with to get its own key. The file is
 * read on every check, because the clients command changes it from another
 * process while the API runs.
 */
export class AccessPassword {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  isSet(): boolean {
    return existsSync(this.file);
  }

  async set(password: string): Promise<void> {
    const problem = passwordProblem(password);
    if (problem) {
      throw new Error(problem);
    }
    const salt = randomBytes(16);
    const hash = await hashPassword(password, salt);
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(
      temporary,
      JSON.stringify({
        version: 1,
        salt: salt.toString("hex"),
        hash: hash.toString("hex"),
      }),
      { encoding: "utf8", mode: 0o600 },
    );
    await rename(temporary, this.file);
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true });
  }

  async verify(password: string): Promise<boolean> {
    const stored = PasswordFileSchema.parse(
      JSON.parse(await readFile(this.file, "utf8")),
    );
    const supplied = await hashPassword(
      password,
      Buffer.from(stored.salt, "hex"),
    );
    return timingSafeEqual(supplied, Buffer.from(stored.hash, "hex"));
  }
}
