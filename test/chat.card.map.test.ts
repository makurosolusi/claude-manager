import { describe, expect, test } from "bun:test";
import { chatOf, messageOf, meOf, quoteFrom, type MapContext } from "../src/chats/chats.map.ts";
import { kindOf, troubleOf } from "../src/chats/chats.mtcute.ts";
import { ANA, answers, bigGroup, BOT, doc, FakeTelegram, GONE, GROUP, ME, msg, photo, rpc, service, smallGroup, STICKER, SUPER, thumb, user } from "./chat.card.fixture.ts";

// Telegram's answers as rows and messages of the contract. Raw answers go through the library's own classes, as in the program.

const PHONE = "628120000000"; // every made-up person has it
const world = (...peers: Record<string, unknown>[]) => {
  const tg = new FakeTelegram();
  tg.peers = [...peers, ...tg.peers.filter((p) => !peers.some((q) => q.id === p.id))];
  return tg;
};
const rowOf = (tg: FakeTelegram, id: number, messages: Record<string, unknown>[] = [msg(id, 5, "hi")], dialog = {}) => chatOf(tg.dialog({ id, messages, dialog }), ME);
const inGroup: MapContext = { selfId: ME, chat: GROUP, group: true, self: false, readOut: 10 };
const alone: MapContext = { selfId: ME, chat: ANA, group: false, self: false, readOut: 10 };

describe("a row of the list", () => {
  test("a person: name, unread, web address, last line; never the phone number", () => {
    const m = rowOf(world(), ANA, [msg(ANA, 5, "one\n two")], { unreadCount: 2, readInboxMaxId: 3, unreadMark: true, pinned: true })!;
    expect(m.row).toEqual({
      id: "222", name: "Ana", kind: "person", unread: 2, marked: true, muted: false, pinned: true, topics: false, canSend: true, avatar: null, web: "https://web.telegram.org/k/#222",
      last: { seq: 5, at: 1_800_000_005_000, mine: false, from: null, text: "one two", media: null, event: null, state: null },
    });
    expect(m.readIn).toBe(3);
    expect(JSON.stringify(m.row)).not.toContain(PHONE);
  });

  test("the web address: a username, a small group, a supergroup", () => {
    const tg = world(user(ANA, "Ana", { username: "ana_x" }), bigGroup(SUPER, "Big"));
    expect([ANA, GROUP, SUPER].map((id) => rowOf(tg, id, [msg(id, 5, "x", ANA)])!.row.web)).toEqual(["#@ana_x", "#-444", "#-123"].map((x) => `https://web.telegram.org/k/${x}`));
  });

  test("case 15: channel, deleted account, removed from a group, topics, empty name", () => {
    expect(rowOf(world(bigGroup(SUPER, "News", { megagroup: undefined, broadcast: true })), SUPER)).toBeNull();
    const deleted = rowOf(world(user(GONE, undefined, { deleted: true })), GONE)!.row;
    expect([deleted.kind, deleted.name, deleted.canSend]).toEqual(["deleted", "Deleted account", false]);
    const removed = rowOf(world({ _: "chatForbidden", id: -GROUP, title: "Old" }), GROUP, [])!.row;
    expect([removed.name, removed.canSend, removed.last]).toEqual(["Old", false, null]);
    expect(rowOf(world(smallGroup(GROUP, "Left", { left: true })), GROUP, [])!.row.canSend).toBe(false);
    expect(rowOf(world(bigGroup(SUPER, "Topics", { forum: true })), SUPER, [])!.row.topics).toBe(true);
    const nameless = rowOf(world(user(ANA, "")), ANA)!.row;
    expect(nameless.name).toBe("No name");
    expect(JSON.stringify(nameless)).not.toContain(PHONE);
  });

  test("himself is Saved Messages, a bot is a bot, muted is muted", () => {
    expect(rowOf(world(), ME)!.row).toMatchObject({ kind: "self", name: "Saved Messages" });
    expect(rowOf(world(), BOT)!.row.kind).toBe("bot");
    expect(rowOf(world(), ANA, undefined, { notifySettings: { _: "peerNotifySettings", muteUntil: 2_147_483_647 } })!.row.muted).toBe(true);
    expect(meOf(world().message(msg(ANA, 1, "x")).sender as never)).toEqual({ id: "222", name: "Ana" });
  });

  test("a group where only admins write", () => {
    const rights = { _: "chatBannedRights", sendMessages: true, untilDate: 0 };
    expect(rowOf(world(bigGroup(SUPER, "Quiet", { defaultBannedRights: rights })), SUPER, [])!.row.canSend).toBe(false);
    expect(rowOf(world(bigGroup(SUPER, "Mine", { defaultBannedRights: rights, creator: true })), SUPER, [])!.row.canSend).toBe(true);
  });
});

