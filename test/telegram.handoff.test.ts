import { afterEach, describe, expect, test } from "bun:test";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { awaitTelegramStop, startTelegram, TELEGRAM_STOP_TIMEOUT_MS, type ServiceWiring, type TelegramHost, type TelegramServices } from "../src/telegram/telegram.host.ts";
import { createOutbox } from "../src/telegram/telegram.outbox.ts";
import { createPoller } from "../src/telegram/telegram.poller.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import type { TgApi } from "../src/telegram/telegram.types.ts";
import { startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { useTempHome } from "./test.home.ts";

// A restart handoff: the old host's Telegram stops (dispose) and a second host starts on the same telegram.db and token,
// against the fake Bot API. Long polls last 5 s (100 ms per second), longer than the stop limit, so only an abort ends them.

const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const MS_PER_POLL_SECOND = 100;

useTempHome();
let fake: FakeTelegram;
const hosts: TelegramHost[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.dispose();
  await fake?.stop();
});

/** Calls across every host: getUpdates open right now and the most ever open at once; sendMessage can be held. */
function sharedApi() {
  const polls = { open: 0, max: 0 };
  let hold: { started: () => void; release: Promise<void> } | null = null;
  const apiFor = (token: string): TgApi => {
    const real = createTgApi(token, fake.url);
    return {
      async call(method, params, timeoutMs, signal) {
        if (method === "sendMessage" && hold) {
          const h = hold;
          hold = null;
          h.started();
          await h.release;
        }
        if (method !== "getUpdates") return real.call(method, params, timeoutMs, signal);
        polls.max = Math.max(polls.max, ++polls.open);
        try {
          return await real.call(method, params, timeoutMs, signal);
        } finally {
          polls.open--;
        }
      },
    };
  };
  /** The next sendMessage waits for the returned `release` before it reaches the fake. */
  const holdNextSend = () => {
    let release!: () => void;
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    hold = { started, release: new Promise<void>((r) => (release = r)) };
    return { begun, release };
  };
  return { polls, apiFor, holdNextSend };
}

/** A host over the real store, poller and outbox on telegram.db, paired with OWNER and holding the fake's token. */
function startHost(apiFor: (token: string) => TgApi, log: string[]): { host: TelegramHost; push: (text: string) => boolean } {
  let svc: TelegramServices | undefined;
  const services = (w: ServiceWiring): TelegramServices => {
    const db = openTelegramDb();
    const store = createStore({ db, now: w.now });
    return svc = {
      store,
      pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER, owner: () => OWNER, unpair: () => null, isOwner: (f) => f?.id === OWNER.userId },
      callbacks: createCallbacks({ db, now: w.now }),
      token: { state: () => "ok", read: async () => fake.token, set: async () => { throw new Error("not used"); }, remove: async () => false, markDead: () => undefined },
      outbox: createOutbox({ store, ...w.outbox }, { log: w.log, quiet: () => false }),
      poller: createPoller({ store, ...w.poller }, { log: w.log }),
    };
  };
  const host = startTelegram({
    reg: { list: () => [], send: async () => undefined }, handlers: () => ({}), watching: () => false, log: (l) => void log.push(l), osNotify: (t) => void log.push(`os:${t}`),
    settings: () => ({ ...TELEGRAM_DEFAULTS, enabled: true }), services, apiFor, secrets: async () => [], dashboardKey: "dashboard-key-for-tests", // test-only
  });
  hosts.push(host);
  return { host, push: (text) => svc!.outbox.push({ kind: "other", text, urgent: false }) };
}

