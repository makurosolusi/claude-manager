import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { makeSpeechModelsModule } from "../src/server/speech.models.api.ts";
import { speakLang } from "../src/speech/speech.config.ts";
import { resetModelCache } from "../src/speech/speech.models.fetch.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { voiceSettings } from "../src/voice/voice.config.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import { pickLang } from "../src/telegram/telegram.lang.ts";
import { CUSTOM_KEY, type FakeCustom, fakeCustom } from "./speech.custom.fake.ts";
import { useTempHome } from "./test.home.ts";

// The default must be the choice that works (T-997): a saved voice the model doesn't have (F1 with OpenAI's tts-1) is replaced for the
// call by one it has, everywhere, and the page names that one. A server whose voices are unknown gets what is saved.

useTempHome();
const PORT = 5757;
const SESSION = "s".repeat(64); // test-only dashboard token
let fake: FakeCustom;
let db: Database;
let cfg: Config;
beforeEach(() => { resetModelCache(); fake = fakeCustom(); db = openDb(); set({}); });
afterEach(() => { fake.stop(); db.close(); });
const set = (voice: object, ownerLanguage: string | null = "id") => { cfg = { ownerLanguage, voice: { baseUrl: fake.base, where: "computer", whenPresent: true, ...voice } } as unknown as Config; };
const spoken = () => fake.calls.filter((c) => c.path === "/v1/audio/speech").map((c) => c.fields);

async function host() {
  const h = startVoice({
    settings: () => voiceSettings(cfg), token: async () => CUSTOM_KEY, lang: () => pickLang(cfg.ownerLanguage as string | null, ""), quiet: () => false, telegram: { ownerActiveAt: () => null },
    toBrowser: () => {}, nameOf: () => "Mgr", isChat: () => true, notice: () => {}, withdraw: () => {}, log: () => {}, claudeBin: "claude", model: "haiku", volume: () => 0.5,
    timing: { batchMs: 3_600_000, urgentMs: 3_600_000, retryMs: 0 },
    run: async () => ({ code: 0, stdout: JSON.stringify({ structured_output: { speech: "Ringkasan." }, total_cost_usd: 0 }), stderr: "" }),
    probe: async () => ({ hidIdleMs: 3_600_000, locked: false, mediaAwake: false }), play: async () => {}, canPlay: () => true, secrets: async () => [],
  });
  await h.handlers["voice.seen"]({ visible: true, audio: true });
  return h;
}
/** An update, a text read aloud, a streamed reply and a preview. */
async function everything(preview = voiceSettings(cfg).voice) {
  const h = await host();
  h.offerItem({ kind: "questions", text: "Boleh deploy?", urgent: true, dedupe: "a" });
  await h.flush();
  await h.explicit!.speak("Tugas sudah selesai.", "web");
  const r = h.explicit!.openReply("web", "m1");
  r.say("Tugas sudah selesai.");
  r.end();
  await r.done;
  expect(await h.explicit!.preview({ voice: preview })).toMatchObject({ ok: true });
  h.dispose();
  return spoken();
}

