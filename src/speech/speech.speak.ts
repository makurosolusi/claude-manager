import type { Config } from "../config/config.store.ts";
import { isLoopbackUrl } from "../feedback/feedback.config.ts";
import { noAddress, voiceSettings } from "../voice/voice.config.ts";
import { call, synthesize, TtsError, type TtsConfig, type TtsErrorCode, type TtsOptions } from "../voice/voice.tts.ts";
import { accessPrint, savedBase } from "./speech.address.ts";
import { canDo, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { SpeechHealth } from "./speech.health.ts";
import { readJsonCapped } from "./speech.http.ts";
import { localHere } from "./local/local.here.ts";
import { providerKey } from "./speech.keys.ts";
import { SAY } from "./speech.listen.ts";
import { type LocalFiles, localFiles, notHereYet } from "./local/local.ready.ts";
import { localSpeaker, localVoice } from "./speech.local.ts";
import type { MacVoice } from "./speech.mac.ts";
import { speakConfig } from "./speech.openai.ts";
import { priceUsd } from "./speech.pick.ts";
import { noteAccess } from "./speech.rank.ts";
import type { ModelPrice, SpeechFail, SpeechProviderId, UsageRow } from "./speech.types.ts";

// Speaking with automatic fallback down speech.speak: this computer, `server` with today's voice settings, then OpenRouter through the
// same OpenAI-style `synthesize`. OpenRouter's voice for the spoken language comes from GET /audio/speech/models (kept a
// day); with none, OpenRouter is skipped with a plain note. Usage rows keep the character count, never the text.

/** How long OpenRouter's voice pick (or "none") is kept. */
export const VOICE_CACHE_MS = 24 * 3_600_000;
/**
 * What the monthly cap counts a paid call of unknown price at: tts-1-hd, the dearest per-character price known (30 USD per 1M).
 * gpt-4o-mini-tts, priced per audio token, comes to about 17 USD per 1M characters.
 */
export const COUNTED_USD_PER_MCHAR = 30;
/** Language names a model list may use instead of a code. */
const LANG_WORD: Readonly<Record<string, string>> = { id: "indonesian", en: "english" };
const LANG_NAMES = new Intl.DisplayNames(["en"], { type: "language" });

export interface SpeakDeps {
  /** speech.speak, in order (speechSettings(c).speak). */
  order: () => readonly SpeechProviderId[];
  /** The saved key of a provider other than `server` (whose key is the TtsConfig token), null when none. */
  key: (id: SpeechProviderId) => Promise<string | null>;
  /** API base per provider; absent = the address the owner saved, read per call (speech.address.ts). */
  base?: Partial<Record<SpeechProviderId, string>>;
  health?: SpeechHealth;
  now?: () => number;
  log?: (line: string) => void;
  /** Records a usage row (appendUsage); a failure is logged, speaking goes on. */
  usage?: (row: UsageRow) => void | Promise<void>;
  /** The model and voice of a provider other than `server` for `lang` (speech.pick.ts `pickFor`); null skips it. Absent = from its list as before. */
  pick?: (id: SpeechProviderId, lang: string, key: string) => Promise<SpeakPick | null>;
  /** The machine's own voice (speech.mac.ts), used when no provider with a key can speak; costs nothing, no usage row. */
  builtIn?: MacVoice | null;
  /** speech.customOpen: the speech server needs no key, so it is free and never counts toward the cap (nor does a loopback one). */
  customOpen?: () => boolean;
  /** The saved first choice: one without a key is said to be missing it. Absent or null = nothing chosen. */
  primary?: () => SpeechProviderId | null;
  /** The files of this computer (tests: never the network). */
  files?: LocalFiles;
}

/** This computer was asked to speak while its files are still on their way: no provider is at fault. */
export class FilesComing extends TtsError {
  constructor(why: string) {
    super("server", why);
    this.message = why; // no speech server had a part in it
  }
}
/** `err`, or `FilesComing` when this computer failed because its files are not here yet. */
export const orFilesComing = (err: TtsError, files: LocalFiles, lang: string): TtsError =>
  ((err.code === "server" || err.code === "timeout") && !files.here("speak", lang) ? new FilesComing(notHereYet("speak", files.state("speak", lang))) : err);

/** What a speaking provider uses: model, voice, and when known its format, length limit and price. */
export interface SpeakPick {
  model: string;
  voice: string;
  format?: "mp3" | "wav";
  maxChars?: number;
  price?: ModelPrice | null;
}

/** The speech server's address and token ("" = none). */
interface ServerAccess {
  baseUrl: string;
  token: string;
}

export interface SpeakChain {
  /** The audio of `input` from the first provider that answers; throws the last `TtsError` when none does. */
  speak(server: TtsConfig, input: string, o?: TtsOptions): Promise<Uint8Array<ArrayBuffer>>;
  /** `input` spoken by this computer alone, which costs nothing; null when it can't do it now (missing files start to come). */
  speakHere(server: TtsConfig, input: string, o?: TtsOptions): Promise<Uint8Array<ArrayBuffer> | null>;
  /** True when something after `server` can speak: a provider with a key, or the machine's own voice. */
  hasFallback(): Promise<boolean>;
  /** Fingerprint of every key and address speaking would use now; it changes when the owner corrects one. */
  access(server: ServerAccess): Promise<string>;
  /** The plain note of the last speak (a fallback in use, or none possible); null when the first provider is fine. */
  notice(): string | null;
}

const FAIL_OF: Readonly<Record<TtsErrorCode, SpeechFail>> = { auth: "auth", rate: "rate", billing: "billing", input: "input", server: "server", format: "server", network: "network", timeout: "timeout" };
const nameOf = (id: SpeechProviderId) => SPEECH_PROVIDERS[id].name;
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

type Pick = SpeakPick;
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length <= 128 ? v : null);
/** Language tags of a list entry (language, languages, locale, ...), lower case. */
const tagsOf = (rec: Record<string, unknown>): string[] =>
  ["language", "languages", "locale", "locales", "lang", "supported_languages"].flatMap((k) => (Array.isArray(rec[k]) ? rec[k] : [rec[k]])).map(str).filter((v): v is string => v !== null).map((v) => v.toLowerCase());
