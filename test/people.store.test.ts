import { describe, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newFileId } from "../src/people/people.crypto.ts";
import { offerKeys } from "../src/people/people.db.ts";
import { filesDir, stageFile } from "../src/people/people.files.ts";
import { applyDelete, deleteChat, deleteMessage, prunePeople } from "../src/people/people.prune.ts";
import {
  addOutgoing, applyReceipts, chatDevices, chatList, chatPage, markRead, noteName, noteSent, outAccepted, outDropped, outQueue, patchChat, queueReceipts, resealUndelivered,
  saveSettings, sentSince, sentView, storeIncoming,
} from "../src/people/people.store.ts";
import { sendFile } from "./people.files.helpers.ts";
import { a, b, codeOf, DAY, get, hello, HOUR, id, onDisk, plenty, sealOne, T, texts, THIRD, useTwoDevices, write, type Env } from "./people.helpers.ts";

useTwoDevices();

/** `b` gets text number `n` from `a`. */
const got = (n: number, text: string, at = T) => storeIncoming(b.db, id(a), { id: `message-${n}`, at, opk: 0, content: { t: "msg", text } }, T);

describe("deleting and keeping", () => {
  test("a deleted message leaves no text, only a mark that stops a replay", () => {
    got(1, "SECRETWORD-one");
    got(2, "SECRETWORD-two");
    expect(onDisk(b)).toContain("SECRETWORD");
    expect(deleteMessage(b.db, id(a), "message-1", false, b.dir)).toEqual({ both: false });
    expect(chatPage(b.db, id(a)).messages.map((m) => [m.kind, m.text])).toEqual([["deleted", ""], ["msg", "SECRETWORD-two"]]);
    applyDelete(b.db, id(a), "message-2", T, b.dir);
    expect(onDisk(b)).not.toContain("SECRETWORD");
    expect([got(1, "x"), got(2, "x")]).toEqual(["known", "known"]);
    expect(codeOf(() => deleteMessage(b.db, id(a), "message-1", false, b.dir))).toBe("no-message");
  });

  test("their delete can come before the message, and can't touch the owner's messages", () => {
    applyDelete(b.db, id(a), "message-9", T, b.dir);
    expect(got(9, "too late")).toBe("known");
    expect(chatPage(b.db, id(a)).messages).toEqual([]);
    const m = write("mine");
    applyDelete(a.db, id(b), m, T, a.dir);
    expect(texts(a, b)).toEqual(["mine"]);
  });

  test("deleting an own message tells the other side and takes it out of the queue", () => {
    const m = write("oops");
    expect(deleteMessage(a.db, id(b), m, true, a.dir)).toEqual({ both: true });
    expect(outQueue(a.db, id(b)).map((o) => o.body)).toEqual([JSON.stringify({ t: "delete", id: m })]);
  });

  test("deleting a chat removes text, files and names; other chats, replay marks and the keep choice stay", async () => {
    const f = await sendFile("PRIVATENAME.pdf");
    f.put(0);
    got(1, "SECRETWORD");
    storeIncoming(b.db, THIRD, { id: "message-1", at: T, opk: 0, content: { t: "msg", text: "other chat" } }, T);
    noteName(b.db, id(a), "Alices-Mac");
    patchChat(b.db, id(a), { nickname: "Nickname1", keep: 7 });
    expect(chatDevices(b.db)).toContainEqual({ device: id(a), name: "Alices-Mac" });
    const secrets = ["SECRETWORD", "PRIVATENAME", "Alices-Mac", "Nickname1", f.row.sha256, f.row.key!];
    for (const s of secrets) expect(onDisk(b)).toContain(s);
    deleteChat(b.db, id(a), b.dir);
    for (const s of secrets) expect(onDisk(b)).not.toContain(s);
    expect(readdirSync(filesDir(b.dir))).toEqual([]);
    expect(chatPage(b.db, id(a)).messages).toEqual([]);
    expect(chatDevices(b.db)).toEqual([{ device: THIRD, name: null }]);
    expect(got(1, "again")).toBe("known");
    expect(f.put(1)).toBeNull();
    expect(outQueue(b.db, id(a)).map((o) => JSON.parse(o.body!))).toEqual([{ t: "cancel", id: f.row.wire }]);
    expect(chatList(b.db, [{ device: id(a), name: "a", link: "linked", online: false, lastSeen: null }]).chats[0]).toMatchObject({ nickname: null, keep: 7, last: null });
  });

  test("keep days per chat; a message still waiting to go out stays", () => {
    got(1, "old", T - 8 * DAY);
    got(2, "edge", T - 7 * DAY);
    got(3, "from the future", T + 99 * DAY);
    expect(prunePeople(b.db, T, b.dir).messages).toBe(0); // kept until deleted
    patchChat(b.db, id(a), { keep: 7 });
    expect(prunePeople(b.db, T, b.dir).messages).toBe(1);
    expect(texts(b, a)).toEqual(["edge", "from the future"]);
    expect(prunePeople(b.db, T + 8 * DAY, b.dir).messages).toBe(2);
    expect(got(1, "old")).toBe("known");
    write("waiting");
    patchChat(a.db, id(b), { keep: 7 });
    expect(prunePeople(a.db, T + 99 * DAY, a.dir).messages).toBe(0);
  });

  test("leftovers of a crash: a file without a row, an upload nobody sent", () => {
    const staged = stageFile(a.db, "x", new Uint8Array(3), T, a.dir, plenty);
    writeFileSync(join(filesDir(a.dir), newFileId()), "x");
    expect(prunePeople(a.db, T + DAY - 1, a.dir).files).toBe(1);
    expect(readdirSync(filesDir(a.dir))).toEqual([staged.id]);
    prunePeople(a.db, T + DAY, a.dir);
    expect(readdirSync(filesDir(a.dir))).toEqual([]);
    expect(codeOf(() => write("", { file: staged.id }))).toBe("no-file");
  });
});

