import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import type { Explicit } from "../src/voice/voice.explicit.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import { createVoiceReplies, QUICK_FRESH_MS, QUICK_MAX_CHARS } from "../src/voice/voice.replies.ts";
import type { BrowserClip } from "../src/voice/voice.types.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";

// `voice.quick` over the real engine: one short sentence at once, which the owner's own message with the same words does not cut.
// Fakes only: no real speech calls, nothing is played.

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));
const dir = mkdtempSync(join(tmpdir(), "cm-quick-reply-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;

const QUICK = "Manajer sedang menjalankan tes.";

async function rig({ on = true } = {}) {
  const r = {
    t: 1_000_000_000,
    noEngine: false,
    quiet: false,
    speech: [] as string[],
    frames: [] as BrowserClip[],
    /** Every `stopReply` of the engine, and how each stream was closed (`end` or `cancel`, the first one counts). */
    stops: 0,
    streams: [] as { closed: "end" | "cancel" | null; cancelled: boolean; ownerAt?: number }[],
    /** A speech call waits for this before it answers. */
    hold: null as null | ((input: string) => Promise<void>),
  };
  const fetchFake = (async (_url: string, init: RequestInit) => {
    const input = String(JSON.parse(String(init.body)).input);
    r.speech.push(input);
    if (r.hold) await r.hold(input);
    return new Response(new Uint8Array([1, 2, 3]));
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, enabled: false }),
    speech: { builtIn: null, files: fakeFiles() }, token: async () => "", lang: () => "id", quiet: () => r.quiet, telegram: { ownerActiveAt: () => null },
    toBrowser: (c) => void r.frames.push(c),
    nameOf: () => "Mgr", isChat: () => true, notice: () => {}, withdraw: () => {}, log: () => {},
    now: () => r.t, claudeBin: "claude", model: "haiku", volume: () => 0, timing: { retryMs: 0, floorStepMs: 2 }, fetch: fetchFake, warm: () => {},
    run: async () => ({ code: 1, stdout: "", stderr: "no model in tests" }), probe: async () => ({ hidIdleMs: 0, locked: true, mediaAwake: false }),
    play: async () => {}, canPlay: () => false, secrets: async () => [],
  });
  await host.handlers["voice.seen"]({ visible: true, audio: true });
  const real = host.explicit!;
  const explicit: Explicit = {
    ...real,
    stopReply: (why, id) => (r.stops++, real.stopReply(why, id)),
    openReply: (scope, id, o) => {
      const reply = real.openReply(scope, id, o);
      const s = { closed: null as "end" | "cancel" | null, cancelled: false, ownerAt: o?.ownerAt };
      r.streams.push(s);
      return { ...reply, end: () => ((s.closed ??= "end"), reply.end()), cancel: (why) => ((s.closed ??= "cancel"), (s.cancelled = true), reply.cancel(why)) };
    },
  };
  const v = createVoiceReplies({
    explicit: () => (r.noEngine ? undefined : explicit), token: async () => "", quiet: () => r.quiet, known: () => true, setVoice: async () => {}, emit: () => {},
    file: join(dir, `replies-${files++}.json`), log: () => {}, now: () => r.t,
  });
  if (on) for (const id of ["m1", "m2"]) await v.handlers["voice.replies"]({ managerId: id, on: true, by: "owner" });
  r.stops = 0;
  /** Until nothing new was made or sent for a moment. */
  const settle = async () => {
    for (let calm = 0, last = -1; calm < 5; ) {
      await Bun.sleep(3);
      const now = r.speech.length + r.frames.length;
      calm = now === last ? calm + 1 : 0;
      last = now;
    }
  };
  const ev = (e: object, id = "m1") => v.onEvent({ type: "ev", managerId: id, ev: e });
  const m = {
    quick: (text = QUICK, id = "m1", ownerAt?: number) => v.handlers["voice.quick"]({ managerId: id, text, ...(ownerAt ? { ownerAt } : {}) }),
    ownerText: (text = "lagi apa", id = "m1") => v.ownerText(id, text, "web"),
    user: (text = "lagi apa", id = "m1") => ev({ type: "user", uuid: "u", text }, id),
    message: (msgId: string, text: string, id = "m1") => ev({ type: "message", msgId, text, toolUses: [] }, id),
    end: (over: object = {}, id = "m1") => ev({ type: "turn_end", subtype: "success", isError: false, ...over }, id),
    exited: (id = "m1") => v.onEvent({ type: "status", managerId: id, status: "exited", manager: {} }),
  };
  /** The words sent to the tabs, in order; an `end` frame shows as "END", the stop frame as "STOP". */
  const sent = () => r.frames.map((f) => (f.stop ? "STOP" : f.end ? "END" : f.text));
  return Object.assign(r, { host, v, settle, sent, ...m });
}

