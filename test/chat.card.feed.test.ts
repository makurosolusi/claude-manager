import { afterEach, describe, expect, test } from "bun:test";
import { PAGE_KEEP, PAGES_MAX } from "../src/chats/chats.feed.ts";
import type { ChatsLink } from "../src/chats/chats.link.ts";
import { ChatsFail } from "../src/chats/chats.mtcute.ts";
import { throttled } from "../src/chats/chats.signal.ts";
import { CHAT_PAGE, CHAT_TEXT_MAX, type ChatMessage } from "../src/chats/chats.types.ts";
import { ANA, answers, APP, bigGroup, closeLinks, doc, FakeTelegram, FakeVault, GROUP, key, linkWith, ME, msg, photo, PNG, reach, rpc, SESSION, sleep, STICKER, SUPER, until, user } from "./chat.card.fixture.ts";

// The list, the opened conversations and sending, through the real link and a Telegram that answers late or not at all.

afterEach(closeLinks);
const many = (chat: number, n: number, from = chat) => Array.from({ length: n }, (_, i) => msg(chat, i + 1, `m${i + 1}`, from));
const newest = { limit: CHAT_PAGE };

async function linked(tg: FakeTelegram, times = {}, changed?: () => void): Promise<ChatsLink> {
  const link = linkWith(tg, new FakeVault(APP, SESSION), times, changed);
  await reach(link, "ready");
  return link;
}
const family = () => {
  const tg = new FakeTelegram();
  tg.peers.push(bigGroup(SUPER, "Big"));
  return tg.chat(ANA, many(ANA, 3)).chat(GROUP, [msg(GROUP, 11, "hello", ANA), msg(GROUP, 12, "mine", ME)]).chat(SUPER, [msg(SUPER, 1, "big", ANA)]);
};
const row = async (link: ChatsLink, id: number) => (await reach(link, "ready")).chats.find((c) => c.id === String(id))!;
const texts = (m: ChatMessage[]) => m.map((x) => x.text);
const codeOf = (p: Promise<unknown>) => p.then(() => "ok", (err) => (err instanceof ChatsFail ? err.code : `not a refusal: ${err}`));
const send = (link: ChatsLink, id: number, text: string, k = key(1), over = {}) => link.send(String(id), { text, key: k, ...over });

describe("the list", () => {
  test("pinned first in Telegram's order, then the newest; channels are left out", async () => {
    const tg = family();
    tg.peers.push(bigGroup(SUPER - 1, "News", { megagroup: undefined, broadcast: true }));
    tg.chat(SUPER - 1, [msg(SUPER - 1, 99, "news", SUPER - 1)]);
    tg.kept(SUPER).dialog.pinned = true;
    const { chats } = await reach(await linked(tg), "ready");
    expect(chats.map((c) => c.name)).toEqual(["Big", "Family", "Ana"]);
  });

  test("60 are listed, also when more are channels", async () => {
    const tg = new FakeTelegram();
    for (let i = 1; i <= 90; i++) {
      tg.peers.push(bigGroup(SUPER - i, `n${i}`, { megagroup: undefined, broadcast: true }), user(5_000 + i, `p${i}`));
      tg.chat(SUPER - i, [msg(SUPER - i, i, "x", SUPER - i)]).chat(5_000 + i, [msg(5_000 + i, i, "x")]);
    }
    expect((await reach(await linked(tg), "ready")).chats).toHaveLength(60);
  });

  test("muted chats are not counted", async () => {
    const tg = family();
    Object.assign(tg.kept(ANA).dialog, { unreadCount: 2, readInboxMaxId: 1 });
    Object.assign(tg.kept(GROUP).dialog, { unreadCount: 9, notifySettings: { _: "peerNotifySettings", silent: true } });
    expect((await reach(await linked(tg), "ready")).unread).toBe(2);
  });

  test("a chat without a setting follows the account's; no answer about that leaves the list as it was", async () => {
    const tg = family();
    tg.quiet = { people: false, groups: true };
    Object.assign(tg.kept(ANA).dialog, { unreadCount: 2, readInboxMaxId: 1 });
    Object.assign(tg.kept(GROUP).dialog, { unreadCount: 9 });
    Object.assign(tg.kept(SUPER).dialog, { unreadCount: 1, readInboxMaxId: 0, notifySettings: { _: "peerNotifySettings", muteUntil: 0 } }); // unmuted by hand
    const link = await linked(tg);
    const list = await reach(link, "ready");
    expect(list.chats.map((c) => [c.name, c.muted]).sort()).toEqual([["Ana", false], ["Big", false], ["Family", true]]);
    expect(list.unread).toBe(3);
    tg.deletes(GROUP, [12]); // asks for the group again
    await until(() => tg.count("dialogsOf") === 1);
    await sleep(20);
    expect((await row(link, GROUP)).muted).toBe(true);

    const other = family();
    other.next.muted = [rpc("CHANNEL_INVALID")];
    expect((await reach(await linked(other), "ready")).chats).toHaveLength(3);
  });

  test("a message in a chat that is not listed brings that chat", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.peers.push(user(777, "New"));
    tg.chat(777, []).arrives(msg(777, 40, "first"), 777);
    expect((await until(() => row(link, 777))).last?.text).toBe("first");
  });

  test("case 4: a message in a supergroup that is not listed asks for it", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.peers.push(bigGroup(SUPER - 2, "Later"));
    tg.chat(SUPER - 2, []).arrives(msg(SUPER - 2, 40, "first", ANA), SUPER - 2);
    expect((await until(() => row(link, SUPER - 2))).last?.text).toBe("first");
    expect(tg.askedFor).toEqual([[SUPER - 2]]);
  });
});

