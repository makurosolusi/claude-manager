// Speech providers (listening and speaking): shared shapes of the core, the server routes, the dashboard and Telegram.

export type SpeechRole = "listen" | "speak";
export type SpeechProviderId = "server" | "groq" | "openrouter";
/** Why a provider call failed: picks the cooldown (speech.health.ts). */
export type SpeechFail = "auth" | "billing" | "rate" | "server" | "network" | "timeout" | "input";

/** A transcript. `notice` is set when the first provider in the list just changed state (shown once). */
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
}

/** One line of `<appDir>/speech/usage.jsonl`. Never the transcript, the spoken text or a key. */
export interface UsageRow {
  /** ISO time. */
  at: string;
  id: SpeechProviderId;
  role: SpeechRole;
  ok: boolean;
  cls?: SpeechFail;
  seconds?: number;
  chars?: number;
  usd: number | null;
  /** ISO time the provider cools down until, when this failure started a cooldown. */
  until?: string;
  /** Fingerprint of the key a provider refused (auth failures), so a newly saved key is not shown as refused. */
  print?: string;
  /** True when an earlier provider in the list was skipped or failed. */
  fallback?: boolean;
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
}
export interface SpeechView {
  providers: ProviderView[];
  listenReady: boolean;
  speakReady: boolean;
}

export interface SpeechUsage {
  providers: {
    id: SpeechProviderId;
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
