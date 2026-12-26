import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeSession } from "../src/browser/browser.close.ts";
import { setControl } from "../src/browser/browser.control.ts";
import { shotsDir } from "../src/browser/browser.paths.ts";
import { IDLE_CLOSE_MS, LAUNCH_GRACE_MS, reap, SHOT_MAX_AGE_MS } from "../src/browser/browser.reap.ts";
import { readSession, readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { openAsOwner } from "../src/browser/browser.owner.ts";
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

const open = (who = caller()) => openSession({ url: `${site.url}/account`, profile: "admin" }, who, rig.deps);
const age = (id: string, ms: number) => updateSession(id, (r) => void ((r.lastBeat = Date.now() - ms), (r.createdAt = Date.now() - ms)));
const daemonUp = (id: string) => rig.fake.session(id) !== null;

describe("reap", () => {
  test("closes a session idle 15 min, but not a fresh one and not one the owner controls", async () => {
    const idle = await open();
    const fresh = await open();
    const owned = await open();
    age(idle.id, IDLE_CLOSE_MS + 1_000);
    age(owned.id, IDLE_CLOSE_MS + 1_000);
    await setControl(owned.id, "owner", "dashboard");
    const r = await reap(rig.deps);
    expect(r.closed).toEqual([{ id: idle.id, reason: "idle" }]);
    expect(daemonUp(idle.id)).toBe(false);
    expect(daemonUp(fresh.id) && daemonUp(owned.id)).toBe(true);
    expect(readSessions().map((s) => s.id).sort()).toEqual([fresh.id, owned.id].sort());
  });

  test("an owner-started session nobody is attached to is closed when idle, even while the owner holds it", async () => {
    const own = await openAsOwner({ profile: "own", url: `${site.url}/account` }, { agent: false, id: null, by: "loopback" }, rig.deps);
    const attached = await openAsOwner({ profile: "other", url: `${site.url}/account` }, { agent: false, id: null, by: "loopback" }, rig.deps);
    updateSession(attached.id, (r) => void (r.attached = { callerId: "abcdef123456", agent: "coder" }));
    for (const s of [own, attached]) updateSession(s.id, (r) => void (r.lastBeat = Date.now() - IDLE_CLOSE_MS));
    const r = await reap(rig.deps);
    expect(r.closed).toEqual([{ id: own.id, reason: "idle" }]);
    expect(readSession(attached.id)).not.toBeNull();
  });

  test("closes a session whose daemon died, even one the owner controls; a launching one is spared", async () => {
    const dead = await open();
    const launching = await open();
    await setControl(dead.id, "owner", "dashboard");
    await rig.fake.run(["--session", dead.id, "crash"]);
    updateSession(dead.id, (r) => void (r.createdAt = Date.now() - LAUNCH_GRACE_MS - 1_000));
    updateSession(launching.id, (r) => void (r.daemonPid = null));
    const r = await reap(rig.deps);
    expect(r.closed).toEqual([{ id: dead.id, reason: "unreachable" }]);
    expect(readSession(launching.id)).not.toBeNull();
    expect(rig.released).toContain(dead.id);
  });

  test("a recorded stream port nobody listens on counts as unreachable", async () => {
    const s = await open();
    updateSession(s.id, (r) => void ((r.streamPort = 9), (r.createdAt = Date.now() - LAUNCH_GRACE_MS - 1_000)));
    rig.deps.portOpen = async () => false;
    expect((await reap(rig.deps)).closed).toEqual([{ id: s.id, reason: "unreachable" }]);
  });

  test("an old shot goes with its note, counted once; a fresh one keeps both", async () => {
    mkdirSync(shotsDir(), { recursive: true });
    const old = join(shotsDir(), "b-aaaaaaaa-1-old.png");
    const fresh = join(shotsDir(), "b-aaaaaaaa-1-new.png");
    for (const f of [old, `${old}.json`, fresh, `${fresh}.json`]) writeFileSync(f, "x");
    const then = (Date.now() - SHOT_MAX_AGE_MS - 60_000) / 1000;
    utimesSync(old, then, then);
    expect((await reap(rig.deps)).shots).toBe(1);
    expect(readdirSync(shotsDir()).sort()).toEqual(["b-aaaaaaaa-1-new.png", "b-aaaaaaaa-1-new.png.json"]);
  });

  test("sweeps the .lock/.target a close leaves, only for our own unregistered sessions", async () => {
    const live = await open();
    const home = rig.deps.abHome();
    mkdirSync(home, { recursive: true });
    for (const f of ["b-zzzzzzzz-9.lock", "b-zzzzzzzz-9.target", `${live.id}.lock`, "other.lock", "default.target"]) writeFileSync(join(home, f), "");
    await reap(rig.deps);
    expect(readdirSync(home).filter((f) => /\.(lock|target)$/.test(f)).sort()).toEqual(["default.target", `${live.id}.lock`, "other.lock"].sort());
  });

  test("sweeps the doctor's b-probe-* and b-check-* leftovers, but not those of a daemon still running", async () => {
    const home = rig.deps.abHome();
    mkdirSync(home, { recursive: true });
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    writeFileSync(join(home, "b-probe-abc123.pid"), String(dead.pid));
    for (const f of ["b-probe-abc123.lock", "b-probe-abc123.target", "b-check-zz9.lock", "b-probe-live1.lock"]) writeFileSync(join(home, f), "");
    writeFileSync(join(home, "b-probe-live1.pid"), String(process.pid));
    await reap(rig.deps);
    expect(readdirSync(home).filter((f) => /\.(lock|target)$/.test(f))).toEqual(["b-probe-live1.lock"]);
  });

  test("one session that cannot be closed does not stop the pass; it is reported and retried next time", async () => {
    const stuck = await open();
    const idle = await open();
    age(stuck.id, IDLE_CLOSE_MS + 1_000);
    age(idle.id, IDLE_CLOSE_MS + 1_000);
    const run = rig.deps.run;
    rig.deps.run = async (argv) => {
      if (argv.includes("close") && argv.includes(stuck.id)) throw new Error("spawn failed");
      return run(argv);
    };
    const r = await reap(rig.deps);
    expect(r.closed.map((c) => c.id)).toEqual([idle.id]);
    expect(r.failed).toEqual([{ id: stuck.id, error: "spawn failed" }]);
    expect(readSession(stuck.id)).not.toBeNull();
    expect(rig.swept.length).toBe(1); // the rest of the pass still ran
  });

  test("hands the live session ids to the clone sweep", async () => {
    const a = await open();
    const b = await open();
    await reap(rig.deps);
    expect(rig.swept.at(-1)?.sort()).toEqual([a.id, b.id].sort());
  });

  test("deletes shots older than 7 days and keeps newer ones", async () => {
    mkdirSync(shotsDir(), { recursive: true });
    const old = join(shotsDir(), "old.png");
    const recent = join(shotsDir(), "recent.png");
    writeFileSync(old, "x");
    writeFileSync(recent, "x");
    const t = new Date(Date.now() - SHOT_MAX_AGE_MS - 60_000);
    utimesSync(old, t, t);
    expect((await reap(rig.deps)).shots).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });
});

describe("closeSession fallback", () => {
  const failingClose = () => {
    const run = rig.deps.run;
    rig.deps.run = async (argv) => (argv.includes("close") ? { code: 1, out: "", err: "daemon not responding" } : run(argv));
  };

  test("when close fails, kills only the recorded pid, and only if its command line holds agent-browser", async () => {
    const s = await open();
    failingClose();
    const signalled: number[] = [];
    rig.deps.kill = (pid) => void signalled.push(pid);
    expect(await closeSession(readSession(s.id)!, rig.deps)).toBe("killed");
    expect(signalled).toEqual([s.daemonPid!]);
    expect(readSession(s.id)).toBeNull();
  });

  test("a pid that is now some other program is left alone", async () => {
    const s = await open();
    const other = Bun.spawn(["sleep", "30"]);
    try {
      updateSession(s.id, (r) => void (r.daemonPid = other.pid));
      failingClose();
      const signalled: number[] = [];
      rig.deps.kill = (pid) => void signalled.push(pid);
      expect(await closeSession(readSession(s.id)!, rig.deps)).toBe("gone");
      expect(signalled).toEqual([]);
      expect(rig.deps.pidAlive(other.pid)).toBe(true);
    } finally {
      other.kill();
    }
  });

  test("a pid that exits just before the signal (ESRCH) counts as already gone", async () => {
    const s = await open();
    failingClose();
    rig.deps.kill = () => { throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" }); };
    expect(await closeSession(readSession(s.id)!, rig.deps)).toBe("gone");
    expect(readSession(s.id)).toBeNull();
  });

  test("a close that works never signals any pid", async () => {
    const s = await open();
    rig.deps.kill = () => { throw new Error("must not signal"); };
    expect(await closeSession(readSession(s.id)!, rig.deps)).toBe("closed");
  });
});

describe("no name-based process killing", () => {
  test("nothing in src/browser matches processes by name", () => {
    const dir = join(import.meta.dir, "..", "src", "browser");
    const bad = /\b(pkill|killall|pgrep|taskkill)\b/;
    const hits = readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile() && bad.test(readFileSync(join(dir, f), "utf8")));
    expect(hits).toEqual([]);
  });
});