describe("what happens in Telegram", () => {
  test("case 13: a message arrives in an open conversation: list and page change, rev grows", async () => {
    const tg = family();
    const link = await linked(tg);
    expect(texts((await link.page(String(ANA), newest)).messages)).toEqual(["m1", "m2", "m3"]);
    const { rev } = await row(link, ANA);
    tg.arrives(msg(ANA, 20, "again"), ANA);
    const now = await row(link, ANA);
    expect([now.last?.text, now.unread, now.rev > rev]).toEqual(["again", 1, true]);
    const page = await link.page(String(ANA), newest);
    expect([page.messages.at(-1)?.text, page.firstUnread, tg.count("history")]).toEqual(["again", 20, 1]);
  });

  test("case 13: 30 within a second are at most two frames", async () => {
    let frames = 0;
    const frame = throttled(() => { frames++; }, 200);
    const tg = family();
    await linked(tg, {}, () => frame.hit());
    await sleep(450);
    frames = 0;
    for (let i = 0; i < 30; i++) tg.arrives(msg(ANA, 20 + i, "x"), ANA);
    expect(frames).toBe(1); // the first at once
    await sleep(300);
    expect(frames).toBe(2);
    frame.stop();
  });

  test("case 14: he reads on his phone: unread falls here", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.arrives(msg(ANA, 20, "a"), ANA);
    tg.arrives(msg(ANA, 21, "b"), ANA);
    expect((await row(link, ANA)).unread).toBe(2);
    tg.reads(ANA, 20, 1);
    expect((await row(link, ANA)).unread).toBe(1);
    tg.reads(ANA, 21, 0);
    expect((await row(link, ANA)).unread).toBe(0);
  });

  test("case 14: deleted for everyone disappears here, also as the list's last line", async () => {
    const tg = family();
    const link = await linked(tg);
    await link.page(String(ANA), newest);
    await link.page(String(SUPER), newest);
    tg.deletes(ANA, [3]);
    expect(texts((await link.page(String(ANA), newest)).messages)).toEqual(["m1", "m2"]);
    await until(async () => (await row(link, ANA)).last?.text === "m2");
    tg.deletes(ANA, [1]); // the number 1 of a supergroup is another message
    expect(texts((await link.page(String(SUPER), newest)).messages)).toEqual(["big"]);
  });

  test("they read his message; an edit changes the text and keeps the quote", async () => {
    const tg = family();
    tg.kept(ANA).messages.push(msg(ANA, 4, "yes", ME, answers(2)));
    const link = await linked(tg);
    await link.page(String(ANA), newest);
    tg.reads(ANA, 4, 0, true);
    tg.edits(ANA, 4, { message: "yes!", editDate: 1_800_000_099 });
    const last = (await link.page(String(ANA), newest)).messages.at(-1)!;
    expect([last.text, last.state, last.edited, last.quote?.text]).toEqual(["yes!", "read", true, "m2"]);
    expect((await row(link, ANA)).last).toMatchObject({ text: "yes!", state: "read" });
  });

  test("an update that can't be read is skipped", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.arrives({ _: "message", id: 30, peerId: { _: "peerUser", userId: ANA } }, ANA);
    tg.arrives(msg(ANA, 31, "fine"), ANA);
    expect((await row(link, ANA)).last?.text).toBe("fine");
  });
});

