import { describe, expect, test } from "bun:test";
import { GLOBAL_FEED, Subscribers } from "../src/host/host.dispatch.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";

// test-only values
const CLIP = { type: "voice", id: "clip-1", text: "done", at: 1 } as HostEvent;

function fakeWs() {
  const sent: string[] = [];
  const ws = { data: { deviceId: null, hello: true, subs: new Set(), helloTimer: null }, readyState: 1, send: (s: string) => sent.push(s), getBufferedAmount: () => 0, close: () => {} };
  return { ws: ws as unknown as Ws, sent };
}

describe("voice reaches a tab on any page", () => {
  test("the host-wide feed gets voice, not another manager's events", () => {
    const subs = new Subscribers();
    const got: HostEvent[] = [];
    subs.add(GLOBAL_FEED, (e) => got.push(e));
    subs.emit({ type: "ev", managerId: "m1", ev: {} } as HostEvent);
    subs.emit(CLIP);
    expect(got.map((e) => e.type)).toEqual(["voice"]);
  });

  test("one host subscription while a tab is open, none before and none after the last closes", () => {
    let open = 0;
    let push: (e: HostEvent) => void = () => {};
    const ids: string[] = [];
    const subscribe = ((id: string, onEvent: (e: HostEvent) => void) => {
      ids.push(id);
      open++;
      push = onEvent;
      return () => void open--;
    }) as never;
    let t = 0;
    const feeds = createFeeds({ subscribe, voiceTo: () => [a.ws, b.ws], voice: { now: () => t } });
    const [a, b] = [fakeWs(), fakeWs()];
    t = 20_000; // a server that just started gives the voice to nobody yet
    expect(open).toBe(0);
    feeds.watchVoice(a.ws);
    feeds.watchVoice(b.ws);
    expect([open, ids]).toEqual([1, [GLOBAL_FEED]]);
    push(CLIP);
    push(CLIP); // the same clip id is delivered once
    const all = [...a.sent, ...b.sent];
    expect(all.map((f) => JSON.parse(f).type)).toEqual(["voice"]); // and to one page: two would read it aloud together
    feeds.unwatchVoice(a.ws);
    expect(open).toBe(1);
    feeds.unwatchVoice(b.ws);
    expect(open).toBe(0);
  });

  test("a voiceMode frame reaches every owner tab once, with its idle reason", () => {
    let push: (e: HostEvent) => void = () => {};
    const [a, b] = [fakeWs(), fakeWs()];
    const feeds = createFeeds({ subscribe: ((_: string, onEvent: (e: HostEvent) => void) => ((push = onEvent), () => {})) as never, voiceTo: () => [a.ws, b.ws] });
    feeds.watchVoice(a.ws);
    const off = { type: "voiceMode", id: "mode-1", managerId: "m1", scope: "web", on: false, ready: true, at: 1, reason: "idle" } as unknown as HostEvent;
    push(off);
    push(off);
    expect([a.sent.length, b.sent.length]).toEqual([1, 1]);
    expect(JSON.parse(a.sent[0]!)).toMatchObject({ type: "voiceMode", managerId: "m1", on: false, reason: "idle" });
    feeds.stop();
  });

  test("a socket that is not an owner (voiceTo empty) gets no frame", () => {
    let push: (e: HostEvent) => void = () => {};
    const feeds = createFeeds({ subscribe: ((_: string, onEvent: (e: HostEvent) => void) => ((push = onEvent), () => {})) as never, voiceTo: () => [] });
    const a = fakeWs();
    feeds.watchVoice(a.ws);
    push(CLIP);
    expect(a.sent).toEqual([]);
    feeds.stop();
  });
});
