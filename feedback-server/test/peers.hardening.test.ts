import { afterEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { createReplayGuard, deviceIdOf } from "../src/peers.auth.ts";
import { purgeExpiredRelay } from "../src/peers.queue.ts";
import { queueTotals } from "../src/peers.totals.ts";
import type { RelayLimits } from "../src/peers.config.ts";
import { peerIp } from "../src/peers.ip.ts";
import { makeServer } from "./helpers.ts";
import { linkedPair, msg, TestDevice } from "./peers.helpers.ts";

const servers: ReturnType<typeof makeServer>[] = [];
const server = (relay: Partial<RelayLimits> = {}, env: Record<string, string> = {}) => { const s = makeServer(env, relay); servers.push(s); return s; };
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

const results = (r: { body: { results: { ok: boolean; error?: string }[] } }) => r.body.results.map((x) => x.error ?? "ok");
const randomId = () => deviceIdOf(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"));

describe("relay-wide caps", () => {
  test("a sender may keep only so many messages queued for one recipient", async () => {
    const s = server({ perSenderQueueMax: 2 });
    const { a, b } = await linkedPair(s);
    const r = await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id), msg(b.id), msg(b.id)] });
    expect(results(r)).toEqual(["ok", "ok", "sender-queue-full"]);
  });

  test("the relay-wide message cap refuses new messages, then expired ones make room", async () => {
    const s = server({ totalMessagesMax: 3, perSenderQueueMax: 2 });
    const { a, b } = await linkedPair(s);
    expect(results(await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id), msg(b.id)] }))).toEqual(["ok", "ok"]);
    expect(results(await b.call("POST", "/v1/peers/messages", { messages: [msg(a.id), msg(a.id)] }))).toEqual(["ok", "relay-full"]);
    // Unexpired messages are never dropped for a new one; expired ones go first.
    s.db.query("UPDATE peer_msg SET created_at = ?").run(Date.now() - s.cfg.relay.messageTtlMs - 1000);
    expect(results(await b.call("POST", "/v1/peers/messages", { messages: [msg(a.id)] }))).toEqual(["ok"]);
    expect(s.db.query("SELECT COUNT(*) AS n FROM peer_msg").get()).toEqual({ n: 1 }); // the two expired ones were purged, the new one stored
  });

  test("the relay-wide byte cap and the device cap hold", async () => {
    const s = server({ totalBytesMax: 100, devicesMax: 2 });
    const { a, b } = await linkedPair(s);
    expect(results(await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id, "A".repeat(60)), msg(b.id, "A".repeat(60))] }))).toEqual(["ok", "relay-full"]);
    const third = await TestDevice.create(s, "third");
    const r = await third.register();
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("relay-full");
    expect((await a.register()).status).toBe(200); // a known device may still re-register
  });
});

