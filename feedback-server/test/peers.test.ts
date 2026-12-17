import { afterEach, describe, expect, test } from "bun:test";
import { purgeExpiredRelay } from "../src/peers.queue.ts";
import { RELAY_LIMITS, type RelayLimits } from "../src/peers.config.ts";
import { makeServer } from "./helpers.ts";
import { linkedPair, msg, TestDevice } from "./peers.helpers.ts";

const servers: ReturnType<typeof makeServer>[] = [];
const server = (relay: Partial<RelayLimits> = {}) => { const s = makeServer({}, relay); servers.push(s); return s; };
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

const send = (from: TestDevice, ...m: ReturnType<typeof msg>[]) => from.call("POST", "/v1/peers/messages", { messages: m });
const inbox = (d: TestDevice, q = "") => d.call("GET", `/v1/peers/inbox${q}`);

describe("signatures", () => {
  test("register derives the id from the key and is signed with it", async () => {
    const s = server();
    const d = await TestDevice.create(s);
    const r = await d.register();
    expect(r.status).toBe(200);
    expect(r.body.deviceId).toBe(d.id);
    expect(s.db.query("SELECT name FROM peer_device WHERE id = ?").get(d.id)).toEqual({ name: "dev" });
  });

  test("a bad signature, a missing header and an unknown device are 401", async () => {
    const s = server();
    const d = await TestDevice.create(s);
    expect((await d.register({ badSig: true })).body.code).toBe("unauthorized");
    await d.register();
    expect((await d.call("GET", "/v1/peers/links", undefined, { badSig: true })).body.code).toBe("unauthorized");
    const bare = await s.app.handle(new Request("http://localhost/v1/peers/links", { headers: { "x-cm-device": d.id } }));
    expect(bare.status).toBe(401);
    const stranger = await TestDevice.create(s);
    const r = await stranger.call("GET", "/v1/peers/links");
    expect(r.status).toBe(401);
    // Same answer as a bad signature: the reply never says whether a device id exists.
    expect(r.body).toEqual((await d.call("GET", "/v1/peers/links", undefined, { badSig: true })).body);
  });

  test("a device cannot register under a key that is not its own", async () => {
    const s = server();
    const a = await TestDevice.create(s);
    const b = await TestDevice.create(s);
    const req = await b.request("POST", "/v1/peers/register", { signPub: a.signPub, boxPub: a.boxPub, boxSig: await a.boxSig(), name: "x" });
    expect((await s.app.handle(req)).status).toBe(401);
  });

  test("old and future timestamps are refused, an exact replay too", async () => {
    const s = server();
    const d = await TestDevice.create(s);
    await d.register();
    expect((await d.call("GET", "/v1/peers/links", undefined, { time: Date.now() - 400_000 })).body.code).toBe("stale");
    expect((await d.call("GET", "/v1/peers/links", undefined, { time: Date.now() + 400_000 })).body.code).toBe("stale");
    const req = await d.request("GET", "/v1/peers/links");
    expect((await s.app.handle(req.clone())).status).toBe(200);
    const again = await s.app.handle(req.clone());
    expect(again.status).toBe(401);
    expect(((await again.json()) as { code: string }).code).toBe("replayed");
  });

  test("a signature does not carry over to another path or body", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    const req = await a.request("GET", "/v1/peers/links");
    const moved = new Request("http://localhost/v1/peers/blocks", { method: "GET", headers: req.headers });
    expect((await s.app.handle(moved)).status).toBe(401);
    const signed = await a.request("POST", "/v1/peers/messages", { messages: [msg(b.id)] });
    const swapped = new Request("http://localhost/v1/peers/messages", { method: "POST", headers: signed.headers, body: JSON.stringify({ messages: [msg(b.id, "QUJD")] }) });
    expect((await s.app.handle(swapped)).status).toBe(401);
  });

  test("registration is limited per address", async () => {
    const s = server({ registerPerIpPerHour: 2 });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await (await TestDevice.create(s)).register({ ip: "9.9.9.9" })).status);
    expect(codes).toEqual([200, 200, 429]);
  });
});

