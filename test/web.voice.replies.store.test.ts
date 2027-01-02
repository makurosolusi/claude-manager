import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { resetSession } from "../src/web/lib/api.write.ts";
import { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { resetRepliesReader, useVoiceReplies, type RepliesState } from "../src/web/lib/voice.replies.ts";
import { beginRead, frame, hostTooOld, readAnswered, REPLIES_KEY, repliesSnapshot, resetRepliesStore, switching } from "../src/web/lib/voice.replies.store.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

// What the page knows about voice replies (T-2798): the store alone, then the one reader that feeds it.

const noop = () => {};
const g = globalThis as Record<string, unknown>;
const saved = { fetch: globalThis.fetch, localStorage: g.localStorage };
let kept: Map<string, string>;
const remember = () => {
  kept = new Map();
  g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
};
afterAll(() => { globalThis.fetch = saved.fetch; g.localStorage = saved.localStorage; });

const said = (ids: string[], ready = true): RepliesState => ({ web: Object.fromEntries(ids.map((id, at) => [id, { on: true, at, by: "owner" }])), ready, why: ready ? null : "no key" });
const live = (managerId: string, on: boolean, o: Record<string, unknown> = {}) => ({ type: "voiceMode", id: "e1", managerId, scope: "web", on, ready: true, at: 1, ...o });
const shown = () => [...repliesSnapshot().on].sort();

describe("the store", () => {
  beforeEach(() => { remember(); resetRepliesStore(); });

  test("a read says which chats are on and whether voice works; a chat it does not name is off", () => {
    readAnswered(beginRead(), said(["m1"], false));
    expect([shown(), repliesSnapshot().ready, repliesSnapshot().why, repliesSnapshot().sure]).toEqual([["m1"], false, "no key", true]);
    readAnswered(beginRead(), said(["m2"]));
    expect([shown(), repliesSnapshot().ready]).toEqual([["m2"], true]);
  });

  test("frames of any web chat apply; others are ignored; the snapshot stays the same object until something changes", () => {
    const first = repliesSnapshot();
    for (const ev of [null, { type: "voice", id: "x" }, live("m1", true, { scope: "telegram" }), live("m1", true, { managerId: null }), live("m1", true, { on: "yes" })]) frame(ev);
    expect(repliesSnapshot()).toBe(first);
    frame(live("m1", true));
    const lit = repliesSnapshot();
    frame(live("m1", true));
    expect([repliesSnapshot() === lit, shown()]).toEqual([true, ["m1"]]);
    frame(live("m1", true, { ready: false }));
    expect(repliesSnapshot().ready).toBe(false);
  });

  test("an older answer never wins over a newer frame, switch or read", () => {
    const early = beginRead();
    frame(live("m1", true, { ready: false }));
    switching("m2", true).done(said(["m2"], false));
    readAnswered(early, said(["m3"]));
    expect([shown(), repliesSnapshot().ready]).toEqual([["m1", "m2", "m3"], false]);
    const older = beginRead(), newer = beginRead();
    readAnswered(newer, said([]));
    readAnswered(older, said(["m4"]));
    expect(shown()).toEqual([]);
  });

  test("case 10: on, then off quickly: off until the second answer, whatever the first says", () => {
    const first = switching("m1", true), second = switching("m1", false);
    expect(shown()).toEqual([]);
    first.done(said(["m1"]));
    expect(shown()).toEqual([]);
    second.done(said([]));
    expect(shown()).toEqual([]);
  });

  test("a wish is shown at once, never remembered, and dropped when it fails", () => {
    readAnswered(beginRead(), said([]));
    const wish = switching("m1", true);
    frame(live("m2", true));
    expect([shown(), JSON.parse(kept.get(REPLIES_KEY)!)]).toEqual([["m1", "m2"], { on: ["m2"], ready: true }]);
    wish.failed();
    expect(shown()).toEqual(["m2"]);
  });

  test("a host too old is told apart, unless a frame came after that read began", () => {
    hostTooOld(beginRead());
    expect([repliesSnapshot().old, repliesSnapshot().sure]).toEqual([true, true]);
    frame(live("m1", false));
    expect(repliesSnapshot().old).toBe(false);
    const read = beginRead();
    frame(live("m1", true));
    hostTooOld(read);
    expect(repliesSnapshot().old).toBe(false);
  });

  test("case 13: the newest 50 chats are remembered; rubbish or blocked storage is as nothing remembered", () => {
    readAnswered(beginRead(), said(Array.from({ length: 60 }, (_, i) => `m${i}`)));
    const { on } = JSON.parse(kept.get(REPLIES_KEY)!) as { on: string[] };
    expect([on.length, on[0], on.at(-1)]).toEqual([50, "m10", "m59"]);
    for (const text of ["{broken", "null", '{"on":"m1","ready":true}', '{"on":[1],"ready":true}']) {
      kept.set(REPLIES_KEY, text);
      resetRepliesStore();
      expect(shown()).toEqual([]);
    }
    const no = () => { throw new Error("blocked"); };
    g.localStorage = { getItem: no, setItem: no };
    resetRepliesStore();
    frame(live("m1", true));
    expect(shown()).toEqual(["m1"]);
  });
});

describe("the reader", () => {
  let restore = () => {};
  const roots: Root[] = [];
  let seen: ReturnType<typeof useVoiceReplies>;
  let gets: ((res: Response) => void)[] = [];
  let puts: ((res: Response) => void)[] = [];
  let waits: { ms: number; fn: () => void }[] = [];
  let socketOn: Record<string, (ev: unknown) => void> = {};
  let listen: { mockRestore: () => void };
  let warn: ReturnType<typeof spyOn>;
  const settle = async () => { await Bun.sleep(5); flushSync(noop); };
  const answer = async (res: Response, from = gets) => { from.shift()!(res); await settle(); };
  const state = (ids: string[] = []) => Response.json({ state: said(ids) });
  const broken = () => new Response("broken", { status: 500 });
  const pending = () => waits.map((w) => w.ms);
  const run = async (ms: number) => { const i = waits.findIndex((w) => w.ms === ms); waits.splice(i, 1)[0]!.fn(); await settle(); };

  beforeAll(() => {
    restore = installTinyDom();
    const real = ManagersSocket.prototype.on;
    listen = spyOn(ManagersSocket.prototype, "on").mockImplementation(function (this: ManagersSocket, event, cb) {
      socketOn[event as string] = cb as (ev: unknown) => void;
      return real.call(this, event, cb);
    });
  });
  beforeEach(() => {
    remember();
    resetSession();
    gets = []; puts = []; waits = []; socketOn = {};
    resetRepliesReader((fn, ms) => {
      const w = { ms, fn };
      waits.push(w);
      return () => { waits = waits.filter((x) => x !== w); };
    });
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      return new Promise<Response>((resolve) => { (init?.method === "PUT" ? puts : gets).push(resolve); });
    }) as unknown as typeof fetch;
    warn = spyOn(console, "warn").mockImplementation(noop);
  });
  afterEach(async () => {
    flushSync(() => { for (const r of roots.splice(0)) r.unmount(); });
    while (puts.length) await answer(state(), puts);
    warn.mockRestore();
  });
  afterAll(async () => { await Bun.sleep(20); listen.mockRestore(); resetSession(); resetRepliesReader(); closeManagersSocket(); restore(); });

  const Probe = ({ id }: { id: string }) => { seen = useVoiceReplies(id); return null; };
  async function open(id = "m1") {
    const root = createRoot(tinyBox());
    roots.push(root);
    const show = async (next: string) => { flushSync(() => root.render(createElement(Probe, { id: next }))); await settle(); };
    await show(id);
    return { root, show };
  }

  test("case 5: a failed read keeps the button and is asked again after 1, 2, 4, 8, 15, 15 s, with one warning", async () => {
    await open();
    for (const ms of [1000, 2000, 4000, 8000, 15_000, 15_000]) {
      await answer(broken());
      expect([pending(), !!seen.view, gets.length]).toEqual([[ms], true, 0]);
      await run(ms);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    await answer(state(["m1"]));
    expect([seen.view?.on, pending()]).toEqual([true, []]);
  });

  test("a read without an answer for 10 s is given up and asked again", async () => {
    await open();
    expect(pending()).toEqual([10_000]);
    await run(10_000);
    expect([pending(), String(warn.mock.calls[0]![0])]).toEqual([[1000], "voice replies: could not read the state of m1: no answer in 10 s"]);
    await run(1000);
    expect(gets).toHaveLength(2);
    gets.shift();
    await answer(state(["m1"]));
    expect(seen.view?.on).toBe(true);
  });

  test("case 6: a stopped host keeps the button and is asked again, at once when the live connection is back", async () => {
    await open();
    await answer(Response.json({ state: null, hostDown: true }));
    expect([!!seen.view, seen.loading, pending()]).toEqual([true, true, [1000]]);
    socketOn.connection!({ up: false });
    expect(gets).toHaveLength(0);
    socketOn.connection!({ up: true });
    await settle();
    expect([gets.length, pending()]).toEqual([1, [10_000]]);
    socketOn.connection!({ up: true }); // never two at once: once more when this one ends
    await settle();
    expect(gets).toHaveLength(1);
    await answer(state());
    expect(gets).toHaveLength(1);
    await answer(state(["m1"]));
    expect([seen.view?.on, gets.length, pending()]).toEqual([true, 0, []]);
  });

  test("case 7: a host too old has no button and is not asked again; a later frame brings it", async () => {
    for (const body of [{ state: null }, { state: null, hostOld: true }]) {
      const { root } = await open();
      await answer(Response.json(body));
      expect([seen.view, pending(), gets.length]).toEqual([null, [], 0]);
      socketOn.voiceMode!(live("m1", false));
      await settle();
      expect(seen.view?.on).toBe(false);
      flushSync(() => root.unmount());
    }
  });

  test("case 8: a press while the first read is held is sent and lit at once; the old answer does not undo it", async () => {
    for (const putFirst of [false, true]) {
      resetRepliesStore();
      await open();
      seen.turnOn();
      await settle();
      expect([puts.length, seen.view?.on]).toEqual([1, true]);
      if (putFirst) await answer(state(["m1"]), puts);
      await answer(state());
      expect(seen.view?.on).toBe(true);
      if (!putFirst) await answer(state(["m1"]), puts);
      expect(seen.view?.on).toBe(true);
    }
  });

  test("case 11: a frame for a chat not shown is right when he opens it; its quiet-stretch note does not appear there", async () => {
    const { show } = await open();
    await answer(state(["m2"]));
    socketOn.voiceMode!(live("m2", false, { reason: "idle" }));
    await settle();
    expect([seen.view?.on, seen.view?.idle]).toEqual([false, false]);
    await show("m2");
    expect([seen.view?.on, seen.view?.idle]).toEqual([false, false]);
    socketOn.voiceMode!(live("m2", false, { reason: "idle" }));
    await settle();
    expect(seen.view?.idle).toBe(true);
    await show("m1");
    await show("m2");
    expect(seen.view?.idle).toBe(false);
  });

  test("case 14: after the last one unmounts nothing keeps asking", async () => {
    const { root } = await open();
    await answer(broken());
    flushSync(() => root.unmount());
    expect(pending()).toEqual([]);
    const other = await open();
    flushSync(() => other.root.unmount());
    await answer(broken()); // the read that was under way ends
    expect([pending(), gets.length]).toEqual([[], 0]);
  });
});
