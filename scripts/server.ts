/**
 * Checks the catalogue API on a Linux server and follows its cataloguing, over
 * the SSH that ships with Windows. Agents run it through the rescore-server skill.
 *
 *   tsx scripts/server.ts status   [ssh target]  services, release, memory, disk, health, HTTPS
 *   tsx scripts/server.ts progress [ssh target]  catalogue build and TMDb hydration, until done
 *   tsx scripts/server.ts logs     [ssh target]  the API's log, followed
 *   tsx scripts/server.ts password [ssh target]  sets the password new devices sign in with
 *
 * The API's loopback listener answers /health on the server without a key, so
 * no key is needed here; the HTTPS check expects 401 from the public address.
 */
import { spawn, spawnSync } from "node:child_process";
import { connect } from "node:tls";
import { z } from "zod";
import { fail, ssh, sshTarget } from "./ssh.ts";

// Loose on purpose: the server may run an older or newer release than this checkout.
const HealthSchema = z
  .object({
    ok: z.boolean(),
    building: z.boolean().optional(),
    catalogPhase: z.string().optional(),
    catalogSetup: z
      .object({
        step: z.string().nullish(),
        fraction: z.number().nullish(),
      })
      .nullish(),
    catalogMessage: z.string().nullish(),
    catalogError: z.string().nullish(),
    titlesReady: z.boolean().optional(),
    titleCount: z.number().optional(),
    creditsReady: z.boolean().optional(),
    creditsFailed: z.boolean().optional(),
    tmdbHydration: z
      .object({
        complete: z.boolean().optional(),
        percent: z.number().optional(),
        posters: z.number().optional(),
        synopses: z.number().optional(),
      })
      .nullish(),
    serverWarnings: z
      .array(z.object({ message: z.string() }).readonly())
      .readonly()
      .optional(),
  })
  .readonly();
type Health = z.infer<typeof HealthSchema>;

type PublicCheck = {
  readonly status: number | null;
  readonly error: string | null;
  readonly expires: string | null;
};