/** Holds every speech call until `release`, so a sentence is still being made when something else happens. */
function held(h: Awaited<ReturnType<typeof rig>>) {
  const gate = Promise.withResolvers<void>();
  h.hold = () => gate.promise;
  return () => ((h.hold = null), gate.resolve());
}

describe("voice.quick", () => {
  test("spoken once, also in quiet hours; its clip and end frame are marked", async () => {
    const h = await rig();
    h.quiet = true;
    expect(await h.quick(QUICK, "m1", h.t - 500)).toEqual({ spoken: true, where: "browser" });
    expect(h.sent()).toEqual([QUICK, "END"]);
    expect(h.frames.map((f) => [f.quick, f.managerId])).toEqual([[true, "m1"], [true, "m1"]]);
    expect(h.streams[0]!.ownerAt).toBe(h.t - 500);
  });

  test("his message with the same words, then its user event, do not cut it", async () => {
    const h = await rig();
    const release = held(h);
    const done = h.quick();
    h.t += 1000;
    h.ownerText();
    h.t += 1000;
    h.user();
    release();
    expect((await done).spoken).toBe(true);
    expect(h.stops).toBe(1); // its own
    expect(h.streams).toMatchObject([{ closed: "end", cancelled: false }]);
    expect(h.sent()).toEqual([QUICK, "END"]);
  });

  test("a second message of his stops it", async () => {
    const h = await rig();
    const release = held(h);
    const done = h.quick();
    h.ownerText();
    h.t += 3000;
    h.ownerText("berhenti dulu");
    release();
    expect((await done).spoken).toBe(false);
    expect(h.stops).toBe(2);
    expect(h.streams[0]!.cancelled).toBe(true);
    expect(h.sent()).not.toContain(QUICK);
  });

  test("a message that comes later than the fresh window stops it like any other", async () => {
    const h = await rig();
    await h.quick();
    h.t += QUICK_FRESH_MS + 5000;
    h.ownerText();
    expect(h.stops).toBe(2);
  });

  test("a long report being read stops; only the quick sentence sounds", async () => {
    const h = await rig();
    h.user("lanjut");
    const release = held(h);
    h.message("a", "Laporan panjang bagian satu selesai. Bagian dua juga selesai.");
    await Bun.sleep(10);
    const done = h.quick();
    release();
    expect((await done).spoken).toBe(true);
    await h.settle();
    expect(h.streams[0]!.cancelled).toBe(true);
    expect(h.sent().filter((s) => s !== "END" && s !== "STOP")).toEqual([QUICK]);
  });

  test("what the manager writes afterwards is read behind it, and neither is cut", async () => {
    const h = await rig();
    const release = held(h);
    const done = h.quick();
    h.ownerText();
    h.user();
    h.message("b", "Selesai.");
    release();
    await done;
    h.end();
    await h.settle();
    expect(h.streams.map((s) => s.cancelled)).toEqual([false, false]);
    expect(h.sent()).toEqual([QUICK, "END", "Selesai.", "END"]);
    expect(h.frames.slice(2).map((f) => "quick" in f)).toEqual([false, false]);
  });

  test("replies off, no engine and empty text are not spoken", async () => {
    const off = await rig({ on: false });
    expect(await off.quick()).toMatchObject({ spoken: false, where: null, why: expect.stringContaining("off") });
    const h = await rig();
    h.noEngine = true;
    expect(await h.quick()).toMatchObject({ spoken: false, why: "the voice is not running" });
    h.noEngine = false;
    expect(await h.quick("   ")).toMatchObject({ spoken: false, why: "give the text to speak" });
    expect([off.speech, h.speech, h.streams, off.streams]).toEqual([[], [], [], []]);
    expect(h.stops).toBe(0);
  });

  test("a very long text is cut and spoken in short chunks", async () => {
    const h = await rig();
    expect((await h.quick("Tes ini jalan. ".repeat(140))).spoken).toBe(true);
    expect(h.speech.length).toBeGreaterThan(1);
    expect(Math.max(...h.speech.map((s) => s.length))).toBeLessThanOrEqual(260);
    expect(h.speech.join(" ").length).toBeLessThanOrEqual(QUICK_MAX_CHARS + 1); // the cut word gets a full stop
    expect(h.speech.join(" ").length).toBeGreaterThan(QUICK_MAX_CHARS - 20);
  });

  test("a second quick sentence replaces the first", async () => {
    const h = await rig();
    const release = held(h);
    const first = h.quick("Manajer sedang membaca berkas.");
    const second = h.quick();
    release();
    expect([(await first).spoken, (await second).spoken]).toEqual([false, true]);
    expect(h.sent().filter((s) => s !== "END" && s !== "STOP")).toEqual([QUICK]);
  });

  test.each([
    ["a switch-off phrase right after it", (h: Awaited<ReturnType<typeof rig>>) => void h.ownerText("pakai teks")],
    ["voice replies turned off", (h) => void h.v.handlers["voice.replies"]({ managerId: "m1", on: false })],
    ["his interrupt", (h) => h.end({ subtype: "interrupted", cut: { by: "owner" } })],
    ["the manager's exit", (h) => h.exited()],
    ["his Stop", (h) => void h.host.handlers["voice.stop"]()],
  ])("%s stops it", async (_name, stop) => {
    const h = await rig();
    const release = held(h);
    const done = h.quick();
    await Bun.sleep(10); // it has the floor and its audio is being made
    stop(h);
    release();
    expect((await done).spoken).toBe(false);
    expect(h.sent()).not.toContain(QUICK);
  });

  test("another manager's messages leave it alone", async () => {
    const h = await rig();
    const release = held(h);
    const done = h.quick();
    h.ownerText("halo", "m2");
    h.ownerText("halo lagi", "m2");
    h.user("halo", "m2");
    release();
    expect((await done).spoken).toBe(true);
    expect(h.streams[0]!.cancelled).toBe(false);
  });

  describe("only into silence (`ifSilent`)", () => {
    type Rig = Awaited<ReturnType<typeof rig>>;
    const atOnce = (h: Rig) => h.v.handlers["voice.quick"]({ managerId: "m1", text: QUICK, ifSilent: true });

    test("with only his call, in quiet hours, it is spoken; his next message stops it", async () => {
      const h = await rig({ on: false });
      h.quiet = true;
      expect((await atOnce(h)).spoken).toBe(false); // nobody listens
      h.v.ownerText("m1", "cek login", "web", false, true);
      expect(await atOnce(h)).toEqual({ spoken: true, where: "browser" });
      const release = held(h);
      const second = atOnce(h);
      h.ownerText("yang lain");
      release();
      expect((await second).spoken).toBe(false);
      expect(h.sent().filter((s) => s === QUICK)).toHaveLength(1);
    });

    test("an answer being read goes on and nothing is said over it; also not when a short one is over", async () => {
      const h = await rig();
      h.ownerText();
      h.user();
      const release = held(h);
      h.message("a", "Sudah beres.");
      h.stops = 0;
      expect((await atOnce(h)).spoken).toBe(false);
      expect(h.stops).toBe(0);
      release();
      h.end();
      await h.settle();
      expect(h.sent()).toEqual(["Sudah beres.", "END"]);
      expect((await atOnce(h)).spoken).toBe(false);
      h.ownerText("lalu?");
      expect((await atOnce(h)).spoken).toBe(true); // he wrote again: that one has no answer yet
    });

    test("his message stops a long answer; the sentence for it is spoken although the old audio is still being made", async () => {
      const h = await rig();
      h.user("lanjut");
      const release = held(h);
      h.message("a", "Laporan panjang bagian satu selesai. Bagian dua juga selesai.");
      await Bun.sleep(10);
      h.ownerText();
      await Bun.sleep(10);
      const done = atOnce(h);
      release();
      expect((await done).spoken).toBe(true);
    });

    test("not over what the manager says with `speak`", async () => {
      const h = await rig();
      h.ownerText();
      h.user();
      await h.v.handlers["voice.speak"]({ managerId: "m1", text: "Sebentar ya." });
      expect((await atOnce(h)).spoken).toBe(false);
    });

    test("the manager's answer that comes meanwhile is read behind it", async () => {
      const h = await rig();
      h.ownerText();
      const release = held(h);
      const done = atOnce(h);
      h.user(); // the manager reads his message only now
      h.message("b", "Selesai.");
      release();
      await done;
      h.end();
      await h.settle();
      expect(h.sent().filter((s) => s !== "STOP")).toEqual([QUICK, "END", "Selesai.", "END"]);
    });
  });

  test("an ordinary reply's frames have no quick key", async () => {
    const h = await rig();
    h.user("lanjut");
    h.message("a", "Sudah beres.");
    h.end();
    await h.settle();
    expect(h.sent()).toEqual(["Sudah beres.", "END"]);
    expect(h.frames.some((f) => "quick" in f)).toBe(false);
  });
});
