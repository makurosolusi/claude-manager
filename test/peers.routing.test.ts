import { afterEach, describe, expect, test } from "bun:test";
import { recordMessage } from "../src/peers/peers.db.ts";
import { REVIEW_RATE_PER_HOUR, type ChatCtx, type ChatMsg, type LocalManager } from "../src/peers/peers.chat.types.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { ensureIdentity, setHiddenProjects } from "../src/peers/peers.identity.ts";
import { forward, getReview, redirect, saveMessageSettings } from "../src/peers/peers.review.ts";
import { deliverReviewed, getThread, newId, onReviewArrival, routeMessage, type ReviewArrival } from "../src/peers/peers.thread.ts";
import { chatTick, REVIEWED_NOTE } from "../src/peers/peers.wake.ts";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";

// T2 routing: a friend's message is kept for the owner and wakes a manager only once let through; own devices skip it.

const dirs: string[] = [];
afterEach(() => cleanDirs(dirs));
const FRIEND = "7K3QABCDEFGH0000";
const OWN = "9M3QABCDEFGH0000";
const mgr = (id: string, label: string, project: string): LocalManager => ({ id, label, project, status: "waiting" });

async function setup() {
  const dev = await makeDevice("route", "http://127.0.0.1:1", dirs);
  const me = await ensureIdentity(dev.dir);
  saveContact(dev.db, { deviceId: FRIEND, name: "friend", signPub: "s", boxPub: "b", trust: "contact" });
  saveContact(dev.db, { deviceId: OWN, name: "laptop", signPub: "s", boxPub: "b", trust: "mine" });
  const managers = [mgr("m1", "route · web", "web"), mgr("m2", "route · api", "api")];
  const wakes: [string, string][] = [];
  const ctx: ChatCtx = { ...dev.ctx, managers: () => managers, inject: async (id, text) => (wakes.push([id, text]), "turn") };
  const web = `${me.deviceId}/web`;
  const send = (device: string, over: Partial<ChatMsg> = {}): ChatMsg => {
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: newId(), members: [`${device}/x`, web], text: "hi", from: { handle: `${device}/x`, name: "x" }, ...over };
    recordMessage(dev.db, { id: m.id, thread: m.thread, from: device, body: JSON.stringify(m), at: Date.now() });
    expect(routeMessage(dev.db, me.deviceId, device, m)).toBe(true);
    return m;
  };
  let later = 60_000;
  const tick = async () => { wakes.length = 0; await chatTick(ctx, dev.db, Date.now() + (later += 60_000)); return [...wakes]; };
  return { dev, me, web, send, tick };
}