function models() {
  const rows: UsageRow[] = [];
  const mod = makeSpeechModelsModule({ vault: { read: async (n) => (n === "tts-token" ? CUSTOM_KEY : null), put: async () => {}, remove: async () => false }, config: async () => cfg, write: async () => {}, rows: async () => rows, usage: async (r) => void rows.push(r) });
  const headers = { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" };
  const session = { readOnly: false, token: SESSION };
  return {
    using: async () => {
      const req = new Request(`http://127.0.0.1:${PORT}/api/speech/models?role=speak`, { headers });
      const res = await mod.read(db, new URL(req.url), req, session, PORT);
      return ((await res!.json()) as { using: { model: string; voice?: string } | null }).using;
    },
    post: (path: string, body: object) => mod.write(new Request(`http://127.0.0.1:${PORT}${path}`, { method: "POST", headers, body: JSON.stringify(body) }), db, path, session, PORT),
  };
}

describe("a saved voice the model doesn't have", () => {
  test("F1 with OpenAI's model behind Custom: every way of speaking uses one OpenAI has, without `lang`; the page names it; nothing is saved", async () => {
    const before = JSON.stringify(cfg);
    const calls = await everything();
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c).toEqual({ model: "tts-1", voice: "alloy", input: expect.any(String), response_format: "mp3" });
    expect(await models().using()).toMatchObject({ model: "tts-1", voice: "alloy" });
    expect(JSON.stringify(cfg)).toBe(before);
  });

  test("automatic takes the same OpenAI model as the page, whatever the list's order", async () => {
    fake.ids = ["gpt-4o-mini-tts", "tts-1"];
    expect((await everything()).map((c) => c.model)).toEqual(Array(4).fill("tts-1"));
    expect(await models().using()).toMatchObject({ model: "tts-1" });
  });

  test("samples play the model's own voices, not the built-in names", async () => {
    const h = await host();
    expect((await h.explicit!.samples("web")).samples.slice(0, 2).map((v) => v.id)).toEqual(["alloy", "ash"]);
    expect(spoken().slice(0, 2).map((c) => c.voice)).toEqual(["alloy", "ash"]);
    h.dispose();
  });

  test("Try and the voice sample too", async () => {
    const m = models();
    expect((await m.post("/api/speech/try/speak", { id: "server", model: "tts-1", voice: "F1", text: "Halo." })).status).toBe(200);
    await Bun.sleep(1_050); // one try a second
    expect((await m.post("/api/speech/preview", { id: "server", model: "tts-1", voice: "F1" })).status).toBe(200);
    expect(spoken().map((c) => c.voice)).toEqual(["alloy", "alloy"]);
  });

  test("the server's own list decides, and the same gender is kept when it is known", async () => {
    fake.ids = ["my-tts"];
    fake.voices = ["Budi_male", "Siti_female"];
    set({ voice: "F1" });
    expect((await everything()).map((c) => c.voice)).toEqual(Array(4).fill("Siti_female"));
    expect(await models().using()).toMatchObject({ voice: "Siti_female" });
  });

  test("a voice it has, and a server whose voices are unknown, get exactly what is saved", async () => {
    set({ model: "tts-1", voice: "nova" });
    expect((await everything()).map((c) => c.voice)).toEqual(Array(4).fill("nova"));
    fake.calls.length = 0;
    resetModelCache();
    fake.ids = ["supertonic-3"];
    set({ model: "supertonic-3", voice: "my-voice" });
    const calls = await everything();
    expect(calls.map((c) => [c.voice, c.lang])).toEqual(Array(4).fill(["my-voice", "id"]));
    expect(await models().using()).toMatchObject({ voice: "my-voice" });
  });
});

describe("Same as managers", () => {
  const words = async (ownerLanguage: string | null, text: string, lang: string | null = null) => {
    fake.ids = ["supertonic-3"];
    fake.calls.length = 0;
    set({ lang }, ownerLanguage);
    const h = await host();
    await h.explicit!.speak(text, "web");
    const r = h.explicit!.openReply("web", "m1");
    r.say(text);
    r.end();
    await r.done;
    await h.explicit!.test({ where: "browser" });
    h.dispose();
    return spoken().map((c) => c.lang);
  };
  test("a managers' language other than Indonesian and English reaches the call like an explicit choice; our own sentences keep theirs", async () => {
    for (const [owner, lang] of [["ja", "ja"], ["Japanese", "ja"], ["Bahasa Jawa", "jv"], ["pt-BR", "pt"]] as const) expect((await words(owner, "Tugas sudah selesai.")).slice(0, 2)).toEqual([lang, lang]);
    expect(await words("ja", "x")).toEqual(["ja", "ja", "en"]);
    expect((await words("ja", "x", "id")).slice(0, 2)).toEqual(["id", "id"]);
    expect(speakLang({ ownerLanguage: "ja" } as unknown as Config)).toBe("ja");
  });
  test("Indonesian, English and unset: the text decides, as before", async () => {
    for (const owner of ["id", "Indonesian", "en", null]) {
      expect((await words(owner, "Tugas ini sudah selesai.")).slice(0, 2)).toEqual(["id", "id"]);
      expect((await words(owner, "The task is done.")).slice(0, 2)).toEqual(["en", "en"]);
    }
    expect([null, "id", "English"].map((ownerLanguage) => speakLang({ ownerLanguage } as unknown as Config))).toEqual(["en", "id", "en"]);
  });
});
