import { describe, expect, test } from "bun:test";
import { chatContactOf, ready, person, relay, say, texts, useRelay, type Person } from "./people.flow.helpers.ts";
import { postMessage, managerSender } from "../src/peers/peers.chat.ts";
import { KEEP_MS, type ChatCtx, type LocalManager } from "../src/peers/peers.chat.types.ts";
import { getContact, listContacts, saveContact } from "../src/peers/peers.contacts.ts";
import { directoryAt } from "../src/peers/peers.directory.ts";
import { deliverEarly, EARLY_MAX, EARLY_MAX_BYTES, isUnheard, keepEarly, type EarlyEnvelope } from "../src/peers/peers.early.ts";
import { localChat, peersTick } from "../src/peers/peers.host.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { acceptDevice, blockDevice, syncLinks, unlinkDevice } from "../src/peers/peers.link.ts";
import { relayCall } from "../src/peers/peers.relay.ts";
import { flushOutbox, sendTo } from "../src/peers/peers.send.ts";
import { openThread } from "../src/peers/peers.thread.ts";
import { chatList, chatPage } from "../src/people/people.store.ts";

// Connecting two people is one code and one paste: both can write at once, and nothing written early is lost, also when one side runs
// an older version or was still waiting for Accept.

useRelay();
const mgr = (id: string): LocalManager => ({ id, label: `${id} · shop`, project: "shop", status: "waiting" });
const ctxOf = (p: Person): ChatCtx => ({ ...p.ctx, people: p.people, managers: () => [mgr(p.name)] });
const n = (p: Person, from: string): number => (p.db.query(`SELECT COUNT(*) AS n FROM ${from}`).get() as { n: number }).n;
const early = (p: Person): number => (p.db.query("SELECT 1 FROM sqlite_master WHERE name = 'early'").get() ? n(p, "early") : 0);
const heldMsgs = (p: Person): string[] => (p.db.query("SELECT json_extract(body, '$.text') AS t FROM messages WHERE json_extract(body, '$.k') = 'msg' AND from_device != ? ORDER BY rowid").all(p.id) as { t: string }[]).map((r) => r.t);
/** One round of a running host: the managers' loop and the people loop. */
async function tick(...all: Person[]): Promise<void> {
  for (const p of all) {
    await peersTick(ctxOf(p), { lastSync: Date.now() }, 0);
    await p.people.round();
  }
}
async function two() {
  const r = relay();
  const [a, b] = [await person("alpha", r.url), await person("beta", r.url)];
  return { r, a, b };
}
/** `b` writes as its manager to a manager of `a`. */
async function write(b: Person, a: Person, text: string) {
  const from = managerSender(await ensureIdentity(b.dir), mgr(b.name));
  const thread = openThread(b.db, from.handle, [`${a.id}/shop`], "t");
  return postMessage(ctxOf(b), b.db, thread.id, from, text);
}
/** As a version up to 3.31.1 left it. */
const pending = (p: Person, other: Person): void => {
  p.db.query("UPDATE contacts SET state = 'pending' WHERE device_id = ?").run(other.id);
  p.db.run("DELETE FROM meta WHERE key LIKE 'joined:%'");
};
/** What an older version does with a pending friend's messages: fetched, dropped, acknowledged. */
async function oldDropsAll(p: Person): Promise<number> {
  const { messages } = (await relayCall(p.ctx, "GET", "/inbox?wait=0")).body as { messages: { seq: number }[] };
  if (messages.length) await relayCall(p.ctx, "POST", "/ack", { seqs: messages.map((m) => m.seq) });
  return messages.length;
}

