// Checks the catalogue API on a Linux server and follows its cataloguing, over
// the SSH that ships with Windows. See docs/server-deployment.md.
//
//   node scripts/server.mjs status   [ssh target]  services, release, memory, disk, health, HTTPS
//   node scripts/server.mjs progress [ssh target]  catalogue build and TMDb hydration, until done
//   node scripts/server.mjs logs     [ssh target]  the API's log, followed
//   node scripts/server.mjs password [ssh target]  sets the password new devices sign in with
//
// The target defaults to the SSH config Host `rescore`. The API's loopback
// listener answers /health on the server without a key, so no key is needed
// here; the HTTPS check expects 401 from the public address without one.
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:tls";
import { DEFAULT_TARGET, isSshTarget, ssh } from "./ssh.mjs";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function sshTarget(value = DEFAULT_TARGET) {
  if (!isSshTarget(value))
    fail("Name the server as <user>@<address> or an SSH config Host.");
  return value;
}

/** Runs a shell script on the server and returns its output. */
function remote(target, script) {
  const result = spawnSync(ssh, ["-o", "BatchMode=yes", target, "bash -s"], {
    input: script,
    encoding: "utf8",
  });
  if (result.error) fail(`Cannot run ssh: ${result.error.message}`);
  if (result.status !== 0)
    fail(
      `ssh ${target} failed (exit ${result.status}). ${result.stderr.trim()}`,
    );
  return result.stdout;
}

const count = (n) => (typeof n === "number" ? n.toLocaleString("en-US") : "?");

/** One line describing where cataloguing stands. */
function describe(health) {
  if (!health) return "API not answering";
  const parts = [health.catalogPhase ?? "unknown"];
  const setup = health.catalogSetup;
  if (setup?.step)
    parts.push(
      `${setup.step}${typeof setup.fraction === "number" ? ` ${(setup.fraction * 100).toFixed(1)}%` : ""}`,
    );
  const message = health.catalogMessage?.trim();
  if (message) parts.push(message);
  parts.push(
    `titles ${health.titlesReady ? count(health.titleCount) : "building"}`,
  );
  parts.push(
    `credits ${health.creditsFailed ? "failed" : health.creditsReady ? "ready" : "building"}`,
  );
  const tmdb = health.tmdbHydration;
  if (tmdb)
    parts.push(
      `TMDb ${tmdb.complete ? "complete" : `${Number(tmdb.percent ?? 0).toFixed(1)}%`} (posters ${count(tmdb.posters)}, synopses ${count(tmdb.synopses)})`,
    );
  if (health.catalogError) parts.push(`error: ${health.catalogError}`);
  return parts.join(" · ");
}

const finished = (health) =>
  Boolean(
    health &&
    !health.building &&
    health.titlesReady &&
    health.creditsReady &&
    health.tmdbHydration?.complete,
  );

function parseHealth(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && "ok" in value ? value : null;
  } catch {
    return null;
  }
}

/** The public address answers without a key only to refuse it, and its certificate's expiry. */
async function publicCheck(url) {
  const result = { status: null, expires: null, error: null };
  try {
    const response = await fetch(new URL("/health", url), {
      signal: AbortSignal.timeout(10_000),
    });
    result.status = response.status;
  } catch (error) {
    result.error = error.cause?.message ?? error.message;
  }
  const host = new URL(url).hostname;
  result.expires = await new Promise((resolve) => {
    const socket = connect(
      { host, port: 443, servername: host, timeout: 10_000 },
      () => {
        const expires = socket.getPeerCertificate()?.valid_to ?? null;
        socket.end();
        resolve(expires);
      },
    );
    socket.on("error", () => resolve(null));
    socket.on("timeout", () => {
      socket.destroy();
      resolve(null);
    });
  });
  return result;
}

