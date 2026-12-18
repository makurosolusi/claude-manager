import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { callText, findText } from "../src/peers/peers.chat.actions.ts";
import { callPeer, managerSender } from "../src/peers/peers.chat.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact, setPerms } from "../src/peers/peers.contacts.ts";
import { openPeersDb, peersDbPath } from "../src/peers/peers.db.ts";
import { buildDirectory, cacheDirectory } from "../src/peers/peers.directory.ts";
import { ensureIdentity, setHiddenProjects } from "../src/peers/peers.identity.ts";
import { peersTick } from "../src/peers/peers.host.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { effectivePerms, mayReach } from "../src/peers/peers.perms.ts";
import { newId, routeMessage } from "../src/peers/peers.thread.ts";
import { chatTick } from "../src/peers/peers.wake.ts";
import { cleanDirs, makeDevice, startRelay, type Device } from "./peers.link.helpers.ts";

// What a linked device may do with this device's managers: own devices everything, a friend only chat unless granted.

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

const mgr = (id: string, label: string, project: string): LocalManager => ({ id, label, project, status: "waiting", task: `work on ${project}` });
const friend = { trust: "contact" as const, perms: null, blocked: false, state: "active" as const };
const mine = { ...friend, trust: "mine" as const };

describe("effective perms", () => {
  test("own devices reach everything; a friend only chats; a grant counts for the listed projects only", () => {
    expect(effectivePerms(mine)).toEqual({ directory: true, call: true, projects: null });
    expect(effectivePerms(friend)).toEqual({ directory: false, call: false, projects: [] });
    for (const what of ["dir", "call"] as const) {
      expect(mayReach(mine, "shop", what)).toBe(true);
      expect(mayReach(friend, "shop", what)).toBe(false);
    }
    const granted = { ...friend, perms: { directory: true, call: true, projects: ["shop"] } };
    expect(mayReach(granted, "shop", "call")).toBe(true);
    expect(mayReach(granted, "secret", "call")).toBe(false);
    expect(mayReach({ ...friend, perms: { call: true } }, "shop", "call")).toBe(false); // a grant without projects opens none
  });

  test("no contact, a blocked one and a pending one reach nothing, own device or not", () => {
    expect(mayReach(null, "shop", "call")).toBe(false);
    expect(mayReach({ ...mine, blocked: true }, "shop", "dir")).toBe(false);
    expect(mayReach({ ...mine, state: "pending" }, "shop", "call")).toBe(false);
  });
});

const cols = (db: Database) => (db.query("PRAGMA table_info(contacts)").all() as { name: string }[]).map((c) => c.name);

