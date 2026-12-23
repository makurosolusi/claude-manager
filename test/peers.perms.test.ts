import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { callText, findText } from "../src/peers/peers.chat.actions.ts";
import { callPeer, managerSender, openAndSend } from "../src/peers/peers.chat.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact, setBlocked, setPerms } from "../src/peers/peers.contacts.ts";
import { addMissingColumns, openPeersDb, peersDbPath } from "../src/peers/peers.db.ts";
import { buildDirectory, cacheDirectory } from "../src/peers/peers.directory.ts";
import { ensureIdentity, setHiddenProjects } from "../src/peers/peers.identity.ts";
import { peersTick } from "../src/peers/peers.host.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { heardNow } from "../src/peers/peers.early.ts";
import { effectivePerms, mayReach, parsePerms } from "../src/peers/peers.perms.ts";
import { newId, routeMessage } from "../src/peers/peers.thread.ts";
import { chatTick } from "../src/peers/peers.wake.ts";
import { cleanDirs, makeDevice, startRelay, type Device } from "./peers.link.helpers.ts";

// What a linked device may do with this device's managers: every project by default, own device or friend, less what the owner
// denies or hides; a friend's message still waits for review.

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

const mgr = (id: string, label: string, project: string): LocalManager => ({ id, label, project, status: "waiting", task: `work on ${project}` });
const friend = { trust: "contact" as const, perms: null, blocked: false, state: "active" as const };
const mine = { ...friend, trust: "mine" as const };

describe("effective perms", () => {
  test("own devices and friends with no stored perms reach every project; stored grants and deny still limit", () => {
    expect(effectivePerms(mine)).toEqual({ directory: true, call: true, projects: null, deny: [] });
    expect(effectivePerms(friend)).toEqual({ directory: true, call: true, projects: null, deny: [] });
    expect(effectivePerms({ ...friend, perms: { deny: ["secret"] } }).deny).toEqual(["secret"]);
    for (const what of ["dir", "call"] as const) {
      expect(mayReach(mine, "shop", what)).toBe(true);
      expect(mayReach(friend, "shop", what)).toBe(true);
    }
    // A grant the owner stored under 3.27.0's chat-only default stays exactly as stored: no data rewrite.
    const granted = { ...friend, perms: { directory: true, call: true, projects: ["shop"] } };
    expect(mayReach(granted, "shop", "call")).toBe(true);
    expect(mayReach(granted, "secret", "call")).toBe(false);
    const turnedOff = { ...friend, perms: { directory: false, call: false } };
    expect(mayReach(turnedOff, "shop", "dir")).toBe(false);
    expect(mayReach(turnedOff, "shop", "call")).toBe(false);
    expect(mayReach({ ...friend, perms: { call: true } }, "shop", "call")).toBe(true); // fields left out take the new default: every project
    for (const who of [mine, friend]) {
      const open = { ...who, perms: { deny: ["secret"] } }; // deny wins even over "every project"
      expect(mayReach(open, "secret", "dir")).toBe(false);
      expect(mayReach(open, "secret", "call")).toBe(false);
      expect(mayReach(open, "shop", "dir")).toBe(true);
    }
    expect(effectivePerms({ ...friend, perms: { talk: true, autoForward: ["*"], ratePerHour: 5 } })).toEqual(effectivePerms(friend)); // the new fields don't change the grants
  });

  test("no contact, a blocked one and a pending one reach nothing, own device or not", () => {
    expect(mayReach(null, "shop", "call")).toBe(false);
    expect(mayReach({ ...mine, blocked: true }, "shop", "dir")).toBe(false);
    expect(mayReach({ ...mine, state: "pending" }, "shop", "call")).toBe(false);
  });
});

const cols = (db: Database) => (db.query("PRAGMA table_info(contacts)").all() as { name: string }[]).map((c) => c.name);

/** A device whose peers.db is the first release's: a contacts table without state, perms and via, holding one friend. */
async function oldDevice(): Promise<Device> {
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
  return dev;
}

