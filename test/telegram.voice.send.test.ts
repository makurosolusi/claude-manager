import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner, SentMedia } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { startTelegram, type ServiceWiring, type TelegramHost, type TelegramServices } from "../src/telegram/telegram.host.ts";
import { createInbound, type InboundDeps } from "../src/telegram/telegram.inbound.ts";
import { createOutbox } from "../src/telegram/telegram.outbox.ts";
import { createPending } from "../src/telegram/telegram.pending.ts";
import { createPoller } from "../src/telegram/telegram.poller.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import type { OutItem, TgApi, TgCallbackQuery, TgMessage } from "../src/telegram/telegram.types.ts";
import { createVoiceSend, type VoiceSendDeps } from "../src/telegram/telegram.voice.send.ts";
import { startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { useTempHome } from "./test.home.ts";

// Voice notes to the owner against the fake Bot API with fake audio: no speech provider, no sound.

const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const SECRET = "hunter2-very-secret"; // test-only
const MAIN = { id: "m-1", sessionId: "s-1", name: "Main", cwd: "/p/app", mode: "chat", status: "working", createdAt: "2026-12-01T00:00:00.000Z", lastEventAt: null } as ManagerRecord; // test-only
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 1, 2]); // test-only: an ID3 header
const LONG = `The build for ${SECRET} passed and everything is ready. `.repeat(12);

useTempHome();
let fake: FakeTelegram;
let host: TelegramHost | undefined;

beforeEach(() => {
  fake = startFakeTelegram({ msPerSecond: 20 });
});
afterEach(async () => {
  await host?.dispose();
  host = undefined;
  await fake.stop();
});

