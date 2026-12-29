import type { ProviderView, SpeechView } from "../../../src/web/lib/speech.client.ts";
import type { ModelsAnswer } from "../../../src/web/lib/speech.models.client.ts";

// What GET /api/speech and /api/speech/models answer, this computer's files in any state: made-up data for the page's tests.

type Files = NonNullable<ProviderView["files"]>["listen"];
export const LOCAL_ID = "local" as const;
export const LISTEN_BYTES = 34_500_000;
export const SPEAK_BYTES = 156_200_000;
export const NO_SPACE = "Could not fetch the speech files: less than 1 GB is free on this disk, so nothing was fetched.";
export const ready = (total: number): Files => ({ state: "ready", done: total, total });
export const missing = (total: number): Files => ({ state: "missing", done: 0, total });
export const fetching = (done: number, total: number): Files => ({ state: "fetching", done, total });
export const failed = (total: number): Files => ({ state: "failed", done: 0, total, why: NO_SPACE });

const EMPTY = { auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0, oldKeys: [] };
/** This computer with its files; `over` changes the view. */
export function hereView(listen: Files, speak: Files, over: Partial<SpeechView> = {}, local: Partial<ProviderView> = {}): SpeechView {
  const here: ProviderView = { id: LOCAL_ID, name: "This computer", can: ["listen", "speak"], listen: 0, speak: 0, keySaved: true, keyUrl: null, status: "ready", until: null, free: true, files: { listen, speak },
    health: { lastOkAt: null, lastFail: null, p50Ms: null, calls7d: 0, okRate7d: null, month: { usd: 0, listenSec: 0, speakChars: 0, unpriced: 0 } }, ...local };
  return { ...EMPTY, cant: { listen: null, speak: null }, providers: [here], listenReady: true, speakReady: true, ...over };
}
export const READY_VIEW = hereView(ready(LISTEN_BYTES), ready(SPEAK_BYTES));
/** The owner speaks a language this computer can't hear. */
export const deafView = (speak: Files = ready(SPEAK_BYTES)): SpeechView =>
  hereView(missing(LISTEN_BYTES), speak, { cant: { listen: "language", speak: null }, listenReady: false }, { can: ["speak"], listen: null });
/** Nothing local runs on this computer. */
export const CANT_VIEW: SpeechView = { ...EMPTY, cant: { listen: "machine", speak: "machine" }, providers: [], listenReady: false, speakReady: false };
export const OLD_KEYS: SpeechView["oldKeys"] = [{ id: "openai", name: "OpenAI" }, { id: "openrouter", name: "OpenRouter" }, { id: "server", name: "your own server" }, { id: "groq", name: "Groq" }];

/** This computer's speaking voices, `using` the one in use. */
export const spoken = (using = "F2"): ModelsAnswer => ({
  role: "speak", lang: "id", providers: [], recommended: null, using: { id: LOCAL_ID, model: "supertonic", voice: using }, then: [],
  models: [{ id: "supertonic", provider: LOCAL_ID, role: "speak", name: "Supertonic 3", languages: ["en", "id"], price: null, source: "builtin", uses: ["speak"],
    voices: [...["F1", "F2", "F3", "F4", "F5"].map((id, i) => ({ id, label: `Female ${i + 1}`, gender: "female" as const, lang: null })), ...["M1", "M2", "M3", "M4", "M5"].map((id, i) => ({ id, label: `Male ${i + 1}`, gender: "male" as const, lang: null }))] }],
});
