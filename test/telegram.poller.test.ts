import { afterEach, describe, expect, test } from "bun:test";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import type { PollerDeps, TelegramPoller, TelegramStore } from "../src/telegram/telegram.contracts.ts";
import { CONFLICT_PAUSE_MS, CONFLICT_RETRY_MS, createPoller, POLL_TIMEOUT_S, STALE_UPDATE_MS } from "../src/telegram/telegram.poller.ts";
import type { TgApi, TgUpdate } from "../src/telegram/telegram.types.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";

// The poller against the fake Bot API. The fake shortens each long-poll second to a few ms; the injected clock starts at
// real time (message dates come from it) and `sleep` advances it, so backoff and pauses take no real time.

const OWNER = { id: 42, first_name: "Owner" }; // test-only

/** The part of TelegramStore the poller uses, in memory. */
function offsetStore(): TelegramStore & { state: Map<string, string> } {
  let offset = 0;
  const state = new Map<string, string>();
  const no = () => { throw new Error("not used by the poller"); };
  return {
    state,
    offset: () => offset, setOffset: (n) => { offset = n; },
    get: (k) => state.get(k) ?? null, set: (k, v) => { if (v === null) state.delete(k); else state.set(k, v); },
    enqueue: no, due: no, retry: no, finish: no, sent: no, size: no, prune: no, close: no,
  };
}

let fake: FakeTelegram;
let poller: TelegramPoller | null = null;
afterEach(async () => {
  await poller?.stop();
  poller = null;
  await fake?.stop();
});

function setup(over: Partial<PollerDeps> = {}) {
  let skew = 0;
  const now = () => Date.now() + skew;
  const store = offsetStore();
  const seen: { update: TgUpdate; offset: number }[] = [];
  const events: string[] = [];
  const skipped: { stale: number; notPrivate: number }[] = [];
  const api = createTgApi(fake.token, fake.url);
  const deps: PollerDeps = {
    store, api: () => api, now,
    onUpdate: (u) => { seen.push({ update: u, offset: store.offset() }); },
    onDead: () => events.push("dead"),
    onConflict: (on) => events.push(`conflict:${on}`),
    ...over,
  };
  const sleep = async (ms: number) => { skew += ms; await Bun.sleep(1); };
  const opts = { sleep, random: () => 0.5, log: (l: string) => events.push(`log:${l}`), onSkipped: (n: { stale: number; notPrivate: number }) => skipped.push(n) };
  return { store, deps, seen, events, skipped, opts };
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await Bun.sleep(2);
  }
}

