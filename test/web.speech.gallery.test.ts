import { afterEach, describe, expect, test } from "bun:test";
import { resetSession } from "../src/web/lib/api.write.ts";
import { countWords, galleryOf, peekWords, priceFits, startFilters, type GalleryFilters } from "../src/web/lib/speech.gallery.ts";
import { previewVoice, type ModelsAnswer, type SpeechModel } from "../src/web/lib/speech.models.client.ts";
import { createPreviewPlayer, type AudioLike, type PreviewCard, type PreviewState } from "../src/web/lib/speech.preview.play.ts";
import type { SpeechVoice } from "../src/speech/speech.types.ts";

const v = (id: string, over: Partial<SpeechVoice> = {}): SpeechVoice => ({ id, label: id, gender: null, lang: null, ...over });
const m = (over: Partial<SpeechModel> & Pick<SpeechModel, "id" | "provider" | "name">): SpeechModel =>
  ({ role: "speak", languages: null, voices: [], price: null, source: "live", ...over });
const MAI = m({ id: "microsoft/mai-voice-2.1-flash", provider: "openrouter", name: "MAI Voice 2.1 Flash", languages: ["id", "en"], price: { usd: 15, unit: "mchar" }, voices: [
  v("en-US-Harper:MAI-Voice-2.1-Flash", { name: "Harper", label: "Harper · English (US)", gender: "female", lang: "en" }),
  v("id-ID-Harper:MAI-Voice-2.1-Flash", { name: "Harper", label: "Harper · Indonesian", gender: "female", lang: "id" }),
  v("id-ID-Ardi:MAI-Voice-2.1-Flash", { name: "Ardi", label: "Ardi · Indonesian", gender: "male", lang: "id" }),
] });
const GEMINI = m({ id: "google/gemini-2.5-flash-tts", provider: "openrouter", name: "Gemini 2.5 Flash TTS", languages: ["en", "id", "ja"], price: { usd: 20, unit: "mchar" }, voices: [
  v("Kore", { name: "Kore", gender: "female", style: "Firm", from: "curated" }),
  v("Puck", { name: "Puck", gender: "male", style: "Upbeat", from: "curated" }),
  v("Zephyr", { name: "Zephyr", gender: "female", style: "Bright", from: "curated" }),
] });
const ORPHEUS = m({ id: "canopylabs/orpheus-v1-english", provider: "openai", name: "Orpheus English", languages: ["en"], price: { usd: 22, unit: "mchar", freeTier: true },
  voices: [v("autumn", { gender: "female", lang: "en" }), v("troy", { gender: "male", lang: "en" })] });
const UNKNOWN = m({ id: "some/tts", provider: "openrouter", name: "Some TTS", price: { usd: 1, unit: "mchar" }, voices: [v("alloy")] });
const LISTEN = m({ id: "whisper", provider: "openai", name: "Whisper", role: "listen" });
const A: ModelsAnswer = {
  role: "speak", lang: "id", models: [ORPHEUS, GEMINI, UNKNOWN, MAI, LISTEN], providers: [],
  recommended: { id: "openrouter", model: MAI.id, voice: "id-ID-Harper:MAI-Voice-2.1-Flash" }, using: { id: "openrouter", model: GEMINI.id, voice: "Kore" }, then: [],
};
const all = () => true;
const f = (over: Partial<GalleryFilters> = {}): GalleryFilters => ({ ...startFilters("id"), ...over });
const names = (fs: GalleryFilters) => galleryOf(A, fs, all).groups.map((g) => [g.model.name, g.cards.map((c) => c.name)]);