describe("invite proof and key binding", () => {
  test("register refuses a boxSig that does not bind the key to the identity", async () => {
    const s = server();
    const d = await TestDevice.create(s);
    const other = await TestDevice.create(s);
    const r = await d.call("POST", "/v1/peers/register", { signPub: d.signPub, boxPub: d.boxPub, boxSig: await other.boxSig(), name: "x" });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("bad-box-sig");
    expect((await d.call("POST", "/v1/peers/register", { signPub: d.signPub, boxPub: d.boxPub, name: "x" })).status).toBe(400);
  });

  test("links and the directory return a boxSig that verifies against the device's signing key", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    const link = (await a.call("GET", "/v1/peers/links")).body.links[0];
    const dev = (await a.call("GET", `/v1/peers/devices/${b.id}`)).body;
    expect(link.boxSig).toBe(dev.boxSig);
    const key = await crypto.subtle.importKey("raw", Buffer.from(b.signPub, "base64"), "Ed25519", false, ["verify"]);
    const text = new TextEncoder().encode(`v1|${b.id}|${b.boxPub}`);
    expect(await crypto.subtle.verify("Ed25519", key, Buffer.from(link.boxSig, "base64"), text)).toBe(true);
  });

  test("running totals match the table after sends, acks, unlinks, expiry and a restart", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    const real = () => s.db.query("SELECT COUNT(*) AS messages, COALESCE(SUM(length(n) + length(ct)), 0) AS bytes FROM peer_msg").get() as { messages: number; bytes: number };
    await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id), msg(b.id, "QUJDREVG")] });
    await b.call("POST", "/v1/peers/messages", { messages: [msg(a.id)] });
    expect({ ...queueTotals(s.db) }).toEqual(real());
    expect({ ...queueTotals(s.db) }.messages).toBe(3);
    const got = (await b.call("GET", "/v1/peers/inbox")).body.messages;
    await b.call("POST", "/v1/peers/ack", { seqs: [got[0].seq] });
    expect({ ...queueTotals(s.db) }).toEqual(real());
    s.db.query("UPDATE peer_msg SET created_at = 1 WHERE sender = ?").run(b.id);
    purgeExpiredRelay(s.db, s.cfg.relay);
    expect({ ...queueTotals(s.db) }).toEqual(real());
    const reopened = openDb(s.dir); // a restart: totals are recomputed from the table
    expect({ ...queueTotals(reopened) }).toEqual(real());
    reopened.close();
    await a.call("DELETE", `/v1/peers/links/${b.id}`);
    expect({ ...queueTotals(s.db) }).toEqual({ messages: 0, bytes: 0 });
  });

  test("an invite cannot be overwritten by another device that knows its hash", async () => {
    const s = server();
    const a = await TestDevice.create(s, "alpha");
    const b = await TestDevice.create(s, "beta");
    const c = await TestDevice.create(s, "gamma");
    for (const d of [a, b, c]) await d.register();
    const secret = "shared-hash-secret";
    await a.call("POST", "/v1/peers/invites", { secretHash: TestDevice.verifier(secret), card: "card-of-a" });
    await b.call("POST", "/v1/peers/invites", { secretHash: TestDevice.verifier(secret), card: "card-of-b" });
    expect(s.db.query("SELECT COUNT(*) AS n FROM peer_invite").get()).toEqual({ n: 2 });
    expect((await c.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: c.proof(a.id, secret) })).body.card).toBe("card-of-a");
  });
});

describe("replay protection", () => {
  test("a used signature with its padding removed is refused, not replayed", async () => {
    const s = server();
    const d = await TestDevice.create(s);
    await d.register();
    const req = await d.request("GET", "/v1/peers/links");
    const sig = req.headers.get("x-cm-sig")!;
    expect((await s.app.handle(req)).status).toBe(200);
    const h = new Headers(req.headers);
    h.set("x-cm-sig", sig.replace(/=+$/, ""));
    expect((await s.app.handle(new Request(req.url, { method: "GET", headers: h }))).status).toBe(401);
  });

  test("the cache never evicts a live entry: when full it refuses", () => {
    let t = 1000;
    const g = createReplayGuard(500, 2, 3, () => t);
    const sig = (n: number) => Buffer.alloc(64, n);
    expect(g.check("d1", sig(1))).toBe("ok");
    expect(g.check("d1", sig(2))).toBe("ok");
    expect(g.check("d1", sig(3))).toBe("device-full"); // per-device quota
    expect(g.check("d2", sig(4))).toBe("ok");
    expect(g.check("d3", sig(5))).toBe("full"); // global cap
    expect(g.check("d1", sig(1))).toBe("replayed"); // still remembered
    t += 501; // the window passed: room again
    expect(g.check("d3", sig(5))).toBe("ok");
    expect(g.check("d1", sig(1))).toBe("ok");
  });

  test("over the per-device quota a request gets 503 busy", async () => {
    const s = server({ replayPerDeviceMax: 3 });
    const d = await TestDevice.create(s);
    await d.register();
    await d.call("GET", "/v1/peers/links");
    await d.call("GET", "/v1/peers/links");
    const r = await d.call("GET", "/v1/peers/links");
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("quota");
    // Only that device is refused; another is unaffected.
    const other = await TestDevice.create(s);
    expect((await other.register()).status).toBe(200);
  });
});