describe("a message", () => {
  const tg = world();
  test("his own is sent, then read; another's in a group has its writer", () => {
    expect(messageOf(tg.message(msg(ANA, 11, "x", ME)), alone).message).toMatchObject({ mine: true, state: "sent", from: null });
    expect(messageOf(tg.message(msg(ANA, 9, "x", ME)), alone).message.state).toBe("read");
    expect(messageOf(tg.message(msg(GROUP, 9, "x", ANA)), inGroup).message).toMatchObject({ id: "9", seq: 9, kind: "msg", mine: false, state: null, from: { id: "222", name: "Ana" } });
  });

  test("a photo is a finished picture of at most 1280 pixels", () => {
    const { message, photoAt } = messageOf(tg.message(msg(ANA, 7, "look", ANA, photo(1))), alone);
    expect(message.file).toEqual({ id: "222/7", name: "photo.jpg", size: 90_000, state: "done", moved: 90_000, picture: true, program: false, thumb: null, shape: { width: 1280, height: 960 }, pause: null });
    expect([message.media, photoAt !== null]).toEqual([null, true]);
  });

  test("a photo that destroys itself is not opened here", () => {
    const { message, photoAt } = messageOf(tg.message(msg(ANA, 7, "", ANA, photo(1, { ttlSeconds: 10 }))), alone);
    expect([message.file, message.media?.kind, photoAt]).toEqual([null, "photo", null]);
  });

  test("case 15: a kind of message nobody knows is media \"other\", never a crash", () => {
    expect(messageOf(tg.message(msg(ANA, 7, "text stays", ANA, { media: { _: "messageMediaFromTheFuture" } })), alone).message).toMatchObject({ text: "text stays", media: { kind: "other" } });
    expect(messageOf(tg.message(service(GROUP, 8, ANA, { _: "messageActionFromTheFuture" })), inGroup).message).toMatchObject({ text: "", event: { what: "other" } });
    expect(messageOf(tg.message(msg(GROUP, 9, "who?", 555)), inGroup).message.text).toBe("who?"); // its writer is missing from the answer
  });

  test("media the card only names", () => {
    const of = (media: object) => messageOf(tg.message(msg(ANA, 7, "", ANA, { media })), alone).message.media;
    expect(of({ _: "messageMediaContact", phoneNumber: "62899", firstName: "Cici", lastName: "", vcard: "", userId: 0 })).toEqual({ kind: "contact", name: "Cici", size: null, seconds: null });
    expect(of({ _: "messageMediaGeo", geo: { _: "geoPoint", long: 1, lat: 1, accessHash: 0 } })?.kind).toBe("location");
  });

  test("a link's preview is no media", () => {
    expect(messageOf(tg.message(msg(ANA, 7, "https://x.y", ANA, { media: { _: "messageMediaWebPage", webpage: { _: "webPageEmpty", id: 1 } } })), alone).message.media).toBeNull();
  });

  test("Telegram's own lines: calls, joined, left, title", () => {
    const event = (action: object, chat = GROUP, from = ANA) => messageOf(tg.message(service(chat, 8, from, action as never)), chat === GROUP ? inGroup : alone).message.event;
    expect(event({ _: "messageActionPhoneCall", callId: 1, reason: { _: "phoneCallDiscardReasonMissed" } }, ANA)).toMatchObject({ what: "missed" });
    expect(event({ _: "messageActionPhoneCall", callId: 1, duration: 65 }, ANA)).toMatchObject({ what: "call", seconds: 65 });
    expect(event({ _: "messageActionChatAddUser", users: [BOT] })).toMatchObject({ what: "joined", who: "Helper" });
    expect(event({ _: "messageActionChatDeleteUser", userId: ANA })).toMatchObject({ what: "left", who: "Ana" });
    expect(event({ _: "messageActionChatEditTitle", title: "New" })).toEqual({ what: "title", who: "Ana", text: "New", seconds: null });
  });

  test("a quote is looked up, filled, or gone", () => {
    const m = messageOf(tg.message(msg(GROUP, 9, "yes", ME, answers(5))), inGroup);
    expect(m.re).toBe(5);
    const target = messageOf(tg.message(msg(GROUP, 5, "coming?", ANA)), inGroup).message;
    expect(quoteFrom(m.message, target, true)).toMatchObject({ quoteFrom: "Ana", quote: { id: "5", mine: false, text: "coming?", gone: false } });
    expect(quoteFrom(m.message, null, true)).toMatchObject({ quoteFrom: null, quoteMedia: null, quote: { text: "", gone: true } });
    // Without words: what it is, and a name only when it has one of its own.
    expect(quoteFrom(m.message, { ...target, text: "", file: { name: "photo.jpg" } as never }, true)).toMatchObject({ quoteMedia: "photo", quote: { text: "", fileName: null } });
    expect(quoteFrom(m.message, { ...target, text: "", media: { kind: "file", name: "a.pdf", size: 1, seconds: null } }, true)).toMatchObject({ quoteMedia: "file", quote: { fileName: "a.pdf" } });
  });
});