describe("galleryOf", () => {
  test("Indonesian: the voices that speak it, in use first, then recommended; listening and English-only models are left out", () => {
    const { groups, count } = galleryOf(A, f(), all);
    expect(names(f())).toEqual([["Gemini 2.5 Flash TTS", ["Kore", "Puck", "Zephyr"]], ["MAI Voice 2.1 Flash", ["Harper", "Ardi"]]]);
    expect(count).toBe(5);
    expect(groups.map((g) => [g.inUse, g.recommended, g.open])).toEqual([[true, false, true], [false, true, true]]);
    expect(groups[0]!.cards[0]).toMatchObject({ inUse: true, style: "Firm", langs: ["en", "id", "ja"], key: `openrouter|${GEMINI.id}|Kore` });
  });

  test("one card per person: Harper in two languages is one card that plays the Indonesian (recommended) voice", () => {
    const harper = galleryOf(A, f({ lang: "" }), all).groups.find((g) => g.model.id === MAI.id)!.cards[0]!;
    expect(harper).toMatchObject({ name: "Harper", gender: "female", langs: ["en", "id"], voice: "id-ID-Harper:MAI-Voice-2.1-Flash", recommended: true });
    const en = galleryOf({ ...A, recommended: null }, f({ lang: "en" }), all).groups.find((g) => g.model.id === MAI.id)!.cards;
    expect(en.map((c) => c.voice)).toEqual(["en-US-Harper:MAI-Voice-2.1-Flash"]);
  });

  test("gender, provider, price and search filter; an active search or gender filter opens every group", () => {
    expect(names(f({ gender: "male" }))).toEqual([["Gemini 2.5 Flash TTS", ["Puck"]], ["MAI Voice 2.1 Flash", ["Ardi"]]]);
    expect(names(f({ lang: "", provider: "openai" }))).toEqual([["Orpheus English", ["autumn", "troy"]]]);
    expect(names(f({ lang: "", price: "free" }))).toEqual([["Orpheus English", ["autumn", "troy"]]]);
    expect(names(f({ q: "bright" }))).toEqual([["Gemini 2.5 Flash TTS", ["Zephyr"]]]);
    expect(names(f({ q: "indonesian", gender: "male" }))).toEqual([["Gemini 2.5 Flash TTS", ["Puck"]], ["MAI Voice 2.1 Flash", ["Ardi"]]]);
    const other = galleryOf({ ...A, using: null, recommended: null }, f({ gender: "female" }), all).groups;
    expect(other.every((g) => g.open)).toBe(true);
    expect(galleryOf({ ...A, using: null, recommended: null }, f(), all).groups.some((g) => g.open)).toBe(false);
  });

  test("any language shows voices of unknown language too; a provider without a key marks its cards unusable", () => {
    const { groups, count } = galleryOf(A, f({ lang: "" }), (id) => id === "openai");
    expect(count).toBe(8); // 3 Gemini, 2 MAI (Harper once), 2 Orpheus, 1 unknown
    expect(groups.find((g) => g.model.id === UNKNOWN.id)!.cards[0]).toMatchObject({ langs: null, usable: false });
    expect(groups.find((g) => g.model.id === ORPHEUS.id)!.usable).toBe(true);
  });

  test("price chips, count and peek words", () => {
    expect(priceFits(UNKNOWN, "cheap")).toBe(true); // $1 per 1M characters ≈ $0.054 per hour
    expect(priceFits(MAI, "cheap")).toBe(true); // ≈ $0.81 per hour
    expect(priceFits(ORPHEUS, "cheap")).toBe(true); // free tier
    expect(priceFits(m({ id: "x", provider: "openrouter", name: "X", price: { usd: 30, unit: "mchar" } }), "cheap")).toBe(false); // ≈ $1.62 per hour
    expect(priceFits(m({ id: "x", provider: "openrouter", name: "X" }), "free")).toBe(false);
    expect(countWords(32, 4)).toBe("32 voices in 4 models");
    expect(countWords(1, 1)).toBe("1 voice in 1 model");
    const cards = galleryOf(A, f(), all).groups[0]!.cards;
    expect(peekWords(cards)).toBe("Kore, Puck +1");
    expect(peekWords(cards.slice(0, 1))).toBe("Kore");
  });
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
/** Fakes the dashboard: the session, then `answer` for the preview route; records the preview bodies. */
function fakeDashboard(answer: () => Response): unknown[] {
  const bodies: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/session") return Response.json({ token: "t" });
    expect(url).toBe("/api/speech/preview");
    expect(new Headers(init?.headers).get("X-CM-Token")).toBe("t");
    bodies.push(JSON.parse(String(init?.body)));
    return answer();
  }) as typeof fetch;
  return bodies;
}

