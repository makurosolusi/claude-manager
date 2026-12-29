import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { VOICE_DEFAULTS, type VoiceSettings } from "../src/voice/voice.config.ts";
import { BRIDGE, ReplyFloor, SPOKEN_MS_PER_CHAR } from "../src/voice/voice.floor.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import type { BrowserClip } from "../src/voice/voice.types.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";

beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

// T-841: a newer spoken reply cuts an older one short (host side). Fakes only: no real speech calls.

/** A voice engine with a ready tab whose speech calls wait until the test settles them by input. */
async function rig(settings: Partial<VoiceSettings> = {}) {
  const r = { t: 1_000_000_000, speech: [] as string[], frames: [] as BrowserClip[] };
  const gates = new Map<string, (status: number) => void>();
  const fetchFake = (async (_url: string, init: RequestInit) => {
    const input = String(JSON.parse(String(init.body)).input);
    r.speech.push(input);
    const status = await new Promise<number>((res) => gates.set(input, res));
    return status === 200 ? new Response(new Uint8Array([1, 2, 3])) : new Response("x", { status });
  }) as unknown as typeof fetch;
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, enabled: false, ...settings }),
    speech: { builtIn: null, files: fakeFiles() },
    token: async () => "",
    lang: () => "id",
    quiet: () => false,
    telegram: { ownerActiveAt: () => null },
    toBrowser: (c) => void r.frames.push(c),
    nameOf: () => "Mgr",
    isChat: () => true,
    notice: () => {},
    withdraw: () => {},
    log: () => {},
    now: () => r.t,
    claudeBin: "claude",
    model: "haiku",
    volume: () => 0.5,
    timing: { retryMs: 0 },
    fetch: fetchFake,
    run: async () => ({ code: 1, stdout: "", stderr: "no model in tests" }),
    probe: async () => ({ hidIdleMs: 0, locked: false, mediaAwake: false }),
    play: async () => {},
    canPlay: () => true,
    secrets: async () => [],
  });
  await host.handlers["voice.seen"]({ visible: true, audio: true });
  const tick = () => Bun.sleep(5);
  const settle = async (input: string, status = 200) => {
    gates.get(input)!(status);
    await tick();
  };
  const sent = (turn: string) => r.frames.filter((f) => f.turn === turn).map((f) => (f.end ? "end" : f.text));
  return Object.assign(r, { x: host.explicit!, tick, settle, sent });
}
const WORDS = ["Satu.", "Dua.", "Tiga.", "Empat.", "Lima."];

describe("a newer reply takes the floor (T-841)", () => {
  test("the older reply stops: its waiting chunks are never synthesized, no stale clip and no end frame go out; the newer one leads with the bridge", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1");
    for (const w of WORDS) a.say(w);
    await h.tick();
    await h.settle("Satu.");
    const oldTurn = h.frames[0]!.turn!;
    expect(h.sent(oldTurn)).toEqual(["Satu."]);
    const b = h.x.openReply("web", "m2", { bridge: true });
    b.say("Perbaikan sudah selesai.");
    b.end();
    await h.tick();
    a.end(); // the old turn's own end comes later: still no end frame for it
    const bridged = `${BRIDGE.id} Perbaikan sudah selesai.`;
    // Two are made at once after the first clip (three until T-2345): Empat and Lima, waiting for a slot, never reach the provider.
    expect(h.speech).toEqual(["Satu.", "Dua.", "Tiga.", bridged]);
    for (const w of ["Dua.", "Tiga."]) await h.settle(w); // in flight when it was cut: made, but not sent
    await h.settle(bridged);
    expect((await b.done).spoken).toBe(true);
    expect(await a.done).toEqual({ spoken: true, where: "browser" });
    expect(h.sent(oldTurn)).toEqual(["Satu."]);
    const newTurn = h.frames.at(-1)!.turn!;
    expect(h.sent(newTurn)).toEqual([bridged, "end"]);
    expect(h.speech).toHaveLength(4);
  });

  test("a reply to the owner's own message cuts the old one too, without the bridge", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1");
    a.say("Satu.");
    await h.tick();
    const b = h.x.openReply("web", "m1", { ownerAt: h.t, bridge: false });
    b.say("Jawaban.");
    b.end();
    await h.tick();
    expect(h.speech).toEqual(["Satu.", "Jawaban."]);
  });

  test("the bridge follows the owner's language", async () => {
    const h = await rig({ lang: "en" });
    const a = h.x.openReply("web", "m1");
    a.say("One.");
    await h.tick();
    h.x.openReply("web", "m2", { bridge: true }).say("The fix is done."); // another manager's: a later turn of m1 itself waits (T-2345)
    await h.tick();
    expect(h.speech).toEqual(["One.", `${BRIDGE.en} The fix is done.`]);
  });

  test("once the older reply has been sent and heard out, the next one starts plainly and the older end frame was sent", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1");
    a.say("Satu.");
    a.end();
    await h.tick();
    await h.settle("Satu.");
    await a.done;
    expect(h.sent(h.frames[0]!.turn!)).toEqual(["Satu.", "end"]);
    h.t += "Satu.".length * SPOKEN_MS_PER_CHAR; // the tab has read it out by now
    h.x.openReply("web", "m1", { bridge: true }).say("Kabar.");
    await h.tick();
    expect(h.speech).toEqual(["Satu.", "Kabar."]);
  });
});

describe("ReplyFloor", () => {
  test("busy while the older turn is open or its clips are likely still playing", () => {
    let now = 0;
    const f = new ReplyFloor(() => now);
    const stopped: string[] = [];
    expect(f.take("a", () => stopped.push("a"))).toBe(false); // nothing before it
    f.sent("a", "x".repeat(10));
    f.done("a");
    now = 10 * SPOKEN_MS_PER_CHAR - 1;
    expect(f.take("b", () => stopped.push("b"))).toBe(true); // a is still being heard
    expect(stopped).toEqual(["a"]);
    f.done("b");
    expect(f.take("c", () => stopped.push("c"))).toBe(false); // b sent nothing and is done
    f.sent("b", "late"); // not the floor's turn any more: ignored
    expect(f.take("d", () => stopped.push("d"))).toBe(true); // c is still open
    expect(stopped).toEqual(["a", "c"]);
  });
});
