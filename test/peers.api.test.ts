import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { AUTO_TURN_LIMIT, type LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact } from "../src/peers/peers.contacts.ts";
import { buildDirectory, cacheDirectory } from "../src/peers/peers.directory.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { markActor } from "../src/server/access.guard.ts";
import { DEVICE_COOKIE, pair, pairCode } from "../src/server/devices.store.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";
import { call, h, LAN, LAN_SESSION, PORT, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice, startRelay, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T = { "x-cm-token": TOKEN };
const dirs: string[] = [];
const closers: (() => void)[] = [];
const realDeps = { ...peersApiDeps };
const managers: LocalManager[] = [{ id: "m1", label: "laptop-app", project: "app", status: "waiting", task: "ship it" }];
let mine: Device;
let other: Device;

/** The dashboard's device ("mine") linked with another one, which has one manager listed in its directory. */
async function linkedPair() {
  const relay = startRelay();
  closers.push(relay.close);
  mine = await makeDevice("laptop", relay.url, dirs);
  other = await makeDevice("phone", relay.url, dirs);
  peersApiDeps.ctx = () => mine.ctx;
  peersApiDeps.managers = () => managers;
  const { link } = await createInvite(other.ctx, other.db);
  await joinLink(mine.ctx, mine.db, link);
  await pollOnce(other.ctx, other.db);
  const otherId = (await ensureIdentity(other.dir)).deviceId;
  const otherMgrs: LocalManager[] = [{ id: "x", label: "phone-site", project: "site", status: "working", task: "<b>hi</b>" }];
  cacheDirectory(mine.db, otherId, buildDirectory(await ensureIdentity(other.dir), otherMgrs, false));
  return { otherId };
}

beforeEach(() => { h.db = openDb(); });
afterEach(() => {
  Object.assign(peersApiDeps, realDeps);
  for (const c of closers.splice(0)) c();
  cleanDirs(dirs);
  h.db.close();
});

const agent = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => { const r = req(method, path, body, headers); markActor(r, "manager:abc"); return r; };

describe("auth", () => {
  test("a read without the page token is 403, and an agent with the token is refused on reads and writes", async () => {
    await linkedPair();
    expect((await call(req("GET", "/api/peers"))).status).toBe(403);
    expect((await call(agent("GET", "/api/peers", undefined, T))).status).toBe(403);
    for (const verb of ["post", "open", "name", "hide", "block", "unblock", "unlink", "invite", "join", "refresh", "accept", "perms", "cancel"]) {
      expect((await call(agent("POST", `/api/peers/${verb}`, { device: "x", text: "x", name: "x", link: "x", thread: "x", handle: "x", projects: [] }))).status).toBe(403);
    }
    expect(getContact(mine.db, (await ensureIdentity(other.dir)).deviceId)?.blocked).toBe(false);
  });

  test("a write without the token is refused", async () => {
    await linkedPair();
    const r = new Request(req("POST", "/api/peers/block").url, { method: "POST", headers: { host: req("GET", "/").headers.get("host")!, "content-type": "application/json" }, body: "{}" });
    expect((await call(r)).status).toBe(403);
  });
});

describe("not the owner's computer", () => {
  test("a LAN device, a proxied request and a foreign https origin are refused and change nothing", async () => {
    const { otherId } = await linkedPair();
    const session = LAN_SESSION;
    // a device on the LAN holding the page token (a paired phone would also pass the access gate, but is not this computer)
    const lanRead = await call(req("GET", "/api/peers", undefined, { ...T, host: `${LAN}:${PORT}` }), session, LAN);
    expect(lanRead.status).toBeGreaterThanOrEqual(401);
    const lanWrite = await call(req("POST", "/api/peers/block", { device: otherId }, { host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}` }), session, LAN);
    expect(lanWrite.status).toBeGreaterThanOrEqual(401);
    const proxied = { "x-forwarded-for": "10.0.0.2" };
    expect((await call(req("GET", "/api/peers", undefined, { ...T, ...proxied }))).status).toBeGreaterThanOrEqual(401);
    expect((await call(req("POST", "/api/peers/block", { device: otherId }, proxied))).status).toBeGreaterThanOrEqual(401);
    const foreign = { origin: "https://evil.example", "sec-fetch-site": "cross-site" };
    expect((await call(req("GET", "/api/peers", undefined, { ...T, ...foreign }))).status).toBe(403);
    expect((await call(req("POST", "/api/peers/block", { device: otherId }, foreign))).status).toBe(403);
    expect((await call(req("POST", "/api/peers/post", { thread: "X", text: "x" }, foreign))).status).toBe(403);
    expect(getContact(mine.db, otherId)?.blocked).toBe(false);
  });
});

describe("the owner away from this computer", () => {
  const TUNNEL = "localhost:5858"; // test-only: the laptop's end of an ssh tunnel
  const lanHeaders = (cookie: string, extra: Record<string, string> = {}) => ({ host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, cookie, ...extra });

  test("a registered ssh tunnel reads and writes", async () => {
    const { otherId } = await linkedPair();
    const read = await call(req("GET", "/api/peers", undefined, { ...T, host: TUNNEL }));
    expect(read.status).toBe(200);
    expect(read.body.contacts).toHaveLength(1);
    const block = await call(req("POST", "/api/peers/block", { device: otherId }, { host: TUNNEL, origin: `http://${TUNNEL}` }));
    expect(block.status).toBe(200);
    expect(getContact(mine.db, otherId)?.blocked).toBe(true);
  });

  test("a paired device reads and chats, but invite, join, block, unblock, unlink and hide are phone_not_allowed", async () => {
    const { otherId } = await linkedPair();
    const { code } = await pairCode();
    const paired = await pair(code, "Phone", "192.168.1.30");
    if (!paired.ok) throw new Error(paired.error);
    const cookie = `${DEVICE_COOKIE}=${paired.token}`;
    const lan = (method: string, path: string, body?: unknown) => call(req(method, path, body, lanHeaders(cookie, method === "GET" ? T : {})), LAN_SESSION, LAN);
    expect((await lan("GET", "/api/peers")).status).toBe(200);
    expect((await lan("GET", "/api/peers/threads")).status).toBe(200);
    expect((await lan("POST", "/api/peers/refresh")).status).not.toBe(403);
    for (const verb of ["invite", "join", "block", "unblock", "unlink", "hide", "accept", "perms", "cancel"]) {
      const r = await lan("POST", `/api/peers/${verb}`, { device: otherId, link: "x", projects: [], invite: "x", call: true });
      expect(r).toMatchObject({ status: 403, body: { code: "phone_not_allowed", error: "Inviting and unlinking work on your computer for now." } });
    }
    expect(getContact(mine.db, otherId)).toMatchObject({ blocked: false });
  });

  test("a LAN device without the pairing cookie is refused, and a paired cookie does not open the agent door", async () => {
    await linkedPair();
    expect((await call(req("GET", "/api/peers", undefined, { ...T, host: `${LAN}:${PORT}` }), LAN_SESSION, LAN)).status).toBeGreaterThanOrEqual(401);
    const { code } = await pairCode();
    const paired = await pair(code, "Phone", "192.168.1.30");
    if (!paired.ok) throw new Error(paired.error);
    const a = agent("GET", "/api/peers", undefined, { ...T, host: `${LAN}:${PORT}`, cookie: `${DEVICE_COOKIE}=${paired.token}` });
    expect((await call(a, LAN_SESSION, LAN)).status).toBe(403);
  });
});

describe("contacts", () => {
  test("a fresh device shows itself and no contacts", async () => {
    const relay = startRelay();
    closers.push(relay.close);
    mine = await makeDevice("laptop", relay.url, dirs);
    peersApiDeps.ctx = () => mine.ctx;
    peersApiDeps.managers = () => managers;
    const r = await call(req("GET", "/api/peers", undefined, T));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ untrusted: true, me: { name: "laptop", hidden: [], projects: [{ project: "app" }] }, contacts: [] });
  });

  test("a linked device lists with trust, tag, projects and managers; text stays a plain string", async () => {
    const { otherId } = await linkedPair();
    const r = await call(req("GET", "/api/peers", undefined, T));
    const c = (r.body.contacts as Record<string, unknown>[])[0]!;
    expect(c).toMatchObject({ deviceId: otherId, tag: otherId.slice(0, 4), name: "phone", trust: "contact", blocked: false, online: true }); // the cached directory just stamped lastSeen
    expect(c.projects).toMatchObject([{ project: "site", managers: [{ status: "working", task: "<b>hi</b>" }] }]);
  });

  test("a friend request lists as pending with its invite; accept, perms and cancel act on it", async () => {
    const relay = startRelay();
    closers.push(relay.close);
    mine = await makeDevice("laptop", relay.url, dirs);
    other = await makeDevice("phone", relay.url, dirs);
    peersApiDeps.ctx = () => mine.ctx;
    peersApiDeps.managers = () => managers;
    const open = (await call(req("POST", "/api/peers/invite", {}))).body as { expiresAt: number };
    const listed = (await call(req("GET", "/api/peers", undefined, T))).body as { invites: { id: string; trust: string; expiresAt: number }[] };
    expect(listed.invites).toMatchObject([{ trust: "contact", expiresAt: open.expiresAt }]);
    expect(JSON.stringify(listed.invites)).not.toContain("secret");
    expect((await call(req("POST", "/api/peers/cancel", {}))).status).toBe(400);
    expect((await call(req("POST", "/api/peers/cancel", { invite: listed.invites[0]!.id }))).body).toEqual({ cancelled: listed.invites[0]!.id });
    expect((await call(req("POST", "/api/peers/cancel", { invite: listed.invites[0]!.id }))).status).toBe(404);
    expect(((await call(req("GET", "/api/peers", undefined, T))).body as { invites: unknown[] }).invites).toEqual([]);

    await joinLink(other.ctx, other.db, (await createInvite(mine.ctx, mine.db)).link);
    // the friend side is `other`; mine plays the inviter here, so it learns of the join by polling
    const otherId = (await ensureIdentity(other.dir)).deviceId;
    await pollOnce(mine.ctx, mine.db);
    const c = ((await call(req("GET", "/api/peers", undefined, T))).body.contacts as Record<string, unknown>[])[0]!;
    expect(c).toMatchObject({ deviceId: otherId, state: "pending", via: null, online: false, perms: { directory: false, call: false, projects: [] } });
    expect((await call(req("POST", "/api/peers/perms", { device: otherId }))).status).toBe(400); // nothing to change
    expect((await call(req("POST", "/api/peers/perms", { device: otherId, call: "yes" }))).status).toBe(400);
    expect((await call(req("POST", "/api/peers/perms", { device: otherId, projects: [1] }))).status).toBe(400);
    const set = await call(req("POST", "/api/peers/perms", { device: otherId, directory: true, projects: ["app"] }));
    expect(set.body).toMatchObject({ contact: { deviceId: otherId, perms: { directory: true, call: false, projects: ["app"] } } });
    expect((await call(req("POST", "/api/peers/perms", { device: otherId, call: true }))).body).toMatchObject({ contact: { perms: { directory: true, call: true, projects: ["app"] } } });
    expect((await call(req("POST", "/api/peers/accept", { device: otherId }))).body).toMatchObject({ contact: { deviceId: otherId, state: "active" } });
    expect((await call(req("POST", "/api/peers/accept", { device: otherId }))).status).toBe(409);
    expect(getContact(mine.db, otherId)).toMatchObject({ state: "active", perms: { directory: true, call: true, projects: ["app"] } });
  });

  test("block, unblock and unlink change the contact; a missing device is 400", async () => {
    const { otherId } = await linkedPair();
    expect((await call(req("POST", "/api/peers/block", {}))).status).toBe(400);
    expect((await call(req("POST", "/api/peers/block", { device: otherId }))).status).toBe(200);
    expect(getContact(mine.db, otherId)?.blocked).toBe(true);
    expect((await call(req("POST", "/api/peers/unblock", { device: otherId }))).status).toBe(200);
    expect(getContact(mine.db, otherId)?.blocked).toBe(false);
    expect((await call(req("POST", "/api/peers/unlink", { device: otherId }))).status).toBe(200);
    expect(getContact(mine.db, otherId)).toBeNull();
    expect((await call(req("POST", "/api/peers/unlink", { device: "nobody-here" }))).status).toBe(404);
  });

  test("rename, hide a project, invite and join work through the same code as the CLI", async () => {
    const relay = startRelay();
    closers.push(relay.close);
    mine = await makeDevice("laptop", relay.url, dirs);
    other = await makeDevice("phone", relay.url, dirs);
    peersApiDeps.ctx = () => mine.ctx;
    peersApiDeps.managers = () => managers;
    expect((await call(req("POST", "/api/peers/name", { name: "  " }))).status).toBe(400);
    expect((await call(req("POST", "/api/peers/name", { name: "desk" }))).body).toEqual({ name: "desk" });
    expect((await call(req("POST", "/api/peers/hide", { projects: ["app"] }))).body).toEqual({ hidden: ["app"] });
    expect((await call(req("POST", "/api/peers/hide", { projects: "app" }))).status).toBe(400);
    const made = await createInvite(other.ctx, other.db, "mine");
    const joined = await call(req("POST", "/api/peers/join", { link: made.link, mine: true })); // the owner's own flag, not the card's claim
    expect(joined).toMatchObject({ status: 200, body: { contact: { name: "phone", trust: "mine" } } });
    const invite = await call(req("POST", "/api/peers/invite", { mine: true }));
    expect(invite.body.link).toMatch(/^cm-link:/);
    expect((await call(req("POST", "/api/peers/join", { link: "nonsense" }))).status).toBe(400);
  });
});

describe("threads", () => {
  test("Call opens a thread as the owner; its message reads back with the owner label and is not HTML", async () => {
    const { otherId } = await linkedPair();
    const handle = `${otherId}/phone-site`;
    const opened = await call(req("POST", "/api/peers/open", { handle, text: "<img src=x onerror=alert(1)> hello", title: "Q" }));
    expect(opened.status).toBe(201);
    const id = opened.body.thread as string;
    const list = await call(req("GET", "/api/peers/threads", undefined, T));
    expect(list.body.threads).toEqual([{ id, title: "Q", members: 2, paused: false, unread: 0 }]);
    const view = await call(req("GET", `/api/peers/threads/${id}`, undefined, T));
    expect(view.body).toMatchObject({ untrusted: true, thread: { id, title: "Q" }, messages: [{ mine: true, label: "this device's owner", text: "<img src=x onerror=alert(1)> hello" }] });
    expect((await call(req("GET", "/api/peers/threads/NOPE", undefined, T))).status).toBe(404);
  });

  test("the owner's post resumes a paused thread (loop guard reset)", async () => {
    const { otherId } = await linkedPair();
    const id = (await call(req("POST", "/api/peers/open", { handle: `${otherId}/phone-site`, text: "start" }))).body.thread as string;
    mine.db.query("UPDATE threads SET auto_turns = ?, needs_owner_at = 5 WHERE id = ?").run(AUTO_TURN_LIMIT, id);
    const paused = await call(req("GET", `/api/peers/threads/${id}`, undefined, T));
    expect(paused.body).toMatchObject({ thread: { paused: true } });
    expect((await call(req("POST", "/api/peers/post", { thread: id, text: "carry on" }))).status).toBe(200);
    expect(mine.db.query("SELECT auto_turns, needs_owner_at FROM threads WHERE id = ?").get(id)).toEqual({ auto_turns: 0, needs_owner_at: null });
    expect((await call(req("POST", "/api/peers/post", { thread: id, text: "" }))).status).toBe(400);
    expect((await call(req("POST", "/api/peers/post", { thread: "SHORT", text: "x" }))).status).toBe(404);
  });
});
