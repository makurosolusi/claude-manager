import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HostEvent } from "../src/host/host.event.types.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { hostSockPath } from "../src/host/host.paths.ts";
import { Subscribers } from "../src/host/host.dispatch.ts";
import { createBrowserChime } from "../src/server/browser.chime.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { makeSoundsModule } from "../src/server/sounds.api.ts";
import { aiffToWav } from "../src/sounds/sounds.aiff.ts";
import { SOUND_FRAME_GAP_MS, soundVerbs } from "../src/sounds/sounds.frame.ts";
import { runSoundHook, TELL_HOST_MS } from "../src/sounds/sounds.hook.ts";
import { APP_SOUND_OF, SOFT_VOLUME } from "../src/sounds/sounds.ring.ts";
import { appSoundWav } from "../src/sounds/sounds.synth.ts";
import { MAX_SOUND_BYTES, type SoundEvent } from "../src/sounds/sounds.types.ts";
import { testEvent, whereSoundsPlay } from "../src/web/components/settings.sounds.tsx";
import { hearSound, playSound, resetSoundRing, type HearDeps } from "../src/web/lib/sound.ring.ts";
import { get } from "./claude.fixture.ts";
import { soundsFixture } from "./sounds.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const realFetch = globalThis.fetch;
const realAudio = globalThis.AudioContext;
const hosts: { stop(): void | Promise<void> }[] = [];
afterEach(async () => {
  globalThis.fetch = realFetch;
  globalThis.AudioContext = realAudio;
  resetSoundRing();
  for (const h of hosts.splice(0)) await h.stop();
});

async function host(handlers: Partial<HostHandlers>) {
  const path = hostSockPath();
  mkdirSync(dirname(path), { recursive: true });
  const served = serveHost({ handlers: handlers as HostHandlers, path, log: () => {} });
  hosts.push(served);
  await served.ready;
}

describe("the sound hook tells the host", () => {
  const stop = (f: ReturnType<typeof soundsFixture>, over = {}) => f.hookDeps({ hook_event_name: "Stop", session_id: "s1" }, { env: {}, ...over });
  const fixture = () => {
    const f = soundsFixture(ctx);
    f.config({ soundTurnEnd: "app:chat", soundAllDone: "app:chat" });
    return f;
  };

  test("after starting the player, and also when there is no player", async () => {
    const f = fixture();
    const order: string[] = [];
    const tell = async (e: SoundEvent) => void order.push(`tell ${e}`);
    await runSoundHook(["stop"], stop(f, { play: () => void order.push("play"), tell }));
    expect(order).toEqual(["play", "tell all_done"]);
    const warned: string[] = [];
    await runSoundHook(["stop"], stop(f, { play: undefined, platform: "linux", which: () => null, tell, warn: (l: string) => warned.push(l) }));
    expect(order.at(-1)).toBe("tell all_done");
    expect(warned.join()).toContain("no sound player found");
  });

  test("a running host gets the verb", async () => {
    const got: unknown[] = [];
    await host({ "sound.rang": (a) => (got.push(a), { sent: true }) });
    await runSoundHook(["stop"], stop(fixture()));
    expect(got).toEqual([{ event: "all_done" }]);
  });

  test.each([
    ["no host", null],
    ["an older host without the verb", {}],
    ["a slow host", { "sound.rang": () => new Promise<never>(() => {}) }],
  ] as const)("%s: exit 0, nothing said, not much later", async (_name, handlers) => {
    if (handlers) await host(handlers);
    const warned: string[] = [];
    const f = fixture();
    const began = performance.now();
    expect(await runSoundHook(["stop"], stop(f, { warn: (l: string) => warned.push(l) }))).toBe(0);
    expect(performance.now() - began).toBeLessThan(TELL_HOST_MS + 700);
    expect([f.played.length, warned]).toEqual([1, []]);
  });
});

