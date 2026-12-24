import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeSession } from "../src/browser/browser.close.ts";
import { binDir, browserDir, historySessionDir, sessionsDir } from "../src/browser/browser.paths.ts";
import { LAUNCH_GRACE_MS, reap } from "../src/browser/browser.reap.ts";
import { readSession, removeSession } from "../src/browser/browser.registry.ts";
import { realRunner } from "../src/browser/browser.runner.ts";
import { detectSeen } from "../src/browser/browser.seen.ts";
import { openSession } from "../src/browser/browser.session.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await start();
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const open = () => openSession({ url: `${site.url}/account`, profile: "admin" }, caller(), rig.deps);

/** A stand-in for agent-browser that succeeds at everything, as the real one does by starting a daemon when none runs. */
function eagerRunner() {
  const bin = join(browserDir(), "eager.sh");
  mkdirSync(browserDir(), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\nexit 0\n");
  chmodSync(bin, 0o700);
  return realRunner(async () => bin);
}

describe("no daemon is started for a session that is closed or closing", () => {
  test("a late command for a closed session is refused; close still passes", async () => {
    const run = eagerRunner();
    const s = await open();
    expect((await run(["--session", s.id, "get", "cdp-url"])).code).toBe(0);
    removeSession(s.id);
    expect((await run(["--session", s.id, "get", "cdp-url"])).code).toBe(1);
    expect((await run(["--session", s.id, "screenshot", "x.jpg"])).code).toBe(1);
    expect((await run(["--session", s.id, "close"])).code).toBe(0);
    expect((await run(["--session", "b-probe-abc123", "close"])).code).toBe(0);
    expect((await run(["--session", "b-check-123456", "eval", "1"])).code).toBe(0);
  });

  test("a command that lands while the close runs is refused too", async () => {
    const run = eagerRunner();
    const s = await open();
    const real = rig.deps.run;
    let during: number | null = null;
    rig.deps.run = async (argv) => {
      if (argv.includes("close")) during = (await run(["--session", s.id, "stream", "disable"])).code;
      return real(argv);
    };
    await closeSession(readSession(s.id)!, rig.deps);
    expect(during as number | null).toBe(1);
  });
});

describe("a daemon of ours without a record", () => {
  const OLD = 2 * LAUNCH_GRACE_MS;
  function pidFile(id: string, pid: number): string {
    mkdirSync(rig.deps.abHome(), { recursive: true });
    const file = join(rig.deps.abHome(), `${id}.pid`);
    writeFileSync(file, String(pid));
    const then = new Date(Date.now() - OLD);
    utimesSync(file, then, then);
    return file;
  }
  const ours = () => `${join(binDir(), "agent-browser-1.0.0")}`;

  /** Every agent-browser call and signal of the passes that follow; `code` is what each call exits with. */
  function watch(command: string, code = 0) {
    const calls: string[][] = [];
    const killed: number[] = [];
    rig.deps.run = async (argv) => (calls.push(argv), { code, out: "", err: "" });
    rig.deps.kill = (pid) => void killed.push(pid);
    rig.deps.psCommand = async () => command;
    return { calls, killed };
  }

  test("is closed by its exact id and leaves no record and no history", async () => {
    pidFile("b-owner-11", process.pid);
    const lock = join(rig.deps.abHome(), "b-owner-11.lock");
    writeFileSync(lock, "");
    const seen = watch(ours());
    await reap(rig.deps);
    expect(seen.calls).toEqual([["--session", "b-owner-11", "close"]]);
    expect(seen.killed).toEqual([]);
    expect(existsSync(lock)).toBe(false);
    expect(readSession("b-owner-11")).toBeNull();
    expect(existsSync(historySessionDir("b-owner-11"))).toBe(false);
  });

  test("is not signalled when the close fails, and is tried again on the next pass", async () => {
    const file = pidFile("b-owner-15", process.pid);
    const seen = watch(ours(), 1);
    await reap(rig.deps);
    await reap(rig.deps);
    expect(seen.calls.length).toBe(2);
    expect(seen.killed).toEqual([]);
    expect(existsSync(file)).toBe(true);
  });

  test("is left alone when its command is not our agent-browser, or it only just started", async () => {
    pidFile("b-owner-12", process.pid);
    const foreign = watch("/elsewhere/browser/bin/agent-browser-1.0.0");
    await reap(rig.deps);
    const fresh = pidFile("b-owner-13", process.pid);
    const now = new Date();
    utimesSync(fresh, now, now);
    const mine = watch(ours());
    await reap(rig.deps);
    expect(foreign.calls).toEqual([]);
    expect(mine.calls).toEqual([["--session", "b-owner-12", "close"]]); // the old one only, now that it reads as ours
  });

  test("is not closed while its record exists, readable or not", async () => {
    const s = await open();
    pidFile(s.id, process.pid);
    const seen = watch(ours());
    await reap(rig.deps);
    expect(seen.calls.filter((c) => c.includes("close"))).toEqual([]);
    writeFileSync(join(sessionsDir(), `${s.id}.json`), "{half");
    await expect(reap(rig.deps)).rejects.toThrow("unreadable");
    expect(seen.calls.filter((c) => c.includes("close"))).toEqual([]);
  });

  test("has its run files removed once dead", async () => {
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    const file = pidFile("b-owner-14", dead.pid);
    const sock = join(rig.deps.abHome(), "b-owner-14.sock");
    writeFileSync(sock, "");
    await reap(rig.deps);
    expect(existsSync(file) || existsSync(sock)).toBe(false);
    expect(readSession("b-owner-14")).toBeNull();
  });
});

test("a browser of this app's own home is never labelled as another copy", () => {
  const app = "/Users/x/.claude-manager";
  const rows = [
    { pid: 10, ppid: 1, ageSec: 5, command: `${app}/browser/bin/agent-browser-1.0.0` },
    { pid: 11, ppid: 10, ageSec: 5, command: "/Apps/Chrome --remote-debugging-port=0 --user-data-dir=/tmp/agent-browser-chrome-1 about:blank" },
  ];
  const hit = (ourDir: string) => detectSeen(rows as never, { ourPids: new Set(), ourDir })[0]!;
  expect(hit(`${app}/browser`).copyDir).toBeNull();
  expect(hit("/Users/x/other-home/browser").copyDir).toBe(app);
});
