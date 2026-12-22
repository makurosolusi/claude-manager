import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { managerSender, postMessage } from "../src/peers/peers.chat.ts";
import { managerHandle } from "../src/peers/peers.directory.ts";
import { INCOMING_MAX, type ChatCtx, type ChatMsg, type LocalManager } from "../src/peers/peers.chat.types.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { recordMessage } from "../src/peers/peers.db.ts";
import { peersTick } from "../src/peers/peers.host.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import {
  applyReceipts, deliveryOf, dueReceipts, hostSender, markTold, mayMove, parseReceipts, RECEIPT_BATCH, receiptFor, receiptMsg, setDelivery,
} from "../src/peers/peers.receipts.ts";
import { forward, raiseAsk, reject } from "../src/peers/peers.review.ts";
import { exchangeReceipts, flushOutbox } from "../src/peers/peers.send.ts";
import { newId, openThread, readThread, routeMessage } from "../src/peers/peers.thread.ts";
import { cleanDirs, makeDevice, startRelay } from "./peers.link.helpers.ts";

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

const FRIEND = "7K3QABCDEFGH0000";
const OTHER = "8K3QABCDEFGH0000";
const stateOf = (db: Database, id: string, dev: string) => (db.query("SELECT state FROM delivery WHERE msg_id = ? AND to_device = ?").get(id, dev) as { state: string } | null)?.state ?? null;

describe("receipt rules", () => {
  test("a message in review can be forwarded or declined but never steps back to review once delivered", () => {
    expect(mayMove("sent", "review")).toBe(true);
    expect(mayMove("review", "delivered")).toBe(true);
    expect(mayMove("delivered", "review")).toBe(false);
    expect(mayMove("read", "delivered")).toBe(false);
    expect(mayMove("declined", "read")).toBe(false);
  });

  test("the receiver reports review while a friend's message waits, and says nothing for a flooded one", () => {
    expect(receiptFor("waiting", true)).toBe("review"); // the owner looked at it: still in review, not read by the manager
    expect(receiptFor("limited", false)).toBeNull();
    expect(receiptFor("rejected", false)).toBe("declined");
    expect(receiptFor("expired", false)).toBe("declined");
    expect(receiptFor("forwarded", false)).toBe("delivered");
    expect(receiptFor(null, true)).toBe("read");
  });

  test("parseReceipts keeps valid ids and states only, capped at one batch", () => {
    const id = newId();
    expect(parseReceipts({ items: [{ id, s: "read" }, { id: "x", s: "read" }, { id, s: "owned" }, null] })).toEqual([{ id, s: "read" }]);
    expect(parseReceipts("nope")).toEqual([]);
    const many = Array.from({ length: RECEIPT_BATCH + 50 }, () => ({ id: newId(), s: "delivered" }));
    expect(parseReceipts({ items: many })).toHaveLength(RECEIPT_BATCH);
  });

  test("a full batch fits the 64 KiB envelope", () => {
    const items = Array.from({ length: RECEIPT_BATCH }, () => ({ id: newId(), s: "declined" as const }));
    const body = JSON.stringify(receiptMsg(hostSender("7K3QABCDEFGH0000"), newId(), items));
    expect(body.length).toBeLessThan(INCOMING_MAX / 4);
  });
});

async function friendSetup() {
  const dev = await makeDevice("recv", "http://127.0.0.1:1", dirs);
  const me = await ensureIdentity(dev.dir);
  saveContact(dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
  const web = `${me.deviceId}/web`;
  const arrive = (thread = newId()): ChatMsg => {
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread, members: [`${FRIEND}/x`, web], text: "hi", from: { handle: `${FRIEND}/x`, name: "x" } };
    recordMessage(dev.db, { id: m.id, thread: m.thread, from: FRIEND, body: JSON.stringify(m), at: Date.now() });
    routeMessage(dev.db, me.deviceId, FRIEND, m);
    return m;
  };
  return { db: dev.db, me: me.deviceId, arrive };
}

