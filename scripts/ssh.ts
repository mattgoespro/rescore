// What the server scripts share about reaching a server over SSH.
import { join } from "node:path";

const IS_WINDOWS = process.platform === "win32";

// Git for Windows puts its own copies of these tools on PATH; Windows' own are named in full.
export const system32 = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
);
export const ssh = IS_WINDOWS ? join(system32, "OpenSSH", "ssh.exe") : "ssh";
export const scp = IS_WINDOWS ? join(system32, "OpenSSH", "scp.exe") : "scp";

export const DEFAULT_SSH_TARGET = "rescore";

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// user@host or an SSH config Host, never a path or an option.
export function sshTarget(value: string = DEFAULT_SSH_TARGET): string {
  if (!/^([A-Za-z0-9._-]+@)?[A-Za-z0-9.:_-]+$/.test(value)) {
    fail("Name the server as <user>@<address> or an SSH config Host.");
  }
  return value;
}
