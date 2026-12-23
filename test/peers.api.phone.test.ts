import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { listAudit } from "../src/peers/peers.audit.ts";
import { getContact } from "../src/peers/peers.contacts.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink, listOpenInvites } from "../src/peers/peers.invite.ts";
import { enqueue, getReview, raiseAsk } from "../src/peers/peers.review.ts";
import { markActor } from "../src/server/access.guard.ts";
import { DEVICE_COOKIE, pair, pairCode, revoke } from "../src/server/devices.store.ts";
import { PEERS_VERBS, peersApiDeps, PHONE_VERBS, refusePeers } from "../src/server/peers.api.ts";
import { REVIEW_WRITE_VERBS } from "../src/server/peers.api.review.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { call, h, LAN, LAN_SESSION, PORT, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice, startRelay, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// What the owner's paired phone may do in the Inbox: invite a friend, block and unblock, answer a request (Do it, No). Nothing more.

useTempHome();
const dirs: string[] = [];
const closers: (() => void)[] = [];
const realDeps = { ...peersApiDeps };
const MSG = "MSG0000000000001";
const PHONE = "Budi's phone";
let mine: Device;
let friend: Device;
let me: string;
let friendId: string;
let cookie: string;
let phoneId: string;

const send = (verb: string, body: unknown, { headers = {}, session = LAN_SESSION, method = verb === "message-settings" ? "PATCH" : "POST" }: { headers?: Record<string, string>; session?: WriteSession; method?: string } = {}) =>
  call(req(method, `/api/peers/${verb}`, body, { host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, cookie, ...headers }), session, LAN);
/** One request for work from the friend, waiting for the owner. */
const arrive = (msg = MSG) => {
  mine.db.query("INSERT OR IGNORE INTO threads (id, created_at) VALUES ('T1', ?)").run(Date.now());
  enqueue(mine.db, { from: friendId, id: msg, thread: "T1", target: `${me}/kambing`, perms: null });
  raiseAsk(mine.db, friendId, msg, "Asks for work.");
  return `${friendId}:${msg}`;
};
const state = (msg = MSG) => getReview(mine.db, friendId, msg)?.state;
const wakes = () => mine.db.query("SELECT target FROM work WHERE kind = 'wake'").all();
const byPhone = () => listAudit(mine.db).filter((e) => e.action.startsWith("phone-"));

beforeEach(async () => {
  h.db = openDb();
  const relay = startRelay();
  closers.push(relay.close);
  mine = await makeDevice("laptop", relay.url, dirs);
  friend = await makeDevice("friend", relay.url, dirs);
  peersApiDeps.ctx = () => mine.ctx;
  peersApiDeps.managers = () => [{ id: "m1", label: "laptop · kambing", project: "app", status: "waiting" }, { id: "m2", label: "laptop · rusa", project: "app", status: "waiting" }];
  await joinLink(mine.ctx, mine.db, (await createInvite(friend.ctx, friend.db)).link);
  await pollOnce(friend.ctx, friend.db);
  me = (await ensureIdentity(mine.dir)).deviceId;
  friendId = (await ensureIdentity(friend.dir)).deviceId;
  const paired = await pair((await pairCode()).code, PHONE, "192.168.1.30");
  if (!paired.ok) throw new Error(paired.error);
  cookie = `${DEVICE_COOKIE}=${paired.token}`;
  phoneId = paired.device.id;
});
afterEach(() => {
  Object.assign(peersApiDeps, realDeps);
  for (const c of closers.splice(0)) c();
  cleanDirs(dirs);
  h.db.close();
});

describe("which verbs", () => {
  const MAY = ["post", "open", "name", "refresh", "invite", "cancel", "block", "unblock", "forward", "reject", "reject-block"];
  const MAY_NOT = ["join", "accept", "unlink", "hide", "perms", "mute", "redirect", "message", "message-settings"];
  const asPhone = (verb: string) => refusePeers(req("POST", `/api/peers/${verb}`, {}, { host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, cookie }), PORT, verb);

  test("every verb is either allowed by name or refused with a sentence", async () => {
    expect([...MAY, ...MAY_NOT].sort()).toEqual([...PEERS_VERBS, ...REVIEW_WRITE_VERBS].sort());
    const id = arrive();
    for (const verb of MAY_NOT) {
      const r = await send(verb, { id, device: friendId, to: `${me}/rusa`, link: "x", projects: ["app"], call: false, for: "1h", talk: false });
      expect([verb, r]).toMatchObject([verb, { status: 403, body: { code: "phone_not_allowed", error: "This works on your computer." } }]);
    }
    expect(state()).toBe("waiting");
    expect(getContact(mine.db, friendId)).toMatchObject({ blocked: false, perms: null });
    for (const verb of MAY) expect([verb, asPhone(verb)]).toEqual([verb, null]);
    expect([...PHONE_VERBS].sort()).toEqual([...MAY].sort());
  });

  test("a verb nobody listed is refused", () => expect(asPhone("brand-new")?.status).toBe(403));
});

