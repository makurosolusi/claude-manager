import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatCtx, ChatMsg, LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact, saveContact, setBlocked } from "../src/peers/peers.contacts.ts";
import { openPeersDb, peersDbPath, recordMessage } from "../src/peers/peers.db.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { blockDevice, unlinkDevice } from "../src/peers/peers.link.ts";
import { LIMITED_KEEP_MS, pruneChat, REVIEW_KEEP_MS } from "../src/peers/peers.prune.ts";
import { enqueue, forward, getReview, raiseAsk, saveMessageSettings } from "../src/peers/peers.review.ts";
import { deliverReviewed, newId, routeMessage } from "../src/peers/peers.thread.ts";
import { chatTick } from "../src/peers/peers.wake.ts";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";

// Security fixes on the review path: the owner's yes covers one message, a blocked or unlinked friend wakes nobody, a stored rule and
// the wakes it queued wake nobody, local managers stay out of threads they are not in, one wake per message, pruning, old-DB upgrade.

const dirs: string[] = [];
afterEach(() => cleanDirs(dirs));
const A = "7K3QABCDEFGH0000";
const B = "8K3QABCDEFGH0000";
const mgr = (id: string, label: string, project: string): LocalManager => ({ id, label, project, status: "waiting" });
const openWakes = (db: Database) => (db.query("SELECT COUNT(*) AS n FROM work WHERE done = 0 AND kind = 'wake'").get() as { n: number }).n;

async function setup() {
  const dev = await makeDevice("sec", "http://127.0.0.1:1", dirs);
  const me = await ensureIdentity(dev.dir);
  for (const [id, name] of [[A, "anna"], [B, "budi"]] as const) saveContact(dev.db, { deviceId: id, name, signPub: "s", boxPub: "b", trust: "contact" });
  const managers = [mgr("m1", "sec · web", "web"), mgr("m2", "sec · api", "api")];
  const wakes: string[] = [];
  const ctx: ChatCtx = { ...dev.ctx, managers: () => managers, inject: async (id) => (wakes.push(id), "turn") };
  const web = `${me.deviceId}/web`;
  const api = `${me.deviceId}/api`;
  const send = (device: string, over: Partial<ChatMsg> = {}): ChatMsg => {
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: newId(), members: [`${device}/x`, web], text: "hi", from: { handle: `${device}/x`, name: "x" }, ...over };
    recordMessage(dev.db, { id: m.id, thread: m.thread, from: device, body: JSON.stringify(m), at: Date.now() });
    expect(routeMessage(dev.db, me.deviceId, device, m)).toBe(true);
    return m;
  };
  const tick = async () => { wakes.length = 0; await chatTick(ctx, dev.db, Date.now() + 60_000); return [...wakes]; };
  const letThrough = (device: string, id: string) => { forward(dev.db, device, id); return deliverReviewed(dev.db, me.deviceId, device, id); };
  return { dev, me, web, api, send, tick, letThrough };
}

describe("the owner's yes covers one message", () => {
  test("after A's message is forwarded, A's and B's next ones in the thread wake nobody", async () => {
    const s = await setup();
    const members = [`${A}/x`, `${B}/x`, s.web];
    const first = s.send(A, { members });
    s.letThrough(A, first.id);
    expect(await s.tick()).toEqual(["m1"]);
    s.dev.db.query("DELETE FROM meta WHERE key LIKE 'wake:%'").run(); // so the gap between two wakes hides nothing below
    for (const device of [A, B]) {
      const next = s.send(device, { thread: first.thread, members });
      expect(getReview(s.dev.db, device, next.id)).toMatchObject({ state: "direct", decidedBy: "system" });
    }
    expect(openWakes(s.dev.db)).toBe(0);
    expect(await s.tick()).toEqual([]);
  });
});