describe("client address", () => {
  const sock = (address: string) => ({ requestIP: () => ({ address }) });
  const req = (h: Record<string, string>) => new Request("http://x/", { headers: h });
  const none = { trustedIpHeader: null };

  test("a public socket address is used and client headers are ignored", () => {
    expect(peerIp(req({ "x-forwarded-for": "1.1.1.1", "cf-connecting-ip": "2.2.2.2" }), sock("8.8.8.8"), none)).toBe("8.8.8.8");
    expect(peerIp(req({ "cf-connecting-ip": "2.2.2.2" }), sock("8.8.8.8"), { trustedIpHeader: "cf-connecting-ip" })).toBe("8.8.8.8");
  });

  test("behind a loopback or private proxy: the rightmost x-forwarded-for entry, or the one named header", () => {
    expect(peerIp(req({ "x-forwarded-for": "6.6.6.6, 1.1.1.1, 7.7.7.7" }), sock("127.0.0.1"), none)).toBe("7.7.7.7");
    expect(peerIp(req({ "x-forwarded-for": "7.7.7.7" }), sock("::ffff:10.0.0.5"), none)).toBe("7.7.7.7");
    expect(peerIp(req({ "cf-connecting-ip": "3.3.3.3", "x-forwarded-for": "7.7.7.7" }), sock("192.168.1.2"), { trustedIpHeader: "cf-connecting-ip" })).toBe("3.3.3.3");
    expect(peerIp(req({ "x-forwarded-for": "not-an-ip" }), sock("127.0.0.1"), none)).toBe("127.0.0.1");
    expect(peerIp(req({}), null, none)).toBe("unknown");
  });

  test("spoofing the left of x-forwarded-for does not dodge the registration limit", async () => {
    const s = server({ registerPerIpPerHour: 2 });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await (await TestDevice.create(s)).register({ ip: `10.0.0.${i}, 9.9.9.9` })).status);
    expect(codes).toEqual([200, 200, 429]);
  });
});

describe("long-poll caps and lists", () => {
  test("only so many parked waits per device; the rest are refused with Retry-After", async () => {
    const s = server({ waitsPerDeviceMax: 2, waitMaxS: 1 });
    const { b } = await linkedPair(s);
    const first = b.call("GET", "/v1/peers/inbox?wait=1");
    const second = b.call("GET", "/v1/peers/inbox?wait=1");
    await Bun.sleep(100);
    const third = await b.call("GET", "/v1/peers/inbox?wait=1");
    expect(third.status).toBe(429);
    expect(third.body.code).toBe("too-many-waits");
    expect(third.res.headers.get("retry-after")).not.toBeNull();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect((await b.call("GET", "/v1/peers/inbox?wait=1")).status).toBe(200); // room again
  });

  test("a global limit on parked waits", async () => {
    const s = server({ waitsGlobalMax: 1, waitMaxS: 1 });
    const { a, b } = await linkedPair(s);
    const parked = a.call("GET", "/v1/peers/inbox?wait=1");
    await Bun.sleep(100);
    expect((await b.call("GET", "/v1/peers/inbox?wait=1")).status).toBe(429);
    await parked;
  });

  test("blocks are capped per device and listed a page at a time", async () => {
    const s = server({ blocksMax: 3, blocksPage: 2 });
    const { a } = await linkedPair(s);
    const ids = [randomId(), randomId(), randomId()].sort();
    for (const id of ids) expect((await a.call("POST", `/v1/peers/blocks/${id}`)).status).toBe(200);
    expect((await a.call("POST", `/v1/peers/blocks/${randomId()}`)).body.code).toBe("too-many-blocks");
    expect((await a.call("POST", `/v1/peers/blocks/${ids[0]}`)).status).toBe(200); // already blocked: not a new block
    const page1 = (await a.call("GET", "/v1/peers/blocks")).body;
    expect(page1).toEqual({ blocked: ids.slice(0, 2), next: ids[1] });
    expect((await a.call("GET", `/v1/peers/blocks?after=${page1.next}`)).body).toEqual({ blocked: [ids[2]], next: null });
    expect((await a.call("GET", "/v1/peers/blocks?after=bad")).status).toBe(400);
  });
});

