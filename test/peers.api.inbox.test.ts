import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { AUTO_TURN_LIMIT, AUTO_TURN_SLOW, DAY_TURNS, LOOP_GAP_MS, type LocalManager } from "../src/peers/peers.chat.types.ts";
import { countTurn } from "../src/peers/peers.pace.ts";
import { managerSender, openAndSend, postMessage } from "../src/peers/peers.chat.ts";
import { buildDirectory, cacheDirectory } from "../src/peers/peers.directory.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { DAY_MS, raiseAsk, setDesk } from "../src/peers/peers.review.ts";
import { heardNow } from "../src/peers/peers.early.ts";
import { markActor } from "../src/server/access.guard.ts";
import { DEVICE_COOKIE, pair, pairCode } from "../src/server/devices.store.ts";
import { peersApiDeps } from "../src/server/peers.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { call, h, LAN, LAN_SESSION, PORT, req, TOKEN } from "./managers.api.fixture.ts";
import { cleanDirs, makeDevice, startRelay, type Device } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const T = { "x-cm-token": TOKEN };
const dirs: string[] = [];
const closers: (() => void)[] = [];
const realDeps = { ...peersApiDeps };
const managers: LocalManager[] = [
  { id: "m1", label: "laptop-app", call: "baru", animal: "baru", project: "app", status: "waiting" },
  { id: "m2", label: "laptop-web", call: "kambing", animal: "kambing", project: "web", status: "waiting" },
];
const theirs: LocalManager = { id: "x", label: "phone-site", call: "peacock", animal: "peacock", project: "site", status: "waiting" };
let mine: Device;
let other: Device;

async function linkedPair() {
  const relay = startRelay();
  closers.push(relay.close);
  mine = await makeDevice("laptop", relay.url, dirs);
  other = await makeDevice("office-nabila", relay.url, dirs);
  peersApiDeps.ctx = () => mine.ctx;
  peersApiDeps.managers = () => managers;
  await joinLink(mine.ctx, mine.db, (await createInvite(other.ctx, other.db)).link);
  await pollOnce(other.ctx, other.db);
  const me = await ensureIdentity(mine.dir);
  const them = await ensureIdentity(other.dir);
  heardNow(mine.db, them.deviceId); // its host has answered: messages go straight out
  cacheDirectory(mine.db, them.deviceId, buildDirectory(them, [theirs], false));
  return { me, them, otherId: them.deviceId };
}

/** Our manager asks theirs (with `owner`, the owner then asks too) and their manager answers; returns the thread. */
async function askAndAnswer(answer = "the answer", owner = false) {
  const ids = await linkedPair();
  const handle = `${ids.otherId}/phone-site`;
  const thread = (await openAndSend(mine.ctx, mine.db, managers, managerSender(ids.me, managers[0]!), [handle], "which port?", "Q")).thread.id;
  if (owner) await call(req("POST", "/api/peers/post", { thread, text: "and which host?" }));
  await pollOnce(other.ctx, other.db);
  await postMessage(other.ctx, other.db, thread, managerSender(ids.them, theirs), answer);
  await pollOnce(mine.ctx, mine.db);
  mine.db.query("UPDATE work SET done = 1 WHERE kind = 'desk'").run(); // no desk runs here: nothing is left queued
  const msgId = (mine.db.query("SELECT id FROM messages WHERE from_device = ?").get(ids.otherId) as { id: string }).id;
  return { ...ids, thread, msgId, ref: `${ids.otherId}:${msgId}` };
}

const list = async () => (await call(req("GET", "/api/peers/threads", undefined, T))).body.threads as any[];
const view = async (id: string) => (await call(req("GET", `/api/peers/threads/${id}`, undefined, T))).body.messages as any[];
const peacock = { name: "Peacock", animal: "peacock", device: "office-nabila", project: "site" };
const baru = { name: "Baru", animal: "baru", device: "laptop", project: "app" };

beforeEach(() => { h.db = openDb(); });
afterEach(() => {
  Object.assign(peersApiDeps, realDeps);
  setPrivacy(false);
  for (const c of closers.splice(0)) c();
  cleanDirs(dirs);
  h.db.close();
});

