import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Config, loadConfigSync, saveConfig } from "../src/config/config.store.ts";
import { startVoiceFor } from "../src/host/host.voice.ts";
import { accessPrint } from "../src/speech/speech.address.ts";
import { NO_KEY } from "../src/speech/speech.catalog.ts";
import { speechSettings } from "../src/speech/speech.config.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { providerKey } from "../src/speech/speech.keys.ts";
import { transcribe } from "../src/speech/speech.listen.ts";
import { listModels, type ModelsDeps, providerModels, resetModelCache } from "../src/speech/speech.models.fetch.ts";
import { customAll, fromCustom } from "../src/speech/speech.models.ts";
import { estimateReadUsd, liveModel, REALTIME_MODEL, realtimeModel, realtimeUsd } from "../src/speech/speech.openai.ts";
import { pickFor, recommend } from "../src/speech/speech.pick.ts";
import { probeProvider } from "../src/speech/speech.probe.ts";
import { noteAccess, noteUsage, resetStatsCache } from "../src/speech/speech.rank.ts";
import { speakChain } from "../src/speech/speech.speak.ts";
import type { SpeechModel, SpeechProviderId, UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import type { VoiceDeps, VoiceHost } from "../src/voice/voice.host.ts";
import { CUSTOM_KEY, type FakeCustom, fakeCustom, TEXT_ONLY } from "./speech.custom.fake.ts";
import { useTempHome } from "./test.home.ts";

// An OpenAI key behind the owner's own proxy, in Settings › Voice › Custom (T-997): the same recognition as in the OpenAI tab, and nothing
// changes for a server with its own models.

useTempHome();
let fake: FakeCustom;
beforeEach(() => { resetModelCache(); resetStatsCache(); fake = fakeCustom(); });
afterEach(() => fake.stop());

const cfg = (speech: object = {}, voice: object = {}): Config => ({ speech, voice: { baseUrl: fake.base, ...voice } }) as unknown as Config;
const deps = (c = cfg()): ModelsDeps => ({ config: c, key: () => CUSTOM_KEY });
const list = (...entries: (string | Record<string, unknown>)[]) => ({ data: entries.map((e) => (typeof e === "string" ? { id: e } : e)) });
const uses = (...entries: Parameters<typeof list>) => customAll(list(...entries), null).map((m) => [m.id, m.uses]);

describe("what a Custom model does", () => {
  test("ids alone: OpenAI's are known by exact id, also with the vendor in front; text, image and embedding models leave the counts", async () => {
    const r = await probeProvider("server", deps());
    expect(r.counts).toEqual({ listen: 2, speak: 1, live: 2, realtime: 2, other: 0, unknown: 0 });
    expect(r.none).toBeUndefined();
  });

  test("the server's word wins, then the table, then the name, else unknown", () => {
    expect(uses({ id: "gpt-4o", output_modalities: ["speech"] }, "openai/tts-1", "my-whisper", "supertonic-3", "house-model")).toEqual([
      ["gpt-4o", ["speak"]], ["openai/tts-1", ["speak"]], ["my-whisper", ["listen"]], ["supertonic-3", ["speak"]], ["house-model", []],
    ]);
    expect(uses({ id: "whisper-1", output_modalities: ["speech"] })).toEqual([["whisper-1", ["speak"]]]);
    expect(uses({ id: "gpt-realtime-2.1", output_modalities: ["text"] })).toEqual([]); // the server says it makes no sound
    expect(uses({ id: "gpt-realtime-2.1", output_modalities: ["text", "audio"] })).toEqual([["gpt-realtime-2.1", ["realtime"]]]); // sound: the table says which kind
    expect(uses({ id: "my-whisper", output_modalities: ["text"] })).toEqual([["my-whisper", ["listen"]]]); // a transcript is text
    expect(uses("GPT-SoVITS", "gpt-sovits-v2", "acme/gpt-realtime")).toEqual([["GPT-SoVITS", []], ["gpt-sovits-v2", []], ["acme/gpt-realtime", []]]); // not OpenAI's
  });

  test("no OpenAI price is shown as fact; a live model carries the price the cap counts", () => {
    const all = customAll(list("whisper-1", "tts-1", "gpt-live-transcribe", "gpt-transcribe"), null);
    expect(all.map((m) => m.price)).toEqual([null, null, null, null]);
    expect(liveModel(all)).toMatchObject({ id: "gpt-live-transcribe", provider: "server", countedAt: { usd: 1.02, unit: "audio-hour" } });
    expect(liveModel(customAll(list("gpt-transcribe"), null))).toBeUndefined();
    expect(fromCustom("listen", list("whisper-1"), null, null)[0]!.price).toBeNull();
    expect(realtimeModel(customAll(list("gpt-realtime-2.1", "openai/gpt-realtime-2.1-mini"), null))!.id).toBe("openai/gpt-realtime-2.1-mini"); // the cheaper one first
    expect(realtimeModel(customAll(list("gpt-live-1.2"), null))).toBeUndefined(); // no price to count it at
    const usage = { input_tokens: 100, output_tokens: 70 };
    expect(realtimeUsd(usage, "openai/gpt-realtime-2.1")!).toBeGreaterThan(realtimeUsd(usage, REALTIME_MODEL)!);
    expect(estimateReadUsd(75, 5, "gpt-realtime-2.1")).toBeGreaterThan(estimateReadUsd(75));
  });

  test("voices: the server's own list wins, else OpenAI's for a known id; the built-in F1..M5 only for an unknown one", async () => {
    const voices = async () => (await providerModels("server", "speak", deps())).models.map((m) => m.voices.map((v) => v.id));
    expect((await voices())[0]).toContain("nova");
    resetModelCache();
    fake.voices = ["Gadis"];
    expect(await voices()).toEqual([["Gadis"]]);
    resetModelCache();
    fake.voices = null; fake.ids = ["supertonic"];
    expect((await voices())[0]![0]).toBe("F1");
  });

  test("OpenAI's recommended listening model is the automatic one when the server lists only OpenAI's; own models keep today's order", async () => {
    const { models } = await providerModels("server", "listen", deps());
    expect(pickFor(cfg(), "server", "listen", "id", models)?.model).toBe("gpt-transcribe");
    const own = (id: string): SpeechModel => ({ id, provider: "server", role: "listen", name: id, languages: null, voices: [], price: null, source: "live" });
    expect(recommend([own("my-whisper"), own("gpt-transcribe")], "listen", "id", ["server"])?.model).toBe("my-whisper");
  });
});

describe("request fields follow the model", () => {
  const listen = async (model: string) => {
    await transcribe(new Uint8Array([1, 2]), "audio/ogg", {}, {
      order: ["server"], key: () => CUSTOM_KEY, lang: "id", health: new SpeechHealth(), base: { server: fake.base }, model: async () => ({ model, price: null }),
    });
    return fake.calls.at(-1)!.fields;
  };
  const speak = async (model: string) => {
    const chain = speakChain({ order: () => ["server"], key: async () => null });
    await chain.speak({ baseUrl: fake.base, model, voice: "nova", lang: "id", token: CUSTOM_KEY }, "Halo.");
    return fake.calls.at(-1)!.fields;
  };

  test("a known OpenAI id on Custom gets what OpenAI takes", async () => {
    expect(await listen("gpt-transcribe")).toEqual({ model: "gpt-transcribe", "languages[]": "id", response_format: "json", temperature: "0" });
    expect(await listen("openai/gpt-4o-transcribe")).toEqual({ model: "openai/gpt-4o-transcribe", language: "id", response_format: "json", temperature: "0" });
    expect(await speak("openai/tts-1")).toEqual({ model: "openai/tts-1", voice: "nova", input: "Halo.", response_format: "mp3" });
  });

  test("a server with its own models gets exactly what it got before", async () => {
    for (const model of ["my-whisper", "whisper-1"]) expect(await listen(model)).toEqual({ model, language: "id", response_format: "verbose_json", temperature: "0" });
    expect(await speak("supertonic-3")).toEqual({ model: "supertonic-3", voice: "nova", input: "Halo.", response_format: "mp3", lang: "id" });
  });
});

describe("\"No key needed\" and a saved key", () => {
  const saved = async () => CUSTOM_KEY;
  /** Every request of listening, speaking, the model lists and the connection test, as the app makes them. */
  async function everything(c: Config) {
    const key = await providerKey("server", c, saved);
    await transcribe(new Uint8Array([1, 2]), "audio/ogg", {}, { order: ["server"], key: () => key, lang: "id", health: new SpeechHealth(), base: { server: fake.base }, model: async () => ({ model: "my-whisper", price: null }) });
    let voice: VoiceDeps | undefined;
    await saveConfig({ ...loadConfigSync(), speech: c.speech, voice: c.voice });
    startVoiceFor({ list: () => [], telegram: () => undefined, sleeping: () => false, claudeBin: "claude", notice: () => {}, withdraw: () => {}, toBrowser: () => {}, log: () => {}, vault: saved, builtIn: null, start: (d) => ((voice = d), {} as VoiceHost) });
    await speakChain({ order: () => ["server"], key: async () => null }).speak({ baseUrl: fake.base, model: "my-tts", voice: "nova", lang: "id", token: (await voice!.token())! }, "Halo.");
    // these get the saved key itself, as from a caller that reads the vault
    await providerModels("server", "speak", deps(c), { refresh: true });
    await listModels("server", "all", deps(c), { refresh: true });
    await probeProvider("server", deps(c));
    return new Set(fake.calls.map((x) => x.auth));
  }

  test("a saved key is sent, with it on or off; on with none saved, nothing is sent", async () => {
    for (const c of [cfg({ customOpen: true }), cfg()]) {
      fake.calls.length = 0;
      expect(await everything(c)).toEqual(new Set([`Bearer ${CUSTOM_KEY}`]));
    }
    expect(await providerKey("server", cfg({ customOpen: true }), async () => null)).toBe(NO_KEY);
  });

  test("on with a saved key: Custom is judged by the calls with that key", () => {
    const refused = (key: string): UsageRow => ({ at: new Date().toISOString(), id: "server", role: "speak", ok: false, cls: "auth", usd: null, print: accessPrint("server", key, fake.base) });
    const view = (key: string) => speechView(cfg({ customOpen: true }), () => accessPrint("server", CUSTOM_KEY, fake.base), [refused(key)]).providers.find((p) => p.id === "server")!;
    expect(view(CUSTOM_KEY)).toMatchObject({ status: "refused", keySaved: true });
    expect(view(NO_KEY)).toMatchObject({ status: "ready", keySaved: true });
  });
});

describe("health counts only the current address and key", () => {
  const NOW = Date.now();
  const row = (o: Partial<UsageRow>, i = 0): UsageRow => ({ at: new Date(NOW - 60_000 + i).toISOString(), id: "server", role: "speak", ok: false, cls: "network", usd: null, ...o });
  const failed = (o: Partial<UsageRow>) => Array.from({ length: 33 }, (_, i) => row(o, i));
  const here = () => accessPrint("server", CUSTOM_KEY, fake.base);
  const view = (rows: UsageRow[], c = cfg(), print: string | null = here()) => speechView(c, (id) => (id === "server" ? print : null), rows, NOW).providers.find((p) => p.id === "server")!;

  test("33 failures at the old address, or without a mark, say nothing about this one; their cost stays", () => {
    const old = failed({ print: accessPrint("server", CUSTOM_KEY, "http://127.0.0.1:1/v1") });
    for (const rows of [old, failed({})]) {
      const p = view([...rows, row({ ok: true, cls: undefined, usd: 0.5, chars: 10 }, 50)]);
      expect(p.health).toMatchObject({ calls7d: 0, okRate7d: null, lastFail: null, month: { usd: 0.5, speakChars: 10 } });
      expect([p.status, p.speak]).toEqual(["ready", 0]);
    }
    expect(view(failed({ print: here() }))).toMatchObject({ speak: 2, health: { calls7d: 33, okRate7d: 0 } });
  });

  test("Custom without a key is judged by its own calls too", () => {
    const open = cfg({ customOpen: true });
    expect(view(failed({ print: accessPrint("server", NO_KEY, fake.base) }), open, null).health.calls7d).toBe(33);
  });

  test("the automatic order at call time: failures at another address are left out as soon as the address is changed", () => {
    noteAccess("server", CUSTOM_KEY, "http://127.0.0.1:1/v1");
    speechSettings(cfg()); // the cache is asked for the first time
    for (const r of failed({ print: accessPrint("server", CUSTOM_KEY, "http://127.0.0.1:1/v1") })) noteUsage(r, NOW);
    expect(speechSettings(cfg({}, { baseUrl: "http://127.0.0.1:1/v1" })).speak.at(-1)).toBe("server");
    expect(speechSettings(cfg()).speak[0]).toBe("server");
    noteAccess("server", CUSTOM_KEY, fake.base);
    expect(speechSettings(cfg()).speak[0]).toBe("server");
  });

  test("every call is marked, a good one too, with nothing readable in the mark", async () => {
    const rows: UsageRow[] = [];
    const order: SpeechProviderId[] = ["server"];
    await transcribe(new Uint8Array([1]), "audio/ogg", {}, { order, key: () => CUSTOM_KEY, lang: "id", health: new SpeechHealth(), base: { server: fake.base }, model: async () => ({ model: "m", price: null }), usage: (r) => void rows.push(r) });
    await speakChain({ order: () => order, key: async () => null, usage: (r) => void rows.push(r) }).speak({ baseUrl: fake.base, model: "m", voice: "v", lang: "id", token: CUSTOM_KEY }, "x");
    expect(rows.map((r) => [r.ok, r.print])).toEqual([[true, here()], [true, here()]]);
    expect(JSON.stringify(rows)).not.toMatch(new RegExp(`${CUSTOM_KEY}|127\\.0\\.0\\.1`));
  });
});

describe("a connection test that finds no voice model", () => {
  test("says how many models the server lists and their names, unknown ones included", async () => {
    fake.ids = TEXT_ONLY;
    expect(await probeProvider("server", deps())).toMatchObject({ ok: true, counts: { listen: 0, unknown: 0 }, none: { listed: 24, names: TEXT_ONLY } });
    fake.ids = [...TEXT_ONLY, "house-model"];
    expect(await probeProvider("server", deps())).toMatchObject({ counts: { unknown: 1 }, none: { listed: 25 } });
    expect((await listModels("server", "all", deps())).models.map((m) => m.id)).toEqual(["house-model"]);
  });
});