describe("what is not asked for", () => {
  const NEWS = SUPER - 1;
  const withNews = () => {
    const tg = family();
    tg.peers.push(bigGroup(NEWS, "News", { megagroup: undefined, broadcast: true }));
    return tg.chat(NEWS, [msg(NEWS, 1, "news", NEWS)]);
  };
  /** Longer than the feed waits before it asks. */
  const ASKED_BY_NOW = 450;

  test("case 3: a post in a channel, new or edited: nothing is asked, nobody is told", async () => {
    let told = 0;
    const tg = withNews();
    await linked(tg, {}, () => { told++; });
    told = 0;
    tg.arrives(msg(NEWS, 2, "more", NEWS), NEWS);
    tg.edits(NEWS, 2, { message: "more!", editDate: 1_800_000_099 });
    await sleep(ASKED_BY_NOW);
    expect([tg.count("dialogsOf"), told]).toEqual([0, 0]);
  });

  test("case 3: a post in a channel while the list is read: not asked for either", async () => {
    const tg = withNews();
    tg.delay = 20;
    const link = linkWith(tg, new FakeVault(APP, SESSION));
    await link.look();
    await until(() => tg.count("dialogs") === 1);
    tg.arrives(msg(NEWS, 2, "more", NEWS), NEWS);
    tg.edits(NEWS, 1, { message: "news!", editDate: 1_800_000_099 });
    await reach(link, "ready");
    await sleep(ASKED_BY_NOW);
    expect(tg.count("dialogsOf")).toBe(0);
  });

  test("case 5: read or deleted while the list is read: asked again only for a listed chat", async () => {
    const tg = withNews();
    await linked(tg);
    tg.delay = 20;
    tg.line(false);
    tg.line(true);
    await until(() => tg.count("dialogs") === 2);
    tg.reads(31337, 1, 0, true);
    tg.deletes(NEWS, [1]);
    tg.reads(ANA, 3, 0);
    await until(() => tg.count("dialogsOf") === 1);
    expect(tg.askedFor).toEqual([[ANA]]);
  });
});

describe("the unread line", () => {
  test("case 1: more unread than the page holds: it is after the last read one", async () => {
    const tg = family();
    tg.kept(ANA).messages = many(ANA, 100);
    Object.assign(tg.kept(ANA).dialog, { unreadCount: 80, readInboxMaxId: 20 });
    const page = await (await linked(tg)).page(String(ANA), newest);
    expect([page.firstUnread, page.more]).toEqual([21, true]);
  });

  test("case 2: all on the page: the first of them; only marked by hand: none", async () => {
    const tg = family();
    tg.kept(ANA).messages = many(ANA, 100);
    Object.assign(tg.kept(ANA).dialog, { unreadCount: 3, readInboxMaxId: 97 });
    Object.assign(tg.kept(GROUP).dialog, { unreadMark: true });
    const link = await linked(tg);
    expect((await link.page(String(ANA), newest)).firstUnread).toBe(98);
    expect((await link.page(String(GROUP), newest)).firstUnread).toBeNull();
  });
});

