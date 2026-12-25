import { afterEach, describe, expect, test } from "bun:test";
import { GLOBAL_FEED, Subscribers } from "../src/host/host.dispatch.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { arrivalNotices, noticeText, playRing, PREVIEW_MAX, type ArrivalDeps } from "../src/host/review.notice.ts";
import { BURST_MS, createBurst, ringFor, SOFT_VOLUME, type RingEvent } from "../src/sounds/sounds.ring.ts";
import { OS_NOTIFY_KINDS } from "../src/host/notify.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { appSoundWav } from "../src/sounds/sounds.synth.ts";
import { DEFAULT_SOUND_VOLUME } from "../src/sounds/sounds.types.ts";
import { addCard, frameKey, isFrame, onceAcrossTabs, ring, sameComputer, tabPlays, type PeerMessage, type PopupCard } from "../src/web/lib/peer.notice.ts";
import { resetSoundRing } from "../src/web/lib/sound.ring.ts";

const arrival = (msgId: string, o: Record<string, unknown> = {}) =>
  ({ fromDevice: "DEVICE0000000001", msgId, threadId: "thread-1", target: "me/otter", state: "waiting" as const, from: "linked device named Rina, manager fox", to: "otter", text: "hello\n\u0007‮there", muted: false, ...o });

function host(o: Partial<ArrivalDeps> = {}) {
  let t = 1_000_000;
  const events: HostEvent[] = [], played: string[] = [], os: string[] = [], tg: string[] = [], log: string[] = [];
  const on = arrivalNotices({
    asleep: () => false, quiet: () => false, soundOn: () => true, tabVisible: () => false, port: 5757,
    emit: (e) => events.push(e), telegram: (a) => tg.push(a.msgId), log: (l) => log.push(l), now: () => t,
    play: async (r) => (played.push(`${r.event}${r.soft ? " soft" : ""}`), { ok: true as const }),
    osNotify: async (title) => (os.push(title), { ok: true as const }),
    ...o,
  });
  return { on, events, played, os, tg, log, later: (ms: number) => { t += ms; } };
}
const settled = () => new Promise((r) => setTimeout(r, 0));

