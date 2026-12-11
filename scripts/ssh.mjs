// What the server scripts share about reaching a server over SSH.
import { join } from "node:path";

const windows = process.platform === "win32";

/** Windows' System32: Git for Windows puts other copies of its tools on PATH. */
export const system32 = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
);
export const ssh = windows ? join(system32, "OpenSSH", "ssh.exe") : "ssh";
export const scp = windows ? join(system32, "OpenSSH", "scp.exe") : "scp";

/** The SSH config Host the server scripts use unless told otherwise. */
export const DEFAULT_TARGET = "rescore";

/** user@host or an SSH config Host, never a path or an option. */
export function isSshTarget(value) {
  return /^([A-Za-z0-9._-]+@)?[A-Za-z0-9.:_-]+$/.test(value);
}