describe("the sound frame", () => {
  const verbs = (soundOn = true) => {
    const sent: HostEvent[] = [];
    let t = 1000;
    const handler = soundVerbs({ soundOn: () => soundOn, emit: (e) => sent.push(e), port: 5757, now: () => t })["sound.rang"]!;
    return { sent, call: (event: string) => handler({ event: event as SoundEvent }, {} as never), later: (ms: number) => void (t += ms) };
  };

  test("carries the event, port and time only; known events, on, and not too often", async () => {
    const v = verbs();
    expect(await v.call("turn_end")).toEqual({ sent: true });
    expect(await v.call("turn_end")).toEqual({ sent: false });
    v.later(SOUND_FRAME_GAP_MS);
    expect(await v.call("turn_end")).toEqual({ sent: true });
    expect(v.sent[0]).toEqual({ type: "sound", id: expect.any(String), event: "turn_end", soft: false, port: 5757, at: 1000 });
    expect(() => v.call("../x")).toThrow();
    const off = verbs(false);
    expect(await off.call("confirm")).toEqual({ sent: false });
    expect(off.sent).toEqual([]);
  });

  test("reaches every owner tab once, though each watched manager carries it", () => {
    const subs = new Subscribers();
    const sent: unknown[][] = [[], []];
    const tabs = sent.map((got) => ({ data: { hello: true }, readyState: 1, send: (s: string) => got.push(JSON.parse(s)), getBufferedAmount: () => 0 }) as unknown as Ws);
    const feeds = createFeeds({ subscribe: ((id: string, on: (e: HostEvent) => void) => subs.add(id, on)) as never, voiceTo: () => tabs });
    subs.add("m1", () => {});
    feeds.watchVoice(tabs[0]!);
    const event: HostEvent = { type: "sound", id: "s-1", event: "confirm", soft: false, port: 5757, at: 1 };
    subs.emit(event);
    subs.emit(event);
    expect(sent).toEqual([[event], [event]]);
    feeds.stop();
  });

  test("the browser chime tells the host as it plays", () => {
    const calls: string[] = [];
    const chime = createBrowserChime({ play: async () => calls.push("play"), tell: async () => calls.push("tell"), sleeping: () => false, onError: () => {} });
    chime.observe([], []);
    chime.observe([{ id: "b1", startedBy: "agent" }], []);
    expect(calls).toEqual(["play", "tell"]);
  });
});

/** A page's audio: records what was decoded and played. `bad` = bytes of this length cannot be decoded. */
function fakeAudio(bad = -1) {
  const heard: { bytes: number; gain: number }[] = [];
  let contexts = 0;
  globalThis.AudioContext = class {
    constructor() { contexts++; }
    destination = {};
    resume = async () => undefined;
    decodeAudioData = async (b: ArrayBuffer) => {
      if (b.byteLength === bad) throw new Error("EncodingError");
      return { bytes: b.byteLength };
    };
    createGain = () => ({ gain: { value: 1 }, connect: () => undefined });
    createBufferSource = () => {
      const src = { buffer: { bytes: 0 }, out: { gain: { value: 1 } }, onended: () => undefined as void, connect: (g: { gain: { value: number } }) => (src.out = g),
        start: () => { heard.push({ bytes: src.buffer.bytes, gain: src.out.gain.value }); setTimeout(() => src.onended(), 0); } };
      return src;
    };
  } as unknown as typeof AudioContext;
  return { heard, contexts: () => contexts };
}

/** The server as the page sees it: the settings, and one picked sound of `size` bytes. */
function fakeServer(events: Partial<Record<SoundEvent, string | null>>, size = 7) {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    if (url === "/api/sounds") return Response.json({ events: { turn_end: null, all_done: null, ...events }, volume: 0.4, available: [], legacy: [] });
    if (url.startsWith("/api/sounds/file")) return new Response(new Uint8Array(size));
    return Response.json({ token: "t", readOnly: false });
  }) as typeof fetch;
  return asked;
}