describe("sending and receipts", () => {
  test("waiting, sent, delivered, read; never back", async () => {
    await hello(b, a);
    const m = write("halo");
    const state = () => sentView(a.db, id(b), m).state;
    const env = await sealOne(m);
    const out = outQueue(a.db, id(b))[0]!;
    expect({ ...JSON.parse(out.envelope!), at: T }).toEqual(env); // trying again sends the same bytes
    expect(state()).toBe("waiting");
    outAccepted(a.db, out.seq, T);
    expect(outQueue(a.db, id(b))).toEqual([]);
    expect(state()).toBe("sent");
    expect(await get(env)).toBe("new");
    expect([queueReceipts(b.db, id(a)), queueReceipts(b.db, id(a))]).toEqual([true, false]);
    expect(JSON.parse(outQueue(b.db, id(a))[0]!.body!)).toEqual({ t: "rcpt", items: [{ id: m, s: "delivered" }] });
    applyReceipts(a.db, id(b), [{ id: m, s: "read" }, { id: "not-here-1", s: "read" }]);
    applyReceipts(a.db, id(b), [{ id: m, s: "delivered" }]);
    expect(state()).toBe("read");
    saveSettings(a.db, { receipts: false });
    expect(state()).toBe("delivered"); // off hides theirs too
  });

  test("read receipts off: what was read then is never told, also not later", () => {
    got(1, "x");
    saveSettings(b.db, { receipts: false });
    expect(markRead(b.db, id(a), 1e9, T)).toBe(0);
    saveSettings(b.db, { receipts: true });
    queueReceipts(b.db, id(a));
    expect(queueReceipts(b.db, id(a))).toBe(false);
    expect(outQueue(b.db, id(a)).map((o) => JSON.parse(o.body!).items[0].s)).toEqual(["delivered"]);
  });

  test("not delivered for an hour: sealed again three times, not a fourth; a copy of a known one is confirmed again", async () => {
    await hello(b, a);
    const m = write("halo");
    let env!: Env;
    for (let i = 0; i < 4; i++) {
      env = await sealOne(m, T + i * HOUR);
      outAccepted(a.db, outQueue(a.db, id(b))[0]!.seq, T + i * HOUR);
      expect(resealUndelivered(a.db, id(b), T + (i + 1) * HOUR - 1)).toBe(0);
      expect(resealUndelivered(a.db, id(b), T + (i + 1) * HOUR)).toBe(i < 3 ? 1 : 0);
    }
    expect(await get(env)).toBe("new");
    queueReceipts(b.db, id(a));
    expect(await get(await sealOne(m))).toBe("known");
    expect(queueReceipts(b.db, id(a))).toBe(true);
  });

  test("a failed message can be sent again, once", () => {
    const m = write("halo");
    outDropped(a.db, outQueue(a.db, id(b))[0]!.seq);
    expect(sentView(a.db, id(b), m).state).toBe("failed");
    expect(addOutgoing(a.db, id(b), { retry: m }, T)).toBe(m);
    expect(outQueue(a.db, id(b)).map((o) => o.id)).toEqual([m]);
    expect(codeOf(() => addOutgoing(a.db, id(b), { retry: m }, T))).toBe("no-message");
  });

  test("bad input is refused and nothing is stored", () => {
    const send = (body: unknown) => codeOf(() => addOutgoing(a.db, id(b), body as never, T));
    expect([null, { text: 3 }, { text: "" }, { text: " \n" }, { text: "x".repeat(8001) }, { text: "", file: "../x" }, { text: "x", re: { id: "nope", mine: true } }, { text: "x", thumb: "!" }, { retry: "nope" }].map(send))
      .toEqual(["bad-request", "bad-request", "empty", "empty", "too-long", "no-file", "no-message", "bad-request", "no-message"]);
    expect([{ keep: 8 }, { nickname: 3 }, { muted: "x" }, null].map((p) => codeOf(() => patchChat(a.db, id(b), p as never)))).toEqual(Array(4).fill("bad-request"));
    expect(chatPage(a.db, id(b)).messages).toEqual([]);
    expect(outQueue(a.db, id(b))).toEqual([]);
  });

  test("the allowance counts one kind in one span", () => {
    for (const at of [T - HOUR, T - 1, T]) noteSent(a.db, "chunk", at);
    noteSent(a.db, "other", T);
    expect([sentSince(a.db, "chunk", T - HOUR), sentSince(a.db, "chunk", T - DAY), sentSince(a.db, "other", T - DAY)]).toEqual([2, 3, 1]);
  });
});