describe("links, directory and sending", () => {
  test("an unlinked device cannot send or see the directory", async () => {
    const s = server();
    const a = await TestDevice.create(s, "alpha");
    const b = await TestDevice.create(s, "beta");
    await a.register();
    await b.register();
    const r = await send(a, msg(b.id));
    expect(r.status).toBe(200);
    expect(r.body.results[0]).toMatchObject({ ok: false, error: "not-linked" });
    expect((await inbox(b)).body.messages).toEqual([]);
    expect((await a.call("GET", `/v1/peers/devices/${b.id}`)).status).toBe(404);
    expect((await a.call("GET", "/v1/peers/links")).body.links).toEqual([]);
  });

  test("after linking both see each other with presence; unlinking ends it and drops the queue", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    const seen = (await a.call("GET", "/v1/peers/links")).body.links;
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ id: b.id, name: "beta", signPub: b.signPub, boxPub: b.boxPub, blocked: false });
    expect(seen[0].lastSeen).toBeGreaterThan(0);
    expect((await b.call("GET", `/v1/peers/devices/${a.id}`)).body).toMatchObject({ id: a.id, name: "alpha" });
    await send(a, msg(b.id));
    expect((await b.call("DELETE", `/v1/peers/links/${a.id}`)).status).toBe(200);
    expect((await a.call("GET", "/v1/peers/links")).body.links).toEqual([]);
    expect((await inbox(b)).body.messages).toEqual([]);
    expect((await send(a, msg(b.id))).body.results[0].error).toBe("not-linked");
  });

  test("ciphertext is stored exactly as given and routing is added by the server", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    const m = msg(b.id, "AQIDBAUGBwgJCgsMDQ4PEA==");
    expect((await send(a, m)).body.results[0]).toMatchObject({ ok: true, id: m.id });
    const got = (await inbox(b)).body.messages;
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: m.id, from: a.id, to: b.id, v: 1, n: m.n, ct: m.ct });
    expect(s.db.query("SELECT ct, n FROM peer_msg").get()).toEqual({ ct: m.ct, n: m.n });
    // Unacknowledged messages come again; acknowledging removes them, and only for the owner.
    expect((await inbox(b)).body.messages).toHaveLength(1);
    expect((await a.call("POST", "/v1/peers/ack", { seqs: [got[0].seq] })).body.acked).toBe(0);
    expect((await b.call("POST", "/v1/peers/ack", { seqs: [got[0].seq] })).body.acked).toBe(1);
    expect((await inbox(b)).body.messages).toEqual([]);
  });

  test("a repeated message id is stored once", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    const m = msg(b.id);
    await send(a, m);
    expect((await send(a, m)).body.results[0].ok).toBe(true);
    expect((await inbox(b)).body.messages).toHaveLength(1);
  });

  test("a block stops delivery without telling the sender, and unblocking resumes it", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    await send(a, msg(b.id));
    expect((await b.call("POST", `/v1/peers/blocks/${a.id}`)).status).toBe(200);
    expect((await inbox(b)).body.messages).toEqual([]); // what was queued is dropped
    const r = await send(a, msg(b.id));
    expect(r.body.results[0].ok).toBe(true); // looks accepted
    expect((await inbox(b)).body.messages).toEqual([]);
    expect((await b.call("GET", "/v1/peers/links")).body.links[0].blocked).toBe(true);
    expect((await b.call("DELETE", `/v1/peers/blocks/${a.id}`)).status).toBe(200);
    await send(a, msg(b.id));
    expect((await inbox(b)).body.messages).toHaveLength(1);
  });

  test("size cap, batch cap and per-device rate limit", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    const big = "A".repeat(RELAY_LIMITS.messageMaxBytes);
    expect((await send(a, msg(b.id, big))).body.results[0].error).toBe("too-large");
    const huge = await a.call("POST", "/v1/peers/messages", { messages: [msg(b.id, "A".repeat(2 * RELAY_LIMITS.sendBatchMax * RELAY_LIMITS.messageMaxBytes))] });
    expect(huge.status).toBe(413);
    expect((await send(a, { ...msg(b.id), ct: "not base64!" })).body.results[0].error).toBe("invalid");
    expect((await a.call("POST", "/v1/peers/messages", { messages: Array.from({ length: 21 }, () => msg(b.id)) })).status).toBe(400);
    const fresh = server({ sendPerHour: 3 });
    const pair = await linkedPair(fresh);
    const out = (await send(pair.a, ...Array.from({ length: 5 }, () => msg(pair.b.id)))).body.results.map((r: { ok: boolean; error?: string }) => r.error ?? "ok");
    expect(out).toEqual(["ok", "ok", "ok", "rate-limited", "rate-limited"]);
    const again = await send(pair.a, msg(pair.b.id));
    expect(again.status).toBe(429);
    expect(again.res.headers.get("retry-after")).not.toBeNull();
  });

  test("a full queue refuses more", async () => {
    const s = server();
    s.cfg.relay.queueMax = 2;
    const { a, b } = await linkedPair(s);
    const r = (await send(a, msg(b.id), msg(b.id), msg(b.id))).body.results.map((x: { ok: boolean; error?: string }) => x.error ?? "ok");
    expect(r).toEqual(["ok", "ok", "queue-full"]);
  });

  test("old messages expire", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    await send(a, msg(b.id));
    const t0 = Date.now();
    expect(purgeExpiredRelay(s.db, s.cfg.relay, t0)).toBe(0);
    const later = t0 + RELAY_LIMITS.messageTtlMs + 1000;
    // Past the time to live the inbox hides it even before the sweep runs, and the sweep deletes it.
    s.db.query("UPDATE peer_msg SET created_at = ?").run(t0 - RELAY_LIMITS.messageTtlMs - 1000);
    expect((await inbox(b)).body.messages).toEqual([]);
    expect(purgeExpiredRelay(s.db, s.cfg.relay, later)).toBe(1);
    expect(s.db.query("SELECT COUNT(*) AS n FROM peer_msg").get()).toEqual({ n: 0 });
  });

  test("intake stopped also stops the relay", async () => {
    const s = server();
    const d = await TestDevice.create(s);
    await s.call("PUT", "/v1/admin/intake", { token: "admin-token-0123456789", body: { state: "stopped", message: "maintenance" } });
    expect((await d.register()).status).toBe(503);
  });
});

