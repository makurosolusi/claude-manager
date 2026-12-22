import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { HostDownError } from "../src/host/host.client.ts";
import { deleteContact, setBlocked } from "../src/peers/peers.contacts.ts";
import { forgetKeys, peopleDir } from "../src/people/people.db.ts";
import { filesDir } from "../src/people/people.files.ts";
import { outQueue } from "../src/people/people.out.ts";
import { TEXT_MAX_CHARS } from "../src/people/people.types.ts";
import { isWriteRoute } from "../src/server/api.routes.ts";
import { permissionTarget } from "../src/server/browser.permissions.api.ts";
import type { PermissionWatch } from "../src/server/browser.permissions.ts";
import { pair, pairCode } from "../src/server/devices.store.ts";
import { peopleApiDeps } from "../src/server/people.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { LOOP } from "./managers.api.fixture.ts";
import { arrive, ask, BASE, BUDI, link, NABILA, people, peers, PHONE_IP, PNG, refused, seen, send, STRANGER, upload, usePeopleApi, type Opts } from "./people.api.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The routes of the private chat between people: who may use them, and reading and writing. Files: people.api.files.test.ts.

useTempHome();
usePeopleApi();
const realKick = peopleApiDeps.kick;

const caps = (device: string, list: string[]) => people((db) => db.query("INSERT INTO hello (device, own_at, peer_at, fresh_at, caps) VALUES (?, 1, 1, 1, ?)").run(device, JSON.stringify(list)));
const FILE = "0".repeat(32);
/** Every route, with a body it would accept. */
const ROUTES: [string, string, Opts?][] = [
  ["GET", ""], ["GET", `/${NABILA}`], ["GET", `/files/${FILE}`],
  ["POST", "/files", { raw: PNG }], ["POST", `/${NABILA}/send`, { json: { text: "hi" } }], ["POST", `/${NABILA}/read`, { json: { upTo: 1 } }],
  ["PATCH", `/${NABILA}`, { json: { muted: true } }], ["PATCH", "/settings", { json: { receipts: false } }],
  ["DELETE", `/${NABILA}`], ["DELETE", `/${NABILA}/messages/x?mine=1`],
];
const each = async (o: Opts) => {
  const out = [];
  for (const [method, path, own] of ROUTES) {
    const r = await ask(method, path, { ...own, ...o });
    out.push([method, path, ...refused(r), r.res.headers.get("cache-control")]);
  }
  return out;
};
const all = (status: number, code?: string) => ROUTES.map(([method, path]) => [method, path, status, code, "no-store"]);

