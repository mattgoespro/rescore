/**
 * Sets up a Linux server for the catalogue API and releases the API to it,
 * over the SSH and scp that ship with Windows. Agents run it through the
 * rescore-server skill.
 *
 *   tsx scripts/deploy-server.ts setup <ssh target> [--host <name>] [--region <XX>]
 *   tsx scripts/deploy-server.ts release [ssh target]
 *
 * <ssh target> is <user>@<server address>, or a Host from ~/.ssh/config; the
 * user is root or has passwordless sudo, as cloud images set up. The
 * host name defaults to the address on sslip.io (203.0.113.7 becomes
 * 203-0-113-7.sslip.io); the region defaults to this PC's catalogue service.
 *
 * A release holds the TMDb keys baked into the API build, so it goes only to
 * the SSH target named here.
 */
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { fail, scp, ssh, sshTarget, system32 } from "./ssh.ts";

const repo = fileURLToPath(new URL("../", import.meta.url));
const api = join(repo, "apps", "api");
const serverFiles = join(repo, "deploy", "server");

// Windows' own tar: Git for Windows' tar reads "C:" in a path as a remote host.
const tar = process.platform === "win32" ? join(system32, "tar.exe") : "tar";

const ApiManifestSchema = z
  .object({
    name: z.string(),
    version: z.string(),
    type: z.string().optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
  })
  .readonly();
const LockfileSchema = z
  .object({
    packages: z.record(
      z.string(),
      z.object({ version: z.string().optional() }).readonly(),
    ),
  })
  .readonly();

const LocalServiceConfigSchema = z
  .object({ region: z.string().regex(/^[A-Z]{2}$/) })
  .readonly();

function run(
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions = {},
): void {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) {
    fail(`Cannot run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${command} ${args[0] ?? ""} failed (exit ${result.status}).`);
  }
}

function defaultHost(target: string): string {
  const address = target.split("@").pop() ?? "";
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) {
    fail("The target is not an IPv4 address, so pass --host <public name>.");
  }
  return `${address.replaceAll(".", "-")}.sslip.io`;
}

// The region this PC's catalogue service uses, so ratings and certificates match.
function defaultRegion(): string {
  const config = join(
    process.env.ProgramData ?? "C:\\ProgramData",
    "Rescore",
    "config.json",
  );
  try {
    const parsed = LocalServiceConfigSchema.safeParse(
      JSON.parse(readFileSync(config, "utf8")),
    );
    if (parsed.success) {
      return parsed.data.region;
    }
  } catch {
    // No local service: fall through to the API's own default.
  }
  return "US";
}

// Copies files to a fresh folder in the SSH user's home; the root steps run through sudo.
function upload(target: string, files: readonly string[]): string {
  const remote = `rescore-upload-${Date.now()}`;
  run(ssh, [target, `mkdir -m 700 ${remote}`]);
  run(scp, ["-q", ...files, `${target}:${remote}/`]);
  return remote;
}

function setup(target: string, args: readonly string[]): void {
  const { values } = parseArgs({
    args: [...args],
    options: { host: { type: "string" }, region: { type: "string" } },
  });
  const host = values.host ?? defaultHost(target);
  const region = values.region ?? defaultRegion();
  if (!/^[A-Za-z0-9.-]+$/.test(host)) {
    fail(`Invalid host: ${host}`);
  }
  if (!/^[A-Z]{2}$/.test(region)) {
    fail(`Invalid region: ${region}`);
  }
  const files = readdirSync(serverFiles).map((name) => join(serverFiles, name));
  const remote = upload(target, files);
  console.log(`Setting up ${target} as https://${host} (region ${region})…`);
  run(ssh, [
    target,
    `sudo -n bash ${remote}/setup.sh ${host} ${region}; status=$?; rm -rf ${remote}; exit $status`,
  ]);
}

// Exact versions of the API's runtime packages, from the workspace lockfile.
function runtimePackage(): object {
  const manifest = ApiManifestSchema.parse(
    JSON.parse(readFileSync(join(api, "package.json"), "utf8")),
  );
  const lock = LockfileSchema.parse(
    JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8")),
  );
  const dependencies = Object.fromEntries(
    Object.keys(manifest.dependencies ?? {}).map((name) => {
      const version = (
        lock.packages[`apps/api/node_modules/${name}`] ??
        lock.packages[`node_modules/${name}`]
      )?.version;
      if (!version) {
        fail(`${name} is missing from package-lock.json.`);
      }
      return [name, version];
    }),
  );
  return {
    name: manifest.name,
    version: manifest.version,
    private: true,
    type: manifest.type,
    dependencies,
  };
}

function release(target: string): void {
  if (!existsSync(join(api, "src", "tmdb-keys.local.ts"))) {
    fail(
      "apps/api/src/tmdb-keys.local.ts is missing, so the build has no TMDb keys.",
    );
  }
  run(process.execPath, ["--import", "tsx", join(api, "scripts", "build.ts")], {
    cwd: api,
  });
  const stage = mkdtempSync(join(tmpdir(), "rescore-release-"));
  try {
    const content = join(stage, "content");
    cpSync(join(api, "dist"), join(content, "dist"), { recursive: true });
    writeFileSync(
      join(content, "package.json"),
      `${JSON.stringify(runtimePackage(), null, 2)}\n`,
    );
    const archive = join(stage, "release.tgz");

    // -C keeps the paths relative to the release folder.
    run(tar, ["-czf", archive, "-C", content, "."]);
    const remote = upload(target, [archive]);
    console.log(`Releasing to ${target}…`);
    run(ssh, [
      target,
      `sudo -n /opt/rescore/release.sh "$PWD/${remote}/release.tgz"; status=$?; rm -rf ${remote}; exit $status`,
    ]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const [command, rawTarget, ...rest] = process.argv.slice(2);
if (command === "setup") {
  setup(sshTarget(rawTarget), rest);
} else if (command === "release") {
  release(sshTarget(rawTarget));
} else {
  fail(
    "Usage: tsx scripts/deploy-server.ts setup <ssh target> [--host <name>] [--region <XX>]\n" +
      "       tsx scripts/deploy-server.ts release [ssh target]",
  );
}
