import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { heardFrom, machineLang, machineTags } from "../src/speech/speech.machine.lang.ts";
import { ownLang } from "../src/speech/speech.own.lang.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import { fakeEngine, fakeFiles } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The language of an owner who never said his, and a language nothing here can speak.

useTempHome();
beforeEach(() => void (process.env.CM_LOCAL_SPEECH = "on"));
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));
const cfg = (ownerLanguage?: string) => ({ ownerLanguage }) as unknown as Config;

describe("the language of this computer", () => {
  test.each([
    [["en-ID", "id-ID"], "id"],
    [["en-ID"], "id"],
    [["de-DE", "id"], "id"],
    [["en-US"], "en"],
    [["de-DE", "es-ES"], "es"],
    [["zh-Hans-CN", "ms-MY"], "ms"],
    [["ja-JP"], "en"],
    [[], "en"],
  ])("%j is heard as %s", (tags, lang) => expect(heardFrom(tags)).toBe(lang));

  test("is read once and remembered, and a reader that throws means English", () => {
    let asked = 0;
    const reader = () => (asked++, ["es-ES"]);
    expect([machineLang(reader), machineLang(reader)]).toEqual(["es", "es"]);
    expect(asked).toBe(1);
    expect(machineLang(() => { throw new Error("no defaults"); })).toBe("en");
  });

  test("macOS asks its own setting, elsewhere the locale environment counts in order", () => {
    const apple = () => ["en-ID"];
    expect(machineTags("darwin", { LANG: "de_DE.UTF-8" }, apple)).toEqual(["en-ID"]);
    expect(machineTags("linux", { LANG: "id_ID.UTF-8" }, apple)).toEqual(["id-ID"]);
    expect(machineTags("linux", { LC_ALL: "", LC_MESSAGES: "es_ES@euro", LANG: "id_ID.UTF-8" }, apple)).toEqual(["es-ES"]);
    expect(machineTags("win32", { LC_ALL: "C.UTF-8", LC_MESSAGES: "POSIX", LANG: "id_ID" }, apple)).toEqual(["id-ID"]);
    expect(machineTags("linux", { LANG: "C" }, apple)).toEqual([Intl.DateTimeFormat().resolvedOptions().locale]);
  });

  test("what the owner said wins over the machine; nothing or spaces means the machine's", () => {
    expect([ownLang(cfg("Indonesian")), ownLang(cfg("French"))]).toEqual(["id", "fr"]);
    expect([ownLang(cfg()), ownLang(cfg("   "))]).toEqual([machineLang(), machineLang()]);
  });
});

describe("a language nothing here can speak", () => {
  function rig() {
    const engine = fakeEngine();
    const settings = { ...VOICE_DEFAULTS, where: "computer" as const, whenPresent: true, lang: "jv" as string | null };
    const notices: string[] = [];
    let t = 1_000_000_000;
    const host = startVoice({
      settings: () => settings, token: async () => "", fetch: engine.fetch, speech: { builtIn: null, files: fakeFiles() }, lang: () => "id", quiet: () => false,
      telegram: { ownerActiveAt: () => null }, toBrowser: () => {}, nameOf: () => "Mgr", isChat: () => true, notice: (n) => void notices.push(n), withdraw: () => {}, log: () => {}, now: () => t,
      claudeBin: "claude", model: "haiku", volume: () => 0.5, timing: { batchMs: 3_600_000, urgentMs: 3_600_000, retryMs: 0 },
      run: async () => ({ code: 0, stdout: JSON.stringify({ structured_output: { speech: "Satu kabar." }, total_cost_usd: 0 }), stderr: "" }),
      probe: async () => ({ hidIdleMs: 3_600_000, locked: false, mediaAwake: false }), play: async () => {}, canPlay: () => true, secrets: async () => [],
    });
    const seen = async () => {
      await host.handlers["voice.seen"]({ visible: true, audio: true });
      t += 60_000;
    };
    /** Three replies, then one spoken update. */
    const threeThenUpdate = async () => {
      await seen();
      const results = [];
      for (let i = 0; i < 3; i++) results.push(await host.explicit!.speak("Tugas wis rampung.", "web"));
      settings.lang = "id";
      const before = engine.calls.length;
      host.offerItem({ kind: "questions", text: "Boleh deploy?", urgent: true, dedupe: "a" });
      await host.flush();
      return { results, spoken: engine.calls.length - before };
    };
    return { engine, settings, notices, host, threeThenUpdate };
  }

  test("is not spoken, not counted and not told; the next one that can be spoken is", async () => {
    const h = rig();
    const r = await h.threeThenUpdate();
    for (const res of r.results) expect(res).toMatchObject({ spoken: false, why: "This computer can't speak Javanese yet." });
    expect(h.notices).toEqual([]);
    expect(r.spoken).toBe(1);
    expect(await h.host.handlers["voice.status"]()).toMatchObject({ lastError: null, lastErrorKind: null });
    h.host.dispose();
  });

  test("three real failures still pause the updates and say so", async () => {
    const h = rig();
    h.settings.lang = "id";
    h.engine.status = 500;
    const r = await h.threeThenUpdate();
    expect(r.results.every((res) => !res.spoken)).toBe(true);
    expect(h.notices.filter((n) => n.includes("is not answering; updates stay text only"))).toHaveLength(1);
    expect(r.spoken).toBe(0);
    h.host.dispose();
  });
});