describe("a blocked or unlinked friend wakes nobody", () => {
  test("blocking after the owner forwarded closes the held wake, even across stop-all", async () => {
    const s = await setup();
    s.letThrough(A, s.send(A).id);
    saveMessageSettings(s.dev.db, { stopAll: true });
    expect(await s.tick()).toEqual([]);
    await blockDevice(s.dev.ctx, s.dev.db, A); // relay unreachable: the local block stands
    expect(openWakes(s.dev.db)).toBe(0);
    saveMessageSettings(s.dev.db, { stopAll: false });
    expect(await s.tick()).toEqual([]);
  });

  test("a block set without the hook is still caught when waking", async () => {
    const s = await setup();
    s.letThrough(A, s.send(A).id);
    setBlocked(s.dev.db, A, true);
    expect(await s.tick()).toEqual([]);
    expect(openWakes(s.dev.db)).toBe(0);
  });

  test("block rejects A's waiting messages; unlink rejects B's and closes its wakes", async () => {
    const s = await setup();
    const waitingA = s.send(A);
    raiseAsk(s.dev.db, A, waitingA.id, "Asks for work.");
    await blockDevice(s.dev.ctx, s.dev.db, A);
    expect(getReview(s.dev.db, A, waitingA.id)).toMatchObject({ state: "rejected", decidedBy: "system" });
    const waitingB = s.send(B);
    raiseAsk(s.dev.db, B, waitingB.id, "Asks for work.");
    s.letThrough(B, s.send(B).id);
    await unlinkDevice(s.dev.ctx, s.dev.db, B);
    expect(getContact(s.dev.db, B)).toBeNull();
    expect(getReview(s.dev.db, B, waitingB.id)).toMatchObject({ state: "rejected", decidedBy: "system" });
    expect(openWakes(s.dev.db)).toBe(0);
    expect(await s.tick()).toEqual([]);
  });
});

describe("a stored always-allow rule", () => {
  const rule = (db: Database) => saveContact(db, { deviceId: A, name: "anna", signPub: "s", boxPub: "b", trust: "contact", perms: { projects: ["web"], autoForward: ["*"] } });

  test("autoForward * no longer passes review: the message wakes nobody, and the rule stays stored", async () => {
    const s = await setup();
    rule(s.dev.db);
    const m = s.send(A);
    expect(getReview(s.dev.db, A, m.id)).toMatchObject({ state: "direct", decidedBy: "system" });
    expect(await s.tick()).toEqual([]);
    expect(getContact(s.dev.db, A)?.perms?.autoForward).toEqual(["*"]);
  });

  test("a wake queued before the update, by a rule or with no review row, is closed; the owner's own is delivered", async () => {
    const s = await setup();
    rule(s.dev.db);
    const db = s.dev.db;
    const queue = (m: ChatMsg) => db.query("INSERT INTO work (kind, from_device, msg_id, target, thread_id, at) VALUES ('wake', ?, ?, ?, ?, ?)").run(A, m.id, s.web, m.thread, Date.now());
    const ruled = s.send(A);
    db.query("UPDATE review SET state = 'forwarded', decided_at = 1, decided_by = 'rule' WHERE msg_id = ?").run(ruled.id);
    db.query("INSERT OR REPLACE INTO review_approvals (thread_id, device, at, target) VALUES (?, ?, 1, ?)").run(ruled.thread, A, s.web);
    const rowless = s.send(A);
    db.query("DELETE FROM review WHERE msg_id = ?").run(rowless.id);
    db.query("DELETE FROM work").run();
    queue(ruled);
    queue(rowless);
    expect(await s.tick()).toEqual([]);
    expect(openWakes(db)).toBe(0);
    s.letThrough(A, s.send(A).id);
    expect(await s.tick()).toEqual(["m1"]);
  });

  test("the owner's forward wakes a manager outside the friend's project list", async () => {
    const s = await setup();
    saveContact(s.dev.db, { deviceId: A, name: "anna", signPub: "s", boxPub: "b", trust: "contact", perms: { projects: ["api"] } });
    expect(s.letThrough(A, s.send(A).id)).toBe(true);
    expect(await s.tick()).toEqual(["m1"]);
  });
});

describe("routing on this device", () => {
  test("a local manager outside a thread may not post into it, though another local manager is in it", async () => {
    const s = await setup();
    const t = s.send(A);
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: t.thread, members: [s.api, s.web], text: "in", from: { handle: s.api, name: "api" } };
    expect(routeMessage(s.dev.db, s.me.deviceId, s.me.deviceId, m)).toBe(false);
  });

  test("several local members: the review targets the first, and only it is woken", async () => {
    const s = await setup();
    const m = s.send(A, { members: [`${A}/x`, s.web, s.api] });
    expect(getReview(s.dev.db, A, m.id)?.target).toBe(s.web);
    s.letThrough(A, m.id);
    expect(await s.tick()).toEqual(["m1"]);
  });

  test("delivering the same reviewed message twice queues one wake", async () => {
    const s = await setup();
    const m = s.send(A);
    expect(s.letThrough(A, m.id)).toBe(true);
    expect(deliverReviewed(s.dev.db, s.me.deviceId, A, m.id)).toBe(false);
    expect(s.dev.db.query("SELECT COUNT(*) AS n FROM work WHERE kind = 'wake' AND msg_id = ?").get(m.id)).toEqual({ n: 1 });
    expect(await s.tick()).toEqual(["m1"]);
  });
});