describe("joining connects at once", () => {
  test("within three rounds of both hosts each side knows the other's managers, the private chat is open, and text arrives", async () => {
    const { a, b } = await two();
    const { link } = await createInvite(a.ctx, a.db);
    await joinLink(b.ctx, b.db, `In claude-manager, open Inbox › People (or Contacts), choose "I have a code" (or "Join") and paste this: ${link}`);
    const hello = say(b, a, "hi, it is me"); // written before the inviter's computer knows anything
    await tick(a, b, a, b, a, b);
    expect(getContact(a.db, b.id)?.state).toBe("active");
    expect([directoryAt(a.db, b.id), directoryAt(b.db, a.id)].every((at) => at !== null)).toBe(true);
    expect([ready(a, b), ready(b, a)]).toEqual(["ready", "ready"]);
    expect(texts(a, b)).toContain("hi, it is me");
    expect(chatPage(b.chat, a.id).messages.find((m) => m.id === hello)?.state).not.toBe("waiting");
  });

  test("the inviter gets a 'joined' row with the name: unread, with the sound, and nothing about it goes out or into a log", async () => {
    const { a, b } = await two();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(ctxOf(a), a.db);
    const page = chatPage(a.chat, b.id);
    expect(page.messages).toMatchObject([{ kind: "joined", text: "beta", mine: false, state: null, file: null, quote: null }]);
    expect(page.firstUnread).toBe(page.messages[0]!.seq);
    const list = chatList(a.chat, [chatContactOf(a, b)]);
    expect([list.unread, list.chats[0]!.last?.kind]).toEqual([1, "joined"]);
    expect(a.changes).toEqual([{ message: true, muted: false }]);
    await tick(a, b, a, b, a, b);
    expect(a.chat.query("SELECT told FROM messages WHERE kind = 'joined'").get()).toEqual({ told: "read" });
    expect(n(a, "messages WHERE json_extract(body, '$.k') = 'msg'")).toBe(0); // nothing for managers
    expect(a.log.join("\n")).not.toContain("beta");
    expect(chatPage(b.chat, a.id).messages).toEqual([]); // the joiner did it himself
  });

  test("an own computer that joins makes no 'joined' row", async () => {
    const { a, b } = await two();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db, "mine")).link, { mine: true });
    await pollOnce(ctxOf(a), a.db);
    expect(getContact(a.db, b.id)).toMatchObject({ trust: "mine", state: "active" });
    expect(chatPage(a.chat, b.id).messages).toEqual([]);
  });

  test("Block right after joining: nothing more comes in, and a new code does not bring the device back", async () => {
    const { r, a, b } = await two();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await tick(a, b, a, b);
    await blockDevice(a.ctx, a.db, b.id);
    r.server.db.query("DELETE FROM peer_block").run(); // the relay forgot: the block here holds alone
    say(b, a, "let me in");
    await write(b, a, "let me in");
    await tick(b, a, b, a);
    expect([heldMsgs(a), texts(a, b)]).toEqual([[], ["beta"]]); // only the joined row
    const { link } = await createInvite(a.ctx, a.db);
    await joinLink(b.ctx, b.db, link);
    await tick(a, b, a);
    expect(getContact(a.db, b.id)).toMatchObject({ blocked: true });
    expect(texts(a, b)).toEqual(["beta"]);
    expect(a.db.query("SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL").get()).toEqual({ n: 1 });
  });
});