describe("a friend's message arrives", () => {
  test("open pages get who wrote and one cleaned preview line; the host plays; no tab visible: an OS notice without the text", async () => {
    const h = host();
    h.on(arrival("m1", { text: `hi\n‮${"x".repeat(500)}` }));
    await settled();
    expect(h.events).toHaveLength(1);
    const e = h.events[0] as Extract<HostEvent, { type: "peerMessage" }>;
    expect(e).toMatchObject({ type: "peerMessage", id: "DEVICE0000000001:m1", threadId: "thread-1", sound: true, port: 5757 });
    expect(e.from).toContain("Rina");
    expect(e.preview.startsWith("hi x")).toBe(true);
    expect(e.preview.length).toBe(PREVIEW_MAX);
    expect(h.played).toHaveLength(1);
    expect(h.os).toHaveLength(1);
    expect(h.os[0]).not.toContain("xxx");
    expect(h.tg).toEqual(["m1"]);
  });

  test("the same message twice shows once; a burst makes one host sound and one OS notice", async () => {
    const h = host();
    h.on(arrival("m1"));
    h.on(arrival("m1"));
    h.on(arrival("m2"));
    await settled();
    expect(h.events.map((e) => (e as { id: string }).id)).toEqual(["DEVICE0000000001:m1", "DEVICE0000000001:m2"]);
    expect([h.played.length, h.os.length]).toEqual([1, 1]);
    h.later(BURST_MS);
    h.on(arrival("m3"));
    await settled();
    expect([h.played.length, h.os.length]).toEqual([2, 2]);
  });

  test("a visible tab means no OS notice", async () => {
    const h = host({ tabVisible: () => true });
    h.on(arrival("m1"));
    await settled();
    expect(h.os).toHaveLength(0);
  });

  test("muted or not waiting: nothing; asleep or quiet hours: the page notice only, silent", async () => {
    const h = host();
    h.on(arrival("m1", { muted: true }));
    h.on(arrival("m2", { state: "forwarded" }));
    expect([h.events.length, h.tg.length]).toEqual([0, 0]);
    for (const o of [{ asleep: () => true }, { quiet: () => true }]) {
      const s = host(o);
      s.on(arrival("m1"));
      await settled();
      expect(s.events[0]).toMatchObject({ sound: false });
      expect([s.played.length, s.os.length]).toEqual([0, 0]);
    }
  });

  test("each kind rings its own sound: a request firmly, handled and read softly; Telegram only for what needs the owner, no system notice for a handled one", async () => {
    const h = host();
    h.on(arrival("m0", { state: "direct" })); // the desk has yet to say
    expect(h.events).toHaveLength(0);
    const told = { request: ["request", 1, 1], answer: ["message", 1, 1], unanswered: ["message", 1, 1], read: ["message soft", 0, 1], handled: ["message soft", 0, 0] } as const;
    for (const [kind, [ring, tg, os]] of Object.entries(told)) {
      const before = [h.tg.length, h.os.length];
      h.on(arrival(kind, { state: "direct", kind }));
      await settled();
      expect(h.events.at(-1)).toMatchObject({ kind, sound: true });
      expect({ kind, ring: h.played.at(-1), tg: h.tg.length - before[0]!, os: h.os.length - before[1]! }).toEqual({ kind, ring, tg, os });
      h.later(BURST_MS);
    }
    expect(h.played).toHaveLength(5);
    expect(h.os[3]).toContain("was read");
    h.on(arrival("m9", { state: "direct", kind: "handled", muted: true }));
    expect(h.events).toHaveLength(5);
  });

  test("one sound per burst, but a request comes through after a softer one, with its system notice; nothing softer after a request", async () => {
    const h = host();
    for (const kind of ["handled", "read", "answer"]) h.on(arrival(kind, { state: "direct", kind }));
    await settled();
    expect([h.played, h.os.length]).toEqual([["message soft"], 1]);
    for (const kind of ["request", "answer"]) h.on(arrival(`${kind}2`, { state: "direct", kind }));
    h.on(arrival("request3", { state: "direct", kind: "request" }));
    await settled();
    expect([h.played, h.os.length]).toEqual([["message soft", "request"], 2]);
    h.later(BURST_MS);
    h.on(arrival("m5", { state: "direct", kind: "read" }));
    expect(h.played.at(-1)).toBe("message soft");
    expect(h.played).toHaveLength(3);
  });

  test("a chat message and a manager's share the burst on one computer", () => {
    const burst = createBurst();
    expect([burst.take("chat", 1), burst.take("message", 2), burst.take("request", 3), burst.take("request", 4), burst.take("chat", 5), burst.take("chat", 3 + BURST_MS)]).toEqual([true, false, true, false, false, true]);
  });

  test("handled and read stay silent while asleep, in quiet hours, muted or with their sound off", async () => {
    for (const o of [{ asleep: () => true }, { quiet: () => true }, { soundOn: (e: string) => e !== "message" }]) for (const kind of ["handled", "read"]) {
      const h = host(o);
      h.on(arrival("m1", { state: "direct", kind }));
      h.on(arrival("m2", { state: "direct", kind, muted: true }));
      await settled();
      expect(h.events).toMatchObject([{ kind, sound: false }]);
      expect(h.played).toEqual([]);
    }
  });

  test("an answer that turns out to be a request is told once more; the desk's quiet end of it is not", () => {
    const h = host();
    for (const kind of ["answer", "handled", "read", "request", "request", "unanswered"]) h.on(arrival("m1", { state: "direct", kind }));
    expect(h.events.map((e) => (e as { kind?: string }).kind)).toEqual(["answer", "request"]);
  });

  test("one held back by the hourly limit that a manager later only read is told again", () => {
    const h = host();
    for (const kind of ["handled", "handled", "read", "read"]) h.on(arrival("m1", { state: "direct", kind }));
    expect(h.events.map((e) => (e as { kind?: string }).kind)).toEqual(["handled", "read"]);
  });

  test("a failing player or notifier is logged once with the reason", async () => {
    const h = host({ play: async () => ({ ok: false as const, error: "afplay exited with code 1" }), osNotify: async () => ({ ok: false as const, error: "no notifier" }) });
    for (const id of ["m1", "m2"]) {
      h.on(arrival(id));
      await settled();
      h.later(BURST_MS);
    }
    expect(h.log.filter((l) => l.includes("afplay exited with code 1"))).toHaveLength(1);
    expect(h.log.filter((l) => l.includes("no notifier"))).toHaveLength(1);
  });

  test("the player's exit code is read, not only its start", async () => {
    const run = (code: number) => playRing({ soundMessage: "system:Glass" }, { event: "message", soft: false }, { platform: "darwin", resolve:() => "/x/Glass.aiff", spawn: () => ({ exited: Promise.resolve(code) }) });
    expect(await run(0)).toEqual({ ok: true });
    expect(await run(1)).toEqual({ ok: false, error: "afplay exited with code 1" });
  });

  test("the sound of the event is played, a soft one at a part of the volume", async () => {
    const cmds: string[][] = [];
    const run = (event: RingEvent, soft: boolean) => playRing({ soundRequest: "system:Basso", soundChat: "custom:hey.mp3", soundVolume: 0.8 }, { event, soft },
      { platform: "darwin", resolve: (id) => `/x/${id}`, spawn: (cmd) => (cmds.push(cmd), { exited: Promise.resolve(0) }) });
    await run("request", false);
    await run("chat", true);
    expect(cmds).toEqual([["afplay", "-v", "0.80", "/x/system:Basso"], ["afplay", "-v", (0.8 * SOFT_VOLUME).toFixed(2), "/x/custom:hey.mp3"]]);
    expect(await playRing({ soundChat: null }, { event: "chat", soft: false })).toEqual({ ok: false, error: "no chat sound is set" });
  });

  test("the OS notifier shows the message kind, and control characters never survive", () => {
    expect(OS_NOTIFY_KINDS).toContain("message");
    expect(noticeText("a\x1b[31m\r\nb c", 100)).toBe("a [31m b c");
  });
});