describe("the page's player", () => {
  test("plays the chosen sound at the chosen volume, soft at a part of it, decoding it once", async () => {
    const audio = fakeAudio();
    const asked = fakeServer({ turn_end: "system:Glass" });
    await playSound("turn_end");
    await playSound("all_done", true); // none of its own: the turn_end sound
    expect(audio.heard).toEqual([{ bytes: 7, gain: 0.4 }, { bytes: 7, gain: 0.4 * SOFT_VOLUME }]);
    expect(asked.filter((u) => u.includes("/file"))).toEqual(["/api/sounds/file?id=system%3AGlass"]);
    expect(audio.contexts()).toBe(1);
  });

  test("a sound the browser cannot decode plays the event's own; an event set to Off plays nothing", async () => {
    const audio = fakeAudio(7);
    fakeServer({ confirm: "custom:a.aiff", turn_end: null });
    await playSound("confirm");
    await playSound("turn_end");
    expect(audio.heard).toEqual([{ bytes: appSoundWav(APP_SOUND_OF.confirm).length, gain: 0.4 }]);
  });

  test("a frame rings in one tab once per moment, never on the host's computer or before a click", async () => {
    const store = new Map<string, string>();
    const played: SoundEvent[] = [];
    const tab = (over: Partial<HearDeps> = {}): HearDeps => ({
      at: { hostname: "192.168.1.5", port: "5757" }, unlocked: () => true, play: async (e) => void played.push(e),
      storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }, ...over,
    });
    const frame = (event: SoundEvent, at: number) => ({ type: "sound", id: `${event}${at}`, event, soft: false, port: 5757, at });
    await hearSound(frame("confirm", 100), tab({ at: { hostname: "localhost", port: "5757" } }));
    await hearSound(frame("confirm", 100), tab({ unlocked: () => false }));
    expect(played).toEqual([]);
    await hearSound(frame("turn_end", 10_000), tab());
    await hearSound(frame("turn_end", 10_000), tab());
    await hearSound(frame("all_done", 10_500), tab());
    await hearSound(frame("confirm", 10_500), tab());
    await hearSound(frame("turn_end", 20_000), tab());
    expect(played).toEqual(["turn_end", "confirm", "turn_end"]);
  });

  test("the test button plays on the host's computer there, and in the page elsewhere", async () => {
    const audio = fakeAudio();
    const asked = fakeServer({ chat: "app:chat" });
    await testEvent("chat", true).catch(() => {});
    expect([asked.includes("/api/sounds/test"), audio.heard.length]).toEqual([true, 0]);
    asked.length = 0;
    await testEvent("chat", false);
    expect([asked.includes("/api/sounds/test"), audio.heard.length]).toEqual([false, 1]);
    expect(whereSoundsPlay(false)).toContain("after one click");
    expect(whereSoundsPlay(true)).not.toContain("click");
  });
});

/** An AIFF as macOS ships them: 2 channels, 24-bit big-endian, 44100 Hz. */
function aiff24(samples: number[][]): Uint8Array {
  const data = samples.length * 2 * 3;
  const out = new Uint8Array(12 + 26 + 16 + data);
  const view = new DataView(out.buffer);
  const tag = (at: number, s: string) => out.set(new TextEncoder().encode(s), at);
  tag(0, "FORM"); view.setUint32(4, out.length - 8); tag(8, "AIFF");
  tag(12, "COMM"); view.setUint32(16, 18); view.setUint16(20, 2); view.setUint32(22, samples.length); view.setUint16(26, 24);
  view.setUint16(28, 0x400e); view.setUint32(30, 0xac440000); // 44100 as an 80-bit float
  tag(38, "SSND"); view.setUint32(42, data + 8);
  samples.flat().forEach((v, i) => out.set([(v >> 16) & 255, (v >> 8) & 255, v & 255], 54 + i * 3));
  return out;
}

describe("GET /api/sounds/file", () => {
  const db = new Database(":memory:");
  let f: ReturnType<typeof soundsFixture>;
  beforeEach(() => void (f = soundsFixture(ctx)));
  const file = (id: string) => get(makeSoundsModule({ systemDir: f.systemDir }), db, `/api/sounds/file?id=${encodeURIComponent(id)}`);

  test("a 24-bit AIFF goes out as little-endian WAV", async () => {
    writeFileSync(join(f.systemDir, "Ping.aiff"), aiff24([[0x010203, 0x040506]]));
    const res = await file("system:Ping");
    expect([res.status, res.headers.get("content-type"), res.headers.get("x-content-type-options")]).toEqual([200, "audio/wav", "nosniff"]);
    expect(res.headers.get("cache-control")).toStartWith("private");
    const wav = new DataView(await res.arrayBuffer());
    expect([wav.getUint16(22, true), wav.getUint32(24, true), wav.getUint16(34, true), wav.getUint32(40, true)]).toEqual([2, 44100, 24, 6]);
    expect([...new Uint8Array(wav.buffer, 44)]).toEqual([3, 2, 1, 6, 5, 4]);
  });

  test("refuses a bad or unknown id and a file over the cap", async () => {
    writeFileSync(join(f.systemDir, "Huge.wav"), new Uint8Array(MAX_SOUND_BYTES + 1));
    const codes = await Promise.all(["", "system:../Glass", "custom:..", "/etc/passwd", "system:Nope", "system:Huge"].map(async (id) => (await file(id)).status));
    expect(codes).toEqual([400, 400, 400, 400, 404, 413]);
  });

  test("broken AIFF data is null, never a throw", () => {
    const whole = aiff24([[1, 2], [3, 4]]);
    for (let n = 0; n < 54; n++) expect(aiffToWav(whole.subarray(0, n))).toBeNull();
    const looping = whole.slice();
    new DataView(looping.buffer).setUint32(16, 0xffffffff);
    expect(aiffToWav(looping)).toBeNull();
  });
});
