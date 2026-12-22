import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { listenLang } from "../src/telegram/telegram.lang.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { BRIDGE } from "../src/voice/voice.floor.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import type { VoiceLang } from "../src/voice/voice.types.ts";
import type { SpeakDeps } from "../src/speech/speech.speak.ts";

// The spoken language of Settings › Voice (voice.lang) as a speaking server gets it (T-1000): what a manager wrote carries the chosen code,
// our own sentences (summaries, bridge, test, preview) exist in Indonesian and English and carry theirs.

let got: { input: string; lang: unknown }[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/audio/speech")) {
      const b = (await req.json()) as { input: string; lang?: string };
      got.push({ input: b.input, lang: b.lang });
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 9]));
    }
    return path.endsWith("/models") ? Response.json({ data: [{ id: "supertonic-3" }] }) : Response.json({ voices: ["F1"] });
  },
});
afterAll(() => server.stop(true));
beforeEach(() => { got = []; });

const SUMMARY = "Ringkasan.";
/** `owner`: ownerLanguage as id or en (host.voice.ts gives "en" when it is another one or unset). */
async function rig(lang: string | null, owner: VoiceLang = "id", speech?: SpeakDeps) {
  let t = 1_000_000_000;
  const asked: string[] = []; // the languages summaries were written for
  const host = startVoice({
    settings: () => ({ ...VOICE_DEFAULTS, baseUrl: `http://127.0.0.1:${server.port}/v1`, where: "computer", whenPresent: true, lang }),
    token: async () => "tts-secret", lang: () => owner, quiet: () => false, telegram: { ownerActiveAt: () => null }, toBrowser: () => {}, nameOf: () => "Mgr", isChat: () => true,
    notice: () => {}, withdraw: () => {}, log: () => {}, now: () => t, claudeBin: "claude", model: "haiku", volume: () => 0.5, timing: { batchMs: 3_600_000, urgentMs: 3_600_000, retryMs: 0 },
    run: async (a) => { asked.push(JSON.stringify(a)); return { code: 0, stdout: JSON.stringify({ structured_output: { speech: SUMMARY }, total_cost_usd: 0 }), stderr: "" }; },
    probe: async () => ({ hidIdleMs: 3_600_000, locked: false, mediaAwake: false }), play: async () => {}, canPlay: () => true, secrets: async () => [], ...(speech ? { speech } : {}),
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

  test("the automatic voice of another provider is picked for the same code, and none for it is said by name", async () => {
    const picked: string[] = [];
    const h = await rig("ja", "id", { order: () => ["openrouter"], key: async () => "or-key", base: { openrouter: `http://127.0.0.1:${server.port}/or` },
      pick: async (_id, lang) => { picked.push(lang); return lang === "ja" ? null : { model: "m", voice: "v" }; } });
    const r = await h.x.speak("Tugas sudah selesai.", "web");
    expect(picked[0]).toBe("ja");
    expect(got).toEqual([]); // no Indonesian voice instead
    expect(r).toMatchObject({ spoken: false, why: expect.stringContaining("OpenRouter has no Japanese voice") });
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
      h.x.openReply("web", "m1").say("Satu.");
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
