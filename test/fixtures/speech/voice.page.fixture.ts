import type { ProviderHealthView, ProviderView, SpeechView } from "../../../src/web/lib/speech.client.ts";
import type { ModelsAnswer, SpeechModel } from "../../../src/web/lib/speech.models.client.ts";
import type { SpeechProviderId } from "../../../src/speech/speech.types.ts";

// Settings › Voice with keys for OpenRouter and OpenAI and a keyless Custom server: made-up data for the page's tests.

export const HEALTH: ProviderHealthView = { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } };
export const provider = (over: Partial<ProviderView> & Pick<ProviderView, "id" | "name">): ProviderView =>
  ({ can: ["listen", "speak"], listen: 0, speak: 0, keySaved: false, keyUrl: null, status: "needs-key", until: null, health: HEALTH, free: false,
    address: { baseUrl: `https://${over.id}.example/v1`, defaultUrl: `https://${over.id}.example/v1`, problem: null }, ...over });
const SAVED = { keySaved: true, status: "ready" } as const;
export const VIEW: SpeechView = {
  // The server's order is not the tabs' order, on purpose.
  providers: [
    provider({ id: "openai", name: "OpenAI", keyUrl: "https://platform.openai.com/api-keys", ...SAVED }),
    provider({ id: "server", name: "Custom", listen: 2, speak: 2 }),
    provider({ id: "openrouter", name: "OpenRouter", listen: 1, speak: 1, keyUrl: "https://openrouter.ai/keys", ...SAVED }),
  ],
  cant: { listen: null, speak: null }, oldKeys: [], listenReady: true, speakReady: true, auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0,
  choice: { listen: { primary: null, models: {}, voices: {} }, speak: { primary: null, models: {}, voices: {} } },
  custom: { baseUrl: "https://server.example/v1", addressProblem: null, open: false },
  monthByRole: { listen: { usd: 0.03, seconds: 2520 }, speak: { usd: 0.01, chars: 3100 } },
};
/** VIEW with the owner's chosen provider per role. */
export const viewWith = (primary: Partial<Record<"listen" | "speak", SpeechProviderId | null>>, over: Partial<SpeechView> = {}): SpeechView => ({
  ...VIEW, ...over,
  choice: { listen: { ...VIEW.choice!.listen, primary: primary.listen ?? null }, speak: { ...VIEW.choice!.speak, primary: primary.speak ?? null } },
});
/** The view with changes to one provider. */
export const patched = (id: SpeechProviderId, over: Partial<ProviderView>, v: SpeechView = VIEW): SpeechView => ({ ...v, providers: v.providers.map((p) => (p.id === id ? { ...p, ...over } : p)) });

const model = (over: Partial<SpeechModel> & Pick<SpeechModel, "id" | "provider" | "name">): SpeechModel => ({ role: "listen", languages: null, voices: [], price: null, source: "live", ...over });
export const OPENAI_STT = model({ id: "gpt-transcribe", provider: "openai", name: "gpt-transcribe", price: { usd: 0.27, unit: "audio-hour" }, uses: ["listen", "live"] });
export const ROUTER_STT = model({ id: "openai/whisper-1", provider: "openrouter", name: "Whisper One", price: { usd: 0.36, unit: "audio-hour" }, uses: ["listen"] });
export const OPENAI_TTS = model({ id: "tts-1", provider: "openai", role: "speak", name: "tts-1", languages: ["en", "id"], price: { usd: 15, unit: "mchar" }, uses: ["speak"],
  voices: [{ id: "alloy", label: "Alloy", gender: null, lang: null, name: "Alloy" }, { id: "nova", label: "Nova", gender: "female", lang: null, name: "Nova" }] });
export const ROUTER_TTS = model({ id: "microsoft/mai-voice", provider: "openrouter", role: "speak", name: "MAI Voice", languages: ["en", "id"], price: { usd: 15, unit: "mchar" }, uses: ["speak"],
  voices: [{ id: "id-Harper", label: "Harper", gender: "female", lang: "id", name: "Harper", style: "Bright" }, { id: "id-Ardi", label: "Ardi", gender: "male", lang: "id", name: "Ardi" }] });

const lists: ModelsAnswer["providers"] = [
  { id: "openai", state: "ok", fetchedAt: "2026-12-21T09:00:00Z" }, { id: "openrouter", state: "ok", fetchedAt: "2026-12-21T09:00:00Z" }, { id: "server", state: "ok", fetchedAt: "2026-12-21T09:00:00Z" },
];
const other = (id: SpeechProviderId): SpeechProviderId => (id === "openai" ? "openrouter" : "openai");
export const listenAnswer = (using: "openai" | "openrouter"): ModelsAnswer => {
  const ref = { id: using, model: using === "openai" ? OPENAI_STT.id : ROUTER_STT.id };
  return { role: "listen", lang: "id", models: [OPENAI_STT, ROUTER_STT], providers: lists, recommended: ref, using: ref, then: [other(using)] };
};
export const speakAnswer = (using: "openai" | "openrouter"): ModelsAnswer => {
  const ref = using === "openai" ? { id: using, model: OPENAI_TTS.id, voice: "nova" } : { id: using, model: ROUTER_TTS.id, voice: "id-Harper" };
  return { role: "speak", lang: "id", models: [ROUTER_TTS, OPENAI_TTS], providers: lists, recommended: ref, using: ref, then: [other(using)] };
};
