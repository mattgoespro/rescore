import { createServer, type RequestListener, type Server } from "node:http";
import { unwatchFile, watchFile } from "node:fs";
import { networkInterfaces } from "node:os";
import { emit } from "../log/write.js";

export interface RemoteAccessStatus {
  /** 0 when network access is turned off. */
  port: number;
  listening: boolean;
  /** Addresses other devices can try, such as http://192.168.1.20:3848. */
  urls: string[];
}

export interface RemoteAccess {
  /** Starts listening if network access is on; a second call does nothing. */
  open(): void;
  close(): Promise<void>;
  status(): RemoteAccessStatus;
}

/**
 * The network listener for paired devices. It serves the same routes as the
 * local listener but admits only device keys, and it opens only once a device
 * is paired or a password is set, so a machine with neither exposes nothing
 * beyond loopback.
 */
export function createRemoteAccess(options: {
  port: number;
  host: string | undefined;
  handler: () => RequestListener;
}): RemoteAccess {
  let server: Server | null = null;
  let listening = false;
  return {
    open() {
      if (server || !options.port) return;
      const next = createServer(options.handler());
      server = next;
      next.on("error", (error: NodeJS.ErrnoException) => {
        emit({
          channel: "api",
          phase: "startup",
          level: "error",
          message:
            error.code === "EADDRINUSE"
              ? `Network port ${options.port} is already in use, so paired devices cannot connect.`
              : `Network listener failed. ${error.message}`,
        });
        if (server === next) server = null;
        listening = false;
      });
      next.listen(options.port, options.host, () => {
        listening = true;
        emit({
          channel: "api",
          phase: "startup",
          level: "info",
          message: `Paired devices can connect on port ${options.port}.`,
        });
      });
    },
    close() {
      const current = server;
      server = null;
      listening = false;
      if (!current) return Promise.resolve();
      return new Promise((resolve) => current.close(() => resolve()));
    },
    status() {
      return {
        port: options.port,
        listening,
        urls: options.port ? lanUrls(options.port) : [],
      };
    },
  };
}

function lanUrls(port: number): string[] {
  const urls: string[] = [];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.internal || address.family !== "IPv4") continue;
      // Link-local addresses are not reachable from another network.
      if (address.address.startsWith("169.254.")) continue;
      urls.push(`http://${address.address}:${port}`);
    }
  }
  return urls;
}

type OpenWhenNeededOptions = {
  readonly files: readonly string[];
  readonly isNeeded: () => boolean;
  readonly intervalMs?: number;
};

/**
 * Opens [remote] once a device could use it. The clients command pairs the
 * first device or sets the password from another process while the API runs,
 * so the files it writes are watched. Returns a function that stops watching.
 */
export function openWhenNeeded(
  remote: RemoteAccess,
  { files, isNeeded, intervalMs = 2000 }: OpenWhenNeededOptions,
): () => void {
  function check(): void {
    if (isNeeded()) {
      remote.open();
    }
  }
  check();
  for (const file of files) {
    watchFile(file, { interval: intervalMs, persistent: false }, check);
  }
  return () => {
    for (const file of files) {
      unwatchFile(file, check);
    }
  };
}