describe("an inviter who has not answered yet", () => {
  test("an older inviter drops everything until Accept: messages wait here and go out with its first envelope, managers too", async () => {
    const { a, b } = await two();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(a.ctx, a.db);
    pending(a, b); // 3.31.1 saves a joiner so
    const first = await write(b, a, "first");
    expect(first).toMatchObject({ delivery: { [a.id]: "queued" }, notes: [] });
    await tick(b, b);
    expect(await oldDropsAll(a)).toBeGreaterThan(0); // the question for its managers, our hello
    expect(isUnheard(b.db, a.id)).toBe(true);
    expect(n(b, "outbox")).toBe(1);
    acceptDevice(a.db, b.id);
    await a.people.round(); // an older version's only sign after Accept: the hello of the private chat
    await tick(b, b);
    expect([isUnheard(b.db, a.id), n(b, "outbox")]).toEqual([false, 0]);
    await tick(a, b);
    expect(heldMsgs(a)).toEqual(["first"]);
    expect(directoryAt(b.db, a.id)).not.toBeNull(); // asked again at once, the first question was dropped
  });

  test("with the relay down at first, the join answer and the question still go out while messages wait", async () => {
    const { a, b } = await two();
    const { link } = await createInvite(a.ctx, a.db);
    const noSending = (async (u: string, i?: RequestInit) => (String(u).endsWith("/messages") ? new Response("{}", { status: 503 }) : fetch(u, i))) as unknown as typeof fetch;
    await joinLink({ ...b.ctx, fetch: noSending }, b.db, link);
    await write(b, a, "early bird");
    expect(n(b, "outbox")).toBe(2);
    expect(await flushOutbox(b.ctx, b.db)).toBe(1); // the join answer
    await tick(a, b, b, a);
    expect(heldMsgs(a)).toEqual(["early bird"]);
  });

  test("a full batch of waiting messages does not hold up other contacts", async () => {
    const { r, a, b } = await two();
    const c = await person("gamma", r.url);
    await joinLink(b.ctx, b.db, (await createInvite(c.ctx, c.db, "mine")).link, { mine: true });
    await tick(c, b);
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    for (let i = 0; i < 25; i++) await write(b, a, `m${i}`);
    await sendTo({ ...b.ctx, url: "http://127.0.0.1:1" }, b.db, c.id, JSON.stringify({ k: "msg", text: "x" }));
    expect(await flushOutbox(b.ctx, b.db)).toBe(1);
    expect(n(b, "outbox")).toBe(25);
  });

  test("declined there: the messages are marked not sent instead of waiting for two weeks", async () => {
    const { a, b } = await two();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    await pollOnce(a.ctx, a.db);
    const m = await write(b, a, "hello?");
    await unlinkDevice(a.ctx, a.db, b.id);
    await syncLinks(b.ctx, b.db);
    await flushOutbox(b.ctx, b.db);
    expect(b.db.query("SELECT state, reason FROM delivery WHERE msg_id = ?").get(m.id)).toEqual({ state: "failed", reason: "not-linked" });
  });

  test("an older joiner writes at once: it arrives, there is no Accept to wait for", async () => {
    const { a, b } = await two();
    await joinLink(b.ctx, b.db, (await createInvite(a.ctx, a.db)).link);
    b.db.run("DELETE FROM meta WHERE key LIKE 'unheard:%'"); // a 3.31.1 has no such mark and sends straight away
    expect((await write(b, a, "right after")).delivery).toEqual({ [a.id]: "sent" });
    await pollOnce(ctxOf(a), a.db);
    expect(heldMsgs(a)).toEqual(["right after"]);
  });
});

