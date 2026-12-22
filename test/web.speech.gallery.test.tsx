import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VoiceGallery, type VoiceGalleryProps } from "../src/web/components/speech.gallery.tsx";
import type { ProviderHealthView, ProviderView, SpeechView } from "../src/web/lib/speech.client.ts";
import type { VoiceCard } from "../src/web/lib/speech.gallery.ts";
import type { ModelsAnswer, SpeechModel } from "../src/web/lib/speech.models.client.ts";
import type { Preview } from "../src/web/lib/speech.preview.play.ts";
import type { SpeechVoice } from "../src/speech/speech.types.ts";

const H: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
const p = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name">): ProviderView =>
  ({ can: ["listen", "speak"], listen: null, speak: null, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: H, free: false, ...over });
const VIEW: SpeechView = {
  providers: [p({ id: "openrouter", name: "OpenRouter", keySaved: true, status: "ready" }), p({ id: "openai", name: "OpenAI" })],
  listenReady: true, speakReady: true, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0,
};
const v = (id: string, over: Partial<SpeechVoice> = {}): SpeechVoice => ({ id, label: id, gender: null, lang: null, ...over });
const m = (over: Partial<SpeechModel> & Pick<SpeechModel, "id" | "provider" | "name">): SpeechModel =>
  ({ role: "speak", languages: null, voices: [], price: null, source: "live", ...over });
const MAI = m({ id: "microsoft/mai-voice-2.1-flash", provider: "openrouter", name: "MAI Voice 2.1 Flash", languages: ["id", "en"], price: { usd: 15, unit: "mchar" }, voices: [
  v("id-ID-Harper:MAI", { name: "Harper", gender: "female", lang: "id", style: "Bright" }), v("id-ID-Ardi:MAI", { name: "Ardi", gender: "male", lang: "id" }),
] });
const ORPHEUS = m({ id: "canopylabs/orpheus-v1-english", provider: "openai", name: "Orpheus English", languages: ["en"], price: { usd: 22, unit: "mchar" },
  voices: [v("autumn", { name: "Autumn", gender: "female", lang: "en" })] });
const A: ModelsAnswer = { role: "speak", lang: "id", models: [MAI, ORPHEUS], providers: [], recommended: { id: "openrouter", model: MAI.id, voice: "id-ID-Ardi:MAI" },
  using: { id: "openrouter", model: MAI.id, voice: "id-ID-Harper:MAI" }, then: [] };
const IDLE: Preview = { playingKey: null, loadingKey: null, last: null, error: null, play: () => {}, stop: () => {} };
const render = (over: Partial<VoiceGalleryProps> = {}) =>
  renderToStaticMarkup(createElement(VoiceGallery, { answer: A, view: VIEW, write: true, preview: IDLE, compare: [], onUse: () => {}, onCompare: () => {}, ...over }));
const HARPER = `openrouter|${MAI.id}|id-ID-Harper:MAI`;
/** Whether the button labelled `label` is disabled (attribute order does not matter). */
const off = (html: string, label: string): boolean => {
  const tag = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0];
  if (!tag) throw new Error(`no button labelled "${label}"`);
  return tag.includes('disabled=""');
};

