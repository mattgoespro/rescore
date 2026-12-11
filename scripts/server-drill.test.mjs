import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STAGING, drill, parseArgs } from "./server-drill.mjs";

/**
 * A pretend server on a pretend clock. `recoverAfterMs` is how long the API
 * takes to answer again after a fault; null means it never does by itself.
 */
function fakeServer({
  recoverAfterMs = 12_000,
  faultTakes = true,
  backupFresh = true,
  healthy = true,
  integrity = "ok",
} = {}) {
  const server = {
    now: 1_000_000,
    downSince: healthy ? null : 0,
    upAt: null,
    backupFresh,
    scripts: [],
    logged: [],
  };
  const up = () =>
    server.downSince === null ||
    (server.upAt !== null && server.now >= server.upAt);
  const fault = () => {
    if (!faultTakes) return;
    server.downSince = server.now;
    server.upAt = recoverAfterMs === null ? null : server.now + recoverAfterMs;
  };
  const answer = (stdout, code = 0) => Promise.resolve({ code, stdout });
  const io = {
    now: () => server.now,
    sleep: (ms) => {
      server.now += ms;
      return Promise.resolve();
    },
    log: (text) => server.logged.push(text),
    ask: () => Promise.resolve("y"),
    publicStatus: () => Promise.resolve(up() ? 401 : null),
    onInterrupt: (undo) => {
      server.interrupt = undo;
    },
    remote(_target, script) {
      server.scripts.push(script);
      if (script.includes("/health && echo up"))
        return up() ? answer("up\n") : answer("", 7);
      if (script.includes("RESCORE_PUBLIC_URL"))
        return answer("https://example.test\n");
      if (script.includes("-mmin -60"))
        return answer(server.backupFresh ? "fresh\n" : "stale\n");
      if (script.includes("rescore-backup.service")) {
        server.backupFresh = true;
        return answer("");
      }
      if (script.includes("integrity_check")) return answer(`${integrity}\n`);
      if (/kill -s (KILL|STOP|TERM)/.test(script)) {
        fault();
        return answer("");
      }
      if (script.includes("kill -s CONT")) {
        if (server.upAt === null) server.downSince = null;
        return answer("");
      }
      if (script.includes("ufw status")) return answer("yes\n");
      if (script.includes("ufw insert")) return answer("", 1);
      return answer("");
    },
  };
  return { server, io };
}

const run = (name, io, target = "rescore") =>
  drill(parseArgs([name, target]), io);

describe("parseArgs", () => {
  it("defaults to the rescore Host", () => {
    assert.equal(parseArgs(["crash"]).target, "rescore");
  });

  it("refuses an unknown scenario and an unsafe target", () => {
    assert.throws(() => parseArgs(["meltdown"]), /Name a scenario/);
    assert.throws(() => parseArgs(["crash", "-oProxyCommand=x"]), /SSH/);
  });

  it("keeps destructive scenarios off production", () => {
    assert.throws(() => parseArgs(["disk-full", "rescore"]), /staging/);
    assert.throws(
      () => parseArgs(["restore", "alwyzon@203.0.113.7"]),
      /staging/,
    );
    assert.equal(parseArgs(["disk-full", STAGING]).target, STAGING);
  });

  it("lists scenarios", () => {
    assert.deepEqual(parseArgs(["list"]), { list: true });
  });
});

describe("drill", () => {
  it("passes a crash the server recovers from within the limit", async () => {
    const { server, io } = fakeServer({ recoverAfterMs: 12_000 });
    const result = await run("crash", io);
    assert.equal(result.pass, true, result.note);
    assert.match(
      result.note,
      /back in 1[2-4] s \(limit 30 s\); integrity_check ok/,
    );
    assert.ok(server.scripts.some((s) => s.includes("drills.log")));
  });

  it("fails a crash that leaves the database damaged", async () => {
    const { io } = fakeServer({ integrity: "row 3 missing from index" });
    const result = await run("crash", io);
    assert.equal(result.pass, false);
    assert.match(result.note, /integrity_check: row 3 missing/);
  });

  it("fails a hang nothing restarts, then thaws the API", async () => {
    const { server, io } = fakeServer({ recoverAfterMs: null });
    const result = await run("hang", io);
    assert.equal(result.pass, false);
    assert.match(result.note, /not back within 240 s/);
    assert.ok(server.scripts.some((s) => s.includes("kill -s CONT")));
  });

  it("fails a fault that never took effect", async () => {
    const { io } = fakeServer({ faultTakes: false });
    const result = await run("clean-exit", io);
    assert.equal(result.pass, false);
    assert.match(result.note, /did not take/);
  });

  it("backs up first when the newest backup is over an hour old", async () => {
    const { server, io } = fakeServer({ backupFresh: false });
    await run("crash", io);
    const backup = server.scripts.findIndex((s) =>
      s.includes("rescore-backup.service"),
    );
    const kill = server.scripts.findIndex((s) => s.includes("kill -s KILL"));
    assert.ok(backup >= 0 && backup < kill);
  });

  it("refuses to drill a server that is already down", async () => {
    const { server, io } = fakeServer({ healthy: false });
    await assert.rejects(run("crash", io), /not answering normally/);
    assert.ok(!server.scripts.some((s) => s.includes("kill -s")));
  });

  it("undoes the injection when the scenario fails part way", async () => {
    const { server, io } = fakeServer();
    const result = await run("partition", io);
    assert.equal(result.pass, false);
    assert.ok(server.scripts.some((s) => s.includes("ufw delete deny 443")));
  });

  it("undoes once, whether interrupted or finished", async () => {
    const { server, io } = fakeServer();
    await run("partition", io);
    await server.interrupt();
    assert.equal(
      server.scripts.filter((s) => s.includes("ufw delete deny 443")).length,
      1,
    );
  });
});