describe("what the page gets", () => {
  test("pages, the unread line, quotes and an unknown message", () => {
    for (let i = 0; i < 4; i++) got(i, `m${i}`);
    storeIncoming(b.db, id(a), { id: "message-4", at: T, opk: 0, content: { t: "unknown" } }, T);
    const p = chatPage(b.db, id(a), { limit: 2 });
    expect([p.messages.map((m) => m.kind), p.more]).toEqual([["msg", "unknown"], true]);
    const older = chatPage(b.db, id(a), { limit: 3, before: p.messages[0]!.seq });
    expect([older.messages.map((m) => m.text), older.more, older.firstUnread]).toEqual([["m0", "m1", "m2"], false, older.messages[0]!.seq]);
    expect(markRead(b.db, id(a), older.messages[1]!.seq, T)).toBe(3);
    const answer = addOutgoing(b.db, id(a), { text: "yes", re: { id: "message-1", mine: false } }, T);
    expect(sentView(b.db, id(a), answer).quote).toEqual({ id: "message-1", mine: false, text: "m1", fileName: null, gone: false });
    deleteMessage(b.db, id(a), "message-1", false, b.dir);
    expect(sentView(b.db, id(a), answer).quote).toMatchObject({ text: "", gone: true });
  });

  test("the list: newest first, muted chats not counted, too old after 15 minutes online", async () => {
    const c = (device: string, name: string, lastSeen: number | null = null) => ({ device, name, link: "linked" as const, online: false, lastSeen });
    got(1, "x\n y");
    storeIncoming(b.db, THIRD, { id: "message-1", at: T - 5, opk: 0, content: { t: "msg", text: "z" } }, T);
    patchChat(b.db, THIRD, { muted: true, nickname: " Nabila " });
    await offerKeys(b.db, id(a), T);
    const list = chatList(b.db, [c("Z".repeat(16), "zed"), c(THIRD, "c"), c(id(a), "a", T + HOUR / 4)]);
    expect(list.chats.map((x) => [x.name, x.nickname, x.unread, x.ready, x.last?.text ?? null])).toEqual([["a", null, 1, "old", "x y"], ["c", "Nabila", 1, "waiting", "z"], ["zed", null, 0, "waiting", null]]);
    expect(list.unread).toBe(1);
    expect(chatList(b.db, [c(id(a), "a", T + HOUR / 4 - 1)]).chats[0]!.ready).toBe("waiting");
  });
});

test("no error carries a text or a file name", async () => {
  await hello(b, a);
  const env = await sealOne(write("SECRETWORD"));
  const errors: string[] = [];
  const grab = async (fn: () => unknown) => {
    try {
      await fn();
    } catch (err) {
      for (let e = err as Error | undefined; e; e = e.cause as Error | undefined) errors.push(e.message);
    }
  };
  for (const s of [a, b]) s.db.run("CREATE TRIGGER boom BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'crash'); END");
  await grab(() => get(env));
  await grab(() => get({ ...env, n: env.n.slice(4) }));
  await grab(() => write("SECRETWORD"));
  writeFileSync(filesDir(a.dir), "a file where the folder should be");
  await grab(() => stageFile(a.db, "SECRETNAME.txt", new Uint8Array(3), T, a.dir, plenty));
  expect(errors.length).toBeGreaterThanOrEqual(4);
  expect(errors.join("\n")).not.toMatch(/SECRET/);
  expect(a.db.query("SELECT COUNT(*) AS n FROM files").get()).toEqual({ n: 0 });
});