describe("the still of a sticker or a moving picture", () => {
  const tg = world();
  const of = (media: Record<string, unknown>) => {
    const { message, photoAt } = messageOf(tg.message(msg(ANA, 7, "", ANA, media)), alone);
    expect(message.file).toBeNull();
    return { media: message.media!, at: photoAt as { type?: string; raw?: { type?: string }; width?: number } | null };
  };
  const video = { _: "documentAttributeVideo", duration: 3, w: 640, h: 640 };
  const outline = { _: "photoPathSize", type: "j", bytes: new Uint8Array([1]) };
  const stripped = { _: "photoStrippedSize", type: "i", bytes: new Uint8Array([1, 40, 40, 0]) };

  test("a static sticker is its own file, unless that is too big", () => {
    const small = of(doc(1, "image/webp", [STICKER], [thumb("m", 320, 320)]));
    expect([small.media.still, small.media.name, small.at?.type]).toEqual(["222/7", "😂", "sticker"]);
    const big = of(doc(1, "image/webp", [STICKER], [thumb("m", 320, 320)], {}, 1024 * 1024 + 1));
    expect([big.media.still, big.at?.raw?.type]).toEqual(["222/7", "m"]);
  });

  test("an animated or video sticker is its biggest real thumbnail of at most 512 px", () => {
    const moving = { _: "videoSize", type: "v", w: 500, h: 500, size: 900 };
    for (const [mime, attributes] of [["application/x-tgsticker", [STICKER]], ["video/webm", [STICKER, video]]] as const) {
      const got = of(doc(1, mime, [...attributes], [outline, thumb("m", 320, 320), thumb("s", 90, 90), thumb("x", 800, 800), moving]));
      expect([got.media.still, got.at?.raw?.type]).toEqual(["222/7", "m"]);
    }
  });

  test("no real picture of at most 512 px: no still", () => {
    for (const thumbs of [[], [outline], [stripped], [thumb("x", 800, 800)]]) {
      const got = of(doc(1, "application/x-tgsticker", [STICKER], thumbs));
      expect(["still" in got.media, got.at]).toEqual([false, null]);
    }
  });

  test("video, GIF, round video: the biggest up to 320 px, else the smallest", () => {
    const all = [stripped, thumb("s", 90, 90), thumb("x", 800, 800), thumb("m", 320, 180)];
    const kinds = { video: [video], gif: [video, { _: "documentAttributeAnimated" }], round: [{ ...video, roundMessage: true }] };
    for (const [kind, attributes] of Object.entries(kinds)) {
      const got = of(doc(1, "video/mp4", attributes, all));
      expect([got.media.kind, got.media.still, got.at?.raw?.type]).toEqual([kind, "222/7", "m"]);
      expect(of(doc(1, "video/mp4", attributes, [thumb("w", 2560, 1440), thumb("x", 800, 450)])).at?.raw?.type).toBe("x");
      expect("still" in of(doc(1, "video/mp4", attributes, [stripped])).media).toBe(false);
    }
  });

  test("what destroys itself, a dice, a plain file: no still", () => {
    const thumbs = [thumb("m", 320, 320)];
    for (const media of [
      doc(1, "image/webp", [STICKER], thumbs, { ttlSeconds: 10 }),
      doc(1, "video/mp4", [video], thumbs, { ttlSeconds: 10 }),
      doc(1, "application/pdf", [], thumbs),
      { media: { _: "messageMediaDice", value: 3, emoticon: "🎲" } },
    ]) {
      const got = of(media);
      expect(["still" in got.media, got.at]).toEqual([false, null]);
    }
  });
});