describe("migration", () => {
  test("a second opener that read the columns before the first added them does not fail", async () => {
    const dev = await oldDevice();
    const first = openPeersDb(dev.dir); // the process that wins: adds state, perms and via
    // The loser read table_info while the table was still old, then runs its ALTERs after the winner's: SQLite says "duplicate column name".
    const stale = { query: (sql: string) => (sql.startsWith("PRAGMA table_info") ? { all: () => [{ name: "device_id" }] } : first.query(sql)), run: (sql: string) => first.run(sql) } as unknown as Database;
    expect(() => first.run("ALTER TABLE contacts ADD COLUMN state TEXT")).toThrow(/duplicate column name/);
    expect(() => addMissingColumns(stale)).not.toThrow();
    for (const c of ["state", "perms", "via"]) expect(cols(first).filter((n) => n === c)).toHaveLength(1);
    expect(getContact(first, "AAAAAAAAAAAAAAAA")).toMatchObject({ name: "budi", state: "active", perms: null });
    first.close();
  });

  test("any other failure while adding a column still surfaces", async () => {
    const dev = await oldDevice();
    const db = new Database(peersDbPath(dev.dir));
    const broken = { query: (sql: string) => db.query(sql), run: () => { throw new Error("disk I/O error"); } } as unknown as Database;
    expect(() => addMissingColumns(broken)).toThrow("disk I/O error");
    db.close();
  });

  test("an old peers.db gets state, perms and via; opening it again changes nothing", async () => {
    const dev = await oldDevice();
    const once = openPeersDb(dev.dir);
    expect(cols(once)).toEqual(expect.arrayContaining(["state", "perms", "via"]));
    expect(getContact(once, "AAAAAAAAAAAAAAAA")).toMatchObject({ name: "budi", trust: "contact", state: "active", perms: null, via: null });
    once.close();
    const twice = openPeersDb(dev.dir);
    expect(cols(twice).filter((c) => c === "state")).toHaveLength(1);
    expect(cols(twice)).toContain("muted_until");
    expect((twice.query("PRAGMA table_info(threads)").all() as { name: string }[]).map((c) => c.name)).toEqual(expect.arrayContaining(["muted_until", "approved_at", "rejected_at"]));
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
  heardNow(b.db, idA.deviceId); // alpha's host has answered: beta's messages go straight out
  expect(getContact(a.db, idB.deviceId)?.trust).toBe("contact");
  // The friend already holds alpha's full directory (an old answer, or handles learned elsewhere): only alpha's answers decide.
  cacheDirectory(b.db, idA.deviceId, buildDirectory(idA, A.managers, false));
  // cacheDirectory stamps last_seen with "now". refreshDirectories treats a stamp at or after its own start as an answer it already has,
  // so a refresh begun in the same millisecond (as it was, about 1 run in 2 of the whole peers set) returned at once, and findText read
  // this old cache instead of alpha's answer. A directory learned earlier is what the setup means: stamp it a minute back.
  b.db.query("UPDATE contacts SET last_seen = ? WHERE device_id = ?").run(Date.now() - 60_000, idA.deviceId);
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

describe("a friend by default: every project, messages wait for review", () => {
  test("with no stored perms it finds and calls every project, but its message wakes no manager until the owner forwards it", async () => {
    const s = await owner();
    expect(getContact(s.A.dev.db, s.idB.deviceId)?.perms).toBeNull(); // nothing stored: the default applies
    const found = await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "alpha", true, 5000), s.A, s.B);
    expect(found).toContain("alpha:shop");
    expect(found).toContain("alpha:secret");
    expect(found).not.toContain("work on"); // a friend's task titles stay out of the tools
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: true, project: "secret" });
    const called = await pump(callText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000), s.A, s.B);
    expect(called).toContain("project secret");
    expect(called).not.toContain("work on");
    expect(await wakeFrom(s, "shop")).toEqual([]);
  });

  test("a friend the owner turned off is refused politely, without naming anything", async () => {
    const s = await owner();
    setPerms(s.A.dev.db, s.idB.deviceId, { directory: false, call: false });
    expect(await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "shop", true, 5000), s.A, s.B)).toContain("No manager matches");
    cacheDirectory(s.B.dev.db, s.idA.deviceId, buildDirectory(s.idA, s.A.managers, false)); // handles known anyway
    const call = await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 5000, 10), s.A, s.B);
    expect(call.card).toMatchObject({ found: false, refused: true });
    expect(JSON.stringify(call.card)).not.toMatch(/shop|secret|work on/);
    const text = await pump(callText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000), s.A, s.B);
    expect(text).toContain("has not allowed calls to its managers");
  });

  test("a denied project is refused while the others answer", async () => {
    const s = await owner();
    setPerms(s.A.dev.db, s.idB.deviceId, { deny: ["secret"] });
    const found = await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "alpha", true, 5000), s.A, s.B);
    expect(found).toContain("alpha:shop");
    expect(found).not.toContain("secret");
    cacheDirectory(s.B.dev.db, s.idA.deviceId, buildDirectory(s.idA, s.A.managers, false));
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: false });
  });
});