describe("per-sender quotas and idle devices", () => {
  test("a sender over its queued quota gets 429 while others are unaffected", async () => {
    const s = server({ senderQueuedMax: 2 });
    const { a, b } = await linkedPair(s);
    expect(results(await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id), msg(b.id), msg(b.id)] }))).toEqual(["ok", "ok", "sender-quota"]);
    const over = await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id)] });
    expect(over.status).toBe(429);
    expect(results(over)).toEqual(["sender-quota"]);
    expect((await b.call("POST", "/v1/peers/messages", { messages: [msg(a.id)] })).status).toBe(200);
  });

  test("a sender's queued bytes across recipients are capped", async () => {
    const s = server({ senderBytesMax: 100 });
    const { a, b } = await linkedPair(s);
    expect(results(await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id, "A".repeat(60)), msg(b.id, "A".repeat(60))] }))).toEqual(["ok", "sender-quota"]);
    expect(results(await b.call("POST", "/v1/peers/messages", { messages: [msg(a.id, "A".repeat(60))] }))).toEqual(["ok"]);
  });

  test("messages per day are capped per sender", async () => {
    const s = server({ senderPerDayMax: 3 });
    const { a, b } = await linkedPair(s);
    expect((await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id), msg(b.id), msg(b.id)] })).status).toBe(200);
    const r = await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id)] });
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("daily-quota");
    expect((await b.call("POST", "/v1/peers/messages", { messages: [msg(a.id)] })).status).toBe(200);
  });

  test("idle devices that never linked are removed, linked ones stay, and room is freed", async () => {
    const s = server({ devicesMax: 3 });
    const { a, b } = await linkedPair(s);
    const idle = await TestDevice.create(s, "idle");
    await idle.register();
    expect((await (await TestDevice.create(s)).register()).status).toBe(503); // cap reached
    const old = Date.now() - s.cfg.relay.deviceIdleMs - 1000;
    s.db.query("UPDATE peer_device SET last_seen = ?").run(old);
    purgeExpiredRelay(s.db, s.cfg.relay);
    expect(s.db.query("SELECT id FROM peer_device ORDER BY id").all()).toEqual([a.id, b.id].sort().map((id) => ({ id })));
    expect((await (await TestDevice.create(s)).register()).status).toBe(200);
  });
});

describe("client address behind Cloudflare", () => {
  const sock = (address: string) => ({ requestIP: () => ({ address }) });
  const via = (xff: string, address = "127.0.0.1") => peerIp(new Request("http://x/", { headers: { "x-forwarded-for": xff } }), sock(address), { trustedIpHeader: null });

  test("cloudflared: the client is the last entry", () => {
    expect(via("6.6.6.6")).toBe("6.6.6.6");
    expect(via("5.5.5.5, 6.6.6.6")).toBe("6.6.6.6"); // what the client claimed on the left is never reached
  });

  test("nginx behind Cloudflare: Cloudflare edge and private addresses are skipped from the right", () => {
    expect(via("6.6.6.6, 172.70.1.1")).toBe("6.6.6.6");
    expect(via("5.5.5.5, 6.6.6.6, 2606:4700::1, 10.0.0.1", "192.168.1.5")).toBe("6.6.6.6");
    expect(via("6.6.6.6, ::ffff:104.16.0.9")).toBe("6.6.6.6");
    expect(via("2a00:1450::1, 2606:4700::1")).toBe("2a00:1450::1");
  });

  test("direct: a public socket wins over any header; only proxies in the chain: the socket or unknown", () => {
    expect(via("1.1.1.1", "8.8.4.4")).toBe("8.8.4.4");
    expect(via("172.70.1.1, 10.0.0.1")).toBe("127.0.0.1");
  });

  test("the named header overrides the walk", () => {
    const r = new Request("http://x/", { headers: { "x-forwarded-for": "6.6.6.6", "cf-connecting-ip": "3.3.3.3" } });
    expect(peerIp(r, sock("127.0.0.1"), { trustedIpHeader: "cf-connecting-ip" })).toBe("3.3.3.3");
  });
});

describe("request log", () => {
  test("device ids in /links, /blocks and /devices paths are redacted", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    await a.call("GET", `/v1/peers/devices/${b.id}`);
    await a.call("POST", `/v1/peers/blocks/${b.id}`);
    await a.call("DELETE", `/v1/peers/links/${b.id}`);
    const text = s.logs.join("\n");
    expect(text).not.toContain(b.id);
    expect(text).toContain("/v1/peers/blocks/:id");
  });
});