const EVENT: PeerMessage = { type: "peerMessage", id: "d:m1", threadId: "t", from: "Rina, manager fox", preview: "hello there", at: 1, sound: true, port: 5757 };

describe("the dashboard tab", () => {
  test("one card per conversation, a count for the next message, never the same message twice", () => {
    const one = addCard([], EVENT);
    expect(one).toMatchObject([{ thread: "t", ids: ["d:m1"], seq: 1 }]);
    expect(addCard(one, EVENT)).toBe(one);
    const two = addCard(one, { ...EVENT, id: "d:m2", preview: "again" });
    expect(two).toMatchObject([{ ids: ["d:m1", "d:m2"], latest: { preview: "again" }, seq: 2 }]);
    expect(addCard(two, { ...EVENT, id: "d:m3", threadId: "u" })).toMatchObject([{ thread: "t" }, { thread: "u", seq: 3 }]);
    expect(isFrame({ type: "peerMessage" })).toBe(false);
  });

  test("a known message comes back only as a request; a handled one never covers one that needs the owner", () => {
    const one = addCard([], { ...EVENT, kind: "answer" });
    expect(addCard(one, { ...EVENT, kind: "handled" })).toBe(one);
    expect(addCard(one, { ...EVENT, kind: "request" })).toMatchObject([{ ids: ["d:m1"], latest: { kind: "request" }, keys: ["d:m1", "d:m1:request"] }]);
    expect(addCard(one, { ...EVENT, id: "d:m2", kind: "handled" })).toMatchObject([{ ids: ["d:m1", "d:m2"], latest: { id: "d:m1", kind: "answer" } }]);
  });

  test("a read one stays under a handled one, and comes back after its own handled card, also when that one was closed", () => {
    const read = { ...EVENT, kind: "read" as const }, handled = { ...EVENT, kind: "handled" as const };
    expect(addCard(addCard([], read), { ...handled, id: "d:m2" })).toMatchObject([{ latest: { id: "d:m1", kind: "read" } }]);
    expect(addCard(addCard([], handled), read)).toMatchObject([{ ids: ["d:m1"], latest: { kind: "read" }, seq: 2 }]);
    expect(frameKey(read)).not.toBe(frameKey(handled));
  });

  test("the tab plays only on another computer than the host's, and only once unlocked", () => {
    const here = { hostname: "127.0.0.1", port: "5757" };
    expect(sameComputer(here, 5757)).toBe(true);
    expect(tabPlays(EVENT, here, true)).toBe(false);
    for (const away of [{ hostname: "100.64.0.8", port: "5757" }, { hostname: "office.localhost", port: "5757" }, { hostname: "localhost", port: "6001" }]) expect(tabPlays(EVENT, away, true)).toBe(true);
    const away = { hostname: "100.64.0.8", port: "5757" };
    expect(tabPlays(EVENT, away, false)).toBe(false);
    expect(tabPlays({ ...EVENT, sound: false }, away, true)).toBe(false);
  });

  test("several tabs: one plays per burst", async () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const played: string[] = [];
    let t = 1_000_000;
    const ring = (event: RingEvent) => onceAcrossTabs(event, () => void played.push(event), { storage, locks: undefined, now: () => t });
    for (const e of ["chat", "message", "request", "request", "message"] as const) await ring(e);
    expect(played).toEqual(["chat", "request"]); // a request still rings after a softer one
    t += BURST_MS;
    await ring("message");
    expect(played).toEqual(["chat", "request", "message"]);
  });

  test("with the settings out of reach the tab plays the event's own sound at the volume, a soft one at a part of it", async () => {
    const real = globalThis.AudioContext;
    const heard: { bytes: number; gain: number }[] = [];
    resetSoundRing();
    globalThis.AudioContext = class {
      destination = {};
      resume = async () => undefined;
      decodeAudioData = async (b: ArrayBuffer) => ({ bytes: b.byteLength });
      createGain = () => ({ gain: { value: 1 }, connect: () => undefined });
      createBufferSource = () => {
        const src = { buffer: { bytes: 0 }, onended: () => undefined as void, connect: (g: { gain: { value: number } }) => { src.out = g; return g; }, out: { gain: { value: 1 } },
          start: () => { heard.push({ bytes: src.buffer.bytes, gain: src.out.gain.value }); setTimeout(() => src.onended(), 0); } };
        return src;
      };
    } as unknown as typeof AudioContext;
    try {
      await ring({ event: "request", soft: false });
      await ring({ event: "message", soft: true });
    } finally {
      globalThis.AudioContext = real;
      resetSoundRing();
    }
    expect(heard).toEqual([{ bytes: appSoundWav("needs-you").length, gain: DEFAULT_SOUND_VOLUME }, { bytes: appSoundWav("message").length, gain: DEFAULT_SOUND_VOLUME * SOFT_VOLUME }]);
  });
});

