import { afterEach, describe, expect, test } from "bun:test";
import { readText } from "../src/peers/peers.chat.actions.ts";
import type { ChatMsg } from "../src/peers/peers.chat.types.ts";
import { saveContact } from "../src/peers/peers.contacts.ts";
import { recordMessage } from "../src/peers/peers.db.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { forward, raiseAsk, redirect, reject } from "../src/peers/peers.review.ts";
import { saveMessageSettings } from "../src/peers/peers.review.ts";
import { heldLine, TITLE_HELD } from "../src/peers/peers.thread.gate.ts";
import { newId, readThread, routeMessage } from "../src/peers/peers.thread.ts";
import { cleanDirs, makeDevice } from "./peers.link.helpers.ts";

// A manager reads a friend's message only once the owner let it through; the owner's own views read everything.

const dirs: string[] = [];
afterEach(() => cleanDirs(dirs));
const FRIEND = "7K3QABCDEFGH0000";
const OWN = "8K3QABCDEFGH0000";

async function setup() {
  const dev = await makeDevice("gate", "http://127.0.0.1:1", dirs);
  const me = (await ensureIdentity(dev.dir)).deviceId;
  saveContact(dev.db, { deviceId: FRIEND, name: "budi", signPub: "s", boxPub: "b", trust: "contact" });
  saveContact(dev.db, { deviceId: OWN, name: "mine", signPub: "s", boxPub: "b", trust: "mine" });
  const web = `${me}/web`;
  const api = `${me}/api`;
  const thread = newId();
  const send = (device: string, text: string, at = Date.now()): ChatMsg => {
    const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread, members: [`${device}/x`, web, api], text, from: { handle: `${device}/x`, name: "x" } };
    recordMessage(dev.db, { id: m.id, thread, from: device, body: JSON.stringify(m), at });
    routeMessage(dev.db, me, device, m);
    return m;
  };
  /** A friend's message the reply desk turned into a request: it waits for the owner's yes or no. */
  const asks = (text: string): ChatMsg => { const m = send(FRIEND, text); raiseAsk(dev.db, FRIEND, m.id, "Asks for work."); return m; };
  const read = (viewer: string | undefined = web) => readText(dev.ctx, dev.db, thread, viewer);
  return { dev, me, web, api, thread, send, asks, read };
}