describe("who may use it", () => {
  test("an agent is refused on every route, before a body is read or a database is opened", async () => {
    expect(await each({ agent: true })).toEqual(all(403, "agent"));
    expect(existsSync(peopleDir())).toBe(false);
    let pulled = false;
    const raw = new ReadableStream({ pull(c) { pulled = true; c.close(); } }, { highWaterMark: 0 });
    expect(refused(await ask("POST", "/files", { raw, agent: true }))).toEqual([403, "agent"]);
    expect(pulled).toBe(false);
  });

  test("while an agent's browser shows this dashboard, or that is unknown, every route is refused", async () => {
    for (const sure of [true, false]) {
      permissionTarget.watch = { agentShowing: async () => ({ id: "b-1", sure }) } as unknown as PermissionWatch;
      expect(await each({})).toEqual(all(409, "agent"));
    }
    expect((await ask("GET", "")).body.error).toContain("chats stay hidden");
    expect(existsSync(peopleDir())).toBe(false);
  });

  test("a check that breaks refuses too, and nothing of the reason is shown", async () => {
    const log = spyOn(console, "error").mockImplementation(() => undefined);
    permissionTarget.watch = { agentShowing: async () => { throw new Error("socket closed"); } } as unknown as PermissionWatch;
    const r = await ask("GET", "");
    expect([r.status, r.body.error, log.mock.calls.length]).toEqual([500, "The chat could not be opened or saved on this computer. Try again.", 1]);
    log.mockRestore();
    expect(existsSync(peopleDir())).toBe(false);
  });

  test("privacy mode answers 403 on every route", async () => {
    setPrivacy(true);
    expect(await each({})).toEqual(all(403, "privacy"));
    expect((await ask("GET", "")).body.error).toBe("Chat is hidden in privacy mode.");
  });

  test("page token, origin, site and read-only are checked on every route", async () => {
    expect(await each({ headers: { "x-cm-token": "no" } })).toEqual(all(403));
    expect(await each({ headers: { "sec-fetch-site": "cross-site" } })).toEqual(all(403));
    expect(await each({ session: { ...LOOP, readOnly: true, token: null } })).toEqual(all(403));
    for (const [method, path, own] of ROUTES.filter(([m]) => m !== "GET")) expect([method, path, (await ask(method, path, { ...own, headers: { origin: "http://evil.example" } })).status]).toEqual([method, path, 403]);
    expect(existsSync(peopleDir())).toBe(false);
  });

  test("a paired device of the owner uses it like the computer, an unpaired one gets nothing", async () => {
    const paired = await pair((await pairCode()).code, "Phone", PHONE_IP);
    if (!paired.ok) throw new Error(paired.error);
    expect((await ask("POST", `/${NABILA}/send`, { json: { text: "from my phone" }, lan: paired.token })).status).toBe(200);
    expect((await ask("GET", `/${NABILA}`, { lan: paired.token })).body.messages[0].text).toBe("from my phone");
    expect((await ask("GET", "", { lan: "wrong" })).status).toBe(401);
  });

  test("the route table knows the writes and nothing else", async () => {
    for (const [m, p] of ROUTES) expect([m, p, isWriteRoute(m, `${BASE}${p.split("?")[0]}`)]).toEqual([m, p, m !== "GET"]);
    for (const [m, p] of [["POST", ""], ["PUT", "/files"], ["POST", `/${NABILA}`], ["DELETE", `/files/${FILE}`],["HEAD", `/files/${FILE}`]] as const) expect([m, p, isWriteRoute(m, BASE + p)]).toEqual([m, p, false]);
    for (const [m, p] of [["GET", "/files"], ["GET", "/settings"], ["GET", `/${STRANGER}`], ["DELETE", "/files"], ["PATCH", "/files"], ["GET", `/${NABILA}/messages/x`]] as const) expect([m, p, (await ask(m, p, m === "PATCH" ? { json: {} } : {})).status]).toEqual([m, p, 404]);
  });
});

