// Injects one fault into the catalogue server, times its recovery, and passes
// or fails it against a limit. Plan and cadence:
// docs/superpowers/plans/2026-12-10-server-resilience-6-fault-drills.md
//
//   npm run server:drill -- <scenario> [ssh target]
//   npm run server:drill -- list
//
// The target defaults to the SSH config Host `rescore`. disk-full and restore
// run only against the staging Host `rescore-staging`. Every scenario undoes
// its own injection on the way out, Ctrl+C included, and appends its result to
// /var/lib/rescore/drills.log on the target.
import { spawn } from "node:child_process";
import { request } from "node:https";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { DEFAULT_TARGET, isSshTarget, ssh } from "./ssh.mjs";

export const STAGING = "rescore-staging";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DATA = "/var/lib/rescore";
const DB = `${DATA}/catalog.sqlite`;
const HEALTH = "curl -fs -m 5 -o /dev/null http://127.0.0.1:3847/health";
const DISK_FILL = `${DATA}/drill-fill`;

/** Restarts whatever a drill left stopped or frozen. Safe to run at any time. */
const ENSURE_RUNNING = `
sudo -n systemctl kill -s CONT --kill-whom=main rescore 2>/dev/null || true
systemctl is-active -q rescore || [ "$(systemctl show rescore -p SubState --value)" = auto-restart ] || sudo -n systemctl start rescore
systemctl is-active -q caddy || [ "$(systemctl show caddy -p SubState --value)" = auto-restart ] || sudo -n systemctl start caddy
`;

const seconds = (ms) => `${Math.round(ms / SECOND)} s`;

/**
 * The scenarios. Each `run` returns `{ pass, note }`; `undo` puts back what
 * the injection changed and runs on every exit path, then ENSURE_RUNNING.
 */