describe("invite", () => {
  test("a friend's invite: default rights, works once, and the phone may cancel it", async () => {
    for (const body of [{}, { mine: false }]) {
      const r = await send("invite", body);
      expect(r).toMatchObject({ status: 200, body: { link: expect.stringMatching(/^cm-link:/) } });
    }
    const [a, b] = listOpenInvites(mine.db);
    expect([a!.trust, b!.trust]).toEqual(["contact", "contact"]);
    expect(await send("cancel", { invite: a!.id })).toMatchObject({ status: 200, body: { cancelled: a!.id } });
    const third = await makeDevice("third", mine.ctx.url!, dirs);
    await joinLink(third.ctx, third.db, (await send("invite", {})).body.link as string);
    await pollOnce(mine.ctx, mine.db);
    expect(getContact(mine.db, (await ensureIdentity(third.dir)).deviceId)).toMatchObject({ trust: "contact", perms: null, state: "active" });
  });

  test("anything else in the body is refused with a sentence and makes no invite", async () => {
    const wide = [
      { mine: true }, { mine: "true" }, { mine: 1 }, { mine: null }, { trust: "mine" }, { trust: "contact" }, { perms: { call: true } }, { directory: true }, { call: true }, { direct: true },
      { projects: ["app"] }, { deny: [] }, { node: "office" }, { via: "x" }, { mine: false, trust: "mine" }, { autoForward: true }, [], [{ mine: true }], "mine", null, 1,
    ];
    for (const body of wide) {
      const r = await send("invite", body);
      expect([body, r]).toMatchObject([body, { status: 403, body: { code: "phone_not_allowed", error: "From your phone you can only invite a friend. Anything else works on your computer." } }]);
    }
    expect(listOpenInvites(mine.db)).toEqual([]);
  });

  test("an invite for one of his own devices is not the phone's to cancel", async () => {
    await createInvite(mine.ctx, mine.db, "mine");
    const own = listOpenInvites(mine.db)[0]!.id;
    expect(await send("cancel", { invite: own })).toMatchObject({ status: 403, body: { code: "phone_not_allowed" } });
    expect(listOpenInvites(mine.db)).toHaveLength(1);
    expect((await send("cancel", { invite: "nope" })).status).toBe(404);
    mine.db.query("UPDATE invites SET expires_at = 1").run(); // over, but still his own to take away
    expect(await send("cancel", { invite: own })).toMatchObject({ status: 403, body: { code: "phone_not_allowed" } });
    expect(mine.db.query("SELECT id FROM invites").all()).toEqual([{ id: own }]);
  });
});

describe("block", () => {
  test("block and unblock do what they do on the computer, and the audit names the phone", async () => {
    arrive();
    expect((await send("block", { device: friendId })).status).toBe(200);
    expect(getContact(mine.db, friendId)?.blocked).toBe(true);
    expect(state()).toBe("rejected");
    expect((await send("unblock", { device: friendId })).status).toBe(200);
    expect(getContact(mine.db, friendId)?.blocked).toBe(false);
    expect(byPhone()).toMatchObject([
      { actor: "owner", action: "phone-unblock", device: friendId, detail: `by ${phoneId} ${PHONE}` }, { actor: "owner", action: "phone-block", device: friendId },
    ]);
  });
});

describe("his own devices", () => {
  test("a phone neither blocks nor unblocks one, however it is named; answering stays possible", async () => {
    const id = arrive();
    mine.db.query("UPDATE contacts SET trust = 'mine'").run();
    const no = { status: 403, body: { code: "phone_not_allowed", error: "This is one of your own devices. Block or unblock it on your computer." } };
    for (const device of [friendId, friendId.toLowerCase(), friendId.slice(0, 8), getContact(mine.db, friendId)!.name]) {
      for (const verb of ["block", "unblock"]) expect([verb, device, await send(verb, { device })]).toMatchObject([verb, device, no]);
    }
    expect(await send("reject-block", { id })).toMatchObject(no);
    expect(await send("reject", { id, block: true })).toMatchObject(no);
    expect([getContact(mine.db, friendId)?.blocked, state(), byPhone()]).toEqual([false, "waiting", []]);
    mine.db.query("UPDATE contacts SET blocked = 1").run(); // blocked on the computer: it stays so
    expect(await send("unblock", { device: friendId })).toMatchObject(no);
    expect(getContact(mine.db, friendId)?.blocked).toBe(true);
    mine.db.query("UPDATE contacts SET blocked = 0").run();
    expect((await send("reject", { id })).status).toBe(200);
  });

  test("the computer itself still may", async () => {
    mine.db.query("UPDATE contacts SET trust = 'mine'").run();
    expect((await call(req("POST", "/api/peers/block", { device: friendId }))).status).toBe(200);
  });
});