describe("threads list", () => {
  test("a friend thread carries kind, people named for humans, the last message and what waits", async () => {
    const { thread } = await askAndAnswer();
    const [t] = await list();
    expect(t).toMatchObject({ id: thread, members: 2, kind: "friend", people: [peacock], last: { text: "the answer", who: peacock, mine: false, auto: false }, waiting: 1, desk: null });
    expect(JSON.stringify([t.people, t.last])).not.toContain("linked device");
  });

  test("local managers make a local thread, their names as people", async () => {
    const { me } = await linkedPair();
    await openAndSend(mine.ctx, mine.db, managers, managerSender(me, managers[0]!), [`${me.deviceId}/laptop-web`], "merged and installed", "M");
    const [t] = await list();
    expect(t).toMatchObject({ kind: "local", people: [baru, { name: "Kambing", animal: "kambing", device: "laptop", project: "web" }], last: { text: "merged and installed", who: baru, mine: true }, waiting: 0 });
    expect(t.pair).toBe("baru ⇄ kambing"); // the managers' own names, as the sidebar says them (T-1053 X18)
  });

  test("the owner's own message is by You, and an own device makes a mine thread", async () => {
    const { otherId } = await linkedPair();
    mine.db.query("UPDATE contacts SET trust = 'mine' WHERE device_id = ?").run(otherId);
    await call(req("POST", "/api/peers/open", { handle: `${otherId}/phone-site`, text: "ok, go on" }));
    expect((await list())[0]).toMatchObject({ kind: "mine", last: { text: "ok, go on", who: { name: "You" }, mine: true, auto: false } });
  });

  test("a long preview is cut to 140 characters and paths are masked in privacy mode before the cut", async () => {
    const path = join(homedir(), "secret-project", "a.ts");
    await askAndAnswer(`see ${path} ${"x".repeat(300)}`);
    expect((await list())[0].last.text).toHaveLength(140);
    setPrivacy(true);
    const masked = (await list())[0].last.text as string;
    expect(masked.length).toBeLessThanOrEqual(140);
    expect(masked).not.toContain("secret-project");
    expect(masked).not.toContain(homedir());
  });

  test("desk says running while a reply is being written, then how it went", async () => {
    const { otherId, msgId } = await askAndAnswer();
    setDesk(mine.db, otherId, msgId, "running");
    expect((await list())[0].desk).toBe("running");
    setDesk(mine.db, otherId, msgId, "failed");
    expect((await list())[0].desk).toBe("failed");
  });

  test("while the manager itself answers it is running too, then manager; an answer it got needs no tap", async () => {
    const { otherId, msgId, thread } = await askAndAnswer();
    setDesk(mine.db, otherId, msgId, "manager-running");
    expect((await list())[0]).toMatchObject({ desk: "running", waiting: 0 });
    expect((await view(thread)).at(-1).desk).toBe("running");
    setDesk(mine.db, otherId, msgId, "manager");
    expect((await list())[0]).toMatchObject({ desk: "manager", waiting: 0 });
    expect((await view(thread)).at(-1)).not.toHaveProperty("reads");
  });

  test("Central only reads: it is reading, queued or not, then it has read it, and nothing waits for the owner (#326)", async () => {
    const { otherId, msgId, thread } = await askAndAnswer();
    peersApiDeps.managers = () => [{ ...managers[0]!, central: true }, managers[1]!];
    mine.db.query("UPDATE work SET done = 0 WHERE kind = 'desk'").run();
    expect((await list())[0].desk).toBe("manager-running");
    mine.db.query("UPDATE work SET done = 1").run();
    setDesk(mine.db, otherId, msgId, "manager-running");
    expect((await list())[0]).toMatchObject({ desk: "manager-running", waiting: 0 });
    setDesk(mine.db, otherId, msgId, "manager");
    expect((await list())[0]).toMatchObject({ desk: "manager", waiting: 0 });
    expect((await view(thread)).at(-1)).toMatchObject({ desk: "manager", reads: true });
    expect((await view(thread))[0]).not.toHaveProperty("reads");
  });
});

