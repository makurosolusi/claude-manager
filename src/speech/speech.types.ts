import type { FetchState } from "./local/local.files.ts";

// Listening and speaking: shared shapes of the core, the server routes, the dashboard and Telegram.

export type SpeechRole = "listen" | "speak";
/** "This computer": nobody else listens or speaks. */
export type SpeechProviderId = "local";
/** Why a call failed: picks the cooldown (speech.health.ts). */
export type SpeechFail = "auth" | "billing" | "rate" | "server" | "network" | "timeout" | "input";

/** A transcript. `notice`: always null, kept for older tabs. */
export interface Heard {
  text: string;
  via: SpeechProviderId;
  seconds: number | null;
  ms: number;
  notice: string | null;
}
/** No transcript: `why` is one plain sentence for the owner. */
export interface HeardFail {
  why: string;
  notice: string | null;
  /** The files of this computer are still on their way: nothing is wrong with the audio or a provider. */
  filesComing?: boolean;
  /** This computer can never do it as things are: trying again changes nothing. */
  cant?: SpeechCant;
}

/** One line of `<appDir>/speech/usage.jsonl`. Never the transcript, the spoken text or a key. */
export interface UsageRow {
  /** ISO time. */
  at: string;
  /** "local", or in an older row the service it went to, also one that is gone. */
  id: string;
  /** "live": audio of a live session (speech.live.meter.ts), written while it runs; never in health. */
  role: SpeechRole | "live";
  ok: boolean;
  cls?: SpeechFail;
  seconds?: number;
  chars?: number;
  usd: number | null;
  /** ISO time it cools down until, when this failure started a cooldown. */
  until?: string;
  /** Older rows only: true when an earlier provider in the list was skipped or failed. */
  fallback?: boolean;
  /** How long the call took, in milliseconds (older rows have none). */
  ms?: number;
  /** The model used (older rows have none). */
  model?: string;
  /** A Settings "Try it" call, or a recording (`rec`): counted in the month, never in health. */
  try?: true;
  /** A segment of a recording (src/notes/notes.rec.text.ts). */
  rec?: true;
}

/** How a model is priced: per hour of audio, or per 1M characters. */
export type PriceUnit = "audio-hour" | "mchar";
export interface ModelPrice {
  usd: number;
  unit: PriceUnit;
}
export interface SpeechVoice {
  id: string;
  label: string;
  gender: "female" | "male" | null;
  /** Lower-case primary language tag, null = unknown. */
  lang: string | null;
  /** The person, without language or model parts: "Harper" of "id-ID-Harper:MAI-Voice-2.1-Flash". */
  name?: string;
  /** A one-word style from a curated source: "Bright", "Warm". */
  style?: string;
  /** Where gender/style come from; absent = unknown. */
  from?: "provider" | "curated";
}
export interface SpeechModel {
  id: string;
  provider: SpeechProviderId;
  role: SpeechRole;
  name: string;
  /** Lower-case primary tags; null = many or unknown. */
  languages: string[] | null;
  voices: SpeechVoice[];
  price: ModelPrice | null;
  source: "live" | "builtin";
  format?: "mp3" | "wav";
  /** Most characters one speaking call takes. */
  maxChars?: number;
}
export interface ProviderList {
  id: SpeechProviderId;
  state: "ok" | "stale" | "needs-key" | "failed" | "no-address";
  fetchedAt: string | null;
  why?: string;
}
export interface SpeechPickRef {
  id: SpeechProviderId;
  model: string;
  voice?: string;
}
export interface ModelsAnswer {
  role: SpeechRole;
  lang: string;
  models: SpeechModel[];
  providers: ProviderList[];
  recommended: SpeechPickRef | null;
  using: SpeechPickRef | null;
  then: SpeechProviderId[];
  /** Speaking: up to 3 plain reasons for the pick in use ("speaks Indonesian"); absent when there are none. */
  why?: string[];
}
/** The owner's choice for one role: a first provider (null = Automatic), and a model and voice per provider (absent = automatic). */
export interface SpeechChoice {
  primary: SpeechProviderId | null;
  models: Partial<Record<SpeechProviderId, string>>;
  voices: Partial<Record<SpeechProviderId, string>>;
}
export interface TryHeard {
  text: string;
  id: SpeechProviderId;
  model: string;
  ms: number;
  seconds: number | null;
  usd: number | null;
}

export type ProviderStatus = "ready" | "needs-key" | "limit" | "refused" | "down";

