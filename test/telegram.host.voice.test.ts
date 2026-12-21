import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { startVoiceFor } from "../src/host/host.voice.ts";
import type { VoiceHost } from "../src/voice/voice.host.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { startTelegram, type ServiceWiring, type TelegramHost, type TelegramServices } from "../src/telegram/telegram.host.ts";
import { createOutbox } from "../src/telegram/telegram.outbox.ts";
import { createPoller } from "../src/telegram/telegram.poller.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import type { OutItem, TgApi } from "../src/telegram/telegram.types.ts";
import { startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { useTempHome } from "./test.home.ts";

// The voice hooks of the Telegram host (T-696 step B), against the fake Bot API; sendVoice is recorded because the fake lacks it.

const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const SECRET = "hunter2-very-secret"; // test-only
const MAIN = { id: "m-1", sessionId: "s-1", name: "Main", cwd: "/p/app", mode: "chat", status: "waiting", createdAt: "2026-12-01T00:00:00.000Z", lastEventAt: null } as ManagerRecord; // test-only
const NOW = 5_000_000;

useTempHome();
let fake: FakeTelegram;
let host: TelegramHost;
let tapped: OutItem[];
let voiceCalls: { method: string; form: FormData }[];

function start(o: { paired?: boolean; voice?: (i: OutItem) => void } = {}) {
  const paired = o.paired ?? true;
  const services = (w: ServiceWiring): TelegramServices => {
    const db = openTelegramDb();
    const store = createStore({ db, now: w.now });
    return {
      store,
      pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER, owner: () => (paired ? OWNER : null), unpair: () => null,
        isOwner: (f, chat) => f?.id === OWNER.userId && chat.id === OWNER.chatId },
      callbacks: createCallbacks({ db, now: w.now }),
      token: { state: () => "ok", read: async () => fake.token, set: async () => { throw new Error("not used"); }, remove: async () => false, markDead: () => undefined },
      outbox: createOutbox({ store, ...w.outbox }, { log: w.log, quiet: () => false }),
      poller: createPoller({ store, ...w.poller }, { log: w.log }),
    };
  };
  const apiFor = (t: string): TgApi => {
    const real = createTgApi(t, fake.url);
    return { call: async <T>(m: string, p: Record<string, unknown> | FormData, ms?: number, s?: AbortSignal) => (m === "sendVoice" ? (voiceCalls.push({ method: m, form: p as FormData }), { message_id: 77 } as T) : real.call<T>(m, p, ms, s)) };
  };
  host = startTelegram({
    reg: { list: () => [MAIN], send: async () => undefined }, handlers: () => ({}), watching: () => false, log: () => undefined, osNotify: () => undefined,
    settings: () => TELEGRAM_DEFAULTS, services, apiFor, secrets: async () => [SECRET], dashboardKey: "k", now: () => NOW, voice: o.voice ?? ((i) => void tapped.push(i)),
  });
}

beforeEach(() => {
  fake = startFakeTelegram({ msPerSecond: 20 });
  tapped = [];
  voiceCalls = [];
});
afterEach(async () => {
  await host.dispose();
  await fake.stop();
});

async function until(cond: () => boolean, what: string, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

describe("the voice hooks of the Telegram host", () => {
  test("push forwards each item to d.voice with the text masked", async () => {
    start();
    await host.ready;
    expect(host.ownerText(`done ${SECRET}`, "d1")).toBe("queued");
    expect(tapped.map((i) => i.text)).toEqual(["done ***"]);
    expect(tapped[0]).toMatchObject({ kind: "done", urgent: true, dedupe: "d1" });
  });

  test("a throwing voice callback never stops the push", async () => {
    start({ voice: () => { throw new Error("tts down"); } });
    await host.ready;
    expect(host.ownerText("hello", "d2")).toBe("queued");
    await until(() => fake.callsTo("sendMessage").some((c) => c.params.text === "hello"), "the message still sent");
  });

  test("sendVoice goes to the owner with a masked caption; voiceSendable is true once the loops run", async () => {
    start();
    expect(host.voiceSendable()).toBe(false);
    await host.ready;
    expect(host.voiceSendable()).toBe(true);
    expect(await host.sendVoice(new Blob([new Uint8Array([1])], { type: "audio/mpeg" }), `hi ${SECRET}`)).toBe(77);
    const form = voiceCalls[0]!.form;
    expect([form.get("chat_id"), form.get("caption"), (form.get("voice") as File).name]).toEqual([String(OWNER.chatId), "hi ***", "voice.mp3"]);
  });

  test("unpaired: not sendable and sendVoice rejects", async () => {
    start({ paired: false });
    await host.ready;
    expect(host.voiceSendable()).toBe(false);
    await expect(host.sendVoice(new Blob([]), "x")).rejects.toThrow(/no paired owner/);
  });

  test("ownerActiveAt is null until the owner writes, then the time of the message", async () => {
    start();
    await host.ready;
    expect(host.ownerActiveAt()).toBeNull();
    fake.pushText({ id: OWNER.userId, first_name: "Owner" }, "hello");
    await until(() => host.ownerActiveAt() !== null, "the owner's message");
    expect(host.ownerActiveAt()).toBe(NOW);
  });
});

describe("the host wiring of the voice (T-696 step C)", () => {
  // The same late binding as host.wiring.ts: Telegram starts first and offers items to a voice that exists later.
  function wire() {
    const offered: OutItem[] = [];
    let voice: { offerItem(i: OutItem): void } | undefined;
    let deps: Parameters<NonNullable<Parameters<typeof startVoiceFor>[0]["start"]>>[0] | null = null;
    start({ voice: (i) => voice?.offerItem(i) });
    return {
      offered,
      bind: () => {
        voice = { offerItem: (i) => void offered.push(i) };
        startVoiceFor({
          list: () => [MAIN], sleeping: () => false, claudeBin: "claude", notice: () => undefined, withdraw: () => undefined, toBrowser: () => undefined, log: () => undefined,
          isNode: () => false, start: (d) => ((deps = d), {} as VoiceHost),
          telegram: () => ({ sendable: () => host.voiceSendable(), sendVoice: (a, c) => host.sendVoice(a, c), ownerActiveAt: () => host.ownerActiveAt() }),
        });
        return deps!;
      },
    };
  }

  test("items pushed before the voice exists are dropped, later ones reach it", async () => {
    const w = wire();
    await host.ready;
    host.ownerText("early", "e1");
    w.bind();
    host.ownerText("late", "e2");
    expect(w.offered.map((i) => i.text)).toEqual(["late"]);
  });

  test("the engine's Telegram side sends a voice note through the real host", async () => {
    const w = wire();
    await host.ready;
    const d = w.bind();
    expect(d.telegram.sendable()).toBe(true);
    expect(d.telegram.ownerActiveAt()).toBeNull();
    await d.telegram.sendVoice(new Blob([new Uint8Array([1])], { type: "audio/mpeg" }), "spoken");
    expect(voiceCalls[0]!.form.get("caption")).toBe("spoken");
  });
});