describe("migration", () => {
  test("an old peers.db gets state, perms and via; opening it again changes nothing", async () => {
    const dev = await makeDevice("old", "http://127.0.0.1:1", dirs);
    dev.db.close();
    const path = peersDbPath(dev.dir);
    for (const f of [path, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
    const old = new Database(path, { create: true });
    old.exec(`CREATE TABLE contacts (device_id TEXT PRIMARY KEY, name TEXT NOT NULL, sign_pub TEXT NOT NULL, box_pub TEXT NOT NULL,
      trust TEXT NOT NULL DEFAULT 'contact', blocked INTEGER NOT NULL DEFAULT 0, relay TEXT, dir_json TEXT, last_seen INTEGER)`);
    old.run("INSERT INTO contacts (device_id, name, sign_pub, box_pub, trust) VALUES ('AAAAAAAAAAAAAAAA', 'budi', 's', 'b', 'contact')");
    expect(cols(old)).not.toContain("state");
    old.close();
    const once = openPeersDb(dev.dir);
    expect(cols(once)).toEqual(expect.arrayContaining(["state", "perms", "via"]));
    expect(getContact(once, "AAAAAAAAAAAAAAAA")).toMatchObject({ name: "budi", trust: "contact", state: "active", perms: null, via: null });
    once.close();
    const twice = openPeersDb(dev.dir);
    expect(cols(twice).filter((c) => c === "state")).toHaveLength(1);
    twice.close();
  });
});

interface Host { dev: Device; ctx: ChatCtx; managers: LocalManager[]; wakes: string[]; state: { lastSync: number } }
const host = (dev: Device, managers: LocalManager[]): Host => {
  const wakes: string[] = [];
  return { dev, ctx: { ...dev.ctx, managers: () => managers, inject: async (id) => (wakes.push(id), "turn") }, managers, wakes, state: { lastSync: 0 } };
};
async function pump<T>(p: Promise<T>, ...hosts: Host[]): Promise<T> {
  let done = false;
  void p.then(() => { done = true; }, () => { done = true; });
  while (!done) {
    for (const h of hosts) await peersTick(h.ctx, h.state, 0);
    await Bun.sleep(15);
  }
  return p;
}

/** The owner's device (alpha, managers in shop and secret) linked with a friend's (beta) as a plain contact on both sides. */
async function owner() {
  const r = startRelay();
  closers.push(r.close);
  const a = await makeDevice("alpha", r.url, dirs);
  const b = await makeDevice("beta", r.url, dirs);
  await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
  await pollOnce(a.ctx, a.db);
  const A = host(a, [mgr("ms", "alpha · shop", "shop"), mgr("mx", "alpha · secret", "secret")]);
  const B = host(b, [mgr("mb", "beta · web", "web")]);
  const idA = await ensureIdentity(a.dir);
  const idB = await ensureIdentity(b.dir);
  expect(getContact(a.db, idB.deviceId)?.trust).toBe("contact");
  // The friend already holds alpha's full directory (an old answer, or handles learned elsewhere): only alpha's answers decide.
  cacheDirectory(b.db, idA.deviceId, buildDirectory(idA, A.managers, false));
  return { A, B, idA, idB, fromB: managerSender(idB, B.managers[0]!) };
}

/** A message from beta's manager into a thread with `target` on alpha, routed and ticked on alpha: which managers woke. */
async function wakeFrom(s: Awaited<ReturnType<typeof owner>>, target: string): Promise<string[]> {
  const msg: ChatMsg = { v: 1, k: "msg", id: newId(), thread: newId(), members: [s.fromB.handle, `${s.idA.deviceId}/${target}`], from: s.fromB, text: "hello" };
  s.A.dev.db.query("INSERT INTO messages (id, thread_id, from_device, body, at) VALUES (?, ?, ?, ?, ?)").run(msg.id, msg.thread, s.idB.deviceId, JSON.stringify(msg), Date.now());
  expect(routeMessage(s.A.dev.db, s.idA.deviceId, s.idB.deviceId, msg)).toBe(true); // the chat itself is kept
  s.A.wakes.length = 0;
  await chatTick(s.A.ctx, s.A.dev.db, Date.now() + 60_000);
  return [...s.A.wakes];
}

describe("a friend by default: chat only", () => {
  test("no directory, a call is refused without naming anything, and no manager is woken", async () => {
    const s = await owner();
    expect(await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "shop", true, 5000), s.A, s.B)).toContain("No manager matches");
    cacheDirectory(s.B.dev.db, s.idA.deviceId, buildDirectory(s.idA, s.A.managers, false)); // handles known anyway
    const call = await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 5000, 10), s.A, s.B);
    expect(call.card).toMatchObject({ found: false, refused: true });
    expect(JSON.stringify(call.card)).not.toMatch(/shop|secret|work on/);
    expect(await wakeFrom(s, "shop")).toEqual([]);
  });

  test("the refusal reads politely to the caller", async () => {
    const s = await owner();
    const text = await pump(callText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000), s.A, s.B);
    expect(text).toContain("has not allowed calls to its managers");
  });
});

describe("a friend with a grant", () => {
  test("sees, calls and wakes only the listed projects; a hidden project stays refused", async () => {
    const s = await owner();
    setPerms(s.A.dev.db, s.idB.deviceId, { directory: true, call: true, projects: ["shop"] });
    const found = await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "alpha", true, 5000), s.A, s.B);
    expect(found).toContain("work on shop");
    expect(found).not.toContain("secret");
    // The listed project answers; an unlisted one is "not available", the same as a manager that does not exist.
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: true, project: "shop" });
    cacheDirectory(s.B.dev.db, s.idA.deviceId, buildDirectory(s.idA, s.A.managers, false));
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000, 10), s.A, s.B)).card).toEqual({ found: false, device: expect.any(Object) });
    expect(await wakeFrom(s, "shop")).toEqual(["ms"]);
    expect(await wakeFrom(s, "secret")).toEqual([]);

    await setHiddenProjects(["shop"], s.A.dev.dir);
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: false });
    expect(await wakeFrom(s, "shop")).toEqual([]);
  });
});

describe("own devices", () => {
  test("a mine contact finds, calls and wakes every project that is not hidden", async () => {
    const s = await owner();
    s.A.dev.db.query("UPDATE contacts SET trust = 'mine' WHERE device_id = ?").run(s.idB.deviceId);
    const found = await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "alpha", true, 5000), s.A, s.B);
    expect(found).toContain("work on shop");
    expect(found).toContain("work on secret");
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: true, project: "secret" });
    expect(await wakeFrom(s, "secret")).toEqual(["mx"]);
    await setHiddenProjects(["secret"], s.A.dev.dir);
    expect(await wakeFrom(s, "secret")).toEqual([]);
  });
});