export interface ProviderView {
  id: SpeechProviderId;
  name: string;
  can: SpeechRole[];
  /** Place in speech.listen (0 = first), null = off for listening or unable. */
  listen: number | null;
  speak: number | null;
  keySaved: boolean;
  keyUrl: string | null;
  status: ProviderStatus;
  until: string | null;
  health: ProviderHealthView;
  /** Only this computer: the files it needs, listening in the owner's language. */
  files?: Record<SpeechRole, FetchState>;
  /** Costs nothing. */
  free: boolean;
}
/** A provider's record from the usage ledger (both roles): the last STATS_DAYS days, and this calendar month. */
export interface ProviderHealthView {
  lastOkAt: string | null;
  lastFail: { at: string; cls: SpeechFail } | null;
  p50Ms: number | null;
  calls7d: number;
  /** ok / calls over the last 7 days; null when there were no calls. */
  okRate7d: number | null;
  month: { usd: number; listenSec: number; speakChars: number; unpriced: number };
}
/** The newest successful call of a role. */
export interface LastUse {
  id: SpeechProviderId;
  at: string;
  fallback: boolean;
  ms: number | null;
  /** The model of that call; null for rows from before models were recorded. Optional until the dashboard's fixtures carry it. */
  model?: string | null;
}
/** Why this computer can't do a role: nothing local runs on it, or not in the owner's language. */
export type SpeechCant = "machine" | "language";
/** A service that is gone and whose key is still saved: used by nothing, removed with DELETE /api/speech/key/:id. */
export interface OldKey {
  id: "openai" | "openrouter" | "server" | "groq";
  name: string;
}
export interface SpeechView {
  /** Null = this computer can, once its files are here. */
  cant: Record<SpeechRole, SpeechCant | null>;
  oldKeys: OldKey[];
  providers: ProviderView[];
  listenReady: boolean;
  speakReady: boolean;
  /** Set on a Mac (speech.mac.ts). `only`: no provider with a key can speak, so this voice does. `lacks`: the owner's language when no installed voice speaks it. */
  builtInVoice?: { only: boolean; lacks: string | null };
  /** speech.auto: the order is picked automatically (ProviderView.listen/.speak are then the automatic places). */
  auto: boolean;
  /** The owner's own order ("My order"), used when auto is off. */
  saved: Record<SpeechRole, SpeechProviderId[]>;
  last: Record<SpeechRole, LastUse | null>;
  /** Cost of this calendar month, all providers. */
  monthUsd: number;
  // The five below are always set by GET /api/speech; optional only so older dashboard fixtures still type-check.
  /** One plain line while an install that used a retired provider has no other key to listen or speak with. */
  notice?: string | null;
  /** The saved key of a retired provider: never used, removed with DELETE /api/speech/key/:id. */
  retired?: { id: string; name: string } | null;
  choice?: Record<SpeechRole, SpeechChoice>;
  /** The Custom provider: its address (voice.baseUrl), why it can't be used, and whether it needs no key (speech.customOpen). */
  custom?: { baseUrl: string; addressProblem: string | null; open: boolean };
  /** This calendar month per role, tries included. */
  monthByRole?: { listen: { usd: number; seconds: number }; speak: { usd: number; chars: number } };
  /** Paid live voice sessions: the switch (speech.live), this month's use and the cap (speech.monthlyCapUsd). */
  live?: LiveUseView;
}
export interface LiveUseView {
  /** Who writes the words while the owner speaks: the browser instead of this computer while it can't. */
  source: "local" | "browser" | "openai" | "server";
  /** This computer chosen: the browser never writes; "waiting" = no live words until this computer can. */
  onlyHere?: "ready" | "waiting";
  /** What the owner chose, or the default. */
  chosen: "local" | "browser" | "openai" | "server";
  usedUsd: number;
  capUsd: number;
  /** No live session starts until next month or a higher cap. */
  reached: boolean;
  /** Seconds of audio sent this month, what stayed on this computer left out. */
  seconds: number;
}
/** Why the host ended a live session (GET /api/speech/live). "idle" and "max" are normal ends: speaking again opens a new one. */
export type LiveEndCode = "idle" | "max" | "off" | "no-key" | "no-model" | "cap" | "replaced" | "provider" | "slow" | "ledger" | "protocol";
/** What the page sends besides the audio (binary: 16-bit mono PCM, 24 kHz, little-endian). */
export type LiveClientFrame = { type: "hello"; token: string } | { type: "commit" };
/** What the page gets. `delta` adds to the turn's words, `words` replaces them (this computer corrects itself). `final`: the text of one committed turn and how many audio bytes it covers. */
export type LiveServerFrame =
  | { type: "ready"; model: string; /** Who writes the words; absent from an older host = OpenAI. */ by?: "openai" | "server" | "local" }
  | { type: "delta"; text: string }
  | { type: "words"; text: string }
  | { type: "final"; text: string; bytes: number }
  | { type: "end"; code: LiveEndCode; why: string };

export interface SpeechUsage {
  providers: {
    /** Also a service that is gone (UsageRow.id). */
    id: string;
    name: string;
    listen: { n: number; seconds: number };
    speak: { n: number; chars: number };
    usd: number;
    /** Successful calls with no known price. */
    unpriced: number;
    fallbacks: number;
  }[];
  totalUsd: number;
}
