import { afterEach, describe, expect, test } from "bun:test";
import { refreshDirectories, terminalSender } from "../src/peers/peers.chat.ts";
import { getContact, listContacts, wasUnlinked } from "../src/peers/peers.contacts.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, INVITE_TTL_MS, joinLink } from "../src/peers/peers.invite.ts";
import { parseLink } from "../src/peers/peers.invite.crypto.ts";
import { acceptDevice, cancelInvite, refuseCancelledJoin, unlinkDevice } from "../src/peers/peers.link.ts";
import { pruneChat } from "../src/peers/peers.prune.ts";
import { relayCall } from "../src/peers/peers.relay.ts";
import { sendTo } from "../src/peers/peers.send.ts";
import { cleanDirs, makeDevice, startRelay } from "./peers.link.helpers.ts";

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

async function setup() {
  const r = startRelay();
  closers.push(r.close);
  const a = await makeDevice("alpha", r.url, dirs);
  const b = await makeDevice("beta", r.url, dirs);
  return { r, a, b, idA: (await ensureIdentity(a.dir)).deviceId, idB: (await ensureIdentity(b.dir)).deviceId };
}
const rows = (d: { db: ReturnType<typeof import("../src/peers/peers.db.ts").openPeersDb> }, table: string) => (d.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const chat = (text: string) => JSON.stringify({ k: "msg", thread: "t1", text });

describe("friend requests", () => {
  test("a friend who joins is pending; an own device who joins is active", async () => {
    const { a, b, idB } = await setup();
    const c = await makeDevice("gamma", a.ctx.url!, dirs);
    const idC = (await ensureIdentity(c.dir)).deviceId;
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await joinLink(c.ctx, c.db, (await createInvite(a.ctx, a.db, "mine")).link, { mine: true });
    expect((await pollOnce(a.ctx, a.db)).linked.sort()).toEqual([idB, idC].sort());
    expect(getContact(a.db, idB)).toMatchObject({ trust: "contact", state: "pending" });
    expect(getContact(a.db, idC)).toMatchObject({ trust: "mine", state: "active" });
  });

  test("a pending friend's messages are dropped, not stored, and reach nothing", async () => {
    const { a, b, idA, idB } = await setup();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(a.ctx, a.db);
    expect(await sendTo(b.ctx, b.db, idA, chat("hello"))).toBe("sent");
    const p = await pollOnce(a.ctx, a.db);
    expect([p.received, p.stored, p.dropped]).toEqual([1, 0, 1]);
    expect([rows(a, "messages"), rows(a, "work"), rows(a, "threads")]).toEqual([0, 0, 0]);
    expect((await pollOnce(a.ctx, a.db)).received).toBe(0); // acknowledged, not fetched again
    expect(getContact(a.db, idB)!.state).toBe("pending");
  });

  test("accept makes the friend active and chat works", async () => {
    const { a, b, idA, idB } = await setup();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(a.ctx, a.db);
    expect(acceptDevice(a.db, "beta").state).toBe("active");
    expect(getContact(a.db, idB)!.state).toBe("active");
    expect(await sendTo(b.ctx, b.db, idA, chat("hi"))).toBe("sent");
    expect((await pollOnce(a.ctx, a.db)).stored).toBe(1);
    expect(rows(a, "messages")).toBe(1);
    expect(() => acceptDevice(a.db, "beta")).toThrow(/not waiting/);
  });

  test("a pending friend's dir?, call and repeated joined are dropped too, and nothing is answered", async () => {
    const { a, b, idA } = await setup();
    const { link } = await createInvite(a.ctx, a.db);
    await joinLink(b.ctx, b.db, link);
    await pollOnce(a.ctx, a.db);
    const msgs = [{ v: 1, k: "dir?", id: "d1", thread: "d1", members: [], from: {} }, { v: 1, k: "call", id: "c1", thread: "c1", members: [], from: {}, to: "x" }, { v: 1, k: "joined", inviteId: "x", card: "x" }];
    for (const m of msgs) expect(await sendTo(b.ctx, b.db, idA, JSON.stringify(m))).toBe("sent");
    const p = await pollOnce(a.ctx, a.db);
    expect([p.received, p.stored, p.dropped, p.linked]).toEqual([3, 0, 3, []]);
    expect([rows(a, "messages"), rows(a, "work"), rows(a, "threads"), rows(a, "outbox")]).toEqual([0, 0, 0, 0]);
    expect(listContacts(a.db)).toHaveLength(1);
  });

  test("refreshDirectories asks active friends only", async () => {
    const { a, b } = await setup();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(a.ctx, a.db);
    const me = await ensureIdentity(a.dir);
    expect(await refreshDirectories(a.ctx, a.db, terminalSender(me), 50, 10)).toEqual([]);
    expect((await pollOnce(b.ctx, b.db)).received).toBe(0); // nothing was queued for the pending friend
    acceptDevice(a.db, "beta");
    expect(await refreshDirectories(a.ctx, a.db, terminalSender(me), 50, 10)).toHaveLength(1); // now it is asked (and does not answer here)
    expect((await pollOnce(b.ctx, b.db)).received).toBe(1);
  });

  test("accept never re-creates a friend that was declined meanwhile", async () => {
    const { a, b, idB } = await setup();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(a.ctx, a.db);
    await unlinkDevice(a.ctx, a.db, idB);
    expect(() => acceptDevice(a.db, idB)).toThrow(/no linked device/);
    expect(a.db.query("UPDATE contacts SET state = 'active' WHERE device_id = ? AND state = 'pending'").run(idB).changes).toBe(0);
    expect(listContacts(a.db)).toEqual([]);
  });

  test("cancel with the relay refusing: the join is still refused, the batch is acknowledged and the mark is pruned later", async () => {
    const { a, b, idB } = await setup();
    const { link } = await createInvite(a.ctx, a.db);
    const inviteId = (a.db.query("SELECT id FROM invites").get() as { id: string }).id;
    cancelInvite(a.db, inviteId);
    await joinLink(b.ctx, b.db, link);
    const broken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ error: "no" }, { status: 403 }) }); // answers "no": the refusal that used to throw out of the poll
    closers.push(() => void broken.stop(true));
    const logs: string[] = [];
    expect(await refuseCancelledJoin({ dir: a.dir, url: `http://127.0.0.1:${broken.port}`, log: (l) => void logs.push(l) }, a.db, idB, inviteId)).toBe(true);
    expect(logs.join("\n")).toContain("could not remove the relay link");
    expect(wasUnlinked(a.db, idB)).toBe(true);
    const p = await pollOnce(a.ctx, a.db); // the real relay: the poll finishes and acknowledges
    expect([p.linked, p.dropped]).toEqual([[], 1]);
    expect((await pollOnce(a.ctx, a.db)).received).toBe(0);
    const meta = (k: string) => a.db.query("SELECT 1 FROM meta WHERE key = ?").get(k) !== null;
    a.db.query("INSERT INTO meta (key, value) VALUES ('cancelled-invite:old', ?)").run(String(Date.now() - INVITE_TTL_MS - 1000));
    pruneChat(a.db);
    expect([meta("cancelled-invite:old"), meta(`cancelled-invite:${inviteId}`)]).toEqual([false, true]);
    pruneChat(a.db, Date.now() + INVITE_TTL_MS + 1000);
    expect(meta(`cancelled-invite:${inviteId}`)).toBe(false);
  });

  test("decline is unlink: the contact and the relay link are gone", async () => {
    const { a, b, idA, idB } = await setup();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(a.ctx, a.db);
    const un = await unlinkDevice(a.ctx, a.db, idB);
    expect(un.relay).toBe("done");
    expect(listContacts(a.db)).toEqual([]);
    await expect(sendTo(b.ctx, b.db, idA, chat("still there?"))).rejects.toThrow(/not-linked/);
    expect((await pollOnce(a.ctx, a.db)).stored).toBe(0);
  });

  test("cancel before the friend joins: no contact is made and the relay link is removed", async () => {
    const { a, b, idA, idB } = await setup();
    const { link } = await createInvite(a.ctx, a.db);
    const inviteId = (a.db.query("SELECT id FROM invites").get() as { id: string }).id;
    cancelInvite(a.db, inviteId);
    expect(rows(a, "invites")).toBe(0);
    expect(() => cancelInvite(a.db, inviteId)).toThrow(/no open invite/);
    await joinLink(b.ctx, b.db, link); // the relay still holds the invite: the joiner is linked there
    expect(parseLink(link)).not.toBeNull();
    expect(((await relayCall(a.ctx, "GET", "/links")).body.links as { id: string }[]).map((l) => l.id)).toEqual([idB]);
    const p = await pollOnce(a.ctx, a.db);
    expect([p.linked, p.dropped]).toEqual([[], 1]);
    expect(listContacts(a.db)).toEqual([]);
    expect(((await relayCall(a.ctx, "GET", "/links")).body.links as unknown[])).toEqual([]);
    await expect(sendTo(b.ctx, b.db, idA, chat("hi"))).rejects.toThrow(/not-linked/);
    expect((await pollOnce(a.ctx, a.db)).stored).toBe(0);
  });
});