describe("the dashboard server", () => {
  afterEach(() => setPrivacy(false));

  test("a message told again as read or as a request reaches the page, once each: one card, and only the request rings again", async () => {
    for (const [again, rings] of [["read", ["message"]], ["request", ["message", "request"]]] as const) {
      const subscribers = new Subscribers();
      const got: PeerMessage[] = [];
      const ws = { readyState: 1, data: { hello: true, subs: new Set<string>(), deviceId: null }, send: (s: string) => got.push(JSON.parse(s) as PeerMessage), getBufferedAmount: () => 0, close: () => undefined } as unknown as Ws;
      const feeds = createFeeds({ voiceTo: () => [ws], subscribe: (id, onEvent) => subscribers.add(id, onEvent as (e: HostEvent) => void) });
      feeds.watchVoice(ws);
      for (const kind of ["handled", "handled", again, again] as const) subscribers.emit({ ...EVENT, kind } as HostEvent);
      feeds.stop();
      expect(got.map((e) => e.kind)).toEqual(["handled", again]);
      expect(got.reduce(addCard, [] as readonly PopupCard[])).toMatchObject([{ ids: ["d:m1"], latest: { kind: again } }]);
      const store = new Map<string, string>(), rang: string[] = [];
      const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
      for (const e of got) await onceAcrossTabs(ringFor(e.kind).event, () => rang.push(ringFor(e.kind).event), { storage, now: () => 1_000_000 });
      expect(rang).toEqual([...rings]);
    }
  });

  test("every open page gets the notice once; privacy mode drops the preview", () => {
    const subscribers = new Subscribers();
    const got: Record<string, unknown>[][] = [[], []];
    const sockets = got.map((list) => ({ readyState: 1, data: { hello: true, subs: new Set<string>(), deviceId: null }, send: (s: string) => list.push(JSON.parse(s) as Record<string, unknown>), getBufferedAmount: () => 0, close: () => undefined }) as unknown as Ws);
    const feeds = createFeeds({ voiceTo: () => sockets, subscribe: (id, onEvent) => subscribers.add(id, onEvent as (e: HostEvent) => void) });
    for (const ws of sockets) feeds.watchVoice(ws);
    expect(subscribers.has(GLOBAL_FEED)).toBe(true);
    subscribers.emit(EVENT);
    subscribers.emit(EVENT);
    expect(got.map((g) => g.length)).toEqual([1, 1]);
    setPrivacy(true);
    subscribers.emit({ ...EVENT, id: "d:m2" });
    expect(got[0]![1]).toMatchObject({ id: "d:m2", preview: "" });
    feeds.stop();
  });
});