export const SCENARIOS = {
  crash: {
    summary: "SIGKILL the API; back within 30 s with an intact database",
    async run(d) {
      const result = await d.measure({
        inject: () =>
          d.run("sudo -n systemctl kill -s KILL --kill-whom=main rescore"),
        limitMs: 30 * SECOND,
      });
      return result.pass ? d.integrity(result) : result;
    },
  },
  hang: {
    summary: "SIGSTOP the API; restarted within 4 minutes",
    run: (d) =>
      d.measure({
        inject: () =>
          d.run("sudo -n systemctl kill -s STOP --kill-whom=main rescore"),
        limitMs: 4 * MINUTE,
        downWithinMs: 20 * SECOND,
      }),
  },
  "clean-exit": {
    summary: "SIGTERM the API, so it exits 0; back within 45 s",
    run: (d) =>
      d.measure({
        inject: () =>
          d.run("sudo -n systemctl kill -s TERM --kill-whom=main rescore"),
        limitMs: 45 * SECOND,
      }),
  },
  oom: {
    summary:
      "Squeeze the API's memory until the kernel kills it; back within 45 s",
    async run(d) {
      const pid = (
        await d.run("systemctl show rescore -p MainPID --value")
      ).trim();
      const since = (await d.run("date +%s")).trim();
      const start = d.io.now();
      // Without swap the API cannot shrink below the limit, so the kernel kills it.
      await d.run(
        "sudo -n systemctl set-property --runtime rescore MemorySwapMax=0 && sudo -n systemctl set-property --runtime rescore MemoryMax=64M",
      );
      const killed = await d.until(
        async () =>
          (await d.run("systemctl show rescore -p MainPID --value")).trim() !==
          pid,
        start + 30 * SECOND,
      );
      // Lift the limit before systemd's restart, or the new process dies too.
      await d.run(UNDO_OOM);
      if (killed === null)
        return { pass: false, note: "The API was not killed within 30 s." };
      const reason = await d.run(
        `sudo -n journalctl -u rescore --since @${since} --no-pager -o cat | grep -ci oom || true`,
      );
      if (Number(reason.trim()) === 0)
        return {
          pass: false,
          note: "The API stopped, but not by an OOM kill.",
        };
      return d.awaitRecovery(start, 45 * SECOND);
    },
    undo: (d) => d.run(UNDO_OOM, { check: false }),
  },
  proxy: {
    summary: "SIGKILL Caddy; the public address answers within 15 s",
    run: (d) =>
      d.measure({
        inject: () =>
          d.run("sudo -n systemctl kill -s KILL --kill-whom=main caddy"),
        limitMs: 15 * SECOND,
        isDown: (probe) => !probe.public,
      }),
  },
  reboot: {
    summary:
      "Reboot the server; serving within 3 minutes with every timer active",
    async run(d) {
      const result = await d.measure({
        // The reboot drops the SSH session, so its exit status means nothing.
        inject: () => d.run("sudo -n systemctl reboot", { check: false }),
        limitMs: 3 * MINUTE,
        downWithinMs: MINUTE,
      });
      if (!result.pass) return result;
      const stopped = (
        await d.run(
          `for t in $(systemctl list-unit-files 'rescore-*.timer' --state=enabled --no-legend | awk '{print $1}'); do systemctl is-active -q "$t" || echo "$t"; done`,
        )
      ).trim();
      return stopped
        ? { pass: false, note: `${result.note}; timers not active: ${stopped}` }
        : result;
    },
  },
  "bad-release": {
    summary: "Release a build that cannot start; release.sh rolls back",
    async run(d) {
      d.state.releases = (await d.run("ls -1 /opt/rescore/releases")).trim();
      d.state.current = (
        await d.run("readlink -f /opt/rescore/current")
      ).trim();
      const start = d.io.now();
      d.io.log(
        "Releasing a broken copy of the current release; this takes a minute or two.",
      );
      const output = await d.run(
        `set -euo pipefail
work=$(mktemp -d)
tar -C /opt/rescore/current --exclude=./node_modules -cf - . | tar -C "$work" -xf -
echo 'throw new Error("Fault drill: a release that cannot start");' >"$work/dist/index.js"
tar -czf "$work.tgz" -C "$work" .
rm -rf "$work"
if sudo -n /opt/rescore/release.sh "$work.tgz" >&2; then echo released; else echo refused; fi
sudo -n rm -f "$work.tgz"`,
        { timeoutMs: 15 * MINUTE },
      );
      const after = (await d.run("readlink -f /opt/rescore/current")).trim();
      if (output.trim() !== "refused" || after !== d.state.current)
        return { pass: false, note: "release.sh kept the broken release." };
      return d.awaitRecovery(start, d.io.now() - start + 30 * SECOND);
    },
    async undo(d) {
      if (!d.state.current) return;
      await d.run(
        `cd /opt/rescore/releases
keep=$(printf '%s\\n' ${shellWords(d.state.releases)})
for r in *; do grep -qx "$r" <<<"$keep" || [ "/opt/rescore/releases/$r" = "${d.state.current}" ] || sudo -n rm -rf "$r"; done
if [ "$(readlink -f /opt/rescore/current)" != "${d.state.current}" ]; then
  sudo -n ln -sfn "${d.state.current}" /opt/rescore/current.next
  sudo -n mv -T /opt/rescore/current.next /opt/rescore/current
  sudo -n systemctl restart rescore
fi`,
        { check: false },
      );
    },
  },
  partition: {
    summary:
      "Block HTTPS for 5 minutes; devices recover within 30 s of it opening",
    async prepare(d) {
      const ssh22 = await d.run(
        "sudo -n ufw status | grep -Eq '^(22|22/tcp|OpenSSH)[[:space:]]+ALLOW' && echo yes || echo no",
      );
      if (ssh22.trim() !== "yes")
        throw new Error(
          "Refusing: ufw has no rule of its own that allows SSH on 22.",
        );
    },
    async run(d) {
      const start = d.io.now();
      // Inserted first, so it wins over the rule that allows 443. Open
      // connections are cut too, so the devices' event streams notice.
      await d.run(
        "sudo -n ufw insert 1 deny 443/tcp >/dev/null && (sudo -n ss -K '( sport = :443 )' >/dev/null 2>&1 || true)",
      );
      if (
        (await d.until((probe) => !probe.public, start + 20 * SECOND)) === null
      )
        return { pass: false, note: "The public address kept answering." };
      d.io.log(
        "HTTPS is blocked for 5 minutes. Meanwhile, rate titles on the phone and on the desktop.",
      );
      await d.io.sleep(Math.max(0, start + 5 * MINUTE - d.io.now()));
      await d.run(UNDO_PARTITION);
      const result = await d.awaitRecovery(d.io.now(), 30 * SECOND);
      if (!result.pass) return result;
      return d.confirmOnDevices(
        result,
        "Did the phone send the ratings it queued, and do both devices show every rating made during the block?",
      );
    },
    undo: (d) => d.run(UNDO_PARTITION, { check: false }),
  },
  "crash-on-write": {
    summary:
      "SIGKILL the API while the desktop is writing; no saved write lost",
    async run(d) {
      await d.io.ask(
        "Start rating titles on the desktop, one every second or two, and keep going. Press Enter to kill the API.",
      );
      const result = await d.measure({
        inject: () =>
          d.run("sudo -n systemctl kill -s KILL --kill-whom=main rescore"),
        limitMs: 30 * SECOND,
      });
      if (!result.pass) return result;
      return d.confirmOnDevices(
        result,
        "Stop rating and reload the library. Is every rating the desktop showed as saved there, each exactly once?",
      );
    },
  },
  "disk-full": {
    summary: "Fill the data disk to 98%; no corruption, recovers once freed",
    stagingOnly: true,
    async run(d) {
      await d.run(
        `set -euo pipefail
read -r size avail < <(df --output=size,avail -B1 ${DATA} | tail -1)
fill=$(( avail - size / 50 ))
[ "$fill" -gt 0 ] && sudo -n fallocate -l "$fill" ${DISK_FILL}`,
      );
      d.io.log("The data disk is 98% full for one minute.");
      await d.io.sleep(MINUTE);
      const answering = (await d.probe()).local;
      await d.run(UNDO_DISK_FULL);
      const start = d.io.now();
      const result = await d.awaitRecovery(start, MINUTE);
      const note = `${result.note}; ${answering ? "kept answering" : "stopped answering"} while full`;
      return result.pass
        ? d.integrity({ ...result, note })
        : { ...result, note };
    },
    undo: (d) => d.run(UNDO_DISK_FULL, { check: false }),
  },
  restore: {
    summary:
      "Restore staging from the newest backup; library matches production",
    stagingOnly: true,
    async run(d) {
      const installed = await d.run(
        "test -x /opt/rescore/restore.sh && echo yes || echo no",
      );
      if (installed.trim() !== "yes")
        return {
          pass: false,
          note: "restore.sh is not installed (2026-12-10-server-resilience-3-recovery.md).",
        };
      const production = await d.io.remote(DEFAULT_TARGET, LIBRARY_SUMMARY, {
        timeoutMs: MINUTE,
      });
      if (production.code !== 0)
        return {
          pass: false,
          note: `Cannot read production's library over SSH.`,
        };
      const start = d.io.now();
      await d.run("sudo -n /opt/rescore/restore.sh --yes >&2", {
        timeoutMs: 90 * MINUTE,
      });
      const result = await d.awaitRecovery(
        start,
        d.io.now() - start + 5 * MINUTE,
      );
      if (!result.pass) return result;
      const staging = (await d.run(LIBRARY_SUMMARY)).trim();
      const expected = production.stdout.trim();
      return staging === expected
        ? {
            pass: true,
            note: `restored in ${seconds(d.io.now() - start)} (the measured RTO); library ${staging}`,
          }
        : {
            pass: false,
            note: `library ${staging} on staging, ${expected} on production (edits since the newest backup?)`,
          };
    },
  },
};

