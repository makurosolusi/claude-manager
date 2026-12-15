import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCK_DEAD_AGE_MS, lockTuning } from "../src/browser/browser.lock.ts";
import { sessionsDir } from "../src/browser/browser.paths.ts";
import { claimSession, isSessionId, readSession, readSessions, removeSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";

let home: string;
let saved: string | undefined;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "breg-"));
  saved = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

const make = (callerId: string | null, createdAt = 1) => (id: string): StoredSession => ({
  id, owner: { callerId, agent: "agent", task: "t" }, profile: "admin", clone: null, streamPort: null, daemonPid: null,
  createdAt, lastBeat: createdAt, lastAction: "open", url: "example.com/", control: "agent", attention: null, headed: false,
});

describe("session files", () => {
  test("claimSession takes b-<caller8>-<n>, one file each, no temp or lock files left", () => {
    const a = claimSession("abcdef123456", make("abcdef123456", 1));
    const b = claimSession("abcdef123456", make("abcdef123456", 2));
    expect([a.id, b.id]).toEqual(["b-abcdef12-1", "b-abcdef12-2"]);
    expect(readdirSync(sessionsDir()).sort()).toEqual(["abcdef12.seq", "b-abcdef12-1.json", "b-abcdef12-2.json"]);
    expect(readSessions().map((s) => s.id)).toEqual(["b-abcdef12-1", "b-abcdef12-2"]);
  });

  test("a caller with no id gets a random 4-char part, and two such callers do not collide", () => {
    const a = claimSession(null, make(null));
    const b = claimSession(null, make(null));
    expect(a.id).toMatch(/^b-[a-z0-9]{4}-\d+$/);
    expect(b.id).not.toBe(a.id);
  });

  test("updateSession changes the file in place and returns null for a missing session", () => {
    const a = claimSession("abc", make("abc"));
    expect(updateSession(a.id, (r) => void (r.lastAction = "click"))?.lastAction).toBe("click");
    expect(readSession(a.id)?.lastAction).toBe("click");
    expect(updateSession("b-nope-1", () => undefined)).toBeNull();
    removeSession(a.id);
    expect(readSession(a.id)).toBeNull();
  });

  test("an id that is not ours never reaches a path", () => {
    expect(isSessionId("b-abc-1")).toBe(true);
    for (const bad of ["../x", "b-abc-1/../..", "b-ABC-1", "x"]) expect(isSessionId(bad)).toBe(false);
    expect(() => readSession("../etc/passwd")).toThrow("invalid session id");
  });

  test("a corrupt file is an error naming the session, and other files in the folder are ignored", () => {
    const a = claimSession("abc", make("abc"));
    writeFileSync(join(sessionsDir(), `${a.id}.json`), "{nope");
    expect(() => readSession(a.id)).toThrow(`session file ${a.id} is unreadable`);
    writeFileSync(join(sessionsDir(), "notes.txt"), "x");
    removeSession(a.id);
    expect(readSessions()).toEqual([]);
  });

  test("a closed session's id is never handed out again; the counter survives a restart of the numbers", () => {
    const a = claimSession("abc", make("abc"));
    removeSession(a.id);
    const b = claimSession("abc", make("abc"));
    expect([a.id, b.id]).toEqual(["b-abc-1", "b-abc-2"]);
    removeSession(b.id);
    rmSync(join(sessionsDir(), "abc.seq"));
    const c = claimSession("abc", make("abc")); // counter lost: starts over, but never onto a live file
    expect(readSession(c.id)).not.toBeNull();
  });

  test("with a cap, a full registry answers null and claims nothing", () => {
    expect(claimSession("abc", make("abc"), 1)?.id).toBe("b-abc-1");
    expect(claimSession("abc", make("abc"), 1)).toBeNull();
    expect(readSessions().length).toBe(1);
  });
});

describe("lock", () => {
  const lockOf = (id: string) => join(sessionsDir(), `${id}.json.lock`);
  const tuning = lockTuning.waitMs;
  afterEach(() => void (lockTuning.waitMs = tuning));

  test("a lock held by a live pid is not taken over even when older than 10 s", () => {
    const a = claimSession("abc", make("abc"));
    writeFileSync(lockOf(a.id), `${process.pid} ${Date.now() - 30_000}`);
    lockTuning.waitMs = 150;
    expect(() => updateSession(a.id, (r) => void (r.lastAction = "x"))).toThrow("is locked by another process");
    expect(existsSync(lockOf(a.id))).toBe(true);
  });

  test("a lock whose holder pid is dead is taken over at once", async () => {
    const a = claimSession("abc", make("abc"));
    const gone = Bun.spawn(["true"]);
    await gone.exited;
    writeFileSync(lockOf(a.id), `${gone.pid} ${Date.now()}`);
    expect(updateSession(a.id, (r) => void (r.lastAction = "x"))?.lastAction).toBe("x");
    expect(existsSync(lockOf(a.id))).toBe(false);
  });

  test("a lock older than a minute is taken over even if the pid is alive", () => {
    const a = claimSession("abc", make("abc"));
    writeFileSync(lockOf(a.id), `${process.pid} ${Date.now() - LOCK_DEAD_AGE_MS - 1_000}`);
    expect(updateSession(a.id, (r) => void (r.lastAction = "x"))?.lastAction).toBe("x");
  });

  test("an empty lock file (writer between create and write) is waited for, not taken over", () => {
    const a = claimSession("abc", make("abc"));
    writeFileSync(lockOf(a.id), "");
    lockTuning.waitMs = 100;
    expect(() => updateSession(a.id, () => undefined)).toThrow("is locked");
  });
});

describe("two processes", () => {
  test("a control:owner write is never lost to a concurrent writer of other fields", async () => {
    const a = claimSession("abc", make("abc"));
    const writer = join(import.meta.dir, "browser", "session.writer.ts");
    const spawn = (role: string) => Bun.spawn([process.execPath, writer, a.id, role], { env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
    const procs = [spawn("beat"), spawn("control")];
    const codes = await Promise.all(procs.map((p) => p.exited));
    expect(codes).toEqual([0, 0]);
    const s = readSession(a.id)!;
    expect(s.control).toBe("owner");
    expect(s.ownerSince).toBeGreaterThan(0);
    expect(s.lastAction).toBe("299"); // the other writer's last write survived too
    expect(s.attention).toBe("299");
    expect(readdirSync(sessionsDir()).filter((f) => !f.endsWith(".seq"))).toEqual([`${a.id}.json`]);
  });

  test("four processes opening at once under a cap of 2 get exactly 2 sessions, with distinct ids", async () => {
    const writer = join(import.meta.dir, "browser", "session.writer.ts");
    const spawn = (who: string) => Bun.spawn([process.execPath, writer, who, "claim", "2"], { env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
    const procs = ["abc", "abc", "def", "def"].map(spawn);
    const outs = (await Promise.all(procs.map(async (p) => ((await p.exited), (await new Response(p.stdout).text()).trim())))).sort();
    expect(outs.filter((o) => o !== "none").length).toBe(2);
    expect(new Set(outs.filter((o) => o !== "none")).size).toBe(2);
    expect(readSessions().length).toBe(2);
  });
});