describe("previewVoice", () => {
  test("sends only id, model and voice, and reads cached, ms and usd", async () => {
    const bodies = fakeDashboard(() => new Response(new Uint8Array([1, 2]), { headers: { "x-speech-cached": "0", "x-speech-ms": "640", "x-speech-usd": "0.001" } }));
    const r = await previewVoice({ id: "openrouter", model: MAI.id, voice: "id-ID-Ardi:MAI-Voice-2.1-Flash" });
    expect(bodies).toEqual([{ id: "openrouter", model: MAI.id, voice: "id-ID-Ardi:MAI-Voice-2.1-Flash" }]);
    expect(r).toMatchObject({ cached: false, ms: 640, usd: 0.001 });
    if ("url" in r) URL.revokeObjectURL(r.url);
  });

  test("a server cache hit, a 422 with its code, and no network", async () => {
    fakeDashboard(() => new Response(new Uint8Array([1]), { headers: { "x-speech-cached": "1", "x-speech-usd": "0" } }));
    expect(await previewVoice({ id: "openai", model: "m", voice: "v" })).toMatchObject({ cached: true, usd: 0, ms: null });
    fakeDashboard(() => Response.json({ error: "OpenAI has no key.", code: "needs-key" }, { status: 422 }));
    expect(await previewVoice({ id: "openai", model: "m", voice: "v" })).toEqual({ error: "OpenAI has no key.", code: "needs-key" });
    globalThis.fetch = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await previewVoice({ id: "openai", model: "m", voice: "v" })).toEqual({ error: "The try did not reach the dashboard. Try again." });
  });
});

class FakeAudio implements AudioLike {
  src = "";
  currentTime = 0;
  plays: string[] = [];
  paused = 0;
  fail: Error | null = null;
  on: Record<string, () => void> = {};
  play = async () => { if (this.fail) throw this.fail; this.plays.push(this.src); };
  pause = () => { this.paused++; };
  addEventListener = (type: string, fn: () => void) => { this.on[type] = fn; };
}
const card = (key: string): PreviewCard => ({ key, id: "openrouter", model: "m", voice: key, name: key, modelName: "M" });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createPreviewPlayer", () => {
  test("nothing plays or loads until play; one Audio element; a replay is free and asks the server no more", async () => {
    const audios: FakeAudio[] = [];
    const asked: string[] = [];
    let state: PreviewState | null = null;
    const p = createPreviewPlayer({
      fetchVoice: async (b) => { asked.push(b.voice); return { url: `blob:${b.voice}`, cached: false, ms: 500, usd: 0.001 }; },
      makeAudio: () => { const a = new FakeAudio(); audios.push(a); return a; },
    }, (s) => { state = s; });
    expect(audios.length + asked.length).toBe(0);
    p.play(card("Kore"));
    expect(p.state().loadingKey).toBe("Kore");
    await tick();
    expect(p.state()).toMatchObject({ playingKey: "Kore", loadingKey: null, last: { cached: false, usd: 0.001, ms: 500 } });
    p.play(card("Puck"));
    await tick();
    audios[0]!.on.ended!();
    expect(state!.playingKey).toBeNull();
    p.play(card("Kore"));
    await tick();
    expect(asked).toEqual(["Kore", "Puck"]);
    expect(audios.length).toBe(1);
    expect(audios[0]!.plays).toEqual(["blob:Kore", "blob:Puck", "blob:Kore"]);
    expect(p.state().last).toMatchObject({ card: { key: "Kore" }, cached: true, usd: 0 });
    p.play(card("Kore")); // a second click on the one playing stops it
    expect(p.state().playingKey).toBeNull();
    p.dispose();
  });

  test("an error stays on its card; a newer click wins over a slower sample", async () => {
    let release: (() => void) | null = null;
    const p = createPreviewPlayer({
      fetchVoice: async (b) => {
        if (b.voice === "bad") return { error: "OpenAI has no key.", code: "needs-key" };
        if (b.voice === "slow") await new Promise<void>((r) => { release = r; });
        return { url: `blob:${b.voice}`, cached: true, ms: 1, usd: 0 };
      },
      makeAudio: () => new FakeAudio(),
    }, () => {});
    p.play(card("bad"));
    await tick();
    expect(p.state()).toMatchObject({ playingKey: null, loadingKey: null, error: { key: "bad", message: "OpenAI has no key." } });
    p.play(card("slow"));
    p.play(card("fast"));
    await tick();
    release!();
    await tick();
    expect(p.state()).toMatchObject({ playingKey: "fast", error: null });
    p.dispose();
  });
});