describe("VoiceGallery", () => {
  test("toolbar chips are 44 px on phones, the count line, and the in-use group open with In use and Recommended cards", () => {
    const html = render();
    expect(html).toContain('aria-label="Search voices"');
    for (const word of ["Any", "Female", "Male", "Indonesian", "Any language", "All", "OpenRouter", "OpenAI", "Any price", "Up to $1 per hour of speech", "Free tier"]) {
      expect(html).toMatch(new RegExp(`<label class="[^"]*min-h-11[^"]*"><input type="radio"[^>]*/>(<svg[^>]*>.*?</svg>)?${word.replace(/\$/g, "\\$")}</label>`));
    }
    expect(html).toContain("2 voices in 1 model"); // Orpheus speaks only English
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("OpenRouter · ≈ $0.81 per hour of speech · 2 voices");
    expect(html).not.toContain("MAI Voice 2.1 Flash · OpenRouter"); // the header says the model and provider once, not each card
    expect(html.match(/per hour of speech/g)).toHaveLength(2); // the price chip and the header, not every card
    expect(html).toContain("grid-cols-[repeat(auto-fill,minmax(min(100%,13.75rem),1fr))]");
    expect(html).toContain("In use");
    expect(html).toContain("Recommended");
    expect(html).toContain('aria-label="Play a sample of Harper"');
    expect(html).toContain('aria-label="Use Ardi"');
    expect(html).toContain('aria-label="Harper is in use"');
    expect(html).toContain("Female");
    expect(html).toContain("Bright");
    expect(html).not.toContain("<audio"); // nothing plays on its own
  });

  test("a playing card shows Stop, a loading card a spinner, and its error under it", () => {
    const html = render({ preview: { ...IDLE, playingKey: HARPER, error: { key: `openrouter|${MAI.id}|id-ID-Ardi:MAI`, message: "OpenAI has no key." } } });
    expect(html).toContain('aria-label="Stop a sample of Harper" aria-pressed="true"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("OpenAI has no key.");
    expect(render({ preview: { ...IDLE, loadingKey: HARPER } })).toContain("animate-spin");
  });

  test("a full compare tray leaves only Remove; read-only disables play, Use and Compare", () => {
    const harper = { key: HARPER } as VoiceCard;
    const full = render({ compare: [harper, { key: "a" } as VoiceCard, { key: "b" } as VoiceCard] });
    expect(full).toContain('aria-label="Remove Harper from compare"');
    expect(off(full, "Add Ardi to compare")).toBe(true);
    expect(off(full, "Remove Harper from compare")).toBe(false);
    const ro = render({ write: false });
    expect(off(ro, "Play a sample of Harper")).toBe(true);
    expect(off(ro, "Use Ardi")).toBe(true);
    expect(off(render(), "Play a sample of Harper")).toBe(false);
  });

  test("a provider without a key: a locked chip, and its cards are dimmed with Add a key instead of play", () => {
    const html = render({ answer: { ...A, lang: "" } });
    expect(html).toContain('aria-label="No key yet"');
    expect(html).toContain("Needs a key");
    // The Orpheus group starts closed (neither in use nor recommended): its header lists the voices.
    expect(html).toContain("OpenAI · ≈ $1.19 per hour of speech · 1 voice · Autumn");
    const open = render({ answer: { ...A, lang: "", using: { id: "openai", model: ORPHEUS.id, voice: "autumn" } } });
    expect(open).toContain("Add an OpenAI key to hear it.");
    expect(off(open, "Play a sample of Autumn")).toBe(true);
    expect(open).not.toContain('aria-label="Use Autumn"');
  });

  test("language chips: only the filter's language, then +n languages with the full list in its title", () => {
    const many = m({ id: "g", provider: "openrouter", name: "G", languages: ["cs", "da", "en", "id", "fr"], voices: [v("Kore", { name: "Kore", gender: null })] });
    const chips = (h: string) => [...h.matchAll(/<li class="[^"]*rounded-full[^"]*"[^>]*>([^<]+)<\/li>/g)].map((x) => x[1]);
    const html = render({ answer: { ...A, models: [many], using: { id: "openrouter", model: "g", voice: "Kore" } } });
    expect(chips(html)).toEqual(["Indonesian", "+4 languages"]);
    expect(html).toContain('title="Czech, Danish, English, Indonesian, French"');
    expect(html).not.toContain("Gender not listed"); // no gender chip when it is unknown
    const any = render({ answer: { ...A, lang: "", models: [many], using: { id: "openrouter", model: "g", voice: "Kore" } } });
    expect(chips(any)).toEqual(["5 languages"]);
  });
});
