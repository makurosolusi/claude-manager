import { afterEach, describe, expect, test } from "bun:test";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner, TgStateKey } from "../src/telegram/telegram.contracts.ts";
import { startTelegram, type ServiceWiring, type TelegramHost, type TelegramServices } from "../src/telegram/telegram.host.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import type { OutItem, TelegramSettings, TgApi } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// Host wiring of the follow-up thread: an open dashboard tab (watching) does not hold a follow-up back, with or without AFK;
// quiet hours hold it like any other notice, while the direct reply to the owner's message still goes out.

const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const MAIN = { id: "m-1", sessionId: "s-1", name: "Main", cwd: "/p/app", mode: "chat", status: "waiting", createdAt: "2026-12-01T00:00:00.000Z", lastEventAt: null } as ManagerRecord; // test-only
const FAKE_TOKEN = `123456789:${"A".repeat(35)}`; // test-only, not a real token
const CONCLUSION = `Kesimpulan: browser-use fits this repo. ${"Details of the analysis. ".repeat(12)}`.trim();

useTempHome();
let host: TelegramHost | undefined;
afterEach(() => host?.dispose());

function start(o: { afk?: boolean; settings?: Partial<TelegramSettings> } = {}) {
  const state = new Map<TgStateKey, string>(o.afk ? [["afk", "1"]] : []);
  const pushed: OutItem[] = [];
  const sent: { text: string; uuid: string }[] = [];
  let wiring: ServiceWiring | undefined;
  const services = (w: ServiceWiring): TelegramServices => {
    wiring = w;
    return {
      store: { get: (k) => state.get(k) ?? null, set: (k, v) => void (v === null ? state.delete(k) : state.set(k, v)), offset: () => 0, setOffset: () => undefined,
        enqueue: () => 1, due: () => [], retry: () => undefined, finish: () => undefined, sent: () => null, size: () => 0, prune: () => undefined, close: () => undefined },
      pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER, owner: () => OWNER, unpair: () => null,
        isOwner: (f, chat) => f?.id === OWNER.userId && chat.id === OWNER.chatId },
      callbacks: { issue: (a, t) => `${a}:${t}`, bind: () => undefined, redeem: () => null, peek: () => null },
      token: { state: () => "ok", read: async () => FAKE_TOKEN, set: async () => { throw new Error("not used"); }, remove: async () => false, markDead: () => undefined },
      outbox: { push: (i) => (pushed.push({ ...i, text: i.text.replace(MD_MARK, "") }), true), start: () => undefined, stop: async () => undefined, size: () => pushed.length },
      poller: { start: () => undefined, stop: async () => undefined, lastPollAt: () => null, conflict: () => false },
    };
  };
  const api: TgApi = { call: async <T,>() => ({ message_id: 1 }) as T };
  host = startTelegram({
    reg: { list: () => [MAIN], send: async (_id, text, uuid) => void sent.push({ text, uuid }) }, handlers: () => ({}), watching: () => true, log: () => undefined, osNotify: () => undefined,
    settings: () => ({ ...TELEGRAM_DEFAULTS, ...o.settings }), services, apiFor: () => api, secrets: async () => [], dashboardKey: "dashboard-key-for-tests",
  });
  const ev = (e: unknown): HostEvent => ({ type: "ev", managerId: MAIN.id, ev: e });
  const end = (uuid: string | null) => ev({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid });
  /** The owner asks on Telegram; the manager answers in that turn, then reports a result in a turn it started by itself. */
  async function conversation(): Promise<void> {
    await wiring!.poller.onUpdate({ update_id: 1, message: { message_id: 1, from: { id: OWNER.userId, is_bot: false, first_name: "Owner" }, chat: { id: OWNER.chatId, type: "private" }, date: 1, text: "analyse browser-use" } });
    const { text, uuid } = sent[0]!;
    host!.onEvent(ev({ type: "user", uuid, text }));
    host!.onEvent(ev({ type: "message", msgId: "m1", text: "Analysis running; I send the conclusion when done.", toolUses: [] }));
    host!.onEvent(end(uuid));
    host!.onEvent(ev({ type: "user", uuid: "n1", text: "<task-notification><task-id>t1</task-id></task-notification>" }));
    host!.onEvent(ev({ type: "message", msgId: "m2", text: CONCLUSION, toolUses: [] }));
    host!.onEvent(end(null));
  }
  return { pushed, conversation, texts: () => pushed.map((p) => p.text) };
}

describe("telegram host: follow-up wiring", () => {
  // One HOME per test: what was sent is persisted (follow.json), so a second conversation in one HOME would be a repeat.
  for (const afk of [false, true]) {
    test(`a dashboard tab merely open does not hold the follow-up back (AFK ${afk ? "on" : "off"})`, async () => {
      const s = start({ afk });
      await s.conversation();
      expect(s.texts()).toEqual(["Analysis running; I send the conclusion when done.", CONCLUSION]);
      expect(s.pushed[1]).toMatchObject({ kind: "done", urgent: false });
    });
  }

  test("quiet hours hold the follow-up like any notice; the direct reply still goes", async () => {
    const s = start({ settings: { quietHours: "00:00-23:59" } });
    await s.conversation();
    expect(s.texts()).toEqual(["Analysis running; I send the conclusion when done."]);
  });

  test("with the done kind switched off the follow-up is not sent", async () => {
    const s = start({ settings: { kinds: TELEGRAM_DEFAULTS.kinds.filter((k) => k !== "done") } });
    await s.conversation();
    expect(s.texts()).toEqual(["Analysis running; I send the conclusion when done."]);
  });
});

describe("closing cards (owner bug 2026-12-15: the same card every 1-3 minutes)", () => {
  test("five closing cards, as the Stop hook sends at every turn end, put nothing on Telegram", () => {
    const s = start();
    for (let i = 0; i < 5; i++) {
      host!.onCard(MAIN.id, { at: `2026-12-15T14:1${i}:00.000Z`, state: "done-debt", done: ["claude-manager [verified]"], debt: [{ kind: "unpushed", text: "31 unpushed commits, 31 unreleased changes" }], next: ["stable sidebar order + drag (coder)"], open: 0 } as Parameters<TelegramHost["onCard"]>[1]); // test-only: the screenshot's card
    }
    expect(s.pushed).toEqual([]);
  });
});
