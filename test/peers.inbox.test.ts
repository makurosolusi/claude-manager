import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readText } from "../src/peers/peers.chat.actions.ts";
import { managerSender, postMessage, sendRaw } from "../src/peers/peers.chat.ts";
import { recordMessage } from "../src/peers/peers.db.ts";
import { attachment } from "../src/peers/peers.files.ts";
import type { ChatCtx, ChatMsg, LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact, setBlocked } from "../src/peers/peers.contacts.ts";
import { clearUnheard, deliverEarly, isUnheard, keepEarly, markUnheard } from "../src/peers/peers.early.ts";
import { cleanDeviceName, ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce, receiveEarly, RETRY_MS, TRIES } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { applyReceipts, deliveryOf, dueReceipts, hostSender, receiptMsg, setDelivery } from "../src/peers/peers.receipts.ts";
import { flushOutbox, OUTBOX_TTL_MS, sendTo } from "../src/peers/peers.send.ts";
import { inboxView } from "../src/server/peers.api.review.ts";
import { getThread, newId, onReviewArrival, openThread, readThread } from "../src/peers/peers.thread.ts";
import { linkedPair, person, relay, texts, useRelay, type Person } from "./people.flow.helpers.ts";

// The inbox and the edges of a new link, from the two security reviews of T-1029: one message can't stall the others, and nothing about a new contact is lost.

useRelay();
afterEach(() => { setSystemTime(); });
const mgr = (id: string): LocalManager => ({ id, label: `${id} · shop`, project: "shop", status: "waiting" });
const ctxOf = (p: Person): ChatCtx => ({ ...p.ctx, people: p.people, managers: () => [mgr(p.name)] });
const heard = (p: Person): string[] => (p.db.query("SELECT json_extract(body, '$.text') AS t FROM messages WHERE json_extract(body, '$.k') = 'msg' AND from_device != ? ORDER BY rowid").all(p.id) as { t: string }[]).map((r) => r.t);
const work = (p: Person): number => (p.db.query("SELECT COUNT(*) AS n FROM work WHERE kind = 'desk'").get() as { n: number }).n;
const onRelay = (r: ReturnType<typeof relay>): number => (r.server.db.query("SELECT COUNT(*) AS n FROM peer_msg").get() as { n: number }).n;
const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));
/** `hold`: `a` has not answered yet, so what `b` writes stays with `b`. */
async function write(b: Person, a: Person, text: string, hold = false) {
  if (!hold) clearUnheard(b.db, a.id);
  const from = managerSender(await ensureIdentity(b.dir), mgr(b.name));
  return postMessage(ctxOf(b), b.db, openThread(b.db, from.handle, [`${a.id}/shop`], "t").id, from, text);
}
const pending = (p: Person, other: Person): void => void p.db.query("UPDATE contacts SET state = 'pending' WHERE device_id = ?").run(other.id);

