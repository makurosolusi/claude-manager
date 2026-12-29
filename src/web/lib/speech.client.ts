import { useEffect, useState } from "react";
import type { LastUse, ProviderHealthView, ProviderTest, ProviderView, SpeechFail, SpeechProviderId, SpeechRole, SpeechView } from "../../speech/speech.types.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { ApiWriteError, getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { fmtUsd } from "@/lib/format.ts";
import { agoText } from "@/lib/voice.client.ts";

// Client of /api/speech (src/server/speech.api.ts) and the plain words of Settings › Voice › Speech providers.

export type { LastUse, ProviderHealthView, ProviderTest, ProviderView, SpeechFail, SpeechProviderId, SpeechRole, SpeechView };
export const SPEECH_API = "/api/speech";
/** The OpenRouter row: its key both listens and speaks. */
export const OPENROUTER_HREF = "#/settings/voice?focus=speech-openrouter";
const ANY = "*";
const FORBIDDEN = 403;

/** PUT /api/speech/key/:id: `works` is null when the key could not be checked. */
export interface KeySaved { saved: boolean; works: boolean | null; why?: string }

const pageToken = async () => (getSession() ?? (await loadSession())).token;

/** GET /api/speech with the page token. */
export async function getSpeech(signal?: AbortSignal): Promise<SpeechView> {
  const once = async () => {
    const token = await pageToken();
    return fetch(SPEECH_API, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(`GET ${SPEECH_API} failed (${res.status}): ${typeof err.error === "string" ? err.error : res.statusText}`);
  }
  return (await res.json()) as SpeechView;
}

/** How long "a listening / speaking key is saved" is trusted before GET /api/speech is asked again. */
export const LISTEN_CHECK_TTL_MS = 30_000;
/** Which roles have a provider with a usable key. */
export interface SpeechReady { listen: boolean; speak: boolean }
/** The part of the view speechReady reads. */
type ReadyView = Pick<SpeechView, "listenReady" | "speakReady">;
let readyCache: { at: number; ready: SpeechReady } | null = null;

const readySubs = new Set<() => void>();
/** `f` runs whenever this tab may have changed which providers are usable (see resetListenCheck). */
export const onSpeechChange = (f: () => void): (() => void) => { readySubs.add(f); return () => { readySubs.delete(f); }; };
/** Forget the cached answer (a key was just saved or removed, or a test starts). */
export const resetListenCheck = (): void => { readyCache = null; readySubs.forEach((f) => f()); };

/** Whether a listening and a speaking provider have a key, cached for LISTEN_CHECK_TTL_MS. When it cannot be checked both say true: the server is the backstop. */
export async function speechReady(load: () => Promise<ReadyView> = getSpeech, now: () => number = Date.now): Promise<SpeechReady> {
  if (readyCache && now() - readyCache.at < LISTEN_CHECK_TTL_MS) return readyCache.ready;
  try {
    const v = await load();
    const ready = { listen: v.listenReady, speak: v.speakReady !== false }; // an older dashboard without speakReady: the host's answer decides
    readyCache = { at: now(), ready };
    return ready;
  } catch (err) {
    console.warn(`speech: GET ${SPEECH_API} failed, trying anyway: ${err instanceof Error ? err.message : String(err)}`);
    return { listen: true, speak: true }; // not cached: ask again next click
  }
}

/** Whether a listening provider has a key (see speechReady). */
export const listenReady = async (load?: () => Promise<ReadyView>, now?: () => number): Promise<boolean> => (await speechReady(load, now)).listen;

/** The providers view, re-read whenever `tick` changes. */
export function useSpeech(tick: number): { data: SpeechView | undefined; error: Error | undefined } {
  const [state, setState] = useState<{ data: SpeechView | undefined; error: Error | undefined }>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getSpeech(ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [tick]);
  return state;
}

/** A failed write in the server's own plain words, never the method, path and status. */
export const speechError = (e: unknown): string => (e instanceof ApiWriteError ? e.serverMessage : e instanceof Error ? e.message : String(e));

export const putSpeechKey = (id: SpeechProviderId, token: string) => sendJson<KeySaved>("PUT", `${SPEECH_API}/key/${id}`, { token }, ANY);
/** Saves a provider's address; null goes back to its default (ProviderView.address.defaultUrl). */
export const putSpeechAddress = (id: SpeechProviderId, baseUrl: string | null) => sendJson<SpeechView>("PUT", `${SPEECH_API}/address/${id}`, { baseUrl }, ANY);
/** Tests a provider at its saved address with its saved key; `typed` (what the address field shows) is refused when it isn't saved yet. */
export const testProvider = (id: SpeechProviderId, typed?: string) => sendJson<ProviderTest>("POST", `${SPEECH_API}/test/${id}`, typed === undefined ? {} : { baseUrl: typed }, ANY);
/** `id`: a provider, or the retired one of SpeechView.retired. */
export const removeSpeechKey = (id: SpeechProviderId | NonNullable<SpeechView["retired"]>["id"]) => sendJson<{ removed: boolean }>("DELETE", `${SPEECH_API}/key/${id}`, undefined, ANY);
export const putSpeechOrder = (role: SpeechRole, ids: SpeechProviderId[]) => sendJson<SpeechView>("PUT", `${SPEECH_API}/order`, { role, ids }, ANY);
/** Automatic order on or off (off = the saved My order). */
export const putSpeechAuto = (auto: boolean) => sendJson<SpeechView>("PUT", `${SPEECH_API}/auto`, { auto }, ANY);

/** The providers of a role in their order (on ones first, by place). */
export const orderOf = (view: SpeechView, role: SpeechRole): SpeechProviderId[] =>
  view.providers.filter((p) => p[role] !== null).sort((a, b) => a[role]! - b[role]!).map((p) => p.id);

/** `ids` with `id` moved one place up (-1) or down (1); unchanged at either end. */
export function moved(ids: readonly SpeechProviderId[], id: SpeechProviderId, dir: -1 | 1): SpeechProviderId[] {
  const out = [...ids];
  const i = out.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** The providers in the order the page shows them everywhere: tabs, selects and radios. */
export const PROVIDER_ORDER: readonly SpeechProviderId[] = ["local", "openrouter", "openai", "server"];
export const inOrder = (providers: readonly ProviderView[]): ProviderView[] => [...providers].sort((a, b) => PROVIDER_ORDER.indexOf(a.id) - PROVIDER_ORDER.indexOf(b.id));

export const nameOf = (view: SpeechView, id: SpeechProviderId): string => view.providers.find((p) => p.id === id)?.name ?? id;
/** Where `id` is called: what its audio and key are sent to. */
export const addressOf = (view: SpeechView, id: SpeechProviderId): string => view.providers.find((p) => p.id === id)?.address?.baseUrl || (id === "server" ? view.custom?.baseUrl : "") || "its saved address";
/** The order line of each role, as names with a key ("OpenRouter → OpenAI"); no key is skipped when called, so it is left out. */
export function orderLine(view: SpeechView): Record<SpeechRole, string> {
  const line = (role: SpeechRole) => {
    const ids = orderOf(view, role).filter((id) => view.providers.find((p) => p.id === id)?.status !== "needs-key");
    return ids.length ? ids.map((id) => nameOf(view, id)).join(" → ") : "No provider with a key yet";
  };
  return { listen: line("listen"), speak: line("speak") };
}

/** In Automatic: whether the saved "My order" differs from the order in use, so the page can say it is kept. */
export const savedDiffers = (view: SpeechView): boolean =>
  view.auto && (["listen", "speak"] as const).some((r) => (view.saved?.[r]?.length ?? 0) > 0 && view.saved[r].join() !== orderOf(view, r).join());

/** Switching to My order: the roles with no saved list, seeded with the order in use now. */
export const seedOrder = (view: SpeechView): [SpeechRole, SpeechProviderId[]][] =>
  (["listen", "speak"] as const).filter((r) => !view.saved?.[r]?.length).map((r) => [r, orderOf(view, r)]);

/** "0.4 s", "12 s"; "" when unknown. */
export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "";
  return ms < 10_000 ? `${Math.max(0.1, ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/** This month's use of one provider ("42 min heard · 3,100 characters spoken · $0.03"); "" when unused. */
export function monthWords(m: ProviderHealthView["month"], free = false): string {
  const parts: string[] = [];
  if (m.listenSec > 0) parts.push(`${Math.max(1, Math.round(m.listenSec / 60))} min heard`);
  if (m.speakChars > 0) parts.push(`${m.speakChars.toLocaleString("en-US")} characters spoken`);
  if (parts.length && (m.usd > 0 || !free)) parts.push(fmtUsd(m.usd));
  return parts.join(" · ");
}

const clock = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** Below this 7-day success rate a working provider reads Unsteady. */
const STEADY_RATE = 0.9;
const RECENT_FAIL_MS = 60 * 60_000;

/** A provider's badge, its tone and the line under it (`line` null: the key field speaks for itself). */
export interface HealthWords { tone: ToneKey; badge: string; line: string | null }

/** One provider's state in plain words (Settings › Voice provider cards and the hero). `checking`: a key check is running. */
export function healthWords(p: ProviderView, now: number, checking = false): HealthWords {
  const h = p.health;
  switch (p.status) {
    case "needs-key": return { tone: "neutral", badge: "Needs a key", line: null };
    case "refused": return { tone: "danger", badge: "Key refused", line: "Paste a new key." };
    case "limit": return { tone: "warning", badge: p.until ? `Limit reached until ${clock(p.until)}` : "Limit reached", line: p.until ? "Others cover until then." : "Others cover meanwhile." };
    case "down": return { tone: "danger", badge: "Not answering", line: p.until ? `Tried again after ${clock(p.until)}. Others cover meanwhile.` : "Others cover meanwhile." };
  }
  if (checking) return { tone: "info", badge: "Checking…", line: null };
  const unused = !h || (!h.lastOkAt && !h.lastFail && h.calls7d === 0);
  if (unused && p.id === "local") return { tone: "neutral", badge: "Not used yet", line: null };
  if (unused) return { tone: "neutral", badge: p.keySaved ? "Key saved" : "No key needed", line: "Not used yet. Test connection checks it." };
  const recentFail = h.lastFail !== null && now - Date.parse(h.lastFail.at) < RECENT_FAIL_MS;
  if ((h.okRate7d !== null && h.okRate7d < STEADY_RATE) || recentFail || !h.lastOkAt) {
    const failed = h.okRate7d === null ? 0 : Math.round(h.calls7d * (1 - h.okRate7d));
    return { tone: "warning", badge: "Unsteady", line: failed > 0 ? `${failed} of the last ${h.calls7d} calls failed; the next one takes over.` : "A recent call failed; the next one takes over." };
  }
  const parts = [`Last worked ${agoText(h.lastOkAt, now)}`];
  if (h.p50Ms !== null) parts.push(`${fmtMs(h.p50Ms)} typical`);
  if (h.okRate7d !== null) parts.push(`${Math.round(h.okRate7d * 100)}% ok (7 days)`);
  return { tone: "success", badge: "Working", line: parts.join(" · ") };
}

/** The words for what a provider does. */
export const ROLE_WORDS: Readonly<Record<SpeechRole, string>> = { listen: "Listens", speak: "Speaks" };
/** The role as an activity: "listening", "speaking". */
export const ROLE_ING: Readonly<Record<SpeechRole, string>> = { listen: "listening", speak: "speaking" };
