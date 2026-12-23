import { describe, expect, test } from "bun:test";
import { Subscribers } from "../src/host/host.dispatch.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { BURST_MS, createBurst, type Ring } from "../src/sounds/sounds.ring.ts";
import { createPeople, onPeopleChange, type PeopleChange } from "../src/people/people.host.ts";
import { CHANGE_GAP_MS, peopleNotices, PEOPLE_NOTICE_TITLE, type PeopleNoticeDeps } from "../src/people/people.notice.ts";
import type { PeopleChatEvent } from "../src/people/people.types.ts";
import { patchChat } from "../src/people/people.store.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { chatting, read, relay, say, useRelay } from "./people.flow.helpers.ts";

useRelay();

// The player and the system notifier are fakes: no sound is ever played here.

const NEW = { message: true, muted: false };
const CHANGE = { message: false, muted: false };
function host(o: Partial<PeopleNoticeDeps> = {}) {
  let t = 1_000_000;
  const events: PeopleChatEvent[] = [], os: string[] = [], log: string[] = [];
  const h = { events, os, log, played: 0, later: (ms: number) => { t += ms; } };
  const n = peopleNotices({
    asleep: () => false, quiet: () => false, soundOn: () => true, busy: () => false, tabVisible: () => false, port: 5757, now: () => t,
    emit: (e) => events.push(e), log: (l) => log.push(l), play: async () => (h.played++, { ok: true as const }), osNotify: async (title) => (os.push(title), { ok: true as const }), ...o,
  });
  return Object.assign(h, n);
}
const settled = () => new Promise((r) => setTimeout(r, 0));
const after = async (o: Partial<PeopleNoticeDeps>, c = NEW) => {
  const h = host(o);
  h.hear(c);
  await settled();
  h.dispose();
  return [h.events.map((e) => e.sound), h.played, h.os.length];
};

describe("a new message of a person", () => {
  test("pages are told, one sound, one system notice; none of it says who or what", async () => {
    const h = host();
    h.hear(NEW);
    await settled();
    expect(h.events).toEqual([{ type: "peopleChat", sound: true, port: 5757, at: 1_000_000 }]);
    expect([h.played, h.os, h.log]).toEqual([1, [PEOPLE_NOTICE_TITLE], []]);
    expect(PEOPLE_NOTICE_TITLE).toBe("New chat message");
  });

  test("muted, sleep mode, quiet hours: the page only, silently", async () => {
    expect(await after({}, { message: true, muted: true })).toEqual([[false], 0, 0]);
    expect(await after({ asleep: () => true })).toEqual([[false], 0, 0]);
    expect(await after({ quiet: () => true })).toEqual([[false], 0, 0]);
  });

  test("no sound while the owner records or talks, or when the message sound is off; a tab in front: no system notice", async () => {
    expect(await after({ busy: async () => true })).toEqual([[false], 0, 1]);
    expect(await after({ soundOn: (e) => e !== "chat" })).toEqual([[false], 0, 1]);
    expect(await after({ soundOn: (e) => e === "chat" })).toEqual([[true], 1, 1]);
    expect(await after({ tabVisible: () => true })).toEqual([[true], 1, 0]);
  });

  test("it rings as a chat; right after a manager's message rang, only the system notice comes", async () => {
    const rang: Ring[] = [];
    const h = host({ play: async (r) => (rang.push(r), { ok: true as const }) });
    h.hear(NEW);
    await settled();
    expect(rang).toEqual([{ event: "chat", soft: false }]);
    const burst = createBurst();
    burst.take("message", 1_000_000);
    expect(await after({ burst })).toEqual([[true], 0, 1]);
  });

  test("several at once make one sound and one notice; a muted one does not use it up", async () => {
    const h = host();
    h.hear({ message: true, muted: true });
    for (let i = 0; i < 3; i++) h.hear(NEW);
    await settled();
    expect([h.events.length, h.played, h.os.length]).toEqual([4, 1, 1]);
    expect(new Set(h.events.map((e) => e.at)).size).toBe(4); // each event is its own
    h.later(BURST_MS);
    h.hear(NEW);
    await settled();
    expect([h.played, h.os.length]).toEqual([2, 2]);
  });

  test("a failing player, notifier or rule is logged once, and the page is still told", async () => {
    const h = host({ play: async () => ({ ok: false as const, error: "exited with code 1" }), osNotify: async () => { throw new Error("no notifier"); } });
    for (let i = 0; i < 2; i++) {
      h.hear(NEW);
      await settled();
      h.later(BURST_MS);
    }
    expect(h.log).toEqual(["people chat: the chat sound did not play: exited with code 1", "people chat: the system notice did not show: no notifier"]);
    expect(await after({ busy: async () => { throw new Error("unreadable"); } })).toEqual([[true], 1, 1]);
  });
});

test("other changes reach the pages silently, at most once a second, and the last one is not lost", async () => {
  const h = host();
  for (let i = 0; i < 5; i++) h.hear(CHANGE);
  expect([h.events.length, h.played, h.os.length]).toEqual([1, 0, 0]);
  await Bun.sleep(CHANGE_GAP_MS + 50);
  expect(h.events.map((e) => e.sound)).toEqual([false, false]);
  h.dispose();
});

test("a real message over the relay reaches the listener without a name or text, muted or not, until it is taken off", async () => {
  const [a, b] = await chatting(relay());
  const heard: PeopleChange[] = [];
  const off = onPeopleChange((c) => heard.push(c));
  const people = createPeople(b.ctx); // as in the host: no listener of its own
  const send = async () => {
    say(a, b, "SECRETWORD");
    await a.people.round();
    await read(b, people);
  };
  await send();
  patchChat(b.chat, a.id, { muted: true });
  await send();
  off();
  await send();
  expect(heard).toEqual([{ message: true, muted: false }, { message: true, muted: true }]);
});

test("every open page gets the event once, however many feeds carry it", () => {
  const subscribers = new Subscribers();
  const got: unknown[][] = [[], []];
  const sockets = got.map((list) => ({ readyState: 1, data: { hello: true, subs: new Set<string>(), deviceId: null }, send: (s: string) => list.push(JSON.parse(s)), getBufferedAmount: () => 0, close: () => undefined }) as unknown as Ws);
  const feeds = createFeeds({ voiceTo: () => sockets, subscribe: (id, onEvent) => subscribers.add(id, onEvent as (e: HostEvent) => void) });
  for (const ws of sockets) feeds.watchVoice(ws);
  const event: PeopleChatEvent = { type: "peopleChat", sound: true, port: 5757, at: 7 };
  subscribers.emit(event);
  subscribers.emit(event);
  subscribers.emit({ ...event, at: 8 });
  expect(got).toEqual([[event, { ...event, at: 8 }], [event, { ...event, at: 8 }]]);
  feeds.stop();
});
