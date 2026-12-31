import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import { listenLang } from "../src/telegram/telegram.lang.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { BRIDGE } from "../src/voice/voice.floor.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import type { VoiceLang } from "../src/voice/voice.types.ts";
import { fakeFiles, WAV } from "./fixtures/speech/engine.fixture.ts";

// The spoken language of Settings › Voice (voice.lang) as this computer gets it (T-1000): what a manager wrote carries the chosen code,
// our own sentences (summaries, bridge, test, preview) exist in Indonesian and English and carry theirs.

let got: { input: string; lang: unknown }[] = [];
const engine = (async (_url: string, init: RequestInit) => {
  const b = JSON.parse(String(init.body)) as { input: string; lang?: string };
  got.push({ input: b.input, lang: b.lang });
  return new Response(WAV);
}) as unknown as typeof fetch;
/** Reads what the engine has no language for (Javanese), as the voice of macOS does. */
const mac: MacVoice = { speak: async (input, lang) => (got.push({ input, lang }), WAV), lacks: async () => true };
beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  got = [];
});
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

const SUMMARY = "Ringkasan.";
/** `owner`: ownerLanguage as id or en (host.voice.ts gives "en" when it is another one or unset). */
async function rig(lang: string | null, owner: VoiceLang = "id", builtIn: MacVoice | null = mac) {
  let t = 1_000_000_000;
  const asked: string[] = []; // the languages summaries were written for
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, where: "computer", whenPresent: true, lang }),
    token: async () => "", fetch: engine, speech: { builtIn, files: fakeFiles() }, lang: () => owner, quiet: () => false, telegram: { ownerActiveAt: () => null }, toBrowser: () => {}, nameOf: () => "Mgr", isChat: () => true,
    notice: () => {}, withdraw: () => {}, log: () => {}, now: () => t, claudeBin: "claude", model: "haiku", volume: () => 0.5, timing: { batchMs: 3_600_000, urgentMs: 3_600_000, retryMs: 0 },
    run: async (a) => { asked.push(JSON.stringify(a)); return { code: 0, stdout: JSON.stringify({ structured_output: { speech: SUMMARY }, total_cost_usd: 0 }), stderr: "" }; },
    probe: async () => ({ hidIdleMs: 3_600_000, locked: false, mediaAwake: false }), play: async () => {}, canPlay: () => true, secrets: async () => [],
  });
  await host.handlers["voice.seen"]({ visible: true, audio: true });
  t += 60_000;
  return { host, x: host.explicit!, asked };
}
const langs = () => got.map((g) => g.lang);

describe("what a manager wrote", () => {
  const cases: [saved: string | null, text: string, lang: string][] = [
    ["ja", "Tugas sudah selesai.", "ja"], ["ja-JP", "Tugas sudah selesai.", "ja"], ["jv", "Tugas wis rampung.", "jv"],
    ["id", "The task is done.", "id"], ["Indonesian", "The task is done.", "id"], ["id_ID", "x", "id"], ["en", "Tugas sudah selesai.", "en"], ["en-US", "x", "en"], ["Inggris", "x", "en"],
    [null, "Tugas ini sudah selesai dan bisa dicek.", "id"], [null, "The task is done.", "en"], // unset: the text decides, as before
  ];
  for (const [saved, text, lang] of cases) {
    test(`voice.lang ${saved ?? "unset"}, "${text}" is sent as ${lang}, read aloud and as a streamed reply`, async () => {
      const h = await rig(saved);
      await h.x.speak(text, "web");
      const r = h.x.openReply("web", "m1");
      r.say(text);
      r.end();
      await r.done;
      expect(langs()).toEqual([lang, lang]);
    });
  }

  test("a language nothing here can speak is said by name; no Indonesian voice instead", async () => {
    const h = await rig("jv", "id", null);
    expect(await h.x.speak("Tugas wis rampung.", "web")).toMatchObject({ spoken: false, why: expect.stringContaining("can't speak Javanese") });
    expect(got).toEqual([]);
  });
});