describe("a quote of another chat", () => {
  test("case 11: it has no number to go to, whether Telegram names one or not", () => {
    const tg = world();
    const of = (replyTo: object) => messageOf(tg.message(msg(ANA, 9, "yes", ME, { replyTo: { _: "messageReplyHeader", ...replyTo } })), alone);
    const replyFrom = { _: "messageFwdHeader", date: 1_800_000_000, fromName: "Dodo" };
    const elsewhere = of({ replyFrom, replyToMsgId: 5, replyToPeerId: { _: "peerUser", userId: BOT }, quoteText: "there" });
    const unnumbered = of({ replyFrom, quoteText: "there" });
    for (const m of [elsewhere, unnumbered]) expect([m.message.quote?.id, m.message.quote?.text, m.re]).toEqual(["", "there", null]);
  });
});

describe("Telegram's errors", () => {
  test("each kind, by its code only", () => {
    expect(["AUTH_KEY_UNREGISTERED", "SESSION_REVOKED", "SESSION_EXPIRED"].map((c) => troubleOf(rpc(c)).kind)).toEqual(["ended", "ended", "ended"]);
    expect(troubleOf(rpc("API_ID_INVALID")).kind).toBe("app");
    expect(troubleOf(rpc("FLOOD_WAIT_%d", 42))).toEqual({ kind: "wait", ms: 42_000, everywhere: true });
    expect(troubleOf(rpc("SLOWMODE_WAIT_%d", 5))).toEqual({ kind: "wait", ms: 5_000, everywhere: false });
    expect(troubleOf(rpc("CHAT_WRITE_FORBIDDEN")).kind).toBe("no-write");
    expect(troubleOf(new Error("boom")).kind).toBe("failed");
  });
  test("the log gets a code or a kind, never a sentence with a name in it", () => {
    expect(kindOf(rpc("PEER_ID_INVALID"))).toBe("PEER_ID_INVALID");
    expect(kindOf(new TypeError("Ana is not here"))).toBe("TypeError");
    expect(kindOf({ text: "hello Ana" })).toBe("object");
  });
});