describe("friend's message", () => {
  test("own device: nothing to decide, only a row that says how it went; wakes at once", async () => {
    const s = await setup();
    const m = s.send(OWN);
    expect(getReview(s.dev.db, OWN, m.id)).toMatchObject({ state: "direct", desk: null, decidedBy: "system" });
    expect((await s.tick()).map((w) => w[0])).toEqual(["m1"]);
  });

  test("direct: stored, no wake, listeners hear it; forward then wakes with the reviewed note", async () => {
    const s = await setup();
    const heard: ReviewArrival[] = [];
    const off = onReviewArrival((e) => heard.push(e));
    const m = s.send(FRIEND);
    off();
    expect(getReview(s.dev.db, FRIEND, m.id)?.state).toBe("direct");
    expect(heard).toMatchObject([{ fromDevice: FRIEND, msgId: m.id, state: "direct", target: s.web }]);
    expect(s.dev.db.query("SELECT COUNT(*) AS n FROM messages WHERE id = ?").get(m.id)).toEqual({ n: 1 });
    expect(await s.tick()).toEqual([]);
    forward(s.dev.db, FRIEND, m.id);
    expect(deliverReviewed(s.dev.db, s.me.deviceId, FRIEND, m.id)).toBe(true);
    const got = await s.tick();
    expect(got.map((w) => w[0])).toEqual(["m1"]);
    expect(got[0]![1]).toContain(REVIEWED_NOTE);
  });

  test("the arrival carries this device's label for the sender, the target, the text and whether the owner muted it", async () => {
    const s = await setup();
    const heard: ReviewArrival[] = [];
    const off = onReviewArrival((e) => heard.push(e));
    const first = s.send(FRIEND, { text: "can you look at the build?" });
    s.dev.db.query("UPDATE threads SET muted_until = ? WHERE id = ?").run(Date.now() + 60_000, first.thread);
    s.send(FRIEND, { thread: first.thread });
    s.dev.db.query("UPDATE threads SET muted_until = NULL").run();
    s.dev.db.query("UPDATE contacts SET muted_until = ? WHERE device_id = ?").run(Date.now() + 60_000, FRIEND);
    s.send(FRIEND);
    s.dev.db.query("UPDATE contacts SET muted_until = ? WHERE device_id = ?").run(Date.now() - 1, FRIEND); // a mute that ended
    s.send(FRIEND);
    off();
    expect(heard[0]).toMatchObject({ from: 'linked device #7K3Q named "friend", manager x', to: "web", text: "can you look at the build?", muted: false });
    expect(heard.map((h) => h.muted)).toEqual([false, true, true, false]);
  });

  test("a second message after a Forward needs its own yes, and only the forwarded one is in the wake", async () => {
    const s = await setup();
    const first = s.send(FRIEND, { text: "first words" });
    forward(s.dev.db, FRIEND, first.id);
    deliverReviewed(s.dev.db, s.me.deviceId, FRIEND, first.id);
    const next = s.send(FRIEND, { thread: first.thread, text: "second words" });
    expect(getReview(s.dev.db, FRIEND, next.id)?.state).toBe("direct");
    const got = await s.tick();
    expect(got).toHaveLength(1);
    expect(got[0]![1]).toContain("first words");
    expect(got[0]![1]).not.toContain("second words");
    expect(await s.tick()).toEqual([]);
  });

  test("deliver is refused for a message the owner has not decided on", async () => {
    const s = await setup();
    const m = s.send(FRIEND);
    expect(deliverReviewed(s.dev.db, s.me.deviceId, FRIEND, m.id)).toBe(false);
  });

  test("redirect: the device's other manager joins the thread, and the new handle is woken", async () => {
    const s = await setup();
    const m = s.send(FRIEND);
    const api = `${s.me.deviceId}/api`;
    redirect(s.dev.db, FRIEND, m.id, api);
    expect(deliverReviewed(s.dev.db, s.me.deviceId, FRIEND, m.id)).toBe(true);
    expect((await s.tick()).map((w) => w[0])).toEqual(["m2"]);
    // It covers that message for that manager only: the next one needs its own yes, and a wake for the first manager is closed.
    const next = s.send(FRIEND, { thread: m.thread, members: [`${FRIEND}/x`, s.web, api] });
    expect(getReview(s.dev.db, FRIEND, next.id)?.state).toBe("direct");
    s.dev.db.query("INSERT INTO work (kind, from_device, msg_id, target, thread_id, at) VALUES ('wake', ?, ?, ?, ?, ?)").run(FRIEND, m.id, s.web, m.thread, Date.now());
    expect(await s.tick()).toEqual([]);
  });

  /**
   * The states of `n` messages from `device` in one thread (a new thread per message would hit the new-thread limit first). "direct, off"
   * is kept for the owner like "waiting": no manager gets it and no reply is written.
   */
  const statesOf = (s: Awaited<ReturnType<typeof setup>>, device: string, n: number): string[] => {
    const thread = newId();
    return Array.from({ length: n }, (_, i) => {
      const r = getReview(s.dev.db, device, s.send(device, { thread, text: `hi ${i}` }).id)!;
      return r.state === "direct" && r.desk ? `direct, ${r.desk}` : r.state;
    });
  };
  const times = (n: number, state: string): string[] => Array<string>(n).fill(state);

  test("no message is refused for its number: up to 300 in an hour go on to the pace, the rest waits; message turns on or off", async () => {
    for (const direct of [true, false]) {
      const s = await setup();
      saveMessageSettings(s.dev.db, { direct });
      expect(statesOf(s, FRIEND, REVIEW_RATE_PER_HOUR + 2)).toEqual([...times(REVIEW_RATE_PER_HOUR, "direct"), ...times(2, "waiting")]);
      expect(await s.tick()).toEqual([]);
    }
  });

  test("a contact's own rate replaces the arrival limit, and counts for that contact alone", async () => {
    const s = await setup();
    const slow = "8ABCDEFGH0000000";
    saveContact(s.dev.db, { deviceId: slow, name: "own rate", signPub: "s", boxPub: "b", trust: "contact", perms: { ratePerHour: 1 } });
    expect(statesOf(s, slow, 2)).toEqual(["direct", "waiting"]);
    expect(statesOf(s, FRIEND, 2)).toEqual(["direct", "direct"]);
    expect(await s.tick()).toEqual([]);
  });

  test("stop-all and talk=false: nothing from another device wakes; it wakes once they are on again", async () => {
    const s = await setup();
    const first = s.send(FRIEND);
    forward(s.dev.db, FRIEND, first.id);
    deliverReviewed(s.dev.db, s.me.deviceId, FRIEND, first.id);
    s.send(OWN);
    saveMessageSettings(s.dev.db, { stopAll: true });
    expect(await s.tick()).toEqual([]);
    saveMessageSettings(s.dev.db, { stopAll: false, talk: false });
    // talk=false holds friends only: the owner's own device is woken, the friend's message stays queued
    const own = await s.tick();
    expect(own.map((w) => w[0])).toEqual(["m1"]);
    expect(own[0]![1]).not.toContain("friend");
    expect(s.dev.db.query("SELECT from_device FROM work WHERE done = 0 AND kind = 'wake'").all()).toEqual([{ from_device: FRIEND }]);
    saveMessageSettings(s.dev.db, { talk: true });
    expect((await s.tick()).map((w) => w[0])).toEqual(["m1"]);
  });
});