describe("one message can't stall the others", () => {
  test("wrong types in the fields of a message: it is refused and acknowledged, and the next one is given", async () => {
    const r = relay(), [a, b] = await linkedPair(r);
    const me = await ensureIdentity(b.dir);
    const from = managerSender(me, mgr("fox"));
    clearUnheard(b.db, a.id);
    for (const bad of [{ text: 123 }, { text: {} }, { title: { toString: 1 } }, { title: 5 }, { data: "x" }, { thread: 7 }, { members: "x" }, { from: 5 }]) {
      const id = newId();
      await sendRaw(b.ctx, b.db, me, a.id, { v: 1, k: "msg", id, thread: newId(), members: [from.handle, `${a.id}/shop`], from, text: "hi", ...bad } as unknown as ChatMsg);
    }
    await write(b, a, "good");
    await pollOnce(ctxOf(a), a.db);
    expect([work(a), onRelay(r)]).toEqual([1, 0]);
    expect(heard(a)).toContain("good");
  });

  test("a refused message leaves only its id: no words in the thread it names, no file, no receipt, and no page or tool breaks", async () => {
    const [a, b] = await linkedPair(relay());
    clearUnheard(b.db, a.id);
    const me = await ensureIdentity(b.dir), mine = await ensureIdentity(a.dir), from = managerSender(me, mgr("fox"));
    const shop = managerSender(mine, mgr("shop")), thread = openThread(a.db, shop.handle, [`${a.id}/other`], "ours").id; // b is not in it
    const file = attachment("a.txt", new TextEncoder().encode("BAD file"));
    const bad: Record<string, unknown>[] = [{}, { from: null }, { from: { handle: 5 } }, { text: 7 }, { id: newId() }, { members: [] }];
    const ids = bad.map(() => newId());
    const raw = (id: string, over: object) => sendTo(b.ctx, b.db, a.id, JSON.stringify({ v: 1, k: "msg", id, thread, members: [from.handle, shop.handle], from, text: "BAD words", data: { file }, ...over }), id);
    for (const [i, over] of bad.entries()) await raw(ids[i]!, over);
    await raw(ids[0]!, {}); // a repeat is still known
    await pollOnce(ctxOf(a), a.db);
    const rows = a.db.query("SELECT id, thread_id, body FROM messages WHERE from_device = ? AND json_extract(body, '$.k') IS NULL").all(b.id) as { id: string }[];
    expect(rows).toHaveLength(ids.length);
    expect(rows).toEqual(expect.arrayContaining(ids.map((id) => ({ id, thread_id: "", body: "{}" }))));
    expect(readThread(a.db, thread, a.id)).toEqual([]);
    expect(await readText(a.ctx, a.db, thread, shop.handle, { all: true })).not.toContain("BAD");
    expect(existsSync(join(a.dir, "peers", "files", file.sha256))).toBe(false);
    expect(dueReceipts(a.db, a.id).size).toBe(0);
  });

  test("a receipt still arrives: its message is not a refused one", async () => {
    const [a, b] = await linkedPair(relay());
    clearUnheard(b.db, a.id);
    const id = newId(), told = newId();
    setDelivery(a.db, told, b.id, "sent");
    await sendTo(b.ctx, b.db, a.id, JSON.stringify(receiptMsg(hostSender(b.id), id, [{ id: told, s: "read" }])), id);
    await pollOnce(ctxOf(a), a.db);
    applyReceipts(a.db, a.id);
    expect(deliveryOf(a.db, [told]).get(told)).toMatchObject({ state: "read" });
  });

  test("a row an older version stored without a usable sender is skipped, the rest of the thread is shown", async () => {
    const [a, b] = await linkedPair(relay());
    await write(b, a, "good");
    await pollOnce(ctxOf(a), a.db);
    const t = (a.db.query("SELECT id FROM threads").get() as { id: string }).id;
    for (const [i, from] of [null, "x", { handle: 5 }, undefined].entries()) recordMessage(a.db, { id: `old${i}`, thread: t, from: b.id, body: JSON.stringify({ v: 1, k: "msg", thread: t, from, text: "BAD" }), at: Date.now() + i });
    expect(readThread(a.db, t, a.id).map((m) => m.text)).toEqual(["good"]);
    expect(inboxView(a.db, await ensureIdentity(a.dir), []).thread(getThread(a.db, t)!).last).toMatchObject({ text: "good" });
  });

  test("one that fails is kept and tried again, the others go on; after three tries it is dropped, logged without content", async () => {
    const r = relay(), [a, b] = await linkedPair(r);
    await write(b, a, "SECRET first");
    await write(b, a, "second");
    a.db.run("CREATE TRIGGER t BEFORE INSERT ON messages WHEN NEW.body LIKE '%SECRET%' BEGIN SELECT RAISE(ABORT, 'SECRET broken'); END");
    for (let i = 0; i < TRIES; i++) {
      await pollOnce(ctxOf(a), a.db);
      await pollOnce(ctxOf(a), a.db); // at once again: no try
      expect([heard(a), onRelay(r)]).toEqual([["second"], i < TRIES - 1 ? 1 : 0]);
      later(RETRY_MS + 1);
    }
    expect(a.log.filter((l) => l.includes(b.id))).toHaveLength(1);
    expect(a.log.join("\n")).not.toContain("SECRET");
  });

  test("a failure on the way leaves nothing half done: the next try gives it, and says so once", async () => {
    const r = relay(), [a, b] = await linkedPair(r);
    const told: string[] = [];
    const off = onReviewArrival((e) => told.push(e.text));
    await write(b, a, "hello");
    a.db.run("CREATE TRIGGER t AFTER INSERT ON work BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END");
    await pollOnce(ctxOf(a), a.db);
    expect([heard(a), told, onRelay(r)]).toEqual([[], [], 1]);
    a.db.run("DROP TRIGGER t");
    later(RETRY_MS + 1);
    await pollOnce(ctxOf(a), a.db);
    off();
    expect([heard(a), told, work(a), onRelay(r)]).toEqual([["hello"], ["hello"], 1, 0]);
  });

  test("a kept row that fails blocks neither the rows after it nor the fetch", async () => {
    const r = relay(), [a, b] = await linkedPair(r, false);
    await write(b, a, "SECRET one");
    await write(b, a, "two");
    await pollOnce(ctxOf(a), a.db);
    a.db.query("UPDATE contacts SET state = 'active'").run();
    a.db.run("CREATE TRIGGER t BEFORE INSERT ON messages WHEN NEW.body LIKE '%SECRET%' BEGIN SELECT RAISE(ABORT, 'no'); END");
    await write(b, a, "three");
    await pollOnce(ctxOf(a), a.db);
    expect(heard(a)).toEqual(["two", "three"]);
    expect(a.db.query("SELECT COUNT(*) AS n FROM early").get()).toEqual({ n: 1 });
    for (let i = 1; i < TRIES; i++) { later(RETRY_MS + 1); await receiveEarly(ctxOf(a), a.db); }
    expect(a.db.query("SELECT COUNT(*) AS n FROM early").get()).toEqual({ n: 0 });
  });

  test("two loops never hand on the same kept row at once", async () => {
    const [a, b] = await linkedPair(relay(), false);
    for (const id of ["one", "two"]) keepEarly(a.db, { v: 1, id, from: b.id, to: a.id, n: "A", ct: "A", at: 1 });
    a.db.query("UPDATE contacts SET state = 'active'").run();
    const got: string[] = [];
    const take = async (m: { id: string }) => { got.push(m.id); await Bun.sleep(5); };
    await Promise.all([deliverEarly(a.db, take), deliverEarly(a.db, take)]);
    expect(got).toEqual(["one", "two"]);
  });
});