describe("messages to the manager itself", () => {
  test("the general switch and one device's own: read and set; the device's own wins", async () => {
    const { otherId } = await linkedPair();
    const contact = async () => ((await call(req("GET", "/api/peers", undefined, T))).body.contacts as any[])[0];
    expect((await call(req("GET", "/api/peers/message-settings", undefined, T))).body).toMatchObject({ direct: true });
    expect(await contact()).toMatchObject({ direct: true, perms: { direct: true } });
    expect((await call(req("PATCH", "/api/peers/message-settings", { direct: false }))).body).toMatchObject({ direct: false });
    expect(await contact()).toMatchObject({ direct: false });
    expect((await call(req("POST", "/api/peers/perms", { device: otherId, direct: true }))).body).toMatchObject({ contact: { perms: { direct: true, call: true } } });
    expect(await contact()).toMatchObject({ direct: true });
    expect((await call(req("POST", "/api/peers/perms", { device: otherId, direct: "yes" }))).status).toBe(400);
    expect((await call(req("PATCH", "/api/peers/message-settings", { direct: 1 }))).status).toBe(400);
  });

  test("POST message gives it to the manager as a message: queued, not decided", async () => {
    const { ref, me } = await askAndAnswer();
    expect(await call(req("POST", "/api/peers/message", { id: ref }))).toMatchObject({ status: 200, body: { delivered: true, item: { state: "direct" } } });
    expect(mine.db.query("SELECT kind, target FROM work WHERE done = 0").all()).toEqual([{ kind: "talk", target: `${me.deviceId}/laptop-app` }]);
    expect((await list())[0].desk).toBe("running");
    expect((await call(req("POST", "/api/peers/message", { id: "nope" }))).status).toBe(400);
  });
});

describe("thread view", () => {
  test("each message has who, auto, review and desk", async () => {
    const { thread, ref } = await askAndAnswer();
    const [q, a] = await view(thread);
    expect(q).toMatchObject({ mine: true, who: baru, auto: false, review: null, desk: null, label: "local manager laptop-app" });
    expect(a).toMatchObject({ mine: false, who: peacock, auto: false, review: { id: ref, state: "direct", ask: null, expiresAt: expect.any(Number), answer: true }, desk: null });
  });

  test("what a message waits for: a slowed loop has its time, a stopped one has none, the day pace has one", async () => {
    const { thread, otherId, msgId } = await askAndAnswer();
    const waits = async () => { const { why, goesAt } = (await view(thread))[1]; return { why, goesAt }; };
    expect((await view(thread))[1]).not.toHaveProperty("why");
    mine.db.query("UPDATE work SET done = 0, at = ? WHERE kind = 'desk'").run(Date.now());
    const now = Date.now();
    countTurn(mine.db, otherId, thread, now);
    const turns = (n: number) => mine.db.query("UPDATE threads SET auto_turns = ? WHERE id = ?").run(n, thread);
    turns(AUTO_TURN_SLOW + 1);
    expect(await waits()).toEqual({ why: "loop", goesAt: now + LOOP_GAP_MS });
    turns(AUTO_TURN_LIMIT);
    expect((await view(thread))[1]).toMatchObject({ why: "loop", desk: "running" });
    expect((await view(thread))[1]).not.toHaveProperty("goesAt");
    turns(0);
    for (let i = 1; i < DAY_TURNS; i++) countTurn(mine.db, otherId, thread, now);
    expect(await waits()).toEqual({ why: "day", goesAt: now + DAY_MS });
    const item = ((await call(req("GET", "/api/peers/review?state=direct", undefined, T))).body.items as any[])[0];
    expect(item).toMatchObject({ msgId, why: "day", goesAt: now + DAY_MS });
    await call(req("POST", "/api/peers/message", { id: `${otherId}:${msgId}` })); // "Let it in now"
    expect((await view(thread))[1]).not.toHaveProperty("why");
  });

  test("a request for work shows its ask, waiting, and masked in privacy mode on the review list too", async () => {
    const { thread, otherId, msgId } = await askAndAnswer("please fix it");
    const path = join(homedir(), "secret-project", "a.ts");
    raiseAsk(mine.db, otherId, msgId, `fix ${path}`);
    expect((await view(thread))[1].review).toMatchObject({ state: "waiting", ask: `fix ${path}` });
    expect((await list())[0].waiting).toBe(1);
    setPrivacy(true);
    expect((await view(thread))[1].review.ask).not.toContain("secret-project");
    const items = (await call(req("GET", "/api/peers/review", undefined, T))).body.items as any[];
    expect(JSON.stringify(items)).not.toContain("secret-project");
  });

  test("a waiting item past its time is expired and no longer counted", async () => {
    const { thread, otherId, msgId } = await askAndAnswer("please fix it");
    raiseAsk(mine.db, otherId, msgId, "fix it");
    mine.db.query("UPDATE review SET expires_at = 1").run();
    expect((await view(thread))[1].review.state).toBe("expired");
    expect((await list())[0].waiting).toBe(0);
  });
});