const UNDO_OOM =
  "sudo -n systemctl set-property --runtime rescore MemoryMax=infinity MemorySwapMax=infinity";
const UNDO_PARTITION =
  "sudo -n ufw delete deny 443/tcp >/dev/null 2>&1 || true";
const UNDO_DISK_FULL = `sudo -n rm -f ${DISK_FILL}`;
const LIBRARY_SUMMARY = `sudo -n sqlite3 -readonly ${DB} "SELECT count(*) || ' titles, newest edit ' || coalesce(max(updated_at), 'none') FROM library_entries"`;

/** Quotes each line of `text` as one shell word. */
function shellWords(text) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((word) => `'${word.replaceAll("'", "'\\''")}'`)
    .join(" ");
}

/** The scenario and target named on the command line. */
export function parseArgs(argv) {
  const [name, target = DEFAULT_TARGET] = argv;
  if (name === "list") return { list: true };
  const scenario = SCENARIOS[name];
  if (!scenario)
    throw new Error(
      `Name a scenario: ${Object.keys(SCENARIOS).join(", ")}, or list.`,
    );
  if (!isSshTarget(target))
    throw new Error(
      "Name the server as <user>@<address> or an SSH config Host.",
    );
  if (scenario.stagingOnly && target !== STAGING)
    throw new Error(
      `${name} runs only against the staging Host ${STAGING}, never production.`,
    );
  return { name, scenario, target };
}