describe("a contact still pending from before", () => {
  /** `b` waits for `a`'s Accept since an older version, and has heard from nobody. */
  async function waiting() {
    const s = await two();
    await joinLink(s.b.ctx, s.b.db, (await createInvite(s.a.ctx, s.a.db)).link);
    await pollOnce(s.a.ctx, s.a.db);
    pending(s.a, s.b);
    s.b.db.run("DELETE FROM meta WHERE key LIKE 'unheard:%'");
    return s;
  }
  const untouched = (a: Person) => expect([n(a, "messages"), n(a, "threads"), n(a, "work"), n(a, "review"), n(a, "audit"), n(a, "outbox"), a.chat.query("SELECT COUNT(*) AS n FROM hello").get(), a.changes, a.log]).toEqual([0, 0, 0, 0, 0, 0, { n: 0 }, [], []]);

  test("written before Accept arrives after it, in order, also in the private chat; before it nothing is opened, shown or answered", async () => {
    const { r, a, b } = await waiting();
    await write(b, a, "SECRET one");
    await write(b, a, "SECRET two");
    await b.people.round(); // his hello
    await tick(a, a);
    await localChat(ctxOf(a));
    untouched(a);
    expect(early(a)).toBe(3);
    expect(r.server.db.query("SELECT COUNT(*) AS n FROM peer_msg").get()).toEqual({ n: 0 }); // taken from the relay, nothing sent
    expect(JSON.stringify(a.db.query("SELECT * FROM early").all())).not.toContain("SECRET");
    acceptDevice(a.db, b.id);
    await localChat(ctxOf(a)); // the round every two seconds, not the long poll
    expect(heldMsgs(a)).toEqual(["SECRET one", "SECRET two"]);
    expect(ready(a, b)).toBe("ready");
    expect(early(a)).toBe(0);
    await tick(a);
    expect(heldMsgs(a)).toHaveLength(2);
  });

  test("a message fetched right after Accept does not overtake the kept ones", async () => {
    const { a, b } = await waiting();
    await write(b, a, "one");
    await pollOnce(ctxOf(a), a.db);
    acceptDevice(a.db, b.id);
    await write(b, a, "two");
    await pollOnce(ctxOf(a), a.db);
    expect(heldMsgs(a)).toEqual(["one", "two"]);
  });

  test("kept messages are bounded in number and size, and a repeat is kept once", async () => {
    const { a, b } = await waiting();
    const env = (id: string, ct = "AAAA"): EarlyEnvelope => ({ v: 1, id, from: b.id, to: a.id, n: "AAAA", ct, at: 1 });
    expect([keepEarly(a.db, env("same")), keepEarly(a.db, env("same"))]).toEqual([true, false]);
    for (let i = 0; i < EARLY_MAX + 20; i++) keepEarly(a.db, env(`m${i}`));
    expect(early(a)).toBe(EARLY_MAX);
    a.db.run("DELETE FROM early");
    for (let i = 0; i < 60; i++) keepEarly(a.db, env(`big${i}`, "A".repeat(60_000)));
    const { bytes } = a.db.query("SELECT SUM(LENGTH(envelope)) AS bytes FROM early").get() as { bytes: number };
    expect(bytes).toBeLessThanOrEqual(EARLY_MAX_BYTES);
    expect(bytes).toBeGreaterThan(EARLY_MAX_BYTES - 70_000);
  });

  for (const [what, act] of [["Decline", unlinkDevice], ["Block", blockDevice]] as const) {
    test(`${what}: what was kept is gone, nothing more is kept, and nothing comes back later`, async () => {
      const { a, b } = await waiting();
      await write(b, a, "one");
      await pollOnce(ctxOf(a), a.db);
      expect(early(a)).toBe(1);
      await act(a.ctx, a.db, b.id);
      expect(early(a)).toBe(0);
      expect(keepEarly(a.db, { v: 1, id: "late", from: b.id, to: a.id, n: "A", ct: "A", at: 1 })).toBe(false);
      a.db.query("UPDATE contacts SET state = 'active', blocked = 0").run();
      await localChat(ctxOf(a));
      expect(heldMsgs(a)).toEqual([]);
    });
  }

  test("rows of a device an older version declined or blocked, and rows too old, are never delivered", async () => {
    const { a, b } = await waiting();
    const all: string[] = [];
    const run = (now?: number) => deliverEarly(a.db, async (m) => void all.push(m.id), now);
    const keep = (id: string) => expect(keepEarly(a.db, { v: 1, id, from: b.id, to: a.id, n: "A", ct: "A", at: 1 })).toBe(true);
    keep("old");
    await run(Date.now() + KEEP_MS + 1000);
    keep("blocked");
    a.db.run("UPDATE contacts SET blocked = 1");
    await run();
    a.db.run("UPDATE contacts SET blocked = 0");
    keep("gone");
    const c = getContact(a.db, b.id)!;
    a.db.run("DELETE FROM contacts");
    await run();
    saveContact(a.db, { ...c, state: "active" });
    await run();
    expect([all, early(a), listContacts(a.db).length]).toEqual([[], 0, 1]);
  });
});
