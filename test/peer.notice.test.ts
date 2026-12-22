import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { GLOBAL_FEED, Subscribers } from "../src/host/host.dispatch.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { arrivalNotices, BURST_MS, noticeText, playMessageSound, PREVIEW_MAX, type ArrivalDeps } from "../src/host/review.notice.ts";
import { OS_NOTIFY_KINDS } from "../src/host/notify.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { PeerNoticeToast } from "../src/web/components/peer.notice.tsx";
import { addNotice, onceAcrossTabs, sameComputer, tabPlays, type PeerMessage } from "../src/web/lib/peer.notice.ts";

const arrival = (msgId: string, o: Record<string, unknown> = {}) =>
  ({ fromDevice: "DEVICE0000000001", msgId, threadId: "thread-1", target: "me/otter", state: "waiting" as const, from: "linked device named Rina, manager fox", to: "otter", text: "hello\n\u0007‮there", muted: false, ...o });

function host(o: Partial<ArrivalDeps> = {}) {
  let t = 1_000_000;
  const events: HostEvent[] = [], played: string[] = [], os: string[] = [], tg: string[] = [], log: string[] = [];
  const on = arrivalNotices({
    asleep: () => false, quiet: () => false, soundOn: () => true, tabVisible: () => false, port: 5757,
    emit: (e) => events.push(e), telegram: (a) => tg.push(a.msgId), log: (l) => log.push(l), now: () => t,
    play: async () => (played.push("x"), { ok: true as const }),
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

  test("a request, an answer and no automatic reply ring; one the desk handled reaches the page only, silently, and does not use up the burst", async () => {
    const h = host();
    h.on(arrival("m0", { state: "direct" })); // the desk has yet to say
    expect(h.events).toHaveLength(0);
    h.on(arrival("m0", { state: "direct", kind: "handled" }));
    await settled();
    expect(h.events).toMatchObject([{ id: "DEVICE0000000001:m0", kind: "handled", sound: false }]);
    expect([h.tg.length, h.played.length, h.os.length]).toEqual([0, 0, 0]);
    for (const [i, kind] of (["request", "answer", "unanswered"] as const).entries()) {
      h.on(arrival(kind, { state: "direct", kind }));
      await settled();
      expect(h.events.at(-1)).toMatchObject({ kind, sound: true });
      expect([h.tg.length, h.played.length, h.os.length]).toEqual([i + 1, i + 1, i + 1]);
      h.later(BURST_MS);
    }
    h.on(arrival("m9", { state: "direct", kind: "handled", muted: true }));
    expect(h.events).toHaveLength(4);
  });

  test("an answer that turns out to be a request is told once more; the desk's quiet end of it is not", () => {
    const h = host();
    for (const kind of ["answer", "handled", "request", "request", "unanswered"]) h.on(arrival("m1", { state: "direct", kind }));
    expect(h.events.map((e) => (e as { kind?: string }).kind)).toEqual(["answer", "request"]);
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
    const run = (code: number) => playMessageSound({ soundMessage: "system:Glass" }, { platform: "darwin", resolve:() => "/x/Glass.aiff", spawn: () => ({ exited: Promise.resolve(code) }) });
    expect(await run(0)).toEqual({ ok: true });
    expect(await run(1)).toEqual({ ok: false, error: "afplay exited with code 1" });
  });

  test("the OS notifier shows the message kind, and control characters never survive", () => {
    expect(OS_NOTIFY_KINDS).toContain("message");
    expect(noticeText("a\x1b[31m\r\nb c", 100)).toBe("a [31m b c");
  });
});

const EVENT: PeerMessage = { type: "peerMessage", id: "d:m1", threadId: "t", from: "Rina, manager fox", preview: "hello there", at: 1, sound: true, port: 5757 };

describe("the dashboard tab", () => {
  test("one notice for a burst, never the same message twice", () => {
    const one = addNotice(null, EVENT);
    expect(one?.ids).toEqual(["d:m1"]);
    expect(addNotice(one, EVENT)).toBe(one);
    expect(addNotice(one, { ...EVENT, id: "d:m2", preview: "again" })).toMatchObject({ ids: ["d:m1", "d:m2"], latest: { preview: "again" } });
    expect(addNotice(null, { type: "peerMessage" })).toBeNull();
  });

  test("a known message comes back only as a request; a handled one never covers one that needs the owner", () => {
    const one = addNotice(null, { ...EVENT, kind: "answer" });
    expect(addNotice(one, { ...EVENT, kind: "handled" })).toBe(one);
    expect(addNotice(one, { ...EVENT, kind: "request" })).toMatchObject({ ids: ["d:m1"], latest: { kind: "request" } });
    expect(addNotice(one, { ...EVENT, id: "d:m2", kind: "handled" })).toMatchObject({ ids: ["d:m1", "d:m2"], latest: { id: "d:m1", kind: "answer" } });
  });

  test("the notice says why it is shown; a frame without a kind reads as a request", () => {
    const html = (kind?: PeerMessage["kind"]) => renderToStaticMarkup(createElement(PeerNoticeToast, { notice: { ids: ["a"], latest: { ...EVENT, ...(kind ? { kind } : {}) } }, onClose: () => undefined }));
    expect(html()).toContain("needs your yes or no");
    expect(html("answer")).toContain("A friend answered");
    expect(html("unanswered")).toContain("got no automatic reply");
    expect(html("handled")).toContain("New message from a friend");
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
    let played = 0, t = 1_000_000;
    const ring = () => onceAcrossTabs(() => void played++, { storage, locks: undefined, now: () => t });
    await ring();
    await ring();
    expect(played).toBe(1);
    t += BURST_MS;
    await ring();
    expect(played).toBe(2);
  });

  test("the notice says who and shows the preview as plain text, with a button to open it", () => {
    const html = renderToStaticMarkup(createElement(PeerNoticeToast, { notice: { ids: ["a", "b"], latest: { ...EVENT, preview: "<img src=x>" } }, onClose: () => undefined }));
    expect(html).toContain("2 new messages");
    expect(html).toContain("Rina, manager fox");
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).toContain("Open message");
  });

  test("Open message goes to that very conversation, whatever kind of message it is", () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "location");
    const at = { hash: "" };
    Object.defineProperty(globalThis, "location", { configurable: true, value: at });
    /** The notice's button, found in the element tree the hook-free component returns. */
    const button = (node: unknown): { onClick: () => void } | null => {
      if (Array.isArray(node)) return node.map(button).find(Boolean) ?? null;
      const props = (node as { props?: { children?: unknown; onClick?: () => void } } | null)?.props;
      if (!props) return null;
      return props.onClick && props.children === "Open message" ? { onClick: props.onClick } : button(props.children);
    };
    try {
      for (const kind of ["request", "answer", "unanswered", "handled", undefined] as const) {
        let closed = 0;
        at.hash = "";
        button(PeerNoticeToast({ notice: { ids: ["a"], latest: { ...EVENT, threadId: "T 1", kind } }, onClose: () => void closed++ }))!.onClick();
        expect([kind, at.hash, closed]).toEqual([kind, "#/inbox?c=t%3AT+1", 1]);
      }
    } finally {
      if (before) Object.defineProperty(globalThis, "location", before);
      else Reflect.deleteProperty(globalThis, "location");
    }
  });
});

describe("the dashboard server", () => {
  afterEach(() => setPrivacy(false));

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