/** Drill helpers over `io`, the drill's only contact with the world. */
export function createDrill(io, target) {
  const d = {
    io,
    target,
    state: {},
    publicUrl: null,
    /** Runs a script on the target; throws on failure unless `check` is false. */
    async run(script, { check = true, timeoutMs = MINUTE } = {}) {
      const result = await io.remote(target, script, { timeoutMs });
      if (check && result.code !== 0)
        throw new Error(
          `On ${target}, exit ${result.code ?? "(no answer)"}: ${script.split("\n")[0]}`,
        );
      return result.stdout;
    },
    /** Whether loopback /health and the public address (expecting 401) answer. */
    async probe() {
      const [local, status] = await Promise.all([
        io
          .remote(target, `${HEALTH} && echo up`, { timeoutMs: 10 * SECOND })
          .then((r) => r.code === 0 && r.stdout.trim() === "up"),
        d.publicUrl ? io.publicStatus(d.publicUrl) : Promise.resolve(null),
      ]);
      const pub = status === 401;
      return { local, public: pub, up: local && pub };
    },
    /** Probes once a second until `test` holds; its time, or null past `deadline`. */
    async until(test, deadline) {
      for (;;) {
        if (await test(await d.probe())) return io.now();
        if (io.now() >= deadline) return null;
        await io.sleep(SECOND);
      }
    },
    /** Waits for the server to answer again by `start + limitMs`. */
    async awaitRecovery(start, limitMs) {
      const up = await d.until((probe) => probe.up, start + limitMs);
      return up === null
        ? { pass: false, note: `not back within ${seconds(limitMs)}` }
        : {
            pass: true,
            note: `back in ${seconds(up - start)} (limit ${seconds(limitMs)})`,
          };
    },
    /** Injects a fault, waits to see it take, then times the recovery. */
    async measure({
      inject,
      limitMs,
      downWithinMs = 40 * SECOND,
      isDown = (p) => !p.up,
    }) {
      const start = io.now();
      await inject();
      if ((await d.until(isDown, start + downWithinMs)) === null)
        return {
          pass: false,
          note: "the fault did not take: the server kept answering",
        };
      return d.awaitRecovery(start, limitMs);
    },
    async integrity(result) {
      const check = (
        await d.run(
          `sudo -n sqlite3 -readonly ${DB} "PRAGMA integrity_check"`,
          {
            timeoutMs: 10 * MINUTE,
          },
        )
      ).trim();
      return check === "ok"
        ? { ...result, note: `${result.note}; integrity_check ok` }
        : {
            pass: false,
            note: `${result.note}; integrity_check: ${check.split("\n")[0]}`,
          };
    },
    /** Asks you what only the devices show. */
    async confirmOnDevices(result, question) {
      const answer = (await io.ask(`${question} (y/n)`)).trim().toLowerCase();
      return answer.startsWith("y")
        ? { ...result, note: `${result.note}; devices confirmed` }
        : { pass: false, note: `${result.note}; devices did not recover` };
    },
  };
  return d;
}