describe("opening a conversation", () => {
  test("older pages come from Telegram, the newest one from memory", async () => {
    const tg = family();
    tg.kept(ANA).messages = many(ANA, 120);
    const link = await linked(tg);
    const first = await link.page(String(ANA), newest);
    expect([first.messages[0]!.seq, first.messages.length, first.more]).toEqual([71, 50, true]);
    const older = await link.page(String(ANA), { before: 71, limit: 50 });
    expect([older.messages[0]!.seq, older.messages.at(-1)!.seq, older.more, older.firstUnread]).toEqual([21, 70, true, null]);
    expect((await link.page(String(ANA), { before: 21, limit: 50 })).more).toBe(false);
    await link.page(String(ANA), newest);
    expect(tg.count("history")).toBe(3);
  });

  test("two opened at the same moment read it once", async () => {
    const tg = family();
    const link = await linked(tg);
    await Promise.all([link.page(String(ANA), newest), link.page(String(ANA), newest)]);
    expect(tg.count("history")).toBe(1);
  });

  test("a message that arrives while the page is read is on it", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.delay = 20;
    const page = link.page(String(ANA), newest);
    await sleep(25);
    tg.arrives(msg(ANA, 20, "in between"), ANA);
    await page;
    expect(texts((await link.page(String(ANA), newest)).messages).filter((x) => x === "in between")).toHaveLength(1);
  });

  test("quoted messages that are not on the page are asked for together", async () => {
    const tg = family();
    tg.kept(ANA).messages = [...many(ANA, 60), msg(ANA, 61, "a", ANA, answers(1)), msg(ANA, 62, "b", ANA, answers(2)), msg(ANA, 63, "c", ANA, answers(500))];
    const link = await linked(tg);
    const { messages } = await link.page(String(ANA), newest);
    expect(messages.slice(-3).map((m) => [m.quote?.text, m.quote?.gone])).toEqual([["m1", false], ["m2", false], ["", true]]);
    expect(tg.count("messages")).toBe(1);
  });

  test(`only ${PAGES_MAX} are kept, the one not used for longest goes`, async () => {
    const tg = new FakeTelegram();
    for (let i = 1; i <= PAGES_MAX + 1; i++) {
      tg.peers.push(user(5_000 + i, `p${i}`));
      tg.chat(5_000 + i, [msg(5_000 + i, i, "x")]);
    }
    const link = await linked(tg);
    for (let i = 1; i <= PAGES_MAX + 1; i++) await link.page(String(5_000 + i), newest);
    await link.page(String(5_002), newest);
    expect(tg.count("history")).toBe(PAGES_MAX + 1);
    await link.page("5001", newest);
    expect(tg.count("history")).toBe(PAGES_MAX + 2);
  });

  test(`one keeps its newest ${PAGE_KEEP}`, async () => {
    const tg = family();
    const link = await linked(tg);
    await link.page(String(ANA), newest);
    for (let i = 0; i < PAGE_KEEP + 5; i++) tg.arrives(msg(ANA, 20 + i, `n${i}`), ANA);
    const page = await link.page(String(ANA), { limit: 1_000 });
    expect([page.messages.length, page.more]).toEqual([PAGE_KEEP, true]);
  });
});

describe("reading", () => {
  test("only when told, up to that message, never what came after", async () => {
    const tg = family();
    const link = await linked(tg);
    await link.page(String(ANA), newest);
    tg.arrives(msg(ANA, 20, "a"), ANA);
    tg.arrives(msg(ANA, 21, "b"), ANA);
    await link.page(String(ANA), newest);
    expect(tg.count("read")).toBe(0);
    expect(await link.read(String(ANA), 20)).toEqual({ unread: 1 });
    expect(await link.read(String(ANA), 9_999)).toEqual({ unread: 0 });
    expect(tg.kept(ANA).dialog.readInboxMaxId).toBe(21);
    await link.read(String(ANA), 21);
    expect(tg.count("read")).toBe(2); // nothing left to tell
  });
});

describe("sending", () => {
  test("case 11: the same send twice at the same time, and later: one message, the same answer", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.delay = 20;
    const [a, b] = await Promise.all([send(link, ANA, "hey"), send(link, ANA, "hey")]);
    const c = await send(link, ANA, "hey");
    expect(a.message).toMatchObject({ text: "hey", mine: true, state: "sent" });
    expect([b, c]).toEqual([a, a]);
    expect(tg.kept(ANA).messages.filter((m) => m.message === "hey")).toHaveLength(1);
    expect(tg.count("send")).toBe(1);
    expect((await row(link, ANA)).last?.text).toBe("hey");
  });

  test("case 11: the answer was lost: tried again, Telegram says duplicate, the message is found", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.next.send = ["lost"];
    expect(await codeOf(send(link, ANA, "hey"))).toBe("unsure"); // case 8
    const { message } = await send(link, ANA, "hey");
    expect([message.text, tg.count("send")]).toEqual(["hey", 2]);
    expect(tg.randomIds[1]).toBe(tg.randomIds[0]!);
    expect(tg.kept(ANA).messages.filter((m) => m.message === "hey")).toHaveLength(1);
  });

  test("sent before, but no longer in the newest messages: unsure", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.next.send = [rpc("RANDOM_ID_DUPLICATE")];
    expect(await codeOf(send(link, ANA, "hey"))).toBe("unsure");
  });

  test("case 9: the connection never came up: nothing was handed over, offline", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.line(false);
    await until(() => tg.destroyed === 1);
    tg.down = true;
    expect(await codeOf(send(link, ANA, "hey"))).toBe("offline");
    expect(tg.count("send")).toBe(0);
  });

  test("the message it answers is looked up too slowly: told as not sent, and never sent later", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.delay = 200; // longer than a call may take
    expect(await codeOf(send(link, ANA, "hey", key(1), { re: tg.kept(ANA).messages[0]!.id }))).toBe("offline");
    await sleep(150);
    expect([tg.count("messages"), tg.count("send")]).toEqual([1, 0]);
  });

  test("case 10: what Telegram answers itself stays as it is", async () => {
    const tg = family();
    const link = await linked(tg);
    tg.next.send = [rpc("SLOWMODE_WAIT_%d", 30), rpc("CHAT_WRITE_FORBIDDEN")];
    expect([await codeOf(send(link, ANA, "x")), await codeOf(send(link, ANA, "x"))]).toEqual(["wait", "no-write"]);
  });

  test("case 12: what is refused, and why", async () => {
    const tg = family();
    tg.peers = tg.peers.map((p) => (p.id === 123 ? { ...p, defaultBannedRights: { _: "chatBannedRights", sendMessages: true, untilDate: 0 } } : p));
    const link = await linked(tg);
    expect(await codeOf(send(link, ANA, "  \n "))).toBe("empty");
    expect(await codeOf(send(link, ANA, "x".repeat(CHAT_TEXT_MAX + 1)))).toBe("too-long");
    expect(await codeOf(send(link, 31337, "x"))).toBe("no-chat");
    expect(await codeOf(send(link, SUPER, "x"))).toBe("no-write");
    expect(await codeOf(send(link, ANA, "x", key(2), { re: 500 }))).toBe("no-message");
    expect(await codeOf(send(link, ANA, "x", "short"))).toBe("bad-request");
    expect(tg.count("send")).toBe(0);
    tg.next.send = [rpc("CHAT_WRITE_FORBIDDEN"), rpc("USER_IS_BLOCKED")];
    expect([await codeOf(send(link, GROUP, "x", key(3))), await codeOf(send(link, ANA, "x", key(4)))]).toEqual(["no-write", "no-write"]);
  });

  test("an answer to a message carries its quote; the longest text goes", async () => {
    const link = await linked(family());
    expect((await send(link, ANA, "x".repeat(CHAT_TEXT_MAX), key(5), { re: 2 })).message.quote).toMatchObject({ id: "2", text: "m2", gone: false });
  });
});