describe("a manager's read of a thread", () => {
  test("a friend's message waiting for review is hidden behind a count, and not marked read", async () => {
    const s = await setup();
    const m = s.asks("secret plan");
    const out = await s.read();
    expect(out).not.toContain("secret plan");
    expect(out).toContain(heldLine(1));
    expect(heldLine(1)).toBe("(1 message waiting for owner review)");
    expect(readThread(s.dev.db, s.thread, s.me, false).find((x) => x.id === m.id)?.read).toBe(false);
  });

  test("forwarded is visible; rejected stays hidden and is not counted as waiting", async () => {
    const s = await setup();
    const a = s.send(FRIEND, "let me in");
    const b = s.send(FRIEND, "turn me away");
    const c = s.asks("still waiting");
    forward(s.dev.db, FRIEND, a.id);
    reject(s.dev.db, FRIEND, b.id);
    const out = await s.read();
    expect(out).toContain("let me in");
    expect(out).not.toContain("turn me away");
    expect(out).not.toContain("still waiting");
    expect(out).toContain(heldLine(1)); // c only: the rejected b is decided, not waiting
    reject(s.dev.db, FRIEND, c.id);
    expect(await s.read()).not.toContain("waiting for owner review");
  });

  test("a second message after a Forward is hidden until the owner decides on it too", async () => {
    const s = await setup();
    forward(s.dev.db, FRIEND, s.send(FRIEND, "first words").id);
    const next = s.asks("second words");
    const out = await s.read();
    expect(out).toContain("first words");
    expect(out).not.toContain("second words");
    expect(out).toContain(heldLine(1));
    forward(s.dev.db, FRIEND, next.id);
    expect(await s.read()).toContain("second words");
  });

  test("a message a rule forwarded before the update is hidden, even one marked read, and is not counted as waiting", async () => {
    const s = await setup();
    const m = s.send(FRIEND, "ruled words");
    s.dev.db.query("UPDATE review SET state = 'forwarded', decided_at = 1, decided_by = 'rule' WHERE msg_id = ?").run(m.id);
    readThread(s.dev.db, s.thread, s.me); // the owner's own view marks it read, so the mark is no proof that a manager saw it
    const out = await s.read();
    expect(out).not.toContain("ruled words");
    expect(out).not.toContain("waiting for owner review");
  });

  test("redirected is visible to the manager it was sent to, not to others or an unknown reader", async () => {
    const s = await setup();
    const m = s.send(FRIEND, "for api");
    redirect(s.dev.db, FRIEND, m.id, s.api);
    expect(await s.read(s.api)).toContain("for api");
    expect(await s.read(s.web)).not.toContain("for api");
    expect(await s.read(undefined)).not.toContain("for api");
  });

  test("a friend's message to a manager that is switched off stays hidden, and does not count as waiting", async () => {
    const s = await setup();
    saveMessageSettings(s.dev.db, { managersOff: [s.web, s.api] });
    s.send(FRIEND, "nobody queued me");
    const out = await s.read();
    expect(out).not.toContain("nobody queued me");
    expect(out).not.toContain("waiting for owner review");
  });

  test("this device's and the owner's other devices' messages are always visible", async () => {
    const s = await setup();
    s.send(OWN, "from my laptop");
    s.send(s.me, "from here");
    const out = await s.read();
    expect(out).toContain("from my laptop");
    expect(out).toContain("from here");
    expect(out).not.toContain("waiting for owner review");
  });

  test("a friend's message from before review existed is hidden from managers, not from the owner", async () => {
    const s = await setup();
    s.dev.db.query("INSERT INTO meta (key, value) VALUES ('review:since', ?)").run(String(Date.now() - 1000)); // as older versions stored it
    const id = newId();
    const old: ChatMsg = { v: 1, k: "msg", id, thread: s.thread, members: [`${FRIEND}/x`, s.web], text: "old words", from: { handle: `${FRIEND}/x`, name: "x" } };
    s.dev.db.query("INSERT OR IGNORE INTO threads (id, created_at) VALUES (?, ?)").run(s.thread, 0);
    recordMessage(s.dev.db, { id, thread: s.thread, from: FRIEND, body: JSON.stringify(old), at: Date.now() - 60_000 });
    expect(await s.read()).not.toContain("old words");
    expect(await s.read()).not.toContain("waiting for owner review"); // it has no review row, so nobody could ever decide on it
    expect(readThread(s.dev.db, s.thread, s.me).map((m) => m.text)).toEqual(["old words"]);
  });
});

describe("a friend's thread title", () => {
  test("is not shown to a manager, and a yes on a message does not release it", async () => {
    const s = await setup();
    const m = s.send(FRIEND, "hi");
    s.dev.db.query("UPDATE threads SET title = 'SECRET TITLE' WHERE id = ?").run(s.thread); // as the friend's first message set it
    const list = () => readText(s.dev.ctx, s.dev.db, "", s.web);
    expect(await list()).not.toContain("SECRET TITLE");
    expect(await list()).toContain(TITLE_HELD);
    expect(await s.read()).not.toContain("SECRET TITLE");
    forward(s.dev.db, FRIEND, m.id);
    expect(await list()).not.toContain("SECRET TITLE");
  });

  test("a title chosen here, or on the owner's other device, shows", async () => {
    for (const device of [undefined, OWN]) {
      const s = await setup();
      s.send(device ?? s.me, "hi");
      s.dev.db.query("UPDATE threads SET title = 'OUR TITLE' WHERE id = ?").run(s.thread);
      s.send(FRIEND, "hello");
      expect(await readText(s.dev.ctx, s.dev.db, "", s.web)).toContain("OUR TITLE");
    }
  });
});

describe("the owner's view", () => {
  test("readThread (the web thread view, Messages page) still shows every message", async () => {
    const s = await setup();
    s.send(FRIEND, "waiting one");
    const r = s.send(FRIEND, "rejected one");
    reject(s.dev.db, FRIEND, r.id);
    expect(readThread(s.dev.db, s.thread, s.me).map((m) => m.text)).toEqual(["waiting one", "rejected one"]);
  });
});