/** Refuses to drill a server that is already unwell or has no recent backup. */
async function preflight(d) {
  const url = (
    await d.run(
      "grep '^RESCORE_PUBLIC_URL=' /etc/rescore/rescore.env | cut -d= -f2-",
    )
  ).trim();
  if (!url) throw new Error("RESCORE_PUBLIC_URL is not set on the server.");
  d.publicUrl = url;
  if (!(await d.probe()).up)
    throw new Error(
      "The server is not answering normally, so a drill would measure nothing. See npm run server:status.",
    );
  if (d.target === STAGING) return;
  const fresh = `sudo -n find ${DATA}/backups -name 'library-*.sql.gz' -mmin -60 | grep -q . && echo fresh || echo stale`;
  if ((await d.run(fresh)).trim() === "fresh") return;
  d.io.log("No backup in the last hour; running one first.");
  await d.run("sudo -n systemctl start rescore-backup.service", {
    timeoutMs: 10 * MINUTE,
  });
  if ((await d.run(fresh)).trim() !== "fresh")
    throw new Error("The backup did not produce a fresh library dump.");
}

/** Runs one scenario end to end and returns its result. */
export async function drill({ name, scenario, target }, io) {
  const d = createDrill(io, target);
  let undone = false;
  const undo = async () => {
    if (undone) return;
    undone = true;
    await scenario.undo?.(d);
    await d.run(ENSURE_RUNNING, { check: false });
  };
  io.onInterrupt?.(undo);
  await preflight(d);
  await scenario.prepare?.(d);
  io.log(`${name}: ${scenario.summary}.`);
  let result;
  try {
    result = await scenario.run(d);
  } catch (error) {
    result = { pass: false, note: error.message };
  } finally {
    await undo();
  }
  const release = (
    await d.run('basename "$(readlink -f /opt/rescore/current)"', {
      check: false,
    })
  ).trim();
  const line = `${new Date(io.now()).toISOString()} ${release || "?"} ${name} ${result.pass ? "pass" : "fail"}: ${result.note}`;
  await d.run(
    `printf '%s\\n' ${shellWords(line)} | sudo -n tee -a ${DATA}/drills.log >/dev/null`,
    { check: false },
  );
  return result;
}

function remote(target, script, { timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(
      ssh,
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", target, "bash -s"],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    let stdout = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: null, stdout });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(script);
  });
}

/** The status the public address answers with, on a new connection each time. */
function publicStatus(url, staging) {
  return new Promise((resolve) => {
    const req = request(new URL("/health", url), {
      agent: false,
      timeout: 5 * SECOND,
      // Staging's Caddy signs its own certificate.
      rejectUnauthorized: !staging,
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? null);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end();
  });
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (args.list) {
    for (const [name, s] of Object.entries(SCENARIOS))
      console.log(
        `${name.padEnd(15)} ${s.summary}${s.stagingOnly ? " (staging only)" : ""}`,
      );
    return;
  }
  const started = Date.now();
  const lines = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const io = {
    remote,
    publicStatus: (url) => publicStatus(url, args.target === STAGING),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (text) =>
      console.log(`${seconds(Date.now() - started).padStart(6)}  ${text}`),
    ask: (question) => lines.question(`${question} `),
    onInterrupt(undo) {
      process.once("SIGINT", () => {
        console.log("\nStopped; undoing the injection.");
        void undo().finally(() => process.exit(130));
      });
    },
  };
  try {
    const result = await drill(args, io);
    console.log(
      `\n${result.pass ? "PASS" : "FAIL"} ${args.name}: ${result.note}`,
    );
    process.exitCode = result.pass ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    lines.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