async function until(cond: () => boolean, what: string, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

const texts = () => fake.callsTo("sendMessage").map((c) => String(c.params.text));
/** The texts still in tg_outbox, as persisted for the next host. */
function queued(): string[] {
  const db = openTelegramDb();
  try {
    return db.query<{ text: string }, []>("SELECT text FROM tg_outbox ORDER BY id").all().map((r) => r.text);
  } finally {
    db.close();
  }
}

describe("telegram: stop on a host handoff", () => {
  test("dispose aborts the open long poll well within the limit, and the next host's poller never overlaps it", async () => {
    fake = startFakeTelegram({ msPerSecond: MS_PER_POLL_SECOND });
    const api = sharedApi();
    const log: string[] = [];
    const { host: a } = startHost(api.apiFor, log);
    await a.ready;
    await until(() => api.polls.open === 1, "the first long poll");
    const t0 = Date.now();
    await awaitTelegramStop(a.dispose(), (l) => void log.push(l));
    expect(Date.now() - t0).toBeLessThan(TELEGRAM_STOP_TIMEOUT_MS / 2);
    expect(api.polls.open).toBe(0);

    const { host: b } = startHost(api.apiFor, log);
    await b.ready;
    await until(() => api.polls.open === 1, "the second host's long poll");
    expect(api.polls.max).toBe(1);
    expect(fake.callsTo("getUpdates")).toHaveLength(2);
    expect(log.filter((l) => /409|another|did not stop/.test(l))).toEqual([]);
  });

  test("an outbox send in flight during the stop is delivered exactly once across the two hosts", async () => {
    fake = startFakeTelegram({ msPerSecond: MS_PER_POLL_SECOND });
    const api = sharedApi();
    const log: string[] = [];
    const { host: a, push } = startHost(api.apiFor, log);
    await a.ready;
    const held = api.holdNextSend();
    // Two items: the first is held mid-send at the stop and finishes; the second is not started.
    expect(push("first item")).toBe(true);
    expect(push("second item")).toBe(true);
    await held.begun;
    const stopped = a.dispose();
    await Bun.sleep(50);
    held.release();
    await awaitTelegramStop(stopped, (l) => void log.push(l));
    expect(texts()).toEqual(["first item"]);
    expect(queued()).toEqual(["second item"]); // what a host exiting now leaves: the sent item recorded, the other due

    const { host: b } = startHost(api.apiFor, log);
    await b.ready;
    await until(() => texts().length === 2, "the second item from the next host");
    await Bun.sleep(100); // the next host's outbox is idle: nothing else goes out
    expect(texts()).toEqual(["first item", "second item"]);
    expect(log.filter((l) => /dropped|did not stop|failed/.test(l))).toEqual([]);
  });

  test("a stop during the per-chat gap sends nothing more; the next host sends the waiting item once", async () => {
    fake = startFakeTelegram({ msPerSecond: MS_PER_POLL_SECOND });
    const api = sharedApi();
    const log: string[] = [];
    const { host: a, push } = startHost(api.apiFor, log);
    await a.ready;
    expect(push("first item")).toBe(true);
    await until(() => texts().length === 1, "the first item");
    expect(push("second item")).toBe(true); // waits out the 1 s gap after the first
    await Bun.sleep(50);
    const t0 = Date.now();
    await awaitTelegramStop(a.dispose(), (l) => void log.push(l));
    expect(Date.now() - t0).toBeLessThan(TELEGRAM_STOP_TIMEOUT_MS / 2);
    expect(texts()).toEqual(["first item"]);
    expect(queued()).toEqual(["second item"]);

    const { host: b } = startHost(api.apiFor, log);
    await b.ready;
    await until(() => texts().length === 2, "the second item from the next host");
    await Bun.sleep(100);
    expect(texts()).toEqual(["first item", "second item"]);
    expect(queued()).toEqual([]);
  });

  test("a stop that outlasts the limit is logged and the host carries on", async () => {
    const log: string[] = [];
    const t0 = Date.now();
    await awaitTelegramStop(new Promise<void>(() => undefined), (l) => void log.push(l), 20);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(log).toEqual(["telegram: the poller and outbox did not stop within 20 ms; carrying on"]);
  });
});