describe("telegram poller", () => {
  test("deletes a webhook first, then long-polls and saves the offset before handling", async () => {
    fake = startFakeTelegram({ msPerSecond: 5 });
    fake.setWebhook(true);
    const s = setup();
    poller = createPoller(s.deps, s.opts);
    poller.start();
    await until(() => fake.callsTo("getUpdates").length > 0);
    const a = fake.pushText(OWNER, "/status");
    const b = fake.pushText(OWNER, "hello");
    await until(() => s.seen.length === 2);
    expect(fake.calls[0]!.method).toBe("deleteWebhook");
    expect(s.seen.map((x) => [x.update.update_id, x.offset])).toEqual([[a.update_id, a.update_id + 1], [b.update_id, b.update_id + 1]]);
    expect(fake.callsTo("getUpdates")[0]!.params).toMatchObject({ timeout: POLL_TIMEOUT_S, allowed_updates: ["message", "callback_query"] });
    expect(poller.lastPollAt()).not.toBeNull();
    expect(s.store.state.get("lastPollAt")).toBeDefined();
    expect(s.events.filter((e) => e.startsWith("conflict"))).toEqual([]);
  });

  test("drops stale and non-private updates with a count; a failing handler does not stop the loop", async () => {
    fake = startFakeTelegram({ msPerSecond: 5 });
    const s = setup({ onUpdate: (u) => { if (u.message?.text === "boom") throw new Error("handler broke"); s.seen.push({ update: u, offset: 0 }); } });
    const old = Math.floor((Date.now() - STALE_UPDATE_MS - 60_000) / 1000);
    fake.pushUpdate({ message: { message_id: 1, from: { ...OWNER, is_bot: false }, chat: { id: 42, type: "private" }, date: old, text: "old" } });
    fake.pushUpdate({ message: { message_id: 2, from: { ...OWNER, is_bot: false }, chat: { id: -5, type: "group" }, date: Math.floor(Date.now() / 1000), text: "group" } });
    fake.pushText(OWNER, "boom");
    fake.pushText(OWNER, "fresh");
    poller = createPoller(s.deps, s.opts);
    poller.start();
    await until(() => s.seen.length === 1);
    expect(s.seen[0]!.update.message?.text).toBe("fresh");
    expect(s.skipped).toEqual([{ stale: 1, notPrivate: 1 }]);
    expect(s.events.some((e) => /update 3 handler failed: handler broke/.test(e))).toBe(true);
    expect(s.store.offset()).toBe(5);
  });

  test("409 is retried for about a minute, then pauses 5 min with a notice, and clears on success", async () => {
    fake = startFakeTelegram({ msPerSecond: 5 });
    const s = setup();
    const startedAt = s.deps.now();
    fake.script("getUpdates", ...Array.from({ length: 40 }, () => fakeError.conflict()));
    poller = createPoller(s.deps, s.opts);
    poller.start();
    await until(() => s.events.includes("conflict:true"));
    expect(poller.conflict()).toBe(true);
    expect(s.deps.now() - startedAt).toBeGreaterThanOrEqual(CONFLICT_RETRY_MS);
    await until(() => s.events.includes("conflict:false"));
    expect(poller.conflict()).toBe(false);
    expect(s.deps.now() - startedAt).toBeGreaterThanOrEqual(CONFLICT_RETRY_MS + CONFLICT_PAUSE_MS);
    expect(fake.callsTo("deleteWebhook").length).toBeGreaterThan(1); // re-deleted after 409s, in case a webhook came back
  });

  test("401 marks the token dead and stops polling", async () => {
    fake = startFakeTelegram({ msPerSecond: 5 });
    fake.revoke();
    const s = setup();
    poller = createPoller(s.deps, s.opts);
    poller.start();
    await until(() => s.events.includes("dead"));
    await Bun.sleep(30);
    expect(fake.callsTo("getUpdates")).toHaveLength(1);
  });

  test("a network failure backs off and recovers", async () => {
    fake = startFakeTelegram({ msPerSecond: 5 });
    fake.script("getUpdates", fakeError.server());
    const s = setup();
    poller = createPoller(s.deps, s.opts);
    poller.start();
    fake.pushText(OWNER, "after");
    await until(() => s.seen.length === 1);
    expect(s.events.some((e) => /getUpdates failed: telegram getUpdates: 502/.test(e))).toBe(true);
  });

  test("only one poller runs per process; stop frees the slot", async () => {
    fake = startFakeTelegram({ msPerSecond: 5 });
    const s = setup();
    poller = createPoller(s.deps, s.opts);
    poller.start();
    const second = createPoller(setup().deps, s.opts);
    expect(() => second.start()).toThrow(/already running/);
    await poller.stop();
    second.start();
    poller = second;
    fake.pushText(OWNER, "to second");
    await until(() => fake.callsTo("getUpdates").length >= 2);
  });

  test("stop() aborts a blocking getUpdates at once and handles nothing it carried", async () => {
    fake = startFakeTelegram({ msPerSecond: 60_000 }); // a long poll that would block for 50 min
    const real = createTgApi(fake.token, fake.url);
    let settled = 0;
    const api: TgApi = { call: <T>(m: string, p: Record<string, unknown> | FormData, t?: number, sig?: AbortSignal) => real.call<T>(m, p, t, sig).finally(() => { if (m === "getUpdates") settled++; }) };
    const s = setup({ api: () => api });
    poller = createPoller(s.deps, s.opts);
    poller.start();
    await until(() => fake.callsTo("getUpdates").length === 1);
    const started = Date.now();
    await poller.stop();
    await until(() => settled === 1, 100); // the request itself ended, not just the loop's interest in it
    expect(Date.now() - started).toBeLessThan(100);
    fake.pushText(OWNER, "after stop");
    await Bun.sleep(30);
    expect(s.seen).toHaveLength(0);
    expect(s.store.offset()).toBe(0);
    expect(fake.callsTo("getUpdates")).toHaveLength(1);
  });

  test("waits without polling while there is no token", async () => {
    fake = startFakeTelegram({ msPerSecond: 5 });
    const s = setup({ api: () => null });
    poller = createPoller(s.deps, s.opts);
    poller.start();
    await Bun.sleep(30);
    expect(fake.calls).toHaveLength(0);
  });
});