describe("a new contact", () => {
  test("is always announced, once, also when the row could not be written at first or the host died in between", async () => {
    const r = relay(), a = await person("alpha", r.url), b = await person("beta", r.url);
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    a.chat.run("CREATE TRIGGER t BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'full'); END");
    await pollOnce(ctxOf(a), a.db);
    expect([getContact(a.db, b.id)?.state, texts(a, b)]).toEqual(["active", []]);
    a.chat.run("DROP TRIGGER t");
    a.restart();
    for (let i = 0; i < 3; i++) await receiveEarly(ctxOf(a), a.db);
    await pollOnce(ctxOf(a), a.db);
    expect(texts(a, b)).toEqual(["beta"]);
    expect(a.changes.filter((c) => c.message)).toHaveLength(1);
    expect(a.db.query("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'joined:%'").get()).toEqual({ n: 0 });
  });

  test("a friend still pending who enters a new code is connected, announced, and what he wrote before goes in first", async () => {
    const [a, b] = await linkedPair(relay(), false);
    a.db.run("DELETE FROM meta WHERE key LIKE 'joined:%'");
    a.chat.run("DELETE FROM messages");
    await write(b, a, "before");
    await pollOnce(ctxOf(a), a.db);
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await write(b, a, "after");
    await pollOnce(ctxOf(a), a.db);
    expect(getContact(a.db, b.id)).toMatchObject({ state: "active", blocked: false });
    expect(heard(a)).toEqual(["before", "after"]);
    expect(texts(a, b)).toEqual(["beta"]);
  });

  test("a code that is not good leaves him pending and the envelope sealed; a blocked one stays blocked", async () => {
    for (const how of ["used", "blocked"] as const) {
      const [a, b] = await linkedPair(relay(), false);
      const { link } = await createInvite(a.ctx, a.db);
      await joinLink(b.ctx, b.db, link);
      if (how === "used") a.db.run("UPDATE invites SET secret = 'WRONGSECRET00000' WHERE used_at IS NULL");
      else setBlocked(a.db, b.id, true);
      await pollOnce(ctxOf(a), a.db);
      expect([how, getContact(a.db, b.id)]).toEqual([how, expect.objectContaining({ state: "pending", blocked: how === "blocked" })]);
      expect([how, a.db.query("SELECT COUNT(*) AS n FROM early").get()]).toEqual([how, { n: how === "used" ? 1 : 0 }]);
      pending(a, b);
    }
  });

  test("a name's direction marks and other unseen characters are gone; an emoji stays whole", () => {
    expect(cleanDeviceName("Ana‮gnp⁦x⁩‎‏ ​Mac")).toBe("Anagnpx Mac");
    expect(cleanDeviceName("👩‍💻 Mac")).toBe("👩‍💻 Mac");
  });
});

test("a message held for a device that never answers is marked failed when its time is over", async () => {
  const [a, b] = await linkedPair(relay());
  markUnheard(b.db, a.id);
  const { id } = await write(b, a, "hello?", true);
  expect(isUnheard(b.db, a.id)).toBe(true);
  expect(deliveryOf(b.db, [id]).get(id)).toMatchObject({ state: "queued" });
  b.db.query("UPDATE outbox SET created_at = created_at - ?").run(OUTBOX_TTL_MS + 1000);
  await flushOutbox(b.ctx, b.db);
  expect(b.db.query("SELECT COUNT(*) AS n FROM outbox WHERE id = ?").get(id)).toEqual({ n: 0 });
  expect(deliveryOf(b.db, [id]).get(id)).toMatchObject({ state: "failed", reason: expect.stringContaining("14 days") });
});