function runRemote(target: string, script: string): string {
  const result = spawnSync(ssh, ["-o", "BatchMode=yes", target, "bash -s"], {
    input: script,
    encoding: "utf8",
  });
  if (result.error) {
    fail(`Cannot run ssh: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(
      `ssh ${target} failed (exit ${result.status}). ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

function count(n: number | undefined): string {
  return n === undefined ? "?" : n.toLocaleString("en-US");
}

// One line describing where cataloguing stands.
function describe(health: Health | null): string {
  if (!health) {
    return "API not answering";
  }
  const parts = [health.catalogPhase ?? "unknown"];
  const setup = health.catalogSetup;
  if (setup?.step) {
    const fraction =
      setup.fraction == null ? "" : ` ${(setup.fraction * 100).toFixed(1)}%`;
    parts.push(`${setup.step}${fraction}`);
  }
  const message = health.catalogMessage?.trim();
  if (message) {
    parts.push(message);
  }
  parts.push(
    `titles ${health.titlesReady ? count(health.titleCount) : "building"}`,
  );
  parts.push(
    `credits ${health.creditsFailed ? "failed" : health.creditsReady ? "ready" : "building"}`,
  );
  const tmdb = health.tmdbHydration;
  if (tmdb) {
    const done = tmdb.complete
      ? "complete"
      : `${(tmdb.percent ?? 0).toFixed(1)}%`;
    parts.push(
      `TMDb ${done} (posters ${count(tmdb.posters)}, synopses ${count(tmdb.synopses)})`,
    );
  }
  if (health.catalogError) {
    parts.push(`error: ${health.catalogError}`);
  }
  return parts.join(" · ");
}

function isFinished(health: Health | null): boolean {
  return Boolean(
    health &&
    !health.building &&
    health.titlesReady &&
    health.creditsReady &&
    health.tmdbHydration?.complete,
  );
}

function parseHealth(text: string | undefined): Health | null {
  try {
    const parsed = HealthSchema.safeParse(JSON.parse(text ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error.cause instanceof Error ? error.cause.message : error.message;
}

function certificateExpiry(host: string): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = connect(
      { host, port: 443, servername: host, timeout: 10_000 },
      () => {
        const expires = socket.getPeerCertificate().valid_to ?? null;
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
}

// The public address answers without a key only to refuse it.
async function checkPublic(url: string): Promise<PublicCheck> {
  const expires = await certificateExpiry(new URL(url).hostname);
  try {
    const response = await fetch(new URL("/health", url), {
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, error: null, expires };
  } catch (error) {
    return { status: null, error: errorMessage(error), expires };
  }
}

function describePublic(
  url: string | undefined,
  check: PublicCheck | null,
): string {
  if (!url || !check) {
    return "not configured";
  }
  if (check.error !== null) {
    return `${url}: ${check.error}`;
  }
  return check.status === 401
    ? `${url}: refuses requests without a key (401), as it should`
    : `${url}: answered ${check.status} without a key`;
}

function describeWatchdog(
  state: string | undefined,
  lastRestart: string | undefined,
): string {
  if (state !== "active") {
    return `${state || "?"}: a hung API will not be restarted`;
  }
  return lastRestart
    ? `active; last restarted the API at ${lastRestart}, when /health stopped answering`
    : "active; has not restarted the API since boot";
}

const STATUS_SCRIPT = `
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
`;

async function status(target: string): Promise<void> {
  const values = new Map(
    runRemote(target, STATUS_SCRIPT)
      .split(/\r?\n/)
      .filter((line) => line.includes("="))
      .map((line) => [
        line.slice(0, line.indexOf("=")),
        line.slice(line.indexOf("=") + 1),
      ]),
  );
  const health = parseHealth(values.get("health"));
  const [api, caddy] = (values.get("services") ?? "").split(",");
  const publicUrl = values.get("public");
  const check = publicUrl ? await checkPublic(publicUrl) : null;
  const since = values.get("since");
  const watchdog = values.get("watchdog");

  // Automatic restarts follow crashes, such as running out of memory.
  const restarts = Number(values.get("restarts")) || 0;
  const warnings = health?.serverWarnings ?? [];
  const isHealthy =
    api === "active" &&
    caddy === "active" &&
    health?.ok === true &&
    !health.catalogError &&
    !health.creditsFailed &&
    restarts === 0 &&
    warnings.length === 0 &&
    watchdog === "active" &&
    check?.status === 401;

  const rows: readonly (readonly [string, string])[] = [
    [
      "API service",
      `${api ?? "?"}${since ? ` since ${since}` : ""}${restarts ? `, restarted ${restarts} times after crashing (see the logs)` : ""}`,
    ],
    [
      "Health watchdog",
      describeWatchdog(watchdog, values.get("watchdogRestart")),
    ],
    ["Caddy (HTTPS)", caddy ?? "?"],
    ["Release", values.get("release") || "none"],
    [
      "Memory",
      `${values.get("memory")}; API peak ${values.get("peak")} MB; swap ${values.get("swap")}`,
    ],
    ["Data disk", values.get("disk") ?? "?"],
    ["Catalogue", describe(health)],
    [
      "Warnings",
      warnings.length > 0
        ? warnings.map((warning) => warning.message).join(" ")
        : "none",
    ],
    ["Public address", describePublic(publicUrl, check)],
    ["Certificate expires", check?.expires ?? "unknown"],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows) {
    console.log(`${label.padEnd(width)}  ${value}`);
  }
  console.log(
    isHealthy ? "\nRunning." : "\nSomething needs attention (see above).",
  );
  process.exitCode = isHealthy ? 0 : 1;
}

function progress(target: string): void {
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
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines.map((text) => text.trim())) {
      if (!line) {
        continue;
      }
      const health = parseHealth(line);
      const text = describe(health);
      if (text !== last) {
        console.log(`${new Date().toLocaleTimeString("en-GB")}  ${text}`);
        last = text;
      }
      if (isFinished(health)) {
        console.log("Cataloguing is complete.");
        child.kill();
        return;
      }
    }
  });
  child.on("exit", (code, signal) => {
    if (signal || code === 0) {
      return;
    }
    fail(`ssh ${target} ended (exit ${code}).`);
  });
}

function logs(target: string): void {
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

function password(target: string): void {
  // A terminal on the server (-t), so it can ask without showing the password.
  const result = spawnSync(
    ssh,
    ["-t", target, "sudo -n rescore-clients password"],
    { stdio: "inherit" },
  );
  if (result.error) {
    fail(`Cannot run ssh: ${result.error.message}`);
  }
  process.exitCode = result.status ?? 1;
}

const [command, target] = process.argv.slice(2);
if (command === "status") {
  await status(sshTarget(target));
} else if (command === "progress") {
  progress(sshTarget(target));
} else if (command === "logs") {
  logs(sshTarget(target));
} else if (command === "password") {
  password(sshTarget(target));
} else {
  fail(
    "Usage: tsx scripts/server.ts status | progress | logs | password [ssh target]",
  );
}