describe("each chunk of a reply in the language it is written in", () => {
  /** `chunks` as one streamed message and each as a voice note: the codes the engine was given. */
  async function heard(chunks: string[], saved: string | null = null, owner: VoiceLang = "id") {
    const h = await rig(saved, owner);
    got = [];
    const r = h.x.openReply("web", "m1");
    for (const chunk of chunks) r.say(chunk);
    r.end();
    await r.done;
    const streamed = langs();
    got = [];
    for (const chunk of chunks) await h.host.makeAudio(chunk);
    return { streamed, notes: langs() };
  }

  test("no telling word, or only one English one: the owner's language", async () => {
    expect((await heard(["Dugaan Anda benar, Malik.", "Siap sekitar pukul 10.00."])).streamed).toEqual(["id", "id"]);
    for (const text of ["Terbukti.", "10.00", "OK.", "Done."]) expect(await heard([text])).toEqual({ streamed: ["id"], notes: ["id"] });
    expect(await heard(["Done."], null, "en")).toEqual({ streamed: ["en"], notes: ["en"] });
    expect(await heard(["Dugaan Anda benar."], null, "en")).toEqual({ streamed: ["id"], notes: ["id"] });
  });

  test("the language changes with the chunk, and stays where a chunk does not say", async () => {
    expect((await heard(["The build is ready.", "10.00", "Saya pasang sekarang.", "OK."])).streamed).toEqual(["en", "en", "id", "id"]);
  });

  test("voice.lang wins for every chunk", async () => {
    const chunks = ["The build is ready.", "Saya pasang sekarang."];
    for (const [saved, lang] of [["ja-JP", "ja"], ["id", "id"]] as const) expect(await heard(chunks, saved)).toEqual({ streamed: [lang, lang], notes: [lang, lang] });
  });

  test("the bridge before an English chunk is spoken on its own in the owner's language", async () => {
    const h = await rig(null);
    const a = h.x.openReply("web", "m1");
    a.say("Satu.");
    a.next();
    await Bun.sleep(20);
    const b = h.x.openReply("web", "m2", { bridge: true });
    b.say("The build is ready.");
    b.end();
    await b.done;
    expect(got.map((g) => [g.input, g.lang])).toEqual([["Satu.", "id"], [BRIDGE.id, "id"], ["The build is ready.", "en"]]);
  });
});

describe("our own sentences", () => {
  test("a summary is written and spoken in the owner's language when voice.lang is another one", async () => {
    for (const [saved, owner, lang] of [["ja", "id", "id"], ["ja", "en", "en"], ["en", "id", "en"], [null, "id", "id"]] as const) {
      got = [];
      const h = await rig(saved, owner);
      h.host.offerItem({ kind: "questions", text: "Boleh deploy?", urgent: true, dedupe: "a" });
      await h.host.flush();
      expect(got).toEqual([{ input: SUMMARY, lang }]);
      expect(h.asked[0]).toContain(`Write ${lang === "id" ? "Indonesian" : "English"}`);
    }
  });

  test("test and preview: the owner's language when voice.lang is neither Indonesian nor English, each with its own code", async () => {
    for (const [saved, owner, lang] of [["ja", "id", "id"], ["ja", "en", "en"], ["id", "en", "id"], ["en", "id", "en"], [null, "id", "id"], [null, "en", "en"]] as const) {
      got = [];
      const h = await rig(saved, owner);
      await h.x.test({ where: "browser" });
      await h.x.preview({ voice: "F1" });
      expect(langs()).toEqual([lang, lang]);
      expect(got[0]!.input.startsWith(lang === "id" ? "Ini tes" : "This is")).toBe(true);
    }
  });

  test("the bridge before a reply in Japanese is spoken on its own in its own language; before an Indonesian one it stays in the first clip", async () => {
    for (const [saved, want] of [["ja", [["Satu.", "ja"], [BRIDGE.id, "id"], ["Dua.", "ja"]]], ["id", [["Satu.", "id"], [`${BRIDGE.id} Dua.`, "id"]]]] as const) {
      got = [];
      const h = await rig(saved);
      const a = h.x.openReply("web", "m1");
      a.say("Satu.");
      a.next(); // complete, in the middle of its turn: one still being made is not cut (T-2345)
      await Bun.sleep(20);
      const b = h.x.openReply("web", "m2", { bridge: true });
      b.say("Dua.");
      b.end();
      await b.done;
      expect(got.map((g) => [g.input, g.lang])).toEqual(want as never);
    }
  });
});

test("listening is left to the provider for any other language, as before", () => {
  expect(["ja", "Japanese", "jv", null].map(listenLang)).toEqual(["", "", "", ""]);
  expect(["id", "Indonesian", "en"].map(listenLang)).toEqual(["id", "id", "en"]);
});
