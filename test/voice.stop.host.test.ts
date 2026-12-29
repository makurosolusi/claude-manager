import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { ReplyFloor } from "../src/voice/voice.floor.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import type { BrowserClip } from "../src/voice/voice.types.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

// T-877: the owner cut a spoken reply short in a tab. The host stops making the rest of it (the T-841 floor) and tells every tab to
// stop all speech. Fakes only: no real speech calls.

async function rig() {
  const r = { t: 1_000_000_000, speech: [] as string[], frames: [] as BrowserClip[] };
  const gates = new Map<string, (status: number) => void>();
  const fetchFake = (async (_url: string, init: RequestInit) => {
    const input = String(JSON.parse(String(init.body)).input);
    r.speech.push(input);
    const status = await new Promise<number>((res) => gates.set(input, res));
    return status === 200 ? new Response(new Uint8Array([1, 2, 3])) : new Response("x", { status });
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, enabled: false }),
    speech: { builtIn: null, files: fakeFiles() }, token: async () => "", lang: () => "id", quiet: () => false, telegram: { ownerActiveAt: () => null },
    toBrowser: (c) => void r.frames.push(c), nameOf: () => "Mgr", isChat: () => true, notice: () => {}, withdraw: () => {}, log: () => {},
    now: () => r.t, claudeBin: "claude", model: "haiku", volume: () => 0.5, timing: { retryMs: 0 }, fetch: fetchFake,
    run: async () => ({ code: 1, stdout: "", stderr: "no model in tests" }), probe: async () => ({ hidIdleMs: 0, locked: false, mediaAwake: false }),
    play: async () => {}, canPlay: () => true, secrets: async () => [],
  });
  await host.handlers["voice.seen"]({ visible: true, audio: true });
  const tick = () => Bun.sleep(5);
  const settle = async (input: string) => { gates.get(input)!(200); await tick(); };
  return Object.assign(r, { host, tick, settle });
}

describe("voice.stop (T-877)", () => {
  test("the reply being read out stops: nothing more is made or sent, no end frame, and every tab gets a stop frame", async () => {
    const h = await rig();
    const a = h.host.explicit!.openReply("web", "m1");
    for (const w of ["Satu.", "Dua.", "Tiga.", "Empat.", "Lima."]) a.say(w);
    await h.tick();
    await h.settle("Satu.");
    const turn = h.frames[0]!.turn!;
    expect(await h.host.handlers["voice.stop"]()).toEqual({ stopped: true });
    const stop = h.frames.at(-1)!;
    expect(stop).toMatchObject({ text: "", end: true, stop: true });
    expect(stop.turn).toBeUndefined(); // a frame for every tab, not a clip of the turn
    a.end();
    for (const w of ["Dua.", "Tiga."]) await h.settle(w); // in flight when cut: made, never sent
    await a.done;
    expect(h.speech).toEqual(["Satu.", "Dua.", "Tiga."]); // two at once after the first clip (T-2345): Empat and Lima never reach the provider
    expect(h.frames.filter((f) => f.turn === turn).map((f) => f.text)).toEqual(["Satu."]);
  });

  test("with nothing being read out it still tells the tabs, and says nothing was stopped", async () => {
    const h = await rig();
    expect(await h.host.handlers["voice.stop"]()).toEqual({ stopped: false });
    expect(h.frames).toHaveLength(1);
    expect(h.frames[0]).toMatchObject({ end: true, stop: true });
  });

  test("the floor: stop ends the reply still being read out once; a newer reply after it is not cut and needs no bridge", async () => {
    const f = new ReplyFloor(() => 0);
    let stopped = 0;
    f.take("t1", () => stopped++, "m1");
    expect(f.stop("test")).toBe(true);
    expect(stopped).toBe(1);
    expect(f.stop("test")).toBe(false);
    const seats: unknown[] = [];
    await f.enter({ managerId: "m2", gone: () => false, stop: () => {} }, (s) => void seats.push(s));
    expect(seats).toEqual([{ cut: false, follows: false }]);
  });

  test("the floor: stop for one manager leaves the other's reply alone (T-2345)", () => {
    const f = new ReplyFloor(() => 0);
    const stopped: string[] = [];
    f.take("t1", () => stopped.push("m1"), "m1");
    f.take("t2", () => stopped.push("m2"), "m2");
    expect(f.stop("test", "m2")).toBe(true);
    expect(stopped).toEqual(["m2"]);
    expect([f.has("m1"), f.has("m2")]).toEqual([true, false]);
  });
});
