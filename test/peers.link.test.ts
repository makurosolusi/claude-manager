import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { getContact, listContacts, saveContact } from "../src/peers/peers.contacts.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { parseLink, sealCard } from "../src/peers/peers.invite.crypto.ts";
import { blockDevice, syncLinks, unlinkDevice } from "../src/peers/peers.link.ts";
import { peersTick } from "../src/peers/peers.host.ts";
import { registerDevice, relayCall, RelayError } from "../src/peers/peers.relay.ts";
import { sendTo, flushOutbox } from "../src/peers/peers.send.ts";
import { tellSentence } from "../src/web/components/peers.invite.tsx";
import { cleanDirs, makeDevice, startOldServer, startRelay, type Device } from "./peers.link.helpers.ts";

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

async function relay() {
  const r = startRelay();
  closers.push(r.close);
  return r;
}
const count = (d: Device, table: string) => (d.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Links `a` (inviter) and `b` (joiner) the honest way and lets `a` read the joiner's answer. */
async function linked(url: string) {
  const a = await makeDevice("alpha", url, dirs);
  const b = await makeDevice("beta", url, dirs);
  const { link } = await createInvite(a.ctx, a.db);
  await joinLink(b.ctx, b.db, link);
  const polled = await pollOnce(a.ctx, a.db);
  const idA = (await ensureIdentity(a.dir)).deviceId;
  const idB = (await ensureIdentity(b.dir)).deviceId;
  return { a, b, idA, idB, link, polled };
}

describe("invite, join, link", () => {
  test("invite then join links both sides, with keys pinned and the relay agreeing", async () => {
    const r = await relay();
    const { a, b, idA, idB, polled } = await linked(r.url);
    expect(polled.linked).toEqual([idB]);
    expect(getContact(b.db, idA)).toMatchObject({ name: "alpha", trust: "contact", blocked: false });
    expect(getContact(a.db, idB)).toMatchObject({ name: "beta", trust: "contact" });
    expect(getContact(a.db, idB)!.boxPub).toBe((await ensureIdentity(b.dir)).boxPub);
    const links = r.server.db.query("SELECT a, b FROM peer_link").all() as { a: string; b: string }[];
    expect(links).toEqual([{ a: [idA, idB].sort()[0]!, b: [idA, idB].sort()[1]! }]);
    expect(await syncLinks(a.ctx, a.db)).toBe(1);
  });

  test("a link made with --mine and joined with --mine marks both sides as own devices; the link works once", async () => {
    const r = await relay();
    const a = await makeDevice("alpha", r.url, dirs);
    const b = await makeDevice("beta", r.url, dirs);
    const c = await makeDevice("gamma", r.url, dirs);
    const { link } = await createInvite(a.ctx, a.db, "mine");
    await joinLink(b.ctx, b.db, link, { mine: true });
    await pollOnce(a.ctx, a.db);
    expect(listContacts(a.db).map((x) => x.trust)).toEqual(["mine"]);
    expect(listContacts(b.db).map((x) => x.trust)).toEqual(["mine"]);
    await expect(joinLink(c.ctx, c.db, link)).rejects.toThrow(/not valid/);
    expect(listContacts(c.db)).toEqual([]);
  });

  test("an inviter's card that claims mine does not make the joiner store it as mine", async () => {
    const r = await relay();
    const a = await makeDevice("alpha", r.url, dirs);
    const b = await makeDevice("beta", r.url, dirs);
    const { link } = await createInvite(a.ctx, a.db, "mine"); // the card says trust: "mine"
    const c = await joinLink(b.ctx, b.db, link);
    expect(c.trust).toBe("contact");
    expect(listContacts(b.db).map((x) => x.trust)).toEqual(["contact"]);
  });

  test("messages flow both ways and are stored once per id", async () => {
    const r = await relay();
    const { a, b, idA, idB } = await linked(r.url);
    expect(await sendTo(b.ctx, b.db, idA, JSON.stringify({ k: "msg", thread: "t1", text: "hi" }))).toBe("sent");
    expect(await sendTo(a.ctx, a.db, idB, JSON.stringify({ k: "msg", thread: "t1", text: "yo" }))).toBe("sent");
    expect((await pollOnce(a.ctx, a.db)).stored).toBe(1);
    expect((await pollOnce(b.ctx, b.db)).stored).toBe(1);
    expect(count(a, "messages")).toBe(1);
    expect((await pollOnce(a.ctx, a.db)).received).toBe(0); // acknowledged: gone from the relay
  });

  test("block stops delivery here and on the relay; unlink removes both sides' link", async () => {
    const r = await relay();
    const { a, b, idA, idB } = await linked(r.url);
    const blocked = await blockDevice(a.ctx, a.db, "beta");
    expect(blocked.relay).toBe("done");
    expect(getContact(a.db, idB)!.blocked).toBe(true);
    expect(await sendTo(b.ctx, b.db, idA, JSON.stringify({ k: "msg", text: "are you there" }))).toBe("sent"); // the relay says accepted, drops it
    const p = await pollOnce(a.ctx, a.db);
    expect([p.received, count(a, "messages")]).toEqual([0, 0]);
    // A message already queued before the block is dropped on arrival too (local block holds without the relay).
    r.server.db.query("DELETE FROM peer_block").run();
    await sendTo(b.ctx, b.db, idA, JSON.stringify({ k: "msg", text: "late" }));
    expect(await pollOnce(a.ctx, a.db)).toMatchObject({ received: 1, stored: 0, dropped: 1 });
    await expect(sendTo(a.ctx, a.db, idB, "{}")).rejects.toThrow(/blocked/);
    const un = await unlinkDevice(a.ctx, a.db, idB);
    expect(un.relay).toBe("done");
    expect(getContact(a.db, idB)).toBeNull();
    expect(r.server.db.query("SELECT COUNT(*) AS n FROM peer_link").get()).toEqual({ n: 0 });
    await expect(sendTo(b.ctx, b.db, idA, "{}")).rejects.toThrow(/refused|not-linked/);
  });
});

describe("the relay cannot forge a link", () => {
  test("a forged accept (right relay-known proof, no secret) is not trusted", async () => {
    const r = await relay();
    const a = await makeDevice("alpha", r.url, dirs);
    const evil = await makeDevice("evil", r.url, dirs);
    const idA = (await ensureIdentity(a.dir)).deviceId;
    const me = await ensureIdentity(evil.dir);
    await createInvite(a.ctx, a.db);
    const inv = a.db.query("SELECT id FROM invites").get() as { id: string };
    // What the relay knows: the verifier. It can make the accept proof for any device it controls, and link it.
    const hash = (r.server.db.query("SELECT secret_hash FROM peer_invite").get() as { secret_hash: string }).secret_hash;
    const proof = createHmac("sha256", hash).update(`v1|accept|${idA}|${me.deviceId}`).digest("hex");
    const acc = await relayCall(evil.ctx, "POST", "/invites/accept", { inviter: idA, proof });
    expect(acc.status).toBe(200); // the relay itself is fooled: this is why the client checks
    const aId = await ensureIdentity(a.dir);
    saveContact(evil.db, { deviceId: idA, name: "alpha", signPub: aId.signPub, boxPub: aId.boxPub, trust: "contact" });
    // Even knowing the invite id, a card sealed without the real secret is refused.
    const wrong = await sealCard("WRONGSECRET00000", idA, `joined|${inv.id}|${idA}|${me.deviceId}`, { inviteId: inv.id, inviter: idA, joiner: me.deviceId });
    await sendTo(evil.ctx, evil.db, idA, JSON.stringify({ v: 1, k: "joined", inviteId: inv.id, card: wrong }));
    await sendTo(evil.ctx, evil.db, idA, JSON.stringify({ v: 1, k: "joined", inviteId: "NOSUCHINVITE", card: "AAAA.BBBB" }));
    const logs: string[] = [];
    const result = await pollOnce({ ...a.ctx, log: (l) => logs.push(l) }, a.db);
    expect(result).toMatchObject({ received: 2, linked: [], dropped: 2 });
    expect(listContacts(a.db)).toEqual([]);
    expect(a.db.query("SELECT used_at FROM invites").get()).toEqual({ used_at: null });
    expect(logs.join("\n")).toMatch(/forged accept|no open invite/);
    expect(await sendTo(a.ctx, a.db, me.deviceId, "{}").catch((e: Error) => e.message)).toMatch(/not linked to you/);
  });

  test("a relay that swaps the inviter's encryption key is refused by the joiner", async () => {
    const r = await relay();
    const a = await makeDevice("alpha", r.url, dirs);
    const b = await makeDevice("beta", r.url, dirs);
    const { link } = await createInvite(a.ctx, a.db);
    const swapping: typeof fetch = (async (input: any, init?: any) => {
      const res = await fetch(input, init);
      if (!String(input).endsWith("/invites/accept") || res.status !== 200) return res; // the first try is a 401 (not registered yet)
      const body = (await res.json()) as any;
      body.device.boxPub = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
      return new Response(JSON.stringify(body), { status: res.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    await expect(joinLink({ ...b.ctx, fetch: swapping }, b.db, link)).rejects.toThrow(/do not belong to the device/);
    expect(listContacts(b.db)).toEqual([]);
  });

  test("the code is found in any text around it, and in no other text", () => {
    const code = "AB12CD34EF56GH78-1234567890ABCDEF", parts = { inviter: "AB12CD34EF56GH78", secret: "1234567890ABCDEF" };
    for (const text of [code, `cm-link:${code}`, ` CM-LINK:${code.toLowerCase()}\n`, tellSentence({ link: `cm-link:${code}`, mine: false }), tellSentence({ link: `cm-link:${code}`, mine: true }), `Here: "cm-link:${code}".\nSee you!`, `claude-manager peers join cm-link:${code}`, `my code is ${code}, ok?`]) {
      expect(parseLink(text)).toEqual(parts);
    }
    for (const text of ["", "hello", "cm-link:", `cm-link:${code}9`, `9${code}`, code.slice(1), "cm-link:AB12CD34EF56GH78", `A-${code}`]) expect(parseLink(text)).toBeNull();
  });

  test("a link with the wrong inviter id or secret is not valid", async () => {
    const r = await relay();
    const a = await makeDevice("alpha", r.url, dirs);
    const b = await makeDevice("beta", r.url, dirs);
    const { link } = await createInvite(a.ctx, a.db);
    const parts = parseLink(link)!;
    await expect(joinLink(b.ctx, b.db, `cm-link:${parts.inviter}-${"0".repeat(16)}`)).rejects.toThrow(/not valid/);
    await expect(joinLink(b.ctx, b.db, "hello")).rejects.toThrow(/not an invite link/);
  });
});

describe("requests and old servers", () => {
  test("register is idempotent and an unknown device registers once on a 401, then retries", async () => {
    const r = await relay();
    const a = await makeDevice("alpha", r.url, dirs);
    await registerDevice(a.ctx);
    await registerDevice(a.ctx);
    expect(r.server.db.query("SELECT COUNT(*) AS n FROM peer_device").get()).toEqual({ n: 1 });
    const b = await makeDevice("beta", r.url, dirs);
    const seen: string[] = [];
    const spy: typeof fetch = ((input: any, init?: any) => { seen.push(`${init?.method} ${new URL(String(input)).pathname}`); return fetch(input, init); }) as typeof fetch;
    const reply = await relayCall({ ...b.ctx, fetch: spy }, "GET", "/links");
    expect(reply.status).toBe(200);
    expect(seen).toEqual(["GET /v1/peers/links", "POST /v1/peers/register", "GET /v1/peers/links"]);
  });

  test("an old server: one notice, messages stay queued, nothing throws", async () => {
    const live = await relay();
    const { a, b, idA } = await linked(live.url);
    const old = startOldServer();
    closers.push(old.close);
    const logs: string[] = [];
    const onOld = { ...b.ctx, url: old.url, log: (l: string) => logs.push(l) };
    expect(await sendTo(onOld, b.db, idA, JSON.stringify({ k: "msg", text: "queued" }))).toBe("queued");
    expect(count(b, "outbox")).toBe(1);
    await expect(createInvite(onOld, b.db)).rejects.toMatchObject({ kind: "unsupported" });
    expect(await peersTick(onOld, { lastSync: Date.now() }, 0)).toBe("unsupported");
    expect(await peersTick(onOld, { lastSync: Date.now() }, 0)).toBe("unsupported");
    expect(logs.filter((l) => /too old/.test(l))).toHaveLength(1);
    expect(count(b, "outbox")).toBe(1);
    // The server gets updated: the same device flushes the outbox and tells nobody anything is wrong.
    expect(await flushOutbox(b.ctx, b.db)).toBe(1);
    expect(count(b, "outbox")).toBe(0);
    expect((await pollOnce(a.ctx, a.db)).stored).toBe(1);
  });

  test("an unreachable relay queues the message and a tick reports it as down", async () => {
    const live = await relay();
    const { b, idA } = await linked(live.url);
    const dead = { ...b.ctx, url: "http://127.0.0.1:9" };
    expect(await sendTo(dead, b.db, idA, JSON.stringify({ k: "msg", text: "later" }))).toBe("queued");
    expect(await peersTick(dead, { lastSync: Date.now() }, 0)).toBe("down");
    await expect(relayCall(dead, "GET", "/links")).rejects.toBeInstanceOf(RelayError);
  });

  test("a device with no link and no open invite is idle and sends no request", async () => {
    const d = await makeDevice("quiet", "http://127.0.0.1:9", dirs);
    d.db.close();
    expect(await peersTick(d.ctx, { lastSync: 0 }, 0)).toBe("idle");
  });
});
