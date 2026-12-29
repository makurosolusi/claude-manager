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
    timing: { retryMs: 0, floorStepMs: 1 },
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
  // Until T-2345 it cut the older one also while that was still being made. That one may be the last message of its turn, so it is not cut then.
  test("a message in the middle of the older turn stops, with no end frame and one word on what was not heard; the newer reply leads with the bridge", async () => {
    const h = await rig();
    const unread: [number, string][] = [];
    const a = h.x.openReply("web", "m1", { onUnread: (n, why) => void unread.push([n, why]) });
    for (const w of WORDS) a.say(w);
    a.next();
    await h.tick();
    for (const w of WORDS) await h.settle(w);
    const oldTurn = h.frames[0]!.turn!;
    const b = h.x.openReply("web", "m2", { bridge: true });
    b.say("Perbaikan sudah selesai.");
    b.end();
    await h.tick();
    a.end(); // the old turn's own end comes later: still no end frame for it
    const bridged = `${BRIDGE.id} Perbaikan sudah selesai.`;
    expect(h.speech).toEqual([...WORDS, bridged]);
    await h.settle(bridged);
    expect((await b.done).spoken).toBe(true);
    expect(await a.done).toEqual({ spoken: true, where: "browser" });
    expect(h.sent(oldTurn)).toEqual(WORDS);
    const newTurn = h.frames.at(-1)!.turn!;
    expect(h.sent(newTurn)).toEqual([bridged, "end"]);
    expect(unread).toEqual([[WORDS.join("").length, "another manager's reply took over"]]);
  });

  test("a manager that writes on lets a waiting one in after the message being made, and its next messages come after that one", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1");
    for (const w of WORDS) (a.say(w), a.next()); // five messages, the turn goes on
    await h.tick();
    h.x.openReply("web", "m2", { bridge: true }).say("Kabar lain.");
    await h.tick();
    expect(h.speech).toEqual(["Satu."]);
    await h.settle("Satu.");
    const bridged = `${BRIDGE.id} Kabar lain.`;
    expect(h.speech).toEqual(["Satu.", bridged]); // not after the fifth
    await h.settle(bridged);
    expect(h.speech).toEqual(["Satu.", bridged]); // m2's message may go on: it is not cut either
  });

  test("the messages that waited behind the other manager's are still read, all of them", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1", { bridge: true });
    for (const w of WORDS) (a.say(w), a.next());
    await h.tick();
    const b = h.x.openReply("web", "m2", { bridge: true });
    b.say("Kabar lain.");
    b.end();
    await h.settle("Satu.");
    await h.settle(`${BRIDGE.id} Kabar lain.`);
    await b.done;
    expect(h.speech).toHaveLength(2); // the end of m2's turn is heard out first
    h.t += 60_000;
    await h.tick();
    for (const w of WORDS.slice(1)) await h.settle(w);
    expect(h.speech.slice(2)).toEqual(WORDS.slice(1));
  });

  test("several messages of a turn that has ended are all heard before the other manager's, without the bridge", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1");
    for (const w of WORDS) (a.say(w), a.next());
    await h.tick();
    h.x.openReply("web", "m2", { bridge: true }).say("Kabar lain.");
    a.end();
    for (const w of WORDS) await h.settle(w);
    expect(h.speech).toEqual(WORDS);
    h.t += WORDS.join("").length * SPOKEN_MS_PER_CHAR;
    await h.tick();
    expect(h.speech).toEqual([...WORDS, "Kabar lain."]);
  });

  test("the last message of a turn that has ended, still being made, is not cut: the other manager's reply comes after it was heard, without the bridge", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1");
    for (const w of WORDS) a.say(w);
    await h.tick();
    await h.settle("Satu.");
    h.x.openReply("web", "m2", { bridge: true }).say("Kabar lain.");
    a.end();
    for (const w of WORDS.slice(1)) await h.settle(w);
    expect(h.speech).toEqual(WORDS);
    h.t += WORDS.join("").length * SPOKEN_MS_PER_CHAR;
    await h.tick();
    expect(h.speech).toEqual([...WORDS, "Kabar lain."]);
  });

  // Until T-2345 the reply to his message itself cut the old one; now his message does (voice.replies.ts), so any later turn just waits.
  test("a later turn of the same manager waits in the page behind the older one, without the bridge", async () => {
    const h = await rig();
    const a = h.x.openReply("web", "m1");
    a.say("Satu.");
    a.end();
    await h.tick();
    await h.settle("Satu.");
    const b = h.x.openReply("web", "m1", { bridge: true });
    b.say("Dua.");
    b.end();
    await h.tick();
    await h.settle("Dua.");
    await b.done;
    expect(h.frames.map((f) => [f.end ? "end" : f.text, f.follows ?? false])).toEqual([["Satu.", false], ["end", false], ["Dua.", true], ["end", true]]);
  });

  test("the bridge follows the owner's language", async () => {
    const h = await rig({ lang: "en" });
    const a = h.x.openReply("web", "m1");
    a.say("One.");
    a.next();
    await h.tick();
    await h.settle("One.");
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
  /** A floor with a clock the test moves; `enter` answers how the reply got the floor, null while it waits. */
  function floor() {
    const r = { t: 0, stopped: [] as [turn: string, unheard: number][] };
    const f = new ReplyFloor(() => r.t, 1);
    const enter = async (managerId: string, gone = () => false) => {
      let got: { cut: boolean; follows: boolean } | null = null;
      void f.enter({ managerId, gone, stop: () => {} }, (s) => void (got = s));
      await Bun.sleep(5);
      return () => got;
    };
    const take = (turn: string, managerId: string) => f.take(turn, (_why, unheard) => void r.stopped.push([turn, unheard]), managerId);
    return Object.assign(r, { f, enter, take });
  }

  test("another manager waits while the end of a turn is likely still playing, then speaks without cutting it", async () => {
    const h = floor();
    expect((await h.enter("m1"))()).toEqual({ cut: false, follows: false });
    h.take("a", "m1");
    h.f.sent("a", 10);
    h.f.rest("a", true);
    h.t = 10 * SPOKEN_MS_PER_CHAR - 1;
    const other = await h.enter("m2");
    expect(other()).toBeNull();
    h.t++;
    await Bun.sleep(5);
    expect(other()).toEqual({ cut: false, follows: true }); // the page may be paused: what it still has goes first
    expect(h.stopped).toEqual([]);
  });

  test("a message in the middle of a turn is cut, and says how much was not heard; the manager's own next one waits behind it", async () => {
    const h = floor();
    h.take("a", "m1");
    h.f.sent("a", 10);
    h.f.sent("a", 5);
    h.f.rest("a");
    h.t = 10 * SPOKEN_MS_PER_CHAR;
    expect((await h.enter("m1"))()).toEqual({ cut: false, follows: true });
    expect((await h.enter("m2"))()).toEqual({ cut: true, follows: false });
    expect(h.stopped).toEqual([["a", 5]]);
    h.f.sent("a", 4); // not on the floor any more: ignored
    expect(h.f.ahead("m1")).toBe(0);
  });

  test("a reply that is gone while it waits never speaks", async () => {
    const h = floor();
    h.take("a", "m1");
    let gone = false;
    const other = await h.enter("m2", () => gone);
    gone = true;
    h.f.rest("a", true);
    await Bun.sleep(5);
    expect(other()).toBeNull();
  });
});