describe("reading and writing", () => {
  test("the list: newest chat first, then contacts by name; muted chats do not count", async () => {
    link(BUDI, "Budi", { lastSeen: 5 });
    link(STRANGER, "Not accepted", { state: "pending" });
    arrive(NABILA, "m1", "hello");
    const { status, body, res } = await ask("GET", "");
    expect([status, res.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(body).toMatchObject({ unread: 1, settings: { receipts: true }, chats: [{ device: NABILA, name: "Nabila", link: "linked", online: true, unread: 1, last: { text: "hello" } }, { device: BUDI, online: false, lastSeen: 5, last: null }] });
    expect(body.chats).toHaveLength(2);
    expect((await ask("PATCH", `/${NABILA}`, { json: { nickname: " Bila ", muted: true, keep: 7 } })).body.chat).toMatchObject({ nickname: "Bila", muted: true, keep: 7 });
    expect((await ask("GET", "")).body.unread).toBe(0);
    for (const json of [{ keep: 3 }, { nickname: 1 }, []]) expect(refused(await ask("PATCH", `/${NABILA}`, { json }))).toEqual([400, "bad-request"]);
  });

  test("a sent message is stored, queued and answered at once, and the sender is woken", async () => {
    arrive(NABILA, "m1", "lunch?");
    const { status, body } = await send(NABILA, { text: "yes", re: { id: "m1", mine: false } });
    expect(status).toBe(200);
    expect(body.message).toMatchObject({ mine: true, text: "yes", state: "waiting", quote: { id: "m1", text: "lunch?" } });
    expect(seen.kicks).toBe(1);
    expect(people((db) => outQueue(db, NABILA)).map((o) => o.id)).toEqual([body.message.id]);
    expect((await ask("GET", `/${NABILA}`)).body).toMatchObject({ chat: { ready: "waiting" }, more: false, firstUnread: 1, messages: [{ text: "lunch?" }, { text: "yes" }] });
  });

  test("a failed message is sent again; one that did not fail is not", async () => {
    const { id } = (await send(NABILA, { text: "a" })).body.message;
    expect(refused(await send(NABILA, { retry: id }))).toEqual([404, "no-message"]);
    people((db) => db.run("DELETE FROM out") && db.run("UPDATE messages SET state = 'failed'"));
    expect((await send(NABILA, { retry: id })).body.message).toMatchObject({ id, state: "waiting" });
  });

  test("a sender that is not running does not fail the send", async () => {
    peopleApiDeps.kick = async () => { throw new Error("host down"); };
    const log = spyOn(console, "error").mockImplementation(() => undefined);
    expect((await send(NABILA, { text: "a" })).status).toBe(200);
    expect(log.mock.calls).toEqual([["people chat: wake the sender: host down"]]);
    peopleApiDeps.kick = realKick; // no host runs in this home: normal, so not a word
    expect((await send(NABILA, { text: "b" })).status).toBe(200);
    await expect(realKick()).rejects.toBeInstanceOf(HostDownError);
    expect(log.mock.calls).toHaveLength(1);
    peopleApiDeps.kick = () => new Promise(() => {}); // one that hangs does not hold the answer
    expect((await send(NABILA, { text: "c" })).status).toBe(200);
    log.mockRestore();
  });

  test("what cannot be sent says why", async () => {
    const cases: [object | string, number, string][] = [
      [{ text: "  " }, 400, "empty"], [{ text: "x".repeat(TEXT_MAX_CHARS + 1) }, 400, "too-long"], [{ text: "x".repeat(200_000) }, 413, "too-long"],
      [{ text: "", file: FILE }, 404, "no-file"], [{ text: "a", re: { id: "zz", mine: true } }, 404, "no-message"], [{}, 400, "bad-request"], ["text", 400, "bad-request"], [[], 400, "bad-request"],
    ];
    for (const [json, status, code] of cases) expect([String(code), ...refused(await send(NABILA, json as object))]).toEqual([code, status, code]);
    expect(refused(await send(STRANGER, { text: "a" }))).toEqual([404, "no-chat"]);
    expect((await ask("GET", `/${NABILA}`)).body.messages).toEqual([]);
    expect(seen.kicks).toBe(0);
  });

  test("what their side does not take is refused; before their hello it waits", async () => {
    const { file } = (await upload("a.png")).body;
    caps(NABILA, ["text"]);
    const r = await send(NABILA, { text: "", file: file.id });
    expect([...refused(r), r.body.error]).toEqual([409, "no-cap", "Nabila's claude-manager is too old for files. Ask them to update it."]);
    expect((await send(NABILA, { text: "a" })).status).toBe(200);
  });

  test("a page of messages, and read up to one", async () => {
    for (let i = 1; i <= 5; i++) arrive(NABILA, `m${i}`, `t${i}`);
    const page = (await ask("GET", `/${NABILA}?limit=2`)).body;
    expect([page.messages.map((m: any) => m.text), page.more]).toEqual([["t4", "t5"], true]);
    expect((await ask("GET", `/${NABILA}?limit=2&before=${page.messages[0].seq}`)).body.messages.map((m: any) => m.text)).toEqual(["t2", "t3"]);
    for (const q of ["limit=x", "before=-1", "before="]) expect([q, ...refused(await ask("GET", `/${NABILA}?${q}`))]).toEqual([q, 400, "bad-request"]);
    expect((await ask("POST", `/${NABILA}/read`, { json: { upTo: page.messages[0].seq } })).body).toEqual({ unread: 1 });
    expect(seen.kicks).toBe(1);
    for (const json of [{}, { upTo: "4" }, { upTo: 1.5 }, null]) expect(refused(await ask("POST", `/${NABILA}/read`, { json }))).toEqual([400, "bad-request"]);
  });

  test("settings", async () => {
    expect((await ask("PATCH", "/settings", { json: { receipts: false } })).body).toEqual({ settings: { receipts: false } });
    expect((await ask("GET", "")).body.settings).toEqual({ receipts: false });
    for (const json of [{ receipts: "no" }, "x", null]) expect(refused(await ask("PATCH", "/settings", { json }))).toEqual([400, "bad-request"]);
  });

  test("delete one message, then the chat; the sender is woken to tell them", async () => {
    arrive(NABILA, "m1", "theirs");
    const { id } = (await send(NABILA, { text: "mine" })).body.message;
    expect(refused(await ask("DELETE", `/${NABILA}/messages/${id}`))).toEqual([400, "bad-request"]);
    expect(refused(await ask("DELETE", `/${NABILA}/messages/${id}?mine=1&both=yes`))).toEqual([400, "bad-request"]);
    seen.kicks = 0;
    expect((await ask("DELETE", `/${NABILA}/messages/${id}?mine=1&both=1`)).body).toEqual({ ok: true, both: true });
    expect(seen.kicks).toBe(1);
    expect(people((db) => outQueue(db, NABILA)).map((o) => o.body)).toEqual([JSON.stringify({ t: "delete", id })]);
    expect((await ask("DELETE", `/${NABILA}/messages/m1?mine=0&both=1`)).body).toEqual({ ok: true, both: false });
    expect(refused(await ask("DELETE", `/${NABILA}/messages/m1?mine=0`))).toEqual([404, "no-message"]);
    expect((await ask("GET", `/${NABILA}`)).body.messages.map((m: any) => [m.kind, m.text])).toEqual([["deleted", ""], ["deleted", ""]]);
    expect((await ask("DELETE", `/${NABILA}`)).body).toEqual({ ok: true, both: false });
    expect((await ask("GET", `/${NABILA}`)).body.messages).toEqual([]);
  });
});

describe("what the page asks for", () => {
  test("without `both` an own message goes here only: nothing tells the other side", async () => {
    for (const q of ["mine=1", "mine=1&both=0"]) {
      const { id } = (await send(NABILA, { text: "mine" })).body.message;
      expect((await ask("DELETE", `/${NABILA}/messages/${id}?${q}`)).body).toEqual({ ok: true, both: false });
      expect(people((db) => outQueue(db, NABILA))).toEqual([]);
    }
  });

  test("a message sent twice with one key is stored and sent once, also with its file", async () => {
    const { file } = (await upload("a.png")).body;
    const key = "k_3-".repeat(16);
    const first = await send(NABILA, { text: "a", key, file: file.id });
    expect((await send(NABILA, { text: "a", key, file: file.id })).body).toEqual(first.body);
    expect(people((db) => outQueue(db, NABILA))).toHaveLength(1);
    for (const bad of ["short", `${key}x`, "with space", 12345678, null, ""]) expect([bad, ...refused(await send(NABILA, { text: "a", key: bad }))]).toEqual([bad, 400, "bad-request"]);
  });
});

test("an own message deleted here or for both is really gone: its row holds no text, its file no bytes, nothing of it is sent", async () => {
  for (const both of [0, 1]) {
    const { file } = (await upload("a.png")).body;
    const { id } = (await send(NABILA, { text: "to be gone", file: file.id })).body.message;
    expect((await ask("DELETE", `/${NABILA}/messages/${id}?mine=1&both=${both}`)).body).toEqual({ ok: true, both: both === 1 });
    expect(people((db) => db.query("SELECT text, file, gone FROM messages WHERE id = ?").get(id))).toEqual({ text: "", file: null, gone: 1 });
    expect(refused(await ask("GET", `/files/${file.id}`))).toEqual([404, "no-file"]);
    expect(existsSync(join(filesDir(), file.id))).toBe(false);
    expect(people((db) => outQueue(db, NABILA)).filter((o) => o.kind === "msg")).toEqual([]);
  }
});

describe("a device that is blocked or not linked any more", () => {
  test("blocked: nothing goes out, the rest stays", async () => {
    peers((db) => setBlocked(db, NABILA, true));
    const r = await send(NABILA, { text: "a" });
    expect([...refused(r), r.body.error]).toEqual([409, "blocked", "You blocked Nabila. Unblock them to write again."]);
    expect((await ask("GET", "")).body.chats[0]).toMatchObject({ link: "blocked", online: false });
  });

  test("unlinked: old messages can be read and deleted; nothing else", async () => {
    const { id } = (await send(NABILA, { text: "old one" })).body.message;
    arrive(NABILA, "m1", "old two");
    peers((db) => deleteContact(db, NABILA));
    const r = await send(NABILA, { text: "a" });
    expect([...refused(r), r.body.error]).toEqual([409, "unlinked", "You are no longer connected to Nabila. Old messages stay here."]);
    expect(refused(await send(NABILA, { retry: id }))).toEqual([409, "unlinked"]);
    expect(refused(await ask("PATCH", `/${NABILA}`, { json: { muted: true } }))).toEqual([409, "unlinked"]);
    expect((await ask("GET", `/${NABILA}`)).body).toMatchObject({ chat: { name: "Nabila", link: "unlinked", online: false }, messages: [{ text: "old one" }, { text: "old two" }] });
    expect((await ask("POST", `/${NABILA}/read`, { json: { upTo: 99 } })).body).toEqual({ unread: 0 });
    expect((await ask("DELETE", `/${NABILA}/messages/${id}?mine=1&both=1`)).body).toEqual({ ok: true, both: false });
    expect(people((db) => outQueue(db, NABILA))).toEqual([]);
    expect((await ask("DELETE", `/${NABILA}`)).status).toBe(200);
    expect(refused(await ask("GET", `/${NABILA}`))).toEqual([404, "no-chat"]);
  });

  test("deleting old messages of an unlinked device, and the host forgetting its keys, keep the time of their last hello", async () => {
    caps(NABILA, ["text"]);
    arrive(NABILA, "m1", "old");
    const theirHello = () => people((db) => db.query("SELECT peer_at, caps FROM hello WHERE device = ?").get(NABILA));
    const before = theirHello();
    peers((db) => deleteContact(db, NABILA));
    expect((await ask("DELETE", `/${NABILA}/messages/m1?mine=0`)).status).toBe(200);
    expect((await ask("DELETE", `/${NABILA}`)).status).toBe(200);
    expect(theirHello()).toEqual(before);
    people((db) => forgetKeys(db, NABILA, Date.now()));
    expect(theirHello()).toEqual({ peer_at: 1, caps: null });
  });

  test("a contact the owner has not accepted yet cannot be written to", async () => {
    link(BUDI, "Budi", { state: "pending" });
    expect(refused(await send(BUDI, { text: "a" }))).toEqual([404, "no-chat"]);
    arrive(BUDI, "m1", "from before");
    expect(refused(await send(BUDI, { text: "a" }))).toEqual([409, "unlinked"]);
    expect((await ask("GET", `/${BUDI}`)).body.chat.name).toBe("Budi");
  });
});
