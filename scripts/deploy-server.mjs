// Sets up a Linux server for the catalogue API and releases the API to it,
// over the SSH and scp that ship with Windows. See docs/server-deployment.md.
//
//   node scripts/deploy-server.mjs setup <ssh target> [--host <name>] [--region <XX>]
//   node scripts/deploy-server.mjs release <ssh target>
//
// <ssh target> is <user>@<server address>, or a Host from ~/.ssh/config; the
// user is root or has passwordless sudo, as cloud images set up. The
// host name defaults to the address on sslip.io (203.0.113.7 becomes
// 203-0-113-7.sslip.io); the region defaults to this PC's catalogue service.
//
// A release holds the TMDb keys baked into the API build, so it goes only to
// the SSH target named here.
import { spawnSync } from "node:child_process";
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

const repo = fileURLToPath(new URL("../", import.meta.url));
const api = join(repo, "apps", "api");
const serverFiles = join(repo, "deploy", "server");

// Windows' own OpenSSH and tar: Git for Windows puts other copies on PATH,
// and its tar reads "C:" in a path as a remote host.
const system32 = join(process.env.SystemRoot ?? "C:\Windows", "System32");
const windows = process.platform === "win32";
const ssh = windows ? join(system32, "OpenSSH", "ssh.exe") : "ssh";
const scp = windows ? join(system32, "OpenSSH", "scp.exe") : "scp";
const tar = windows ? join(system32, "tar.exe") : "tar";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) fail(`Cannot run ${command}: ${result.error.message}`);
  if (result.status !== 0)
    fail(`${command} ${args[0] ?? ""} failed (exit ${result.status}).`);
}

function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) fail(`${name} needs a value.`);
  args.splice(index, 2);
  return value;
}

/** An SSH target: user@host or a configured alias, never a path or option. */
/** Defaults to the SSH config Host `rescore`, as scripts/server.mjs does. */
function sshTarget(value = "rescore") {
  if (!/^([A-Za-z0-9._-]+@)?[A-Za-z0-9.:_-]+$/.test(value))
    fail("Name the server as <user>@<address> or an SSH config Host.");
  return value;
}

function defaultHost(target) {
  const address = target.split("@").pop();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address))
    fail("The target is not an IPv4 address, so pass --host <public name>.");
  return `${address.replaceAll(".", "-")}.sslip.io`;
}

/** The region this PC's catalogue service uses, so ratings and certificates match. */
function defaultRegion() {
  const config = join(
    process.env.ProgramData ?? "C:\\ProgramData",
    "Rescore",
    "config.json",
  );
  try {
    const region = JSON.parse(readFileSync(config, "utf8")).region;
    if (typeof region === "string" && /^[A-Z]{2}$/.test(region)) return region;
  } catch {
    // No local service: fall through to the API's own default.
  }
  return "US";
}

/** Copies the server files to a fresh folder on the server and returns it. */
function upload(target, files) {
  // In the SSH user's home; the root steps below run through sudo.
  const remote = `rescore-upload-${Date.now()}`;
  run(ssh, [target, `mkdir -m 700 ${remote}`]);
  run(scp, ["-q", ...files, `${target}:${remote}/`]);
  return remote;
}

function setup(target, args) {
  const host = option(args, "--host") ?? defaultHost(target);
  const region = option(args, "--region") ?? defaultRegion();
  if (!/^[A-Za-z0-9.-]+$/.test(host)) fail(`Invalid host: ${host}`);
  if (!/^[A-Z]{2}$/.test(region)) fail(`Invalid region: ${region}`);
  const files = readdirSync(serverFiles).map((name) => join(serverFiles, name));
  const remote = upload(target, files);
  console.log(`Setting up ${target} as https://${host} (region ${region})…`);
  run(ssh, [
    target,
    `sudo -n bash ${remote}/setup.sh ${host} ${region}; status=$?; rm -rf ${remote}; exit $status`,
  ]);
}

/** Exact versions of the API's runtime packages, from the workspace lockfile. */
function runtimePackage() {
  const manifest = JSON.parse(readFileSync(join(api, "package.json"), "utf8"));
  const lock = JSON.parse(
    readFileSync(join(repo, "package-lock.json"), "utf8"),
  );
  const dependencies = {};
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    const locked =
      lock.packages?.[`apps/api/node_modules/${name}`] ??
      lock.packages?.[`node_modules/${name}`];
    if (!locked?.version) fail(`${name} is missing from package-lock.json.`);
    dependencies[name] = locked.version;
  }
  return {
    name: manifest.name,
    version: manifest.version,
    private: true,
    type: manifest.type,
    dependencies,
  };
}

function release(target) {
  if (!existsSync(join(api, "src", "tmdb-keys.local.ts")))
    fail(
      "apps/api/src/tmdb-keys.local.ts is missing, so the build has no TMDb keys.",
    );
  run(process.execPath, [join(api, "scripts", "build.mjs")], { cwd: api });
  const stage = mkdtempSync(join(tmpdir(), "rescore-release-"));
  try {
    const content = join(stage, "content");
    cpSync(join(api, "dist"), join(content, "dist"), { recursive: true });
    writeFileSync(
      join(content, "package.json"),
      `${JSON.stringify(runtimePackage(), null, 2)}\n`,
    );
    const archive = join(stage, "release.tgz");
    // Windows' own tar; -C keeps the paths relative to the release folder.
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
if (command === "setup") setup(sshTarget(rawTarget), rest);
else if (command === "release") release(sshTarget(rawTarget));
else
  fail(
    "Usage: npm run deploy:server -- setup <ssh target> [--host <name>] [--region <XX>]\n" +
      "       npm run deploy:server -- release <ssh target>",
  );