describe("answering a request", () => {
  test("Do it wakes the manager it was written to, once, whatever else the body says; the audit names the phone", async () => {
    const id = arrive();
    expect(await send("forward", { id, to: `${me}/rusa` })).toMatchObject({ status: 200, body: { delivered: true, item: { state: "forwarded", decidedBy: "owner", toHandle: null } } });
    expect(wakes()).toEqual([{ target: `${me}/kambing` }]);
    expect((await send("forward", { id })).status).toBe(409); // one yes, one time
    expect((await send("reject", { id })).status).toBe(409);
    expect(wakes()).toHaveLength(1);
    expect(byPhone()).toMatchObject([{ actor: "owner", action: "phone-forward", device: friendId, thread: "T1", msg: MSG, detail: `by ${phoneId} ${PHONE}` }]);
  });

  test("the computer's checks hold: a hidden project, an expired request and an unknown one", async () => {
    const id = arrive();
    mine.db.query("UPDATE contacts SET perms = ?").run(JSON.stringify({ deny: ["app"] }));
    expect((await send("forward", { id })).status).toBe(409);
    expect(state()).toBe("waiting");
    mine.db.query("UPDATE review SET state = 'expired'").run();
    expect((await send("forward", { id })).status).toBe(409);
    expect((await send("forward", { id: `${friendId}:MSG0000000000009` })).status).toBe(404);
    expect((await send("forward", {})).status).toBe(400);
    expect(byPhone()).toEqual([]);
    expect(wakes()).toEqual([]);
  });

  test("No turns one message away; No and Block also blocks", async () => {
    const [a, b] = [arrive(), arrive("MSG0000000000002")];
    expect((await send("reject", { id: a })).body).toMatchObject({ item: { state: "rejected" } });
    expect(getContact(mine.db, friendId)?.blocked).toBe(false);
    expect((await send("reject-block", { id: b })).status).toBe(200);
    expect(getContact(mine.db, friendId)?.blocked).toBe(true);
    expect(byPhone().map((e) => e.action)).toEqual(["phone-reject-block", "phone-reject"]);
  });

  test("a No that also blocks is recorded as one, whichever way it is asked for", async () => {
    expect((await send("reject", { id: arrive(), block: true })).status).toBe(200);
    expect(getContact(mine.db, friendId)?.blocked).toBe(true);
    expect(byPhone()).toMatchObject([{ action: "phone-reject-block", device: friendId, msg: MSG }]);
  });

  test("the block stands and is recorded also when the relay refuses it", async () => {
    const id = arrive();
    const refusing = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ error: "no" }, { status: 403 }) });
    closers.push(() => void refusing.stop(true));
    peersApiDeps.ctx = () => ({ ...mine.ctx, url: `http://127.0.0.1:${refusing.port}` });
    expect((await send("reject-block", { id })).status).toBeGreaterThanOrEqual(400);
    expect(getContact(mine.db, friendId)?.blocked).toBe(true);
    expect(byPhone()).toMatchObject([{ action: "phone-reject-block", msg: MSG }]);
  });

  test("the computer's own answer carries no phone", async () => {
    expect((await call(req("POST", "/api/peers/forward", { id: arrive() }))).status).toBe(200);
    expect(byPhone()).toEqual([]);
  });
});

describe("who is still refused", () => {
  const RIGHTS = ["invite", "cancel", "block", "unblock", "forward", "reject", "reject-block"];
  /** Tries every right with `how`; nothing may change. */
  const allRefused = async (how: Parameters<typeof send>[2], status: number) => {
    const id = arrive();
    for (const verb of RIGHTS) expect([verb, (await send(verb, verb === "invite" ? {} : { id, device: friendId, invite: "x" }, how)).status]).toEqual([verb, status]);
    expect(state()).toBe("waiting");
    expect(getContact(mine.db, friendId)?.blocked).toBe(false);
    expect(listOpenInvites(mine.db)).toEqual([]);
    expect(byPhone()).toEqual([]);
  };

  test("a device that was never paired", () => allRefused({ headers: { cookie: "" } }, 401));
  test("a friend's linked computer: its id is no pairing", () => allRefused({ headers: { cookie: `${DEVICE_COOKIE}=${friendId}` } }, 401));
  test("a removed phone", async () => { await revoke(phoneId); await allRefused({}, 401); });
  test("another origin", () => allRefused({ headers: { origin: "https://evil.example" } }, 403));
  test("another site's page in the same browser", () => allRefused({ headers: { "sec-fetch-site": "cross-site" } }, 403));
  test("a read-only dashboard", () => allRefused({ session: { ...LAN_SESSION, readOnly: true, token: null } }, 403));
  test("a phone without the page token", () => allRefused({ headers: { "x-cm-token": "x" } }, 403));

  test("an agent with the page token, also with the phone's cookie", async () => {
    const id = arrive();
    for (const verb of RIGHTS) {
      const r = req("POST", `/api/peers/${verb}`, { id, device: friendId, invite: "x" }, { host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, cookie, "x-cm-token": TOKEN });
      markActor(r, "manager:abc");
      expect([verb, (await call(r, LAN_SESSION, LAN)).status]).toEqual([verb, 403]);
    }
    expect(state()).toBe("waiting");
  });
});