const speaks = (tags: readonly string[], lang: string) => tags.some((t) => t === lang || t.startsWith(`${lang}-`) || t.startsWith(`${lang}_`) || (LANG_WORD[lang] !== undefined && t.includes(LANG_WORD[lang]!)));

/**
 * The model and voice for `lang` in a speech model list (`{ data: [...] }` or an array). A voice speaks it when its
 * language tags or its id (e.g. `id-ID-...`) name it; a model that names it with untagged voices gives its first voice.
 * The catalog's model is preferred. Null when nothing speaks `lang`.
 */
export function pickVoice(json: unknown, lang: string, prefer: string | undefined): Pick | null {
  const data = Array.isArray(json) ? json : json && typeof json === "object" && Array.isArray((json as { data?: unknown }).data) ? (json as { data: unknown[] }).data : [];
  const models = data.filter((m): m is Record<string, unknown> => !!m && typeof m === "object" && str((m as { id?: unknown }).id) !== null);
  models.sort((a, b) => Number(b.id === prefer) - Number(a.id === prefer));
  for (const m of models) {
    const voices = (Array.isArray(m.voices) ? m.voices : []).map((v) => (typeof v === "string" ? { id: v } : v && typeof v === "object" ? (v as Record<string, unknown>) : {}));
    const hit = voices.find((v) => {
      const id = str(v.id) ?? str(v.voice_id) ?? str(v.name);
      return id !== null && (speaks(tagsOf(v), lang) || id.toLowerCase().startsWith(`${lang}-`));
    });
    if (hit) return { model: m.id as string, voice: (str(hit.id) ?? str(hit.voice_id) ?? str(hit.name))! };
    const untagged = voices.every((v) => tagsOf(v).length === 0);
    const first = voices.map((v) => str(v.id) ?? str(v.voice_id) ?? str(v.name)).find((v) => v !== null);
    if (untagged && first && speaks(tagsOf(m), lang)) return { model: m.id as string, voice: first };
  }
  return null;
}