describe("answers to our question", () => {
  test("the answer waits for one tap, forward accepts it and wakes the asking manager", async () => {
    const { ref, me } = await askAndAnswer();
    expect((await list())[0].waiting).toBe(1);
    const r = await call(req("POST", "/api/peers/forward", { id: ref }));
    expect(r).toMatchObject({ status: 200, body: { delivered: true, item: { state: "forwarded", decidedBy: "owner" } } });
    expect(mine.db.query("SELECT target FROM work WHERE kind = 'wake'").all()).toEqual([{ target: `${me.deviceId}/laptop-app` }]);
    expect((await list())[0].waiting).toBe(0);
  });

  test("our own automatic reply after it does not drop it, our manager's next message does", async () => {
    const { thread, me } = await askAndAnswer();
    await postMessage(mine.ctx, mine.db, thread, managerSender(me, managers[0]!), "thanks", undefined, "desk");
    expect((await list())[0].waiting).toBe(1);
    await postMessage(mine.ctx, mine.db, thread, managerSender(me, managers[0]!), "got it");
    expect((await list())[0].waiting).toBe(0);
  });

  test("a reply to the owner's own question needs no tap", async () => {
    const { thread } = await askAndAnswer("8080", true);
    expect((await list())[0].waiting).toBe(0);
    const answer = (await view(thread)).at(-1);
    expect(answer.review).toMatchObject({ state: "direct" });
    expect(answer.review.answer).toBeUndefined();
  });

  test("a paused conversation still lists the flag", async () => {
    const { thread } = await askAndAnswer();
    mine.db.query("UPDATE threads SET auto_turns = ? WHERE id = ?").run(AUTO_TURN_LIMIT, thread);
    expect((await list())[0].paused).toBe(true);
  });
});

describe("the switch for automatic replies (the contact's call grant)", () => {
  test("the owner reads and sets it; an agent and a paired phone cannot", async () => {
    const { otherId } = await linkedPair();
    const read = async () => ((await call(req("GET", "/api/peers", undefined, T))).body.contacts as any[])[0].perms.call;
    expect(await read()).toBe(true);
    const agent = req("POST", "/api/peers/perms", { device: otherId, call: false });
    markActor(agent, "manager:abc");
    expect((await call(agent)).status).toBe(403);
    const { code } = await pairCode();
    const paired = await pair(code, "Phone", "192.168.1.30");
    if (!paired.ok) throw new Error(paired.error);
    const phone = req("POST", "/api/peers/perms", { device: otherId, call: false }, { host: `${LAN}:${PORT}`, origin: `http://${LAN}:${PORT}`, cookie: `${DEVICE_COOKIE}=${paired.token}` });
    expect((await call(phone, LAN_SESSION, LAN)).status).toBe(403);
    expect(await read()).toBe(true);
    expect((await call(req("POST", "/api/peers/perms", { device: otherId, call: false }))).status).toBe(200);
    expect(await read()).toBe(false);
  });
});