async function status(target) {
  const output = remote(
    target,
    `
echo "services=$(systemctl is-active rescore caddy | paste -sd, -)"
echo "release=$(basename "$(readlink -f /opt/rescore/current 2>/dev/null)" 2>/dev/null)"
echo "since=$(systemctl show rescore -p ActiveEnterTimestamp --value)"
echo "restarts=$(systemctl show rescore -p NRestarts --value)"
echo "watchdog=$(systemctl is-active rescore-health.timer)"
echo "watchdogRestart=$(journalctl -u rescore-health -b --no-pager -o short-iso -g '^Restarting' 2>/dev/null | grep Restarting | tail -n 1 | cut -d' ' -f1)"
echo "memory=$(free -m | awk '/^Mem:/{print $3" of "$2" MB"}')"
echo "swap=$(free -m | awk '/^Swap:/{print $3" of "$2" MB"}')"
echo "peak=$(( $(systemctl show rescore -p MemoryPeak --value 2>/dev/null || echo 0) / 1048576 ))"
echo "disk=$(df -h /var/lib/rescore | awk 'NR==2{print $3" of "$2" ("$5")"}')"
echo "public=$(grep '^RESCORE_PUBLIC_URL=' /etc/rescore/rescore.env | cut -d= -f2-)"
echo "health=$(curl -fs --max-time 10 http://127.0.0.1:3847/health || echo null)"
`,
  );
  const values = Object.fromEntries(
    output
      .split(/\r?\n/)
      .filter((line) => line.includes("="))
      .map((line) => [
        line.slice(0, line.indexOf("=")),
        line.slice(line.indexOf("=") + 1),
      ]),
  );
  const health = parseHealth(values.health);
  const [api, caddy] = (values.services ?? "").split(",");
  const check = values.public ? await publicCheck(values.public) : null;
  const publicOk = check?.status === 401;
  // Automatic restarts follow crashes, such as running out of memory.
  const restarts = Number(values.restarts) || 0;
  const healthy =
    api === "active" &&
    caddy === "active" &&
    health?.ok &&
    !health.catalogError &&
    !health.creditsFailed &&
    restarts === 0 &&
    !health?.serverWarnings?.length &&
    values.watchdog === "active" &&
    publicOk;

  const rows = [
    [
      "API service",
      `${api ?? "?"}${values.since ? ` since ${values.since}` : ""}${restarts ? `, restarted ${restarts} times after crashing (npm run server:logs)` : ""}`,
    ],
    [
      "Health watchdog",
      values.watchdog !== "active"
        ? `${values.watchdog || "?"}: a hung API will not be restarted`
        : values.watchdogRestart
          ? `active; last restarted the API at ${values.watchdogRestart}, when /health stopped answering`
          : "active; has not restarted the API since boot",
    ],
    ["Caddy (HTTPS)", caddy ?? "?"],
    ["Release", values.release || "none"],
    [
      "Memory",
      `${values.memory}; API peak ${values.peak} MB; swap ${values.swap}`,
    ],
    ["Data disk", values.disk],
    ["Catalogue", describe(health)],
    [
      "Warnings",
      health?.serverWarnings?.length
        ? health.serverWarnings.map((warning) => warning.message).join(" ")
        : "none",
    ],
    [
      "Public address",
      !values.public
        ? "not configured"
        : check.error
          ? `${values.public}: ${check.error}`
          : `${values.public}: ${check.status === 401 ? "refuses requests without a key (401), as it should" : `answered ${check.status} without a key`}`,
    ],
    ["Certificate expires", check?.expires ?? "unknown"],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows)
    console.log(`${label.padEnd(width)}  ${value}`);
  console.log(
    healthy ? "\nRunning." : "\nSomething needs attention (see above).",
  );
  process.exitCode = healthy ? 0 : 1;
}

function progress(target) {
  // One SSH session; the server prints its health every few seconds.
  const child = spawn(
    ssh,
    ["-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", target, "bash -s"],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  child.stdin.end(
    "while true; do curl -fs --max-time 10 http://127.0.0.1:3847/health || echo null; echo; sleep 3; done\n",
  );
  let last = "";
  let buffer = "";
  console.log(`Following cataloguing on ${target}. Ctrl+C stops.`);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const health = parseHealth(line);
      const text = describe(health);
      if (text !== last) {
        console.log(`${new Date().toLocaleTimeString("en-GB")}  ${text}`);
        last = text;
      }
      if (finished(health)) {
        console.log("Cataloguing is complete.");
        child.kill();
        return;
      }
    }
  });
  child.on("exit", (code, signal) => {
    if (signal || code === 0) return;
    fail(`ssh ${target} ended (exit ${code}).`);
  });
}

function logs(target) {
  const child = spawn(
    ssh,
    [
      "-o",
      "BatchMode=yes",
      target,
      "sudo -n journalctl -u rescore -f -n 50 -o cat",
    ],
    { stdio: "inherit" },
  );
  child.on("exit", (code) => {
    process.exitCode = code ?? 0;
  });
}

function password(target) {
  // A terminal on the server (-t), so it can ask without showing the password.
  const result = spawnSync(
    ssh,
    ["-t", target, "sudo -n rescore-clients password"],
    { stdio: "inherit" },
  );
  if (result.error) fail(`Cannot run ssh: ${result.error.message}`);
  process.exitCode = result.status ?? 1;
}

const [command, target] = process.argv.slice(2);
if (command === "status") await status(sshTarget(target));
else if (command === "progress") progress(sshTarget(target));
else if (command === "logs") logs(sshTarget(target));
else if (command === "password") password(sshTarget(target));
else
  fail(
    "Usage: node scripts/server.mjs status | progress | logs | password [ssh target]",
  );