describe("fail closed", () => {
  test("a damaged perms value gives a friend nothing: no directory, no call, no wake", async () => {
    expect(parsePerms(null)).toBeNull(); // nothing stored: the defaults
    // A known field of the wrong type is damage too, not "left out" (which would open every project).
    for (const bad of ["{bad", "[]", "7", '{"deny":"secret"}', '{"projects":"a"}', '{"directory":"no"}', '{"call":1}', '{"deny":[1]}']) {
      expect(parsePerms(bad)).toEqual({ directory: false, call: false, projects: [] }); // damaged: nothing, never the open defaults
      for (const p of ["shop", "secret"]) for (const what of ["dir", "call"] as const) expect(mayReach({ ...friend, perms: parsePerms(bad) }, p, what)).toBe(false);
    }
    const s = await owner();
    s.A.dev.db.query("UPDATE contacts SET perms = ? WHERE device_id = ?").run('{"directory": true, "call": tr', s.idB.deviceId); // cut off mid-write
    expect(getContact(s.A.dev.db, s.idB.deviceId)).toMatchObject({ trust: "contact", perms: { directory: false, call: false, projects: [] } });
    expect(await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "shop", true, 5000), s.A, s.B)).toContain("No manager matches");
    cacheDirectory(s.B.dev.db, s.idA.deviceId, buildDirectory(s.idA, s.A.managers, false));
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: false, refused: true });
    expect(await wakeFrom(s, "shop")).toEqual([]);
  });

  test("a blocked contact that sends real messages and calls reaches nothing; unblocked, the same send arrives", async () => {
    const s = await owner();
    setBlocked(s.A.dev.db, s.idB.deviceId, true);
    const count = (table: string) => (s.A.dev.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const sent = await openAndSend(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, [`${s.idA.deviceId}/shop`], "wake up", "hello");
    expect(sent.notes).toEqual([]); // the relay took it: only alpha's inbox refuses it
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 400, 10), s.A, s.B)).card).toBeNull();
    expect(await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "shop", true, 400), s.A, s.B)).toContain("did not answer");
    for (const t of ["messages", "threads", "work"]) expect(count(t)).toBe(0);
    expect(s.A.wakes).toEqual([]);

    setBlocked(s.A.dev.db, s.idB.deviceId, false); // control: the same send, no block
    await openAndSend(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, [`${s.idA.deviceId}/shop`], "wake up", "again");
    await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 400, 10), s.A, s.B);
    expect(count("messages")).toBeGreaterThan(0);
  });
});

describe("a friend with a grant", () => {
  test("sees, calls and wakes only the listed projects; a hidden project stays refused", async () => {
    const s = await owner();
    setPerms(s.A.dev.db, s.idB.deviceId, { directory: true, call: true, projects: ["shop"] });
    const found = await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "alpha", true, 5000), s.A, s.B);
    expect(found).toContain("alpha:shop");
    expect(found).not.toContain("secret");
    // The listed project answers; an unlisted one is "not available", the same as a manager that does not exist.
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/shop`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: true, project: "shop" });
    cacheDirectory(s.B.dev.db, s.idA.deviceId, buildDirectory(s.idA, s.A.managers, false));
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000, 10), s.A, s.B)).card).toEqual({ found: false, device: expect.any(Object) });
    // A friend's message waits for the owner's review before any wake, grant or not (peers.review.ts); the owner's forward wakes it.
    expect(await wakeFrom(s, "shop")).toEqual([]);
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
    expect(found).toContain("alpha:shop");
    expect(found).toContain("alpha:secret");
    expect((await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/secret`, 5000, 10), s.A, s.B)).card).toMatchObject({ found: true, project: "secret" });
    expect(await wakeFrom(s, "secret")).toEqual(["mx"]);
    await setHiddenProjects(["secret"], s.A.dev.dir);
    expect(await wakeFrom(s, "secret")).toEqual([]);
  });

  test("Central is named and called only by the owner's own devices, never by a friend", async () => {
    const s = await owner();
    s.A.managers.push({ ...mgr("mc", "alpha · central", "central"), central: true });
    const ask = async () => {
      const found = await pump(findText(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, "alpha", true, 5000), s.A, s.B);
      cacheDirectory(s.B.dev.db, s.idA.deviceId, buildDirectory(s.idA, s.A.managers, false)); // the asker knows the handle anyway
      const call = await pump(callPeer(s.B.ctx, s.B.dev.db, s.B.managers, s.fromB, `${s.idA.deviceId}/central`, 5000, 10), s.A, s.B);
      return { found, card: call.card };
    };
    const asFriend = await ask();
    expect(asFriend.found).not.toContain("alpha:central");
    expect(asFriend.card).toMatchObject({ found: false });
    s.A.dev.db.query("UPDATE contacts SET trust = 'mine' WHERE device_id = ?").run(s.idB.deviceId);
    const asMine = await ask();
    expect(asMine.found).toContain("alpha:central");
    expect(asMine.card).toMatchObject({ found: true, project: "central" });
  });
});