describe("pruning review rows", () => {
  test("decided rows go after 180 days, limited ones after a day, waiting ones stay", async () => {
    const s = await setup();
    const db = s.dev.db;
    const T0 = 1_000_000_000_000;
    db.query("INSERT INTO threads (id, created_at) VALUES ('T1', ?)").run(T0);
    const arrive = (id: string) => enqueue(db, { from: A, id, thread: "T1", target: s.web, perms: null }, T0);
    saveMessageSettings(db, { expiryDays: 365 });
    arrive("DECIDED");
    arrive("WAITING");
    raiseAsk(db, A, "WAITING", "Asks for work.", T0);
    forward(db, A, "DECIDED", T0);
    arrive("LIMITED");
    db.query("UPDATE review SET state = 'limited' WHERE msg_id = 'LIMITED'").run(); // as versions up to 3.31 stored it
    const ids = () => (db.query("SELECT msg_id FROM review ORDER BY msg_id").all() as { msg_id: string }[]).map((r) => r.msg_id);
    pruneChat(db, T0 + LIMITED_KEEP_MS - 1);
    expect(ids()).toEqual(["DECIDED", "LIMITED", "WAITING"]);
    pruneChat(db, T0 + LIMITED_KEEP_MS + 1);
    expect(ids()).toEqual(["DECIDED", "WAITING"]);
    pruneChat(db, T0 + REVIEW_KEEP_MS + 1);
    expect(ids()).toEqual(["WAITING"]);
  });
});

describe("upgrading an older peers database", () => {
  test("a DB without the review tables and newer columns gains them and keeps its rows", () => {
    const dir = mkdtempSync(join(tmpdir(), "peers-old-"));
    dirs.push(dir);
    mkdirSync(join(dir, "peers"), { recursive: true });
    const old = new Database(peersDbPath(dir), { create: true });
    old.exec(`
      CREATE TABLE contacts (device_id TEXT PRIMARY KEY, name TEXT NOT NULL, sign_pub TEXT NOT NULL, box_pub TEXT NOT NULL,
        trust TEXT NOT NULL DEFAULT 'contact', blocked INTEGER NOT NULL DEFAULT 0, relay TEXT, dir_json TEXT, last_seen INTEGER);
      CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, auto_turns INTEGER NOT NULL DEFAULT 0, needs_owner_at INTEGER, created_at INTEGER NOT NULL);
      CREATE TABLE members (thread_id TEXT NOT NULL REFERENCES threads(id), handle TEXT NOT NULL, PRIMARY KEY (thread_id, handle));
      CREATE TABLE work (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, from_device TEXT NOT NULL, msg_id TEXT NOT NULL,
        target TEXT, thread_id TEXT, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO contacts (device_id, name, sign_pub, box_pub) VALUES ('${A}', 'anna', 's', 'b');
      INSERT INTO threads (id, created_at) VALUES ('T1', 1);`);
    old.close();
    const db = openPeersDb(dir);
    const cols = (t: string, on: Database = db) => (on.query(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols("contacts")).toEqual(expect.arrayContaining(["state", "perms", "via", "muted_until"]));
    expect(cols("threads")).toEqual(expect.arrayContaining(["muted_until", "approved_at", "rejected_at"]));
    for (const t of ["review", "review_approvals", "audit", "delivery"]) expect(cols(t).length).toBeGreaterThan(2);
    expect(getContact(db, A)).toMatchObject({ name: "anna", state: "active", blocked: false, perms: null });
    expect(cols("review")).toEqual(expect.arrayContaining(["ask", "desk"]));
    expect(enqueue(db, { from: A, id: "M1", thread: "T1", target: "x/web", perms: null })).toBe("direct");
    expect(forward(db, A, "M1")).toMatchObject({ state: "forwarded" });
    expect(enqueue(db, { from: A, id: "M2", thread: "T1", target: "x/web", perms: null })).toBe("direct");
    db.close();
    const again = openPeersDb(dir); // a second open changes nothing
    expect(cols("review_approvals", again)).toEqual(["thread_id", "device", "at", "target"]);
    expect(cols("threads", again).filter((n) => n === "approved_at")).toHaveLength(1);
    again.close();
  });
});
