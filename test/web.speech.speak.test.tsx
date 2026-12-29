import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { lastWords, MiniPlayer, trayUsd, turnStep, type MiniPlayerProps } from "../src/web/components/speech.player.tsx";
import { autoBodies, handPicked, SpeakView, useBody } from "../src/web/components/speech.speak.tsx";
import { heroPick, silentChoice, whoWords } from "../src/web/components/speech.voice.hero.tsx";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import { galleryOf, startFilters, type VoiceCard } from "../src/web/lib/speech.gallery.ts";
import type { ModelsAnswer, SpeechModel } from "../src/web/lib/speech.models.client.ts";
import type { Preview } from "../src/web/lib/speech.preview.play.ts";
import type { SpeechVoice } from "../src/speech/speech.types.ts";

const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name">): ProviderView =>
  ({ can: ["listen", "speak"], listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
const AUTO_CHOICE = { listen: { primary: null, models: {}, voices: {} }, speak: { primary: null, models: {}, voices: {} } };
const VIEW: SpeechView = {
  providers: [p({ id: "openrouter", name: "OpenRouter", keySaved: true, status: "ready" }), p({ id: "openai", name: "OpenAI", keySaved: true, status: "ready", free: true }), p({ id: "server", name: "Custom" })],
  cant: { listen: null, speak: null }, oldKeys: [], listenReady: true, speakReady: true, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0, choice: AUTO_CHOICE,
};
const v = (id: string, over: Partial<SpeechVoice> = {}): SpeechVoice => ({ id, label: id, gender: null, lang: null, ...over });
const m = (over: Partial<SpeechModel> & Pick<SpeechModel, "id" | "provider" | "name">): SpeechModel =>
  ({ role: "speak", languages: null, voices: [], price: null, source: "live", ...over });
const MAI = m({ id: "microsoft/mai-voice-2.1-flash", provider: "openrouter", name: "MAI Voice 2.1 Flash", languages: ["id", "en"], price: { usd: 15, unit: "mchar" }, voices: [
  v("id-ID-Harper:MAI", { name: "Harper", gender: "female", lang: "id", style: "Bright" }), v("id-ID-Ardi:MAI", { name: "Ardi", gender: "male", lang: "id" }),
] });
const ORPHEUS = m({ id: "canopylabs/orpheus-v1-english", provider: "openai", name: "Orpheus English", languages: ["en"], price: { usd: 22, unit: "mchar" },
  voices: [v("autumn", { name: "Autumn", gender: "female", lang: "en" })] });
const A: ModelsAnswer = {
  role: "speak", lang: "id", models: [MAI, ORPHEUS], providers: [], recommended: { id: "openrouter", model: MAI.id, voice: "id-ID-Harper:MAI" },
  using: { id: "openrouter", model: MAI.id, voice: "id-ID-Harper:MAI" }, then: ["openai"], why: ["speaks Indonesian", "cheapest with your keys"],
};
const noop = async () => {};
const render = (over: { view?: SpeechView; a?: ModelsAnswer; write?: boolean } = {}) => renderToStaticMarkup(
  <SpeakView view={over.view ?? VIEW} write={over.write ?? true} now={0} onChoice={noop} models={{ data: over.a ?? A, error: undefined, loading: false }} onRefresh={() => {}} />,
);
const cards = (): VoiceCard[] => galleryOf({ ...A, lang: "" }, startFilters(""), () => true).groups.flatMap((g) => g.cards);
const card = (name: string) => cards().find((c) => c.name === name)!;
const IDLE: Preview = { playingKey: null, loadingKey: null, last: null, error: null, play: () => {}, stop: () => {} };
const player = (over: Partial<MiniPlayerProps> = {}) => renderToStaticMarkup(
  <MiniPlayer preview={IDLE} compare={[]} onUse={() => {}} usingKey={null} write={true} lang="id" onRemove={() => {}} {...over} />,
);

describe("Use › Text to speech", () => {
  test("a closed line says who speaks; open: provider, hero, gallery; the hero says the price, why and what takes over", () => {
    const html = render({ view: { ...VIEW, monthByRole: { listen: { usd: 0, seconds: 0 }, speak: { usd: 0.01, chars: 3100 } } } });
    expect(html).toContain("Text to speech (speaks to you)");
    expect(html.slice(0, html.indexOf("</summary>"))).toContain("OpenRouter · MAI Voice 2.1 Flash · Harper (female) · ≈ $0.81 per hour of speech");
    expect(html).toContain("This month $0.01 · 3,100 characters");
    for (const t of ["Your voice", ">Harper<", "Female · Indonesian · Bright", "MAI Voice 2.1 Flash via OpenRouter · ≈ $0.81 per hour of speech",
      "Picked for you:", ">Speaks Indonesian<", ">Cheapest with your keys<", "If it fails: OpenAI."]) expect(html).toContain(t);
    const hero = html.slice(html.indexOf('data-spot="speech-voice"'), html.indexOf('data-spot="speech-model-speak"'));
    expect(hero).toMatch(/In use<\/span>.*Recommended<\/span>/s); // in use, and also the recommended one
    expect(hero).not.toContain("Recommended voice");
    expect(html).toMatch(/<button[^>]*class="[^"]*size-14[^"]*"[^>]*aria-label="Play a sample of Harper"/);
    const at = ["</summary>", 'role="radiogroup"', 'data-spot="speech-voice"', 'data-spot="speech-model-speak"', 'data-spot="speech-gallery"'].map((s) => html.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(html).not.toContain("Let it pick for me");
    expect(html).not.toContain('aria-label="Voice player"'); // nothing played yet
  });

  test("the row is one native details (search opens it) with a tall summary; a Custom server that lists no voices takes typed names", () => {
    const html = render();
    expect(html.match(/<details/g)).toHaveLength(1);
    expect(html).toMatch(/<summary class="[^"]*min-h-14/);
    const open = { baseUrl: "https://example.invalid/v1", addressProblem: null, open: true };
    const chosen = (primary: "server" | "openai") => render({ view: { ...VIEW, custom: open, choice: { ...AUTO_CHOICE, speak: { primary, models: {}, voices: {} } } } });
    expect(chosen("server")).toContain("Your Custom server lists no voices.");
    expect(chosen("openai")).not.toContain("Your Custom server lists no voices."); // another provider is looked at
  });

  test("a voice the owner chose reads Your choice with Let it pick for me; Custom's own setup is not a pick", () => {
    const view = { ...VIEW, choice: { ...AUTO_CHOICE, speak: { primary: null, models: { openrouter: MAI.id, server: "tts-1" }, voices: { openrouter: "id-ID-Harper:MAI", server: "alloy" } } } };
    const html = render({ view });
    expect(html).toContain("Your choice.");
    expect(html).toContain("Let it pick for me");
    expect(html).not.toContain("Picked for you:");
    expect(handPicked(view)).toEqual(["openrouter"]);
    expect(autoBodies(view)).toEqual([{ role: "speak", id: "openrouter", model: "auto", voice: "auto", primary: null }]);
    expect(autoBodies({ ...VIEW, choice: { ...AUTO_CHOICE, speak: { primary: "openai", models: {}, voices: {} } } })).toEqual([{ role: "speak", primary: null }]);
  });

  test("in use but not the recommended one: In use only; a chosen model that can't speak says why and shows the recommended voice with its reasons", () => {
    const other = render({ a: { ...A, using: { id: "openrouter", model: MAI.id, voice: "id-ID-Ardi:MAI" } } });
    const hero = other.slice(other.indexOf('data-spot="speech-voice"'), other.indexOf('data-spot="speech-model-speak"'));
    expect(hero).toContain(">Ardi<");
    expect(hero).not.toContain("Recommended</span>");
    const voxtral = m({ id: "mistralai/voxtral", provider: "openrouter", name: "Voxtral Mini TTS", voices: [v("en_paul")] });
    const view = { ...VIEW, choice: { ...AUTO_CHOICE, speak: { primary: "openrouter" as const, models: { openrouter: voxtral.id }, voices: {} } } };
    const a = { ...A, models: [MAI, ORPHEUS, voxtral], using: null, then: [] };
    const html = render({ view, a });
    expect(html).toContain("Recommended voice");
    expect(html).toContain("Your choice, Voxtral Mini TTS via OpenRouter, can&#x27;t speak: it has no Indonesian voice.");
    expect(html).toContain("Let it pick for me");
    expect(html).toContain("Why this one:");
    expect(html).toContain(">Speaks Indonesian<");
    expect(silentChoice(a, { ...view, providers: view.providers.map((x) => (x.id === "openrouter" ? { ...x, status: "refused" as const } : x)) })).toContain("OpenRouter refused its key");
    expect(silentChoice(A, view)).toBeNull(); // something is in use
    expect(silentChoice(a, VIEW)).toBeNull(); // nothing chosen by hand
  });

  test("Use sends the voice; a voice of another provider moves that provider first", () => {
    expect(useBody(card("Ardi"), VIEW, A)).toEqual({ role: "speak", id: "openrouter", model: MAI.id, voice: "id-ID-Ardi:MAI" });
    expect(useBody(card("Autumn"), VIEW, A)).toEqual({ role: "speak", id: "openai", model: ORPHEUS.id, voice: "autumn", primary: "openai" });
    const openaiFirst = { ...VIEW, choice: { ...AUTO_CHOICE, speak: { primary: "openai" as const, models: {}, voices: {} } } };
    expect(useBody(card("Harper"), openaiFirst, A).primary).toBe("openrouter");
  });

  test("no key: the hero suggests a voice and points to the key; loading and a failed read", () => {
    const view = { ...VIEW, providers: VIEW.providers.map((x) => ({ ...x, keySaved: false })) };
    const html = render({ view, a: { ...A, using: null, recommended: null, then: [], why: undefined } });
    expect(html).toContain("Suggested voice");
    expect(html).toContain("Add an OpenRouter key in step 1 to use it.");
    expect(heroPick({ ...A, using: null, recommended: null, models: [] }, VIEW)).toBeNull();
    expect(whoWords(card("Autumn"), "id")).toBe("Female · English");
    const failed = renderToStaticMarkup(<SpeakView view={VIEW} write={true} now={0} onChoice={noop}
      models={{ data: undefined, error: new Error("GET failed (500)"), loading: false }} onRefresh={() => {}} />);
    expect(failed).toContain("Couldn&#x27;t get the voices: GET failed (500).");
    expect(failed).toContain(">Try again</button>");
  });

  test("read-only: the hero's play and every Use are off", () => {
    const html = render({ write: false });
    expect(html).toMatch(/<button(?=[^>]*disabled="")[^>]*aria-label="Play a sample of Harper"/);
    expect(html).not.toMatch(/<button(?![^>]*disabled="")[^>]*aria-label="Use /);
  });
});

describe("MiniPlayer", () => {
  const harper = card("Harper");
  const ardi = card("Ardi");
  test("hidden until something played or is compared; then sticky with the safe area", () => {
    expect(player()).toBe("");
    const html = player({ preview: { ...IDLE, last: { card: harper, cached: true, usd: 0, ms: 900 } } });
    expect(html).toContain('aria-label="Voice player"');
    expect(html).toContain("sticky bottom-(--status-bar)");
    expect(html).toContain("safe-area-inset-bottom");
    expect(html).toContain("Last played");
    expect(html).toContain("Harper · MAI Voice 2.1 Flash · replays free");
    expect(html).toContain('aria-label="Replay Harper"');
    expect(html).toContain("Use this voice");
  });

  test("playing shows Stop; the voice in use reads In use; a first play says its cost", () => {
    const html = player({ usingKey: harper.key, preview: { ...IDLE, playingKey: harper.key, last: { card: harper, cached: false, usd: 0.001, ms: 1200 } } });
    expect(html).toContain('aria-label="Stop Harper"');
    expect(html).toMatch(/<button(?=[^>]*disabled="")[^>]*aria-label="Harper is in use"/);
    expect(lastWords({ card: harper, cached: false, usd: 0.001, ms: 1200 })).toBe("Harper · MAI Voice 2.1 Flash · ≈ $0.001 · 1.2 s");
    expect(lastWords({ card: { ...harper, id: "local" }, cached: false, usd: 0, ms: 1200 })).toBe("Harper · MAI Voice 2.1 Flash · free · 1.2 s");
  });

  test("the compare tray: 44 px chips on phones, remove, and Play in turn with its most cost", () => {
    const html = player({ compare: [harper, ardi] });
    expect(html).toContain('aria-label="Voices to compare"');
    expect(html).toMatch(/<li class="[^"]*min-h-11[^"]*">/);
    expect(html).toContain('aria-label="Play Ardi (2 of 2)"');
    expect(html).toContain('aria-label="Remove Harper from compare"');
    expect(html).toContain("Play in turn");
    expect(trayUsd([harper, ardi], "id")).toBeCloseTo((2 * 15 * "Halo, ini suara manajermu. Tugasmu sudah selesai dan siap dicek.".length) / 1e6);
    expect(trayUsd([{ ...harper, price: null }], "id")).toBeNull();
    expect(player({ compare: [harper] })).toMatch(/<button(?=[^>]*disabled="")[^>]*>.*?Play in turn/);
  });

  test("Play in turn moves to the next voice when one ends, and stops on an error or another play", () => {
    const idle = { playingKey: null, loadingKey: null, error: null };
    const tray = [harper, ardi];
    expect(turnStep(0, false, tray, { ...idle, loadingKey: harper.key })).toEqual({ turn: 0, heard: true, play: null });
    expect(turnStep(0, false, tray, idle)).toEqual({ turn: 0, heard: false, play: null }); // not started yet
    expect(turnStep(0, true, tray, idle)).toEqual({ turn: 1, heard: false, play: ardi });
    expect(turnStep(1, true, tray, idle)).toEqual({ turn: null, heard: false, play: null }); // the last one ended
    expect(turnStep(0, true, tray, { ...idle, error: { key: harper.key, message: "x" } }).turn).toBeNull();
    expect(turnStep(0, true, tray, { ...idle, playingKey: "other" }).turn).toBeNull();
    expect(turnStep(null, false, tray, idle).play).toBeNull();
  });
});