describe("what the receiver owes", () => {
  test("a friend's waiting message is reported as review, then delivered once forwarded, then read", async () => {
    const s = await friendSetup();
    const m = s.arrive();
    raiseAsk(s.db, FRIEND, m.id, "Asks for work.");
    let due = dueReceipts(s.db, s.me).get(FRIEND)!;
    expect(due).toEqual([[{ id: m.id, s: "review" }]]);
    markTold(s.db, FRIEND, due[0]!);
    expect(dueReceipts(s.db, s.me).size).toBe(0); // nothing new: nothing sent again
    readThread(s.db, m.thread, s.me); // the owner opened it in review: still review, never read or delivered
    expect(dueReceipts(s.db, s.me).size).toBe(0);
    forward(s.db, FRIEND, m.id);
    due = dueReceipts(s.db, s.me).get(FRIEND)!;
    expect(due).toEqual([[{ id: m.id, s: "read" }]]);
  });

  test("a rejected message is reported declined, and a blocked or pending sender is told nothing", async () => {
    const s = await friendSetup();
    const m = s.arrive();
    reject(s.db, FRIEND, m.id);
    expect(dueReceipts(s.db, s.me).get(FRIEND)).toEqual([[{ id: m.id, s: "declined" }]]);
    s.db.query("UPDATE contacts SET blocked = 1").run();
    expect(dueReceipts(s.db, s.me).size).toBe(0);
  });

  test("many messages are split into batches", async () => {
    const s = await friendSetup();
    for (let i = 0; i < RECEIPT_BATCH + 5; i++) recordMessage(s.db, { id: newId(), thread: newId(), from: FRIEND, body: JSON.stringify({ k: "msg" }), at: Date.now() });
    expect(dueReceipts(s.db, s.me).get(FRIEND)!.map((b) => b.length)).toEqual([RECEIPT_BATCH, 5]);
  });
});

describe("what the sender records", () => {
  test("a receipt moves only this device's own row for that device, and a stale one is dropped", async () => {
    const dev = await makeDevice("send", "http://127.0.0.1:1", dirs);
    const me = (await ensureIdentity(dev.dir)).deviceId;
    const mine = newId();
    setDelivery(dev.db, mine, FRIEND, "sent");
    const rcpt = (from: string, items: { id: string; s: string }[]) => {
      const id = newId();
      recordMessage(dev.db, { id, thread: id, from, body: JSON.stringify(receiptMsg(hostSender(from), id, items as never)), at: Date.now() });
    };
    rcpt(OTHER, [{ id: mine, s: "read" }]); // another device can't speak for FRIEND's copy
    rcpt(FRIEND, [{ id: mine, s: "review" }]);
    expect(applyReceipts(dev.db, me)).toBe(1);
    expect(stateOf(dev.db, mine, FRIEND)).toBe("review");
    expect(stateOf(dev.db, mine, OTHER)).toBeNull();
    rcpt(FRIEND, [{ id: mine, s: "delivered" }]);
    rcpt(FRIEND, [{ id: mine, s: "review" }]); // late and out of order
    applyReceipts(dev.db, me);
    expect(stateOf(dev.db, mine, FRIEND)).toBe("delivered");
    expect(applyReceipts(dev.db, me)).toBe(0); // each receipt is applied once
  });

  test("the tick line: retry count while queued, declined wins, the least advanced copy otherwise, and a hint for devices that never answer", async () => {
    const dev = await makeDevice("view", "http://127.0.0.1:1", dirs);
    const [a, b, c] = [newId(), newId(), newId()];
    setDelivery(dev.db, a, FRIEND, "queued");
    dev.db.query("INSERT INTO outbox (id, to_device, envelope, created_at, tries) VALUES (?, ?, '{}', ?, 3)").run(a, FRIEND, Date.now());
    setDelivery(dev.db, b, FRIEND, "review");
    setDelivery(dev.db, b, OTHER, "read");
    setDelivery(dev.db, c, OTHER, "declined");
    setDelivery(dev.db, c, FRIEND, "read");
    const d = deliveryOf(dev.db, [a, b, c]);
    expect(d.get(a)).toEqual({ state: "queued", retry: 3 });
    expect(d.get(b)).toEqual({ state: "review" });
    expect(d.get(c)).toEqual({ state: "declined" });
    const old = newId();
    const lone = "9K3QABCDEFGH0000";
    setDelivery(dev.db, old, lone, "sent");
    expect(deliveryOf(dev.db, [old]).get(old)).toEqual({ state: "sent", needsNewer: true });
  });
});