/** A speaker with its own provider health and voice cache (one per host). */
export function speakChain(d: SpeakDeps): SpeakChain {
  const now = d.now ?? Date.now;
  const health = d.health ?? new SpeechHealth(now);
  const voices = new Map<string, { pick: Pick | null; at: number }>();
  let note: string | null = null;
  const files = d.files ?? localFiles;
  const baseOf = (id: SpeechProviderId) => (d.base?.[id] ?? savedBase(id)).replace(/\/+$/, "");
  const order = () => d.order().filter((id) => canDo(id, "speak"));

  /** OpenRouter's voice for `lang`, cached a day ("none" too); a failed list throws, so it counts as that provider failing. */
  async function voiceFor(id: SpeechProviderId, key: string, lang: string, o: TtsOptions): Promise<Pick | null> {
    const of = `${baseOf(id)}\n${lang}`;
    const hit = voices.get(of);
    if (hit && now() - hit.at < VOICE_CACHE_MS) return hit.pick;
    const res = await call(`${baseOf(id)}/audio/speech/models`, { method: "GET" }, key, o);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new TtsError("server", `speech model list answered ${res.status}`);
    }
    const pick = pickVoice(await readJsonCapped(res), lang, SPEECH_PROVIDERS[id].speakModel);
    voices.set(of, { pick, at: now() });
    return pick;
  }

  /** This computer's model and voice for the call; null when it can't speak the language. */
  async function localPick(server: TtsConfig, key: string): Promise<Pick | null> {
    if (d.pick) return d.pick("local", server.lang, key);
    const m = localSpeaker(server.lang || "en");
    return m ? { model: m.id, voice: localVoice(server.voice), format: m.format, maxChars: m.maxChars, price: m.price } : null;
  }

  const record = async (row: Omit<UsageRow, "at" | "role">) => {
    try {
      await d.usage?.({ at: new Date(now()).toISOString(), role: "speak", ...row });
    } catch (err) {
      d.log?.(`speech: usage row not written: ${(err as Error).message}`);
    }
  };
  const fellBack = (first: SpeechProviderId, via: string, print: string | null): string => {
    const v = health.view(first, print);
    const state = v.status === "limit" ? `is at its limit until ${clock(v.until!)}` : v.status === "refused" ? "refused its key" : v.status === "needs-key" ? "has no key" : "is not answering";
    return `${nameOf(first)} ${state}; ${via} speaks meanwhile.`;
  };
  const langName = (lang: string) => (lang ? LANG_NAMES.of(lang) : "matching");

  /** The machine's own voice; `first` is the first provider with a key (undefined when none), for the note. */
  async function speakBuiltIn(mac: MacVoice, input: string, lang: string, o: TtsOptions, first: SpeechProviderId | undefined, print: string | null): Promise<Uint8Array<ArrayBuffer>> {
    const audio = await mac.speak(input, lang, o);
    const lacks = (await mac.lacks(lang)) ? `This Mac has no ${langName(lang)} voice; its default voice reads instead.` : null;
    note = [first ? fellBack(first, "this Mac's voice", print) : null, lacks].filter(Boolean).join(" ") || null;
    return audio;
  }

  /** Each provider's key and address, read once: a call and its health record mean the same ones. */
  async function accessOf(server: ServerAccess) {
    const bases = new Map(order().map((id) => [id, id === "server" ? server.baseUrl : baseOf(id)]));
    const keys = new Map<SpeechProviderId, string | null>();
    // no address (none saved, or unusable): the provider is left out, so nothing is sent and nothing is held against it
    for (const [id, base] of bases) if (base) keys.set(id, id === "server" ? server.token || null : await d.key(id));
    for (const [id, key] of keys) noteAccess(id, key, bases.get(id)!);
    return { keys, bases, print: (id: SpeechProviderId) => (keys.get(id) ? accessPrint(id, keys.get(id)!, bases.get(id)!) : null) };
  }

  return {
    async access(server) {
      const { keys, print } = await accessOf(server);
      return [...keys.keys()].map((id) => `${id}:${print(id) ?? ""}`).join(" ");
    },
    async speak(server, input, o = {}) {
      const { keys, bases, print } = await accessOf(server);
      const all = order().filter((id) => keys.has(id)); // asked again: the automatic order now knows the keys in use
      let last: TtsError | null = null;
      let noVoice: SpeechProviderId | null = null;
      // A text this computer can't speak leaves it out of this call, so the next one is first and covers for nobody.
      const here = all.includes("local") && !!keys.get("local");
      const own = here ? await localPick(server, keys.get("local")!) : null;
      if (here && !own) noVoice = "local";
      const tooLong = own?.maxChars !== undefined && input.length > own.maxChars;
      const able = noVoice || tooLong ? all.filter((id) => id !== "local") : all;
      if (able !== all) d.log?.(`speech: local can't speak this (${tooLong ? `${input.length} characters` : server.lang}); skipped`);
      // While its files are not here somebody else speaks, as if this computer were not there; it is asked only when they all failed.
      const missing = able.includes("local") && !!own && !files.here("speak", server.lang);
      const ready = health.plan(able, print);
      const others = ready.filter((id) => id !== "local");
      const macSpeaks = missing && !!d.builtIn && !(await d.builtIn.lacks(server.lang));
      const spared = missing && ready.includes("local") && (others.length > 0 || macSpeaks);
      if (missing && ready[0] === "local") files.fetch("speak", server.lang, d.log);
      const ids = spared ? able.filter((id) => id !== "local") : able;
      // With nothing chosen and no service that can be called, this computer is the first one: nobody before it is missing a key.
      const called = ids.some((x) => x !== "local" && keys.get(x)) || ids[0] === d.primary?.();
      const first = called ? ids[0] : ids.find((x) => keys.get(x));
      for (const id of !spared ? ready : macSpeaks ? others : [...others, "local" as const]) {
        const key = keys.get(id)!;
        const fallback = id !== first ? { fallback: true as const } : {};
        let cfg = speakConfig("server", server);
        let price: ModelPrice | null = null;
        try {
          if (id !== "server") {
            const baseUrl = bases.get(id)!;
            const pick = id === "local" ? own : d.pick ? await d.pick(id, server.lang, key) : await voiceFor(id, key, server.lang, o);
            if (!pick) {
              noVoice = id;
              d.log?.(`speech: ${id} lists no ${server.lang} voice; skipped`);
              continue;
            }
            if (pick.maxChars !== undefined && input.length > pick.maxChars) {
              d.log?.(`speech: ${id} ${pick.model} speaks at most ${pick.maxChars} characters, this is ${input.length}; skipped`);
              continue;
            }
            price = pick.price ?? null;
            cfg = speakConfig(id, { baseUrl, model: pick.model, voice: pick.voice, lang: server.lang, token: key, ...(pick.format ? { format: pick.format } : {}) });
          }
          const started = now();
          const audio = await synthesize(cfg, input, o);
          health.ok(id);
          const usd = id === "local" ? 0 : priceUsd(price, { chars: input.length });
          const free = id === "server" && (d.customOpen?.() === true || isLoopbackUrl(bases.get(id)!));
          const counted = usd === null && !free ? { countedUsd: (input.length / 1_000_000) * COUNTED_USD_PER_MCHAR } : {};
          await record({ id, ok: true, chars: input.length, usd, ...counted, print: print(id) ?? "", ...fallback, ms: now() - started, model: cfg.model });
          note = id === first ? null : fellBack(first!, nameOf(id), print(first!));
          return audio;
        } catch (err) {
          if (!(err instanceof TtsError) || o.signal?.aborted) throw err;
          last = id === "local" && missing ? orFilesComing(err, files, server.lang) : err;
          if (last instanceof FilesComing) {
            d.log?.("speech: speak local: its files are not here yet");
            continue;
          }
          const cls = FAIL_OF[err.code];
          // A refused key is only marked when another provider can speak: alone, the host's pause retries it later.
          const alone = !d.builtIn && !ids.some((x) => x !== id && keys.get(x));
          const until = cls === "auth" && alone ? null : health.fail(id, cls, { retryAfterS: err.retryAfterS, keyPrint: print(id) ?? "" });
          await record({ id, ok: false, cls, usd: id === "local" ? 0 : null, print: print(id) ?? "", ...(until !== null ? { until: new Date(until).toISOString() } : {}), ...fallback, model: cfg.model });
          d.log?.(`speech: speak ${id} failed (${cls}): ${err.message}${until !== null ? `; paused until ${new Date(until).toISOString()}` : ""}`);
        }
      }
      if (d.builtIn) {
        const keyed = last instanceof FilesComing ? undefined : ids.find((id) => keys.get(id)); // files on their way are no trouble to tell
        try {
          return await speakBuiltIn(d.builtIn, input, server.lang, o, keyed, keyed ? print(keyed) : null);
        } catch (err) {
          if (!(err instanceof TtsError) || o.signal?.aborted) throw err;
          d.log?.(`speech: ${err.message}`);
          last ??= err;
        }
      }
      const lacks = noVoice && `${nameOf(noVoice)} has no ${langName(server.lang)} voice`;
      note = lacks && `${lacks}, so it can't speak instead.`;
      if (tooLong) last ??= new TtsError("input", `this computer speaks at most ${own.maxChars} characters at a time`);
      if (all.includes("local") && !localHere()) last ??= new TtsError("server", SAY.cantHere); // only where it is chosen is it in the list then
      throw last ?? new TtsError(lacks ? "server" : "auth", lacks ? `no provider could speak: ${lacks}` : "every speaking key was refused");
    },
    async speakHere(server, input, o) {
      const key = order().includes("local") ? await d.key("local") : null;
      const own = key ? await localPick(server, key) : null;
      if (!own || (own.maxChars !== undefined && input.length > own.maxChars)) return null;
      if (!files.here("speak", server.lang)) {
        files.fetch("speak", server.lang, d.log);
        return null;
      }
      try {
        return await speakChain({ ...d, order: () => ["local"], builtIn: null, health, files }).speak(server, input, o);
      } catch (err) {
        if (!(err instanceof TtsError) || o?.signal?.aborted) throw err;
        return null; // logged and recorded there
      }
    },
    async hasFallback() {
      if (d.builtIn) return true;
      for (const id of order()) if (id !== "server" && baseOf(id) && (await d.key(id))) return true;
      return false;
    },
    notice: () => note,
  };
}

/** The first key among speech.speak's providers (NO_KEY where none is needed), null when none: speaking is possible at all. Custom's key counts only with an address. */
export async function anySpeakKey(order: readonly SpeechProviderId[], read: (name: string) => Promise<string | null>, c: Config): Promise<string | null> {
  const unset = noAddress(voiceSettings(c));
  for (const id of order) {
    const v = canDo(id, "speak") && !(unset && id === "server") ? await providerKey(id, c, read) : null;
    if (v) return v;
  }
  return null;
}
