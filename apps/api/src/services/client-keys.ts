import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { emit } from "../log/write.js";

/** A device allowed to reach the catalogue from another machine. */
export interface ClientDevice {
  id: string;
  name: string;
  createdAt: string;
}

interface StoredClient extends ClientDevice {
  /** SHA-256 of the key, hex. The key itself is shown once and never stored. */
  keyHash: string;
}

export const CLIENT_KEY_PREFIX = "rsk_";
export const CLIENT_NAME_MAX = 60;

function hashKey(key: string): Buffer {
  return createHash("sha256").update(key, "utf8").digest();
}

function httpError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

function parseClients(raw: unknown): StoredClient[] {
  const list = (raw as { clients?: unknown } | null)?.clients;
  if (!Array.isArray(list)) throw new Error("clients is not a list");
  return list.map((item: unknown) => {
    const value = item as Partial<StoredClient>;
    if (
      typeof value.id !== "string" ||
      typeof value.name !== "string" ||
      typeof value.createdAt !== "string" ||
      typeof value.keyHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.keyHash)
    )
      throw new Error("Invalid client record");
    return {
      id: value.id,
      name: value.name,
      createdAt: value.createdAt,
      keyHash: value.keyHash,
    };
  });
}

/**
 * The keys of the devices allowed to call the catalogue over the network,
 * kept beside the catalogue so they survive a rebuild. The file is read again
 * when it changes, so keys added or revoked by the clients script apply
 * without a restart. An unreadable file admits no device.
 */
export class ClientKeys {
  private clients: StoredClient[] = [];
  private loadedMtime: number | null = null;

  constructor(private readonly file: string) {
    this.reload();
  }

  private reload(): void {
    let mtime: number;
    try {
      mtime = statSync(this.file).mtimeMs;
    } catch {
      this.clients = [];
      this.loadedMtime = null;
      return;
    }
    if (mtime === this.loadedMtime) return;
    this.loadedMtime = mtime;
    try {
      this.clients = parseClients(JSON.parse(readFileSync(this.file, "utf8")));
    } catch (error) {
      this.clients = [];
      emit({
        channel: "api",
        phase: "startup",
        level: "error",
        message: `Device keys in ${this.file} are unreadable, so no device can connect. ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({ version: 1, clients: this.clients }, null, 2),
      { encoding: "utf8", mode: 0o600 },
    );
    renameSync(temporary, this.file);
    this.loadedMtime = statSync(this.file).mtimeMs;
  }

  list(): ClientDevice[] {
    this.reload();
    return this.clients.map(({ id, name, createdAt }) => ({
      id,
      name,
      createdAt,
    }));
  }

  count(): number {
    this.reload();
    return this.clients.length;
  }

  /** Adds a device and returns its key, which is not recoverable later. */
  create(rawName: string): { device: ClientDevice; key: string } {
    this.reload();
    const name = rawName.trim();
    if (!name || name.length > CLIENT_NAME_MAX)
      throw httpError(
        `A device name is 1 to ${CLIENT_NAME_MAX} characters.`,
        400,
      );
    if (
      this.clients.some(
        (client) => client.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw httpError(`A device named ${name} already exists.`, 409);
    const key = `${CLIENT_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
    const device: ClientDevice = {
      id: randomUUID(),
      name,
      createdAt: new Date().toISOString(),
    };
    this.clients = [
      ...this.clients,
      { ...device, keyHash: hashKey(key).toString("hex") },
    ];
    this.save();
    return { device, key };
  }

  /**
   * Adds a device that signed in, numbering a name already taken: a
   * reinstalled PC returns under the name its old key still holds.
   */
  issue(rawName: string): { device: ClientDevice; key: string } {
    const name = rawName.trim();
    const taken = new Set(
      this.list().map((device) => device.name.toLowerCase()),
    );
    let candidate = name;
    for (let count = 2; taken.has(candidate.toLowerCase()); count++) {
      const suffix = ` (${count})`;
      candidate = `${name.slice(0, CLIENT_NAME_MAX - suffix.length)}${suffix}`;
    }
    return this.create(candidate);
  }

  /** Removes a device by id or name; false when none matches. */
  revoke(idOrName: string): boolean {
    this.reload();
    const wanted = idOrName.trim().toLowerCase();
    const next = this.clients.filter(
      (client) =>
        client.id !== idOrName && client.name.toLowerCase() !== wanted,
    );
    if (next.length === this.clients.length) return false;
    this.clients = next;
    this.save();
    return true;
  }

  /** The device a key belongs to, compared in constant time. */
  verify(key: string): ClientDevice | null {
    this.reload();
    if (!key.startsWith(CLIENT_KEY_PREFIX)) return null;
    const supplied = hashKey(key);
    let found: StoredClient | null = null;
    for (const client of this.clients) {
      if (timingSafeEqual(supplied, Buffer.from(client.keyHash, "hex")))
        found = client;
    }
    return found
      ? { id: found.id, name: found.name, createdAt: found.createdAt }
      : null;
  }
}
