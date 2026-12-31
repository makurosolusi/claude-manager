import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import { SAY } from "../src/speech/speech.listen.ts";
import { speakChain, type SpeakDeps } from "../src/speech/speech.speak.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { TtsError } from "../src/voice/voice.tts.ts";
import { fakeEngine, fakeFiles, WAV } from "./fixtures/speech/engine.fixture.ts";

// Text to audio by this computer; its engine is a stand-in. What happens while its files are missing: speech.here.files.test.ts.

const MAC = new Uint8Array([9]);
let net: ReturnType<typeof fakeEngine>;

function rig(over: Partial<SpeakDeps> = {}) {
  const r = { t: Date.parse("2026-12-21T10:00:00Z"), rows: [] as UsageRow[], logs: [] as string[] };
  const chain = speakChain({ now: () => r.t, log: (l) => void r.logs.push(l), usage: (row) => void r.rows.push(row), files: fakeFiles(), ...over });
  return Object.assign(r, { chain, say: (text: string, as: { voice?: string; lang?: string } = {}) => chain.speak({ voice: "F1", lang: "id", ...as }, text, { fetch: net.fetch }) });
}
const mac = (lacks = false): MacVoice => ({ speak: async () => MAC, lacks: async () => lacks });
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as TtsError);

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  net = fakeEngine();
});
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

describe("speakChain", () => {
  test("this computer answers: no note, a free usage row with the character count and never the text", async () => {
    const r = rig();
    expect([...(await r.say("Halo dunia."))]).toEqual([...WAV]);
    expect(net.calls).toEqual([{ path: "/audio/speech", model: "supertonic-3", voice: "F1", input: "Halo dunia." }]);
    expect(r.chain.notice()).toBeNull();
    expect(r.rows).toEqual([{ at: "2026-12-21T10:00:00.000Z", role: "speak", id: "local", ok: true, chars: 11, usd: 0, ms: 0, model: "supertonic-3" }]);
  });

  test("the engine and the machine voice get words; the usage row counts the written text", async () => {
    const r = rig();
    await r.say("Versi 3.37.0");
    expect(net.calls[0]!.input).toBe("Versi tiga titik tiga puluh tujuh titik nol");
    expect(r.rows[0]!.chars).toBe(12);
    const heard: string[] = [];
    process.env.CM_LOCAL_SPEECH = "off";
    await rig({ builtIn: { speak: async (text) => (heard.push(text), MAC), lacks: async () => false } }).say("$20", { lang: "en" });
    expect(heard).toEqual(["twenty dollars"]);
  });

  test("words too long for the engine would lose their end, so the text goes as written", async () => {
    const long = "1.250.000 ".repeat(400);
    const r = rig();
    await r.say(long);
    await r.say("1.250.000");
    expect(net.calls.map((c) => c.input)).toEqual([long, "satu juta dua ratus lima puluh ribu"]);
  });

  test("a text with nothing to say in words goes as written", async () => {
    await rig().say("→ —");
    expect(net.calls[0]!.input).toBe("→ —");
  });

  test("the saved voice speaks; the name of another service's voice reads as the default one here", async () => {
    const r = rig();
    await r.say("a", { voice: "F3" });
    await r.say("b", { voice: "alloy" });
    expect(net.calls.map((c) => c.voice)).toEqual(["F3", "F2"]);
  });

  test("a failure is thrown and written down, and the next text is tried again", async () => {
    net.status = 500;
    const r = rig();
    for (let i = 0; i < 3; i++) expect(await errorOf(r.say("Satu."))).toMatchObject({ code: "server" });
    expect(r.rows.map((x) => [x.id, x.ok, x.cls])).toEqual(Array(3).fill(["local", false, "server"]));
    expect(net.calls).toHaveLength(3);
    net.status = 200;
    expect([...(await r.say("Dua."))]).toEqual([...WAV]);
    expect(JSON.stringify([r.rows, r.logs])).not.toContain("Satu");
  });

  test("the built-in voice of macOS stands in for a failing engine and says so; the engine is left alone while it rests", async () => {
    net.status = 500;
    const r = rig({ builtIn: mac() });
    for (let i = 0; i < 3; i++) {
      expect([...(await r.say("x"))]).toEqual([...MAC]);
      expect(r.chain.notice()).toBe("This computer's own voice is not answering; the built-in voice of macOS speaks meanwhile.");
    }
    expect(net.calls).toHaveLength(2);
    net.status = 200;
    r.t += 5 * 60_000 + 1;
    expect([...(await r.say("x"))]).toEqual([...WAV]);
    expect(r.chain.notice()).toBeNull();
  });

  test("a text over the limit is not sent; the built-in voice reads it, or the reason is thrown", async () => {
    const long = "a".repeat(5_100);
    await expect(rig().say(long)).rejects.toThrow("this computer speaks at most 5000 characters");
    expect([...(await rig({ builtIn: mac() }).say(long))]).toEqual([...MAC]);
    expect(net.calls).toEqual([]);
  });

  test("a machine without the engine: one plain sentence; a Mac still speaks", async () => {
    process.env.CM_LOCAL_SPEECH = "off";
    expect((await errorOf(rig().say("x")))!.message).toContain(SAY.cantHere);
    expect([...(await rig({ builtIn: mac() }).say("x"))]).toEqual([...MAC]);
    expect(net.calls).toEqual([]);
  });
});