describe("two own devices through the relay", () => {
  test("sent, then delivered, then read", async () => {
    const r = startRelay();
    closers.push(r.close);
    const a = await makeDevice("alpha", r.url, dirs);
    const b = await makeDevice("beta", r.url, dirs);
    const { link } = await createInvite(a.ctx, a.db, "mine");
    await joinLink(b.ctx, b.db, link, { mine: true });
    await pollOnce(a.ctx, a.db);
    const ma: LocalManager = { id: "ma", label: "alpha · shop", project: "shop", status: "waiting" };
    const mb: LocalManager = { id: "mb", label: "beta · billing", project: "billing", status: "waiting" };
    const A: ChatCtx = { ...a.ctx, managers: () => [ma], inject: async () => "turn" };
    const B: ChatCtx = { ...b.ctx, managers: () => [mb], inject: async () => "turn" };
    const idA = await ensureIdentity(a.dir);
    const idB = await ensureIdentity(b.dir);
    const from = managerSender(idA, ma);
    const thread = openThread(a.db, from.handle, [managerHandle(idB.deviceId, mb.label)], "t");
    const sent = { ...(await postMessage(A, a.db, thread.id, from, "hello")), thread };
    expect(stateOf(a.db, sent.id, idB.deviceId)).toBe("sent");
    // B stores the message, B sends the receipt, A stores it, A applies it on its next round.
    const round = async () => { for (let i = 0; i < 3; i++) { await peersTick(B, { lastSync: Date.now() }, 0); await peersTick(A, { lastSync: Date.now() }, 0); } };
    await round();
    expect(stateOf(a.db, sent.id, idB.deviceId)).toBe("delivered");
    readThread(b.db, sent.thread.id, idB.deviceId);
    await round();
    expect(stateOf(a.db, sent.id, idB.deviceId)).toBe("read");
  });
});

describe("when the relay refuses for good", () => {
  async function linked() {
    const r = startRelay();
    closers.push(r.close);
    const a = await makeDevice("alpha", r.url, dirs);
    const b = await makeDevice("beta", r.url, dirs);
    const { link } = await createInvite(a.ctx, a.db, "mine");
    await joinLink(b.ctx, b.db, link, { mine: true });
    await pollOnce(a.ctx, a.db);
    return { a, b, idB: await ensureIdentity(b.dir) };
  }

  test("a queued message the relay will never take is marked failed with the reason, not left waiting", async () => {
    const { a } = await linked();
    const id = newId();
    setDelivery(a.db, id, OTHER, "queued");
    const env = { v: 1, id, from: "x", to: OTHER, n: "AAAAAAAAAAAAAAAA", ct: "AAAAAAAA" };
    a.db.query("INSERT INTO outbox (id, to_device, envelope, created_at) VALUES (?, ?, ?, ?)").run(id, OTHER, JSON.stringify(env), Date.now());
    await flushOutbox(a.ctx, a.db);
    expect(deliveryOf(a.db, [id]).get(id)).toEqual({ state: "failed", reason: "not-linked" });
    expect(a.db.query("SELECT 1 FROM outbox WHERE id = ?").get(id)).toBeNull();
    expect(mayMove("failed", "delivered")).toBe(false);
    expect(parseReceipts({ items: [{ id, s: "failed" }] })).toEqual([]); // a peer can't mark ours failed
  });

  test("receipts to a device the relay no longer links are dropped once, not retried or logged every round", async () => {
    const { a, idB } = await linked();
    const me = (await ensureIdentity(a.dir)).deviceId;
    saveContact(a.db, { deviceId: FRIEND, name: "gone", signPub: "s", boxPub: idB.boxPub, trust: "mine" });
    const m = newId();
    recordMessage(a.db, { id: m, thread: newId(), from: FRIEND, body: JSON.stringify({ k: "msg" }), at: Date.now() });
    const logs: string[] = [];
    const ctx = { ...a.ctx, log: (l: string) => logs.push(l) };
    await exchangeReceipts(ctx, a.db);
    await exchangeReceipts(ctx, a.db);
    expect(logs.filter((l) => l.includes("receipts to"))).toHaveLength(1);
    expect(dueReceipts(a.db, me).size).toBe(0);
  });

  test("the tick line shows a failed copy over the others, with why", async () => {
    const dev = await makeDevice("fail", "http://127.0.0.1:1", dirs);
    const id = newId();
    setDelivery(dev.db, id, FRIEND, "read");
    setDelivery(dev.db, id, OTHER, "queued");
    setDelivery(dev.db, id, OTHER, "failed", Date.now(), "not-linked");
    expect(deliveryOf(dev.db, [id]).get(id)).toEqual({ state: "failed", reason: "not-linked" });
  });
});