describe("hidden and denied projects", () => {
  test("hidden project: the owner's own Forward on a message still wakes; an own device's message does not", async () => {
    const s = await setup();
    const m = s.send(FRIEND, { text: "from friend" });
    forward(s.dev.db, FRIEND, m.id);
    deliverReviewed(s.dev.db, s.me.deviceId, FRIEND, m.id);
    s.send(OWN, { text: "from laptop" });
    await setHiddenProjects(["web"], s.dev.dir);
    const woke = await s.tick();
    expect(woke).toHaveLength(1);
    expect(woke[0]![1]).toContain("from friend");
    expect(woke[0]![1]).not.toContain("from laptop");
    expect(s.dev.db.query("SELECT COUNT(*) AS n FROM work WHERE done = 0 AND kind = 'wake'").get()).toEqual({ n: 0 });
  });

  test("a project in perms.deny is never woken for that friend, even forwarded by the owner", async () => {
    const s = await setup();
    saveContact(s.dev.db, { deviceId: FRIEND, name: "friend", signPub: "s", boxPub: "b", trust: "contact", perms: { deny: ["web"] } });
    const m = s.send(FRIEND);
    forward(s.dev.db, FRIEND, m.id);
    deliverReviewed(s.dev.db, s.me.deviceId, FRIEND, m.id);
    expect(await s.tick()).toEqual([]);
    expect(s.dev.db.query("SELECT COUNT(*) AS n FROM work WHERE done = 0 AND kind = 'wake'").get()).toEqual({ n: 0 });
  });
});

describe("a device already in a thread", () => {
  test("may add its own other manager; a device outside it still may not", async () => {
    const s = await setup();
    const m = s.send(FRIEND);
    const second = { v: 1, k: "msg", id: newId(), thread: m.thread, members: [`${FRIEND}/x`, `${FRIEND}/y`, s.web], from: { handle: `${FRIEND}/y`, name: "y" }, text: "me too" } as ChatMsg;
    expect(routeMessage(s.dev.db, s.me.deviceId, FRIEND, second)).toBe(true);
    expect(getThread(s.dev.db, m.thread)?.members).toContain(`${FRIEND}/y`);
    const stranger = { ...second, id: newId(), members: [`${OWN}/z`, s.web], from: { handle: `${OWN}/z`, name: "z" } } as ChatMsg;
    expect(routeMessage(s.dev.db, s.me.deviceId, OWN, stranger)).toBe(false);
  });
});