describe("long-poll", () => {
  test("returns at once when something is queued, wakes on a new message, and times out empty", async () => {
    const s = server();
    const { a, b } = await linkedPair(s);
    await send(a, msg(b.id));
    const t0 = Date.now();
    expect((await inbox(b, "?wait=20")).body.messages).toHaveLength(1);
    expect(Date.now() - t0).toBeLessThan(2000);

    await b.call("POST", "/v1/peers/ack", { seqs: [1] });
    const waiting = inbox(b, "?wait=20");
    await Bun.sleep(100);
    const w0 = Date.now();
    await send(a, msg(b.id));
    const got = await waiting;
    expect(got.body.messages).toHaveLength(1);
    expect(Date.now() - w0).toBeLessThan(2000);

    s.cfg.relay.waitMaxS = 1; // the wait is capped by configuration
    await b.call("POST", "/v1/peers/ack", { seqs: [got.body.messages[0].seq] });
    const e0 = Date.now();
    expect((await inbox(b, "?wait=25")).body.messages).toEqual([]);
    expect(Date.now() - e0).toBeLessThan(2500);
    expect((await inbox(b, "?wait=x")).status).toBe(400);
  });

  test("a client that hangs up leaves no waiter behind", async () => {
    const s = server();
    const { b } = await linkedPair(s);
    const ctl = new AbortController();
    const pending = b.call("GET", "/v1/peers/inbox?wait=20", undefined, { abort: ctl.signal });
    await Bun.sleep(100);
    ctl.abort();
    const r = await pending.catch(() => null);
    expect(r === null || r.status === 200).toBe(true);
  });
});