describe("pictures", () => {
  test("a photo is fetched once, kept, and at most three at a time", async () => {
    const tg = family();
    tg.kept(ANA).messages = Array.from({ length: 8 }, (_, i) => msg(ANA, i + 1, "", ANA, photo(i + 1)));
    const link = await linked(tg);
    tg.delay = 5;
    const all = () => Promise.all(tg.kept(ANA).messages.map((m) => link.photo(String(ANA), m.id as number)));
    expect((await all())[0]).toEqual({ bytes: PNG, type: "image/png" });
    await all();
    expect([tg.count("picture"), tg.mostPictures]).toEqual([8, 3]);
  });

  test("a place that is too old is read again; no photo there and no avatar are refusals", async () => {
    const tg = family();
    tg.kept(ANA).messages.push(msg(ANA, 4, "", ANA, photo(4)));
    const link = await linked(tg);
    tg.next.picture = [rpc("FILE_REFERENCE_EXPIRED")];
    expect((await link.photo(String(ANA), 4)).type).toBe("image/png");
    expect(await codeOf(link.photo(String(ANA), 1))).toBe("no-message");
    expect(await codeOf(link.avatar(String(ANA)))).toBe("no-message");
  });

  test("a sticker's still comes from its place, also after a fresh look", async () => {
    const tg = family();
    tg.kept(ANA).messages.push(msg(ANA, 4, "", ANA, doc(4, "image/webp", [STICKER])));
    const link = await linked(tg);
    const { messages } = await link.page(String(ANA), newest);
    expect(messages.at(-1)!.media).toMatchObject({ kind: "sticker", still: "222/4" });
    tg.next.picture = [rpc("FILE_REFERENCE_EXPIRED")];
    expect((await link.photo(String(ANA), 4)).type).toBe("image/png");
    // Once from the place that was remembered, once from the message read again.
    expect([tg.count("messages"), tg.pictured.map((at) => (at as { type: string }).type)]).toEqual([1, ["sticker", "sticker"]]);
  });

  test("an avatar is fetched once", async () => {
    const tg = family();
    tg.peers = tg.peers.map((p) => (p.id === ANA ? user(ANA, "Ana", { photo: { _: "userProfilePhoto", photoId: (p.accessHash as object), dcId: 2 } }) : p));
    const link = await linked(tg);
    expect((await row(link, ANA)).avatar).toBeString();
    await link.avatar(String(ANA));
    expect((await link.avatar(String(ANA))).bytes).toEqual(PNG);
    expect(tg.count("picture")).toBe(1);
  });
});
