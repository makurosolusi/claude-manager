import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PAUSED_EXIT, setControl } from "../src/browser/browser.control.ts";
import { readSession, readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { AUTO_CLOSE_IDLE_MS, closeById, closeMine, execVerb, openSession, SESSION_MEM_BYTES, sessionCap } from "../src/browser/browser.session.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, strictDisable, type Rig } from "./browser/session.deps";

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

const auditLines = () => (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const open = (o: Partial<Parameters<typeof openSession>[0]> = {}, who = caller()) => openSession({ url: `${site.url}/account`, profile: "admin", task: "t", ...o }, who, rig.deps);

describe("sessionCap", () => {
  test("half the memory over 700 MB, clamped to 2..8", () => {
    expect(sessionCap(1024 ** 3)).toBe(2);
    expect(sessionCap(8 * 1024 ** 3)).toBe(Math.floor((8 * 1024 ** 3 * 0.5) / SESSION_MEM_BYTES));
    expect(sessionCap(8 * 1024 ** 3)).toBe(5);
    expect(sessionCap(256 * 1024 ** 3)).toBe(8);
  });
});

describe("openSession", () => {
  test("launches with the recorded profile, turns the stream off, records the daemon pid and the page", async () => {
    const rec = await open({ agent: "writer" });
    expect(rec).toMatchObject({ id: "b-abcdef12-1", profile: "admin", clone: null, control: "agent", headed: false, url: `127.0.0.1:${site.port}/account` });
    expect(rec.owner).toEqual({ callerId: "abcdef123456", agent: "writer", task: "t" });
    const s = rig.fake.session(rec.id)!;
    expect(rec.daemonPid).toBe(s.pid);
    expect(readSession(rec.id)?.daemonPid).toBe(s.pid);
    expect(s.streamPort).toBeNull(); // `stream disable` ran: the launch-time stream is gone
    expect(s.profile).toContain("admin");
    const verbs = rig.fake.calls().map((c) => c.argv.filter((a) => !a.startsWith("--")).slice(-2).join(" "));
    expect(verbs.findIndex((v) => v.includes("open"))).toBeLessThan(verbs.findIndex((v) => v.includes("stream disable")));
  });

  test("an agent's browser launches muted; the owner's own and a headed one keep their sound", async () => {
    const launchArgs = async (o: Parameters<typeof open>[0]) => {
      const { id } = await open(o);
      const argv = rig.fake.calls().find((c) => c.argv.includes("open") && c.argv.includes(id))!.argv;
      return argv[argv.indexOf("--args") + 1]!.split("\n");
    };
    expect(await launchArgs({ profile: "a" })).toContain("--mute-audio");
    expect(await launchArgs({ profile: "b", owner: { by: "test", login: false } })).not.toContain("--mute-audio");
    expect(await launchArgs({ profile: "c", headed: true })).not.toContain("--mute-audio");
  });

  test("a stream already turned off by someone else is no failure: the open succeeds", async () => {
    const strict = strictDisable(rig.deps.run);
    rig.deps.run = async (argv, stdin) => {
      const r = await strict(argv, stdin);
      if (argv.includes("open")) await strict(["--session", argv[argv.indexOf("--session") + 1]!, "stream", "disable"]);
      return r;
    };
    const rec = await open();
    expect(readSession(rec.id)).toMatchObject({ id: rec.id, acting: null });
    expect(rig.released).toEqual([]);
  });

  test("a stream that stays on after a failed disable undoes the open with that error", async () => {
    const run = rig.deps.run;
    rig.deps.run = async (argv, stdin) => (argv.includes("disable") ? { code: 1, out: "", err: "✗ boom\n" } : run(argv, stdin));
    await expect(open()).rejects.toThrow("could not turn off the live stream of b-abcdef12-1: ✗ boom");
    expect(readSessions()).toEqual([]);
    expect(rig.released).toEqual(["b-abcdef12-1"]);
  });

  test("a failed disable with an unreadable stream status still fails", async () => {
    const run = rig.deps.run;
    rig.deps.run = async (argv, stdin) => {
      if (argv.includes("disable")) return { code: 1, out: "", err: "✗ boom\n" };
      return argv.includes("status") ? { code: 0, out: "not json", err: "" } : run(argv, stdin);
    };
    await expect(open()).rejects.toThrow(/could not turn off the live stream .*boom/);
    expect(readSessions()).toEqual([]);
  });

  test("agent name falls back to the manager agent, then to agent; a busy profile's clone and warning are kept", async () => {
    const a = await open({}, caller("m1", "frontend-manager"));
    const b = await open({}, caller("m2"));
    const c = await open({ profile: "admin" }, caller("m3"));
    expect([a.owner.agent, b.owner.agent]).toEqual(["frontend-manager", "agent"]);
    expect(c.clone).toBe("admin-1");
    expect(c.warning).toBe("copy");
  });

  test("a caller with no id still gets a session id", async () => {
    const rec = await open({}, caller(null));
    expect(rec.id).toMatch(/^b-[a-z0-9]{4}-1$/);
  });

  test("only http and https URLs open; nothing is created or acquired otherwise", async () => {
    for (const url of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "about:blank", "nonsense"]) {
      await expect(open({ url })).rejects.toThrow(/only http and https|not a URL/);
    }
    expect(readSessions()).toEqual([]);
    expect(rig.acquired).toEqual([]);
  });

  test("a failed launch leaves no session and releases the profile", async () => {
    await site.stop();
    await expect(open({ url: "http://127.0.0.1:1/x" })).rejects.toThrow(/could not open/);
    expect(readSessions()).toEqual([]);
    expect(rig.released).toEqual(["b-abcdef12-1"]);
    site = await start();
  });
});

describe("cap", () => {
  const small = () => ({ totalMem: () => 1024 ** 3 }); // cap 2

  test("over the cap the same owner's longest-idle session (idle > 2 min, owner not in control) is closed", async () => {
    rig.deps.totalMem = small().totalMem;
    const a = await open();
    const b = await open();
    const old = Date.now() - AUTO_CLOSE_IDLE_MS - 1_000;
    updateSession(a.id, (r) => void (r.lastBeat = old - 5_000));
    updateSession(b.id, (r) => void (r.lastBeat = old));
    const c = await open();
    expect(c.id).not.toBe(a.id); // a closed session's id is never handed out again
    expect(readSession(a.id)).toBeNull();
    expect(rig.fake.session(a.id)).toBeNull();
    expect(rig.released).toContain(a.id);
    expect(readSessions().map((s) => s.id).sort()).toEqual([b.id, c.id]);
    expect(auditLines().some((l) => l.rule === "browser:close" && l.detail.command.includes(`${a.id} cap`))).toBe(true);
  });

  test("otherwise it refuses and lists the ids: fresh, owner-controlled and other callers' sessions are not closed", async () => {
    rig.deps.totalMem = small().totalMem;
    const mine = await open();
    const theirs = await open({}, caller("other999"));
    const old = Date.now() - AUTO_CLOSE_IDLE_MS - 1_000;
    updateSession(theirs.id, (r) => void (r.lastBeat = old));
    await expect(open()).rejects.toThrow(new RegExp(`${mine.id}, ${theirs.id}`)); // mine is fresh; theirs is not mine
    updateSession(mine.id, (r) => void (r.lastBeat = old));
    await setControl(mine.id, "owner", "dashboard");
    await expect(open()).rejects.toThrow(/none of yours is idle/);
    expect(readSessions().length).toBe(2);
  });
});

describe("execVerb", () => {
  test("runs a verb in the session, beats and records the page, and audits verb only", async () => {
    const rec = await open();
    const r = await execVerb(rec.id, ["click", "#SECRET-TEXT-sel"], caller(), rig.deps);
    expect(r.code).toBe(0);
    expect(rig.fake.clicks(rec.id)).toEqual(["#SECRET-TEXT-sel"]);
    expect(readSession(rec.id)?.lastAction).toBe("click");
    const text = readFileSync(policyAuditFilePath(), "utf8");
    expect(text).not.toContain("SECRET-TEXT");
    const l = auditLines().at(-1);
    expect(l).toMatchObject({ cap: "browser", rule: "browser:click", decision: "allow" });
    expect(l.detail.target).toBe(`127.0.0.1:${site.port}/account`);
  });

  test("an unknown session is a plain error", async () => {
    const r = await execVerb("b-nope-1", ["snapshot"], caller(), rig.deps);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no browser session b-nope-1");
  });

  test("while the owner has control read-only verbs run and every other verb exits 75", async () => {
    const rec = await open();
    await setControl(rec.id, "owner", "dashboard");
    for (const argv of [["snapshot"], ["get", "url"], ["screenshot"]]) expect((await execVerb(rec.id, argv, caller(), rig.deps)).code).toBe(0);
    const r = await execVerb(rec.id, ["click", "#go"], caller(), rig.deps);
    expect(r.code).toBe(PAUSED_EXIT);
    expect(r.err).toBe(`Owner has control of ${rec.id}. Run \`claude-manager browser wait\`, then snapshot again.`);
    expect(rig.fake.clicks(rec.id)).toEqual([]);
    expect(auditLines().at(-1)).toMatchObject({ rule: "browser:click", decision: "deny" });
  });

  test("the first command after a hand-back prints the one note, with the live page; the next prints none", async () => {
    const rec = await open();
    const t = Date.now();
    await setControl(rec.id, "owner", "dashboard", t - 192_000);
    await setControl(rec.id, "agent", "dashboard", t);
    const first = await execVerb(rec.id, ["snapshot"], caller(), rig.deps);
    expect(first.out.split("\n")[0]).toBe(`Owner used this browser for 3m12s; page now 127.0.0.1:${site.port}/account. Re-snapshot.`);
    expect(first.out).toContain("Not signed in"); // the snapshot itself follows the note
    const second = await execVerb(rec.id, ["snapshot"], caller(), rig.deps);
    expect(second.out).not.toContain("Owner used this browser");
  });
});

describe("close", () => {
  test("closeById closes exactly that session, frees its profile and audits; closeMine only the caller's", async () => {
    const a = await open();
    const b = await open();
    const o = await open({}, caller("other999"));
    expect(await closeById("b-nope-1", caller(), rig.deps)).toBe(false);
    expect(await closeById(a.id, caller(), rig.deps)).toBe(true);
    expect(rig.fake.session(a.id)).toBeNull();
    expect(rig.released).toContain(a.id);
    expect(await closeMine(caller(), rig.deps)).toEqual([b.id]);
    expect(readSessions().map((s) => s.id)).toEqual([o.id]);
    expect(existsSync(join(rig.deps.abHome(), `${a.id}.lock`))).toBe(false); // leftovers swept
    expect(auditLines().filter((l) => l.rule === "browser:close").length).toBe(2);
  });
});
