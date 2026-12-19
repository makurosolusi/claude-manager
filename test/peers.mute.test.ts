import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { listAudit } from "../src/peers/peers.audit.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { changeMute, MUTE_FOREVER, mutedNow, runReview } from "../src/peers/peers.review.command.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import type { HookInput } from "../src/policy/policy.types.ts";
import { DEVICE_COOKIE, pair, pairCode } from "../src/server/devices.store.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";
import { call, h, LAN, LAN_SESSION, PORT, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice, type Device } from "./peers.link.helpers.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Mute (T-429): `peers mute`, POST /api/peers/mute and the policy rule. A muted contact or thread has a muted_until time; peers.thread.ts
// reads it on each arrival (no sound, no Telegram) while the review still queues.

useTempHome();
const dirs: string[] = [];
const FRIEND = "AAAAAAAAAAAAAAAA";
const THREAD = "T000000000000001";
const HOUR = 3_600_000;
const AGENT_ENV = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_MANAGER_HOST_SESSION"] as const;
const saved: Record<string, string | undefined> = {};
const realDeps = { ...peersApiDeps };
let dev: Device;
let lines: string[];

beforeEach(async () => {
  for (const k of AGENT_ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  h.db = openDb();
  dev = await makeDevice("mu", "http://127.0.0.1:1", dirs);
  await ensureIdentity(dev.dir);
  saveContact(dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
  dev.db.query("INSERT INTO threads (id, created_at) VALUES (?, ?)").run(THREAD, Date.now());
  peersApiDeps.ctx = () => dev.ctx;
  lines = [];
  spyOn(console, "log").mockImplementation((s: unknown) => void lines.push(String(s)));
});
afterEach(() => {
  for (const k of AGENT_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  Object.assign(peersApiDeps, realDeps);
  cleanDirs(dirs);
  h.db.close();
  (console.log as unknown as { mockRestore(): void }).mockRestore();
});

const run = (...args: string[]) => runReview("mute", args, dev.ctx);
const until = (): { c: number | null; t: number | null } => ({
  c: (dev.db.query("SELECT muted_until AS u FROM contacts WHERE device_id = ?").get(FRIEND) as { u: number | null }).u,
  t: (dev.db.query("SELECT muted_until AS u FROM threads WHERE id = ?").get(THREAD) as { u: number | null }).u,
});

describe("peers mute", () => {
  test("a device is muted for 8 hours by default, for a span, forever, and --off lifts it", async () => {
    const before = Date.now();
    expect(await run("budi")).toBe(0);
    expect(until().c! - before).toBeGreaterThanOrEqual(8 * HOUR);
    expect(until().c! - before).toBeLessThan(8 * HOUR + 60_000);
    expect(lines.at(-1)).toContain("Muted budi until");
    await run(FRIEND.slice(0, 8), "--for", "1h");
    expect(until().c! - before).toBeLessThan(HOUR + 60_000);
    await run("budi", "--for", "forever");
    expect(until().c).toBe(MUTE_FOREVER);
    expect(lines.at(-1)).toContain("for good");
    await run("budi", "--off");
    expect(until().c).toBeNull();
    expect(lines.at(-1)).toBe("Unmuted budi.");
    expect(until().t).toBeNull(); // the thread was never touched
  });

  test("a thread id mutes the thread and not the contact; mutedNow lists exactly what is muted", async () => {
    await run(THREAD, "--for", "1d");
    expect(until().t).toBeGreaterThan(Date.now() + 23 * HOUR);
    expect(until().c).toBeNull();
    const now = mutedNow(dev.db);
    expect([...now.threads.keys()]).toEqual([THREAD]);
    expect(now.contacts.size).toBe(0);
    expect(mutedNow(dev.db, Date.now() + 2 * 86_400_000).threads.size).toBe(0); // it ended
  });

  test("bad input is refused and changes nothing; every change is audited as the owner's", async () => {
    await expect(run("budi", "--for", "3w")).rejects.toThrow(/for is one of/);
    await expect(run("budi", "--for", "1h", "--off")).rejects.toThrow(/not both/);
    await expect(run("nobody-here")).rejects.toThrow();
    await expect(run()).rejects.toThrow(/expected <device\|thread>/);
    expect(() => changeMute(dev.db, { thread: "T999999999999999", for: "1h" })).toThrow(/no such thread/);
    expect(() => changeMute(dev.db, { device: "budi", thread: THREAD })).toThrow(/not both/);
    expect(until()).toEqual({ c: null, t: null });
    await run("budi", "--for", "1h");
    expect(listAudit(dev.db).find((e) => e.action === "mute")).toMatchObject({ actor: "owner", device: FRIEND, detail: "1h" });
  });

  test("an agent session is refused and the policy hook asks", async () => {
    process.env.CLAUDECODE = "1";
    await expect(run("budi")).rejects.toThrow(/owner-only/);
    expect(until().c).toBeNull();
    const ask = (cmd: string) => decide({ cwd: "/x", tool_name: "Bash", tool_input: { command: cmd } } as HookInput, snapshotFor("ask"), nodePolicyFs, {}, new Date()).decision;
    expect(ask("claude-manager peers mute budi --for 1h")).toBe("ask");
    expect(ask("claude-manager peers mute budi --off")).toBe("ask");
  });
});

describe("POST /api/peers/mute", () => {
  test("the owner mutes a contact and a thread; the lists show it; a bad body is a 400", async () => {
    const c = await call(req("POST", "/api/peers/mute", { device: FRIEND, for: "8h" }, { "x-cm-token": TOKEN }));
    expect(c.status).toBe(200);
    expect(c.body.device).toBe(FRIEND);
    const t = await call(req("POST", "/api/peers/mute", { thread: THREAD, for: "forever" }, { "x-cm-token": TOKEN }));
    expect(t.body.mutedUntil).toBe(MUTE_FOREVER);
    const overview = await call(req("GET", "/api/peers", undefined, { "x-cm-token": TOKEN }));
    expect((overview.body.contacts as { mutedUntil: number }[])[0]!.mutedUntil).toBe(c.body.mutedUntil as number);
    const threads = await call(req("GET", "/api/peers/threads", undefined, { "x-cm-token": TOKEN }));
    expect((threads.body.threads as { id: string; mutedUntil?: number }[]).find((x) => x.id === THREAD)?.mutedUntil).toBe(MUTE_FOREVER);
    expect((await call(req("POST", "/api/peers/mute", { device: FRIEND, for: "3w" }, { "x-cm-token": TOKEN }))).status).toBeGreaterThanOrEqual(400);
    const off = await call(req("POST", "/api/peers/mute", { device: FRIEND, for: "off" }, { "x-cm-token": TOKEN }));
    expect(off.body.mutedUntil).toBeNull();
  });

  test("a paired phone may not mute (phone_not_allowed)", async () => {
    const { code } = await pairCode();
    const paired = await pair(code, "Phone", "192.168.1.30");
    if (!paired.ok) throw new Error(paired.error);
    const r = await call(req("POST", "/api/peers/mute", { device: FRIEND, for: "1h" }, { host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, cookie: `${DEVICE_COOKIE}=${paired.token}` }), LAN_SESSION, LAN);
    expect(r).toMatchObject({ status: 403, body: { code: "phone_not_allowed" } });
    expect(until().c).toBeNull();
  });
});
