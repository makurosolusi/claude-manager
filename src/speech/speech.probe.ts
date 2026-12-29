import { voiceSettings } from "../voice/voice.config.ts";
import { synthesize, TtsError } from "../voice/voice.tts.ts";
import { localFiles } from "./local/local.ready.ts";
import { accessPrint, providerAddress } from "./speech.address.ts";
import { NO_KEY, providerBase, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { speakLang } from "./speech.config.ts";
import { SpeechCallError, speechCall } from "./speech.http.ts";
import { LOCAL_MODELS, localSpeaker, localVoice } from "./speech.local.ts";
import { accessOf, MODELS_TIMEOUT_MS, type ModelsDeps, readAllModels } from "./speech.models.fetch.ts";
import { LIST_CAPS } from "./speech.models.ts";
import { FilesComing, orFilesComing } from "./speech.speak.ts";
import type { ListedModel, ProviderTest, SpeechProviderId, UseCounts, UseFilter } from "./speech.types.ts";
import { sampleText } from "./speech.voices.known.ts";

// The connection test of one provider: the saved address answers, takes the saved key, and lists its models, counted by
// use. Only GET requests for lists and the key check, so it costs nothing; this computer is asked to speak instead.

/** The model list, where a key check of its own isn't needed. */
const LIST_PATH = "/models";
const NOT_FOUND = 404;

export const useCounts = (models: readonly ListedModel[]): UseCounts => {
  const n: UseCounts = { listen: 0, speak: 0, live: 0, realtime: 0, other: 0, unknown: 0 };
  for (const m of models) for (const use of usesOf(m)) n[use]++;
  return n;
};
/** The uses `m` is counted and listed under. */
export const usesOf = (m: ListedModel): readonly UseFilter[] => (m.uses?.length ? m.uses : ["unknown"]);

/** What a list without a voice model holds instead; null when there is one. An unknown model is no voice model. */
const noVoice = (counts: UseCounts, ids: readonly string[]): ProviderTest["none"] | null =>
  (Object.entries(counts).some(([use, n]) => use !== "unknown" && n > 0) ? null : { listed: ids.length, names: ids.slice(0, LIST_CAPS.models) });

/** Why the test failed, for the owner. */
function reasonOf(id: SpeechProviderId, e: SpeechCallError): string {
  const name = SPEECH_PROVIDERS[id].name;
  if (e.cls === "auth") return `${name} refused the key. Paste a new one.`;
  if (e.cls === "timeout") return `${name} did not answer within ${MODELS_TIMEOUT_MS / 1000} seconds.`;
  if (e.cls === "network") return "Nothing answers at this address. Check it for typing mistakes.";
  if (e.cls === "rate") return `${name} is at its limit right now. Try again later.`;
  if (e.cls === "billing") return `${name} says the account needs credit.`;
  if (e.status !== null && e.status >= 300 && e.status < 400) return "This address sends visitors on to another one. Use the final address.";
  if (e.status === null || e.status === NOT_FOUND) return "This address answers, but not like an OpenAI-style server. It often ends in /v1.";
  return `${name} answered with an error (${e.status}). Try again later.`;
}

/** Proves the key where the model list answers anyone; a server at the owner's own address without that path is judged by its list. */
async function checkKey(id: SpeechProviderId, base: string, key: string, d: ModelsDeps): Promise<void> {
  const path = SPEECH_PROVIDERS[id].keyCheckPath ?? LIST_PATH;
  if (path === LIST_PATH) return; // reading the list checks it
  try {
    const res = await speechCall(`${base}${path}`, { method: "GET" }, key, { fetch: d.fetch, timeoutMs: MODELS_TIMEOUT_MS });
    await res.body?.cancel();
  } catch (err) {
    if (!(err instanceof SpeechCallError && err.status === NOT_FOUND)) throw err;
  }
}

/** This computer has no address and no key to test, so it says a short sentence (which starts its engine). */
async function trySpeaking(d: ModelsDeps): Promise<string | null> {
  const spoken = speakLang(d.config);
  const lang = localSpeaker(spoken) ? spoken : "en";
  const m = localSpeaker(lang)!;
  try {
    await synthesize({ baseUrl: d.base?.local ?? providerBase("local", d.config), model: m.id, voice: localVoice(voiceSettings(d.config).voice), lang, token: NO_KEY, format: m.format }, sampleText(lang), { fetch: d.fetch });
    return null;
  } catch (err) {
    if (!(err instanceof TtsError)) throw err;
    const why = orFilesComing(err, d.files ?? localFiles, lang);
    if (why instanceof FilesComing) return why.message;
    d.log?.(`speech: local test failed: ${err.message}`);
    return err.code === "timeout" ? "This computer did not answer in time. Try again in a few minutes." : "This computer could not speak just now. Try again in a few minutes.";
  }
}

/** Tests provider `id` as saved. Never throws for a provider problem. `onRefused` gets the fingerprint (`accessPrint`) of a key that was not taken. */
export async function probeProvider(id: SpeechProviderId, d: ModelsDeps, onRefused: (print: string) => void = () => {}): Promise<ProviderTest> {
  const now = d.now ?? Date.now;
  const started = now();
  const done = (r: Omit<ProviderTest, "counts" | "ms">, counts = useCounts([])): ProviderTest => ({ ...r, counts, ms: now() - started });
  if (id === "local") {
    const reason = await trySpeaking(d);
    return reason ? done({ ok: false, reason }) : done({ ok: true }, useCounts(LOCAL_MODELS));
  }
  const { base, key } = await accessOf(id, d);
  if (!base) return done({ ok: false, reason: providerAddress(id, d.config).problem ?? "No address is set." });
  if (!key) return done({ ok: false, reason: `No ${SPEECH_PROVIDERS[id].name} key yet. Paste one first.` });
  try {
    await checkKey(id, base, key, d);
    const { models, ids } = await readAllModels(id, base, key, d);
    const counts = useCounts(models);
    const none = noVoice(counts, ids);
    return done({ ok: true, ...(none ? { none } : {}) }, counts);
  } catch (err) {
    if (!(err instanceof SpeechCallError)) throw err;
    if (err.cls === "auth") onRefused(accessPrint(id, key, base));
    return done({ ok: false, reason: reasonOf(id, err) });
  }
}