async function until(cond: () => boolean, what: string, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

const press = (data: string, messageId: number, id = "q1"): TgCallbackQuery =>
  ({ id, from: { id: OWNER.userId, is_bot: false, first_name: "Owner" }, data, message: { message_id: messageId, date: 1, chat: { id: OWNER.chatId, type: "private" } } }) as TgCallbackQuery;
const buttonData = (params: Record<string, unknown>) => (params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard[0]![0]!;
const tracked = { key: "k-1", uuid: "u-1", managerId: MAIN.id, question: "is it done?", asked: false };

/** The real host on fake services; `spoken` seeds a message he had sent by voice before a restart. */
async function startHost(o: { spoken?: boolean } = {}) {
  const made: string[] = [];
  const kept: SentMedia[] = [];
  const delivered: string[] = [];
  const services = (w: ServiceWiring): TelegramServices => {
    const db = openTelegramDb();
    const store = createStore({ db, now: w.now });
    if (o.spoken) createPending(store, w.log).save({ ...tracked, since: Date.now(), spoken: true });
    return {
      store,
      pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER, owner: () => OWNER, unpair: () => null,
        isOwner: (f, chat) => f?.id === OWNER.userId && chat.id === OWNER.chatId },
      callbacks: createCallbacks({ db, now: w.now }),
      token: { state: () => "ok", read: async () => fake.token, set: async () => { throw new Error("not used"); }, remove: async () => false, markDead: () => undefined },
      outbox: createOutbox({ store, ...w.outbox }, { log: w.log, quiet: () => false }),
      poller: createPoller({ store, ...w.poller }, { log: w.log }),
      history: { sent: () => undefined, dropped: () => undefined, received: () => undefined, media: async (m) => void kept.push(m), recent: () => [], quoted: () => null, list: () => ({ messages: [], more: false }), prune: () => undefined, close: () => undefined },
    };
  };
  const h = startTelegram({
    reg: { list: () => [MAIN], send: async (_id, _text, uuid) => void delivered.push(uuid) }, handlers: () => ({}), watching: () => false, log: () => undefined, osNotify: () => undefined,
    settings: () => TELEGRAM_DEFAULTS, services, apiFor: (t): TgApi => createTgApi(t, fake.url), secrets: async () => [SECRET], dashboardKey: "k",
    makeAudio: async (text) => (made.push(text), { audio: MP3 }),
  });
  host = h;
  await h.ready;
  const answer = (uuid: string, text: string) => {
    for (const ev of [{ type: "user", uuid, text: "q" }, { type: "message", msgId: "a", text, toolUses: [] }, { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 0, terminalReason: null, userMessageUuid: uuid }]) {
      h.onEvent({ type: "ev", managerId: MAIN.id, ev } as Parameters<TelegramHost["onEvent"]>[0]);
    }
  };
  return { made, kept, delivered, answer, host: h };
}

describe("voice notes through the Telegram host", () => {
  test("a spoken question, kept over a restart, gets the text and then one note replying to it", async () => {
    const h = await startHost({ spoken: true });
    await until(() => h.delivered.length === 0, "recovery");
    await Bun.sleep(50);
    h.answer(tracked.uuid, "Yes, it is done.");
    await until(() => h.kept.length === 1, "the note in the history");
    const methods = fake.calls.map((c) => c.method);
    expect(methods.indexOf("sendMessage")).toBeLessThan(methods.indexOf("sendVoice"));
    expect(methods).toContain("sendChatAction");
    expect(fake.callsTo("sendVoice")).toHaveLength(1);
    expect((fake.callsTo("sendVoice")[0]!.params.reply_parameters as { message_id: number }).message_id).toBe(h.kept[0]!.messageId - 1);
    expect(h.made).toEqual(["Yes, it is done."]);
    expect(h.kept[0]).toMatchObject({ as: "document", caption: "Voice note" });
  });

  test("a long follow-up report stays text with a Listen button; speakNote sends a masked note", async () => {
    const h = await startHost();
    fake.pushText({ id: OWNER.userId, first_name: "Owner" }, "please report");
    await until(() => h.delivered.length === 1, "the delivery");
    await Bun.sleep(20);
    h.answer(h.delivered[0]!, "On it.");
    // The manager's own turn (no user message): its result is a follow-up.
    for (const ev of [{ type: "message", msgId: "b", text: `Result: ${LONG}`, toolUses: [] }, { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 0, terminalReason: null, userMessageUuid: null }]) {
      h.host.onEvent({ type: "ev", managerId: MAIN.id, ev } as Parameters<TelegramHost["onEvent"]>[0]);
    }
    await until(() => fake.callsTo("sendMessage").some((c) => c.params.reply_markup !== undefined), "the report with its button");
    expect(buttonData(fake.callsTo("sendMessage").find((c) => c.params.reply_markup !== undefined)!.params).text).toBe("Listen");
    expect(fake.callsTo("sendVoice")).toHaveLength(0);

    expect(await h.host.speakNote(`The key is ${SECRET} now.`)).toBeNull();
    expect(fake.callsTo("sendVoice")).toHaveLength(1);
    expect(h.made).toHaveLength(1);
    expect(h.made[0]).not.toContain(SECRET);
  });

  test("a typed question gets no note; a long answer has a button and one press sends one masked note", async () => {
    const h = await startHost();
    fake.pushText({ id: OWNER.userId, first_name: "Owner" }, "please report");
    await until(() => h.delivered.length === 1, "the delivery");
    await Bun.sleep(20);
    h.answer(h.delivered[0]!, LONG);
    await until(() => fake.callsTo("sendMessage").some((c) => c.params.reply_markup !== undefined), "the answer with its button");
    const sent = fake.callsTo("sendMessage").find((c) => c.params.reply_markup !== undefined)!;
    expect(buttonData(sent.params).text).toBe("Listen");
    await Bun.sleep(100);
    expect(fake.callsTo("sendVoice")).toHaveLength(0);

    // The fake numbers messages from 1: his own is 1, the answer 2.
    fake.pushUpdate({ callback_query: press(buttonData(sent.params).callback_data, 2) });
    await until(() => fake.callsTo("editMessageReplyMarkup").length === 1, "the button gone");
    expect(fake.callsTo("sendVoice")).toHaveLength(1);
    expect(h.made).toHaveLength(1);
    expect(h.made[0]).not.toContain(SECRET);
    expect(h.made[0]).toContain("The build for passed"); // the mask itself is not read aloud
  });
});

/** createVoiceSend alone, with real button nonces. */
function sender(o: Partial<VoiceSendDeps> = {}) {
  const callbacks = createCallbacks({ db: openTelegramDb(), now: Date.now });
  const pushed: OutItem[] = [];
  const api = createTgApi(fake.token, fake.url);
  const voice = createVoiceSend({
    api: () => api, chatId: () => OWNER.chatId, callbacks, push: (i) => void pushed.push(i), redact: (t) => t.replaceAll(SECRET, "***"), secrets: async () => [], quiet: () => false,
    language: () => "en", now: Date.now, log: () => undefined, makeAudio: async () => ({ audio: MP3 }), ...o,
  });
  const button = () => {
    const nonce = voice.answer(LONG, false).buttons![0]![0]!.callback_data;
    callbacks.bind([nonce], OWNER.chatId, 7);
    return press(nonce, 7);
  };
  return { voice, callbacks, pushed, button };
}

describe("createVoiceSend", () => {
  test("a short typed answer carries nothing; without a voice nothing carries anything", () => {
    expect(sender().voice.answer("Done.", false)).toEqual({});
    expect(sender({ makeAudio: undefined }).voice.answer(LONG, true)).toEqual({});
  });

  test("a failed note tells him why and leaves the button usable", async () => {
    let fail = true;
    const s = sender({ makeAudio: async () => (fail ? { why: "no voice today" } : { audio: MP3 }) });
    const q = s.button();
    expect(s.voice.press(q, OWNER.userId)).toBe(true);
    await until(() => fake.callsTo("answerCallbackQuery").length === 1, "the failure toast");
    expect(fake.callsTo("answerCallbackQuery")[0]!.params.text).toBe("Voice note not sent: no voice today");
    expect(fake.callsTo("editMessageReplyMarkup")).toHaveLength(0);
    expect(s.callbacks.peek(q, OWNER.userId)).not.toBeNull();
    fail = false;
    await Bun.sleep(10);
    s.voice.press(q, OWNER.userId);
    await until(() => fake.callsTo("editMessageReplyMarkup").length === 1, "the button gone");
    expect(fake.callsTo("sendVoice")).toHaveLength(1);
    expect(s.callbacks.peek(q, OWNER.userId)).toBeNull();
  });

  test("a second press while working does nothing, and a slow failure comes as a message", async () => {
    let done: (r: { why: string }) => void = () => undefined;
    let calls = 0;
    const s = sender({ pressAnswerMs: 20, makeAudio: () => (calls++, new Promise<{ why: string }>((r) => { done = r; })) });
    const q = s.button();
    s.voice.press(q, OWNER.userId);
    s.voice.press(q, OWNER.userId);
    await until(() => fake.callsTo("answerCallbackQuery").length === 2, "both presses answered");
    done({ why: "too slow" });
    await until(() => s.pushed.length === 1, "the message");
    expect(s.pushed[0]!.text).toBe("Voice note not sent: too slow");
    expect(calls).toBe(1);
  });

  test("an asked-for note is no reply to a message; a failure returns why", async () => {
    let fail = false;
    const s = sender({ makeAudio: async () => (fail ? { why: "no voice today" } : { audio: MP3 }) });
    expect(await s.voice.speak("Read this.")).toBeNull();
    expect(fake.callsTo("sendVoice")).toHaveLength(1);
    expect(fake.callsTo("sendVoice")[0]!.params.reply_parameters).toBeUndefined();
    fail = true;
    expect(await s.voice.speak("Again.")).toBe("no voice today");
    expect(fake.callsTo("sendVoice")).toHaveLength(1);
  });

  test("a secret stored after Telegram started is masked before cleaning changes it: reply, Listen and asked-for", async () => {
    const later = "newer_secret_value*9"; // test-only: cleaning would turn _ and * into spaces
    const texts: string[] = [];
    const s = sender({ secrets: async () => [later], makeAudio: async (text) => (texts.push(text), { audio: MP3 }) });
    const answer = `The key is ${later} now. `.repeat(20);
    const carried = s.voice.answer(answer, true);
    s.voice.sent({ kind: "other", text: answer, urgent: true, ...carried }, [1]);
    const nonce = carried.buttons![0]![0]!.callback_data;
    s.callbacks.bind([nonce], OWNER.chatId, 7);
    s.voice.press(press(nonce, 7), OWNER.userId);
    await s.voice.speak(`Read ${later} aloud.`);
    await until(() => texts.length === 3, "three notes");
    for (const text of texts) expect(text).not.toContain("secret");
  });

  test("quiet hours send the note silently, one note at a time in order", async () => {
    const texts: string[] = [];
    let busy = 0, most = 0;
    const s = sender({ quiet: () => true, makeAudio: async (text) => {
      most = Math.max(most, ++busy);
      await Bun.sleep(20);
      busy--;
      texts.push(text);
      return { audio: MP3 };
    } });
    s.voice.sent({ kind: "other", text: "a", urgent: true, ...s.voice.answer("First answer.", true) }, [1]);
    s.voice.sent({ kind: "other", text: "b", urgent: true, ...s.voice.answer("Second answer.", true) }, [2]);
    await until(() => fake.callsTo("sendVoice").length === 2, "both notes");
    expect(texts).toEqual(["First answer.", "Second answer."]);
    expect(most).toBe(1);
    expect(fake.callsTo("sendVoice").map((c) => c.params.disable_notification)).toEqual(["true", "true"]);
  });
});

describe("which messages are spoken", () => {
  function inbound(forwarded: boolean) {
    const tracks: boolean[] = [];
    const quick: boolean[] = [];
    const sent: OutItem[] = [];
    const router = createInbound({
      pairing: { isOwner: () => true } as unknown as InboundDeps["pairing"], callbacks: {} as InboundDeps["callbacks"], api: () => null, push: (i) => void sent.push(i),
      target: () => MAIN.id, managers: () => [MAIN], nameOf: () => "Main", sessionOf: () => "s-1", deliver: async () => undefined, call: (async () => ({ items: [] })) as unknown as InboundDeps["call"],
      recordOrder: () => undefined, track: (_id, _uuid, _text, spoken) => void tracks.push(spoken), setAfk: () => undefined, onCandidate: () => undefined, now: Date.now, log: () => undefined,
      listen: async () => ({ text: "what happened today", notice: null }),
      fastLane: async (text) => (text === "status" ? "All good." : null),
      voice: { answer: (_text, spoken) => (quick.push(spoken), {}), press: () => false },
    });
    const message = (extra: Partial<TgMessage>) => router.onUpdate({ update_id: 1, message: { message_id: 1, date: 1, from: { id: OWNER.userId, first_name: "Owner" }, chat: { id: OWNER.chatId, type: "private" }, ...(forwarded ? { forward_origin: {} } : {}), ...extra } as TgMessage });
    return { tracks, quick, message };
  }

  test("his own voice note is spoken; typed words and a forwarded note are not", async () => {
    const own = inbound(false);
    await own.message({ voice: {} } as Partial<TgMessage>);
    await until(() => own.tracks.length === 1, "the voice note delivered");
    await own.message({ text: "and typed" });
    await own.message({ text: "status" });
    expect(own.tracks).toEqual([true, false]);
    expect(own.quick).toEqual([false]);

    const other = inbound(true);
    await other.message({ voice: {} } as Partial<TgMessage>);
    await until(() => other.tracks.length === 1, "the forwarded note delivered");
    expect(other.tracks).toEqual([false]);
  });
});
