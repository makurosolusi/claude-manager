import { useCallback, useEffect, useRef, useState } from "react";
import { previewVoice, type PreviewHeard } from "@/lib/speech.models.client.ts";
import { markLoaded, tabAudio } from "@/lib/voice.unlock.ts";
import type { SpeechProviderId } from "../../speech/speech.types.ts";

// The voice gallery's player: one Audio element for every sample, started only by a click (play), never on its own. Each
// sample is fetched once per page (POST /api/speech/preview) and its object URL kept, so a replay is free and instant.

/** What a sample needs: the card's key and the voice to ask for (a VoiceCard fits). */
export interface PreviewCard { key: string; id: SpeechProviderId; model: string; voice: string; name: string; modelName: string }
/** The last sample started: `cached` = a free replay (kept here or stored by the server); `usd` 0 then. */
export interface PreviewPlay { card: PreviewCard; cached: boolean; usd: number | null; ms: number | null }
export interface PreviewState {
  playingKey: string | null;
  loadingKey: string | null;
  last: PreviewPlay | null;
  error: { key: string; message: string } | null;
}
export interface Preview extends PreviewState {
  /** Plays the card's sample; the card already playing stops instead. Call it from a click only. */
  play: (card: PreviewCard) => void;
  stop: () => void;
}

/** The part of HTMLAudioElement the player uses (a fake in tests). */
export interface AudioLike {
  src: string;
  currentTime: number;
  play: () => Promise<void>;
  pause: () => void;
  addEventListener: (type: "ended" | "error", fn: () => void) => void;
}
export interface PreviewDeps { fetchVoice: (body: { id: SpeechProviderId; model: string; voice: string }) => Promise<PreviewHeard>; makeAudio: () => AudioLike }

const IDLE: PreviewState = { playingKey: null, loadingKey: null, last: null, error: null };
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The player without React: `onChange` gets every new state; `dispose` stops and frees the kept samples. */
export function createPreviewPlayer(deps: PreviewDeps, onChange: (s: PreviewState) => void) {
  const kept = new Map<string, { url: string; ms: number | null }>();
  let audio: AudioLike | null = null;
  let state = IDLE;
  let want: string | null = null;
  let disposed = false;
  const set = (next: Partial<PreviewState>) => {
    state = { ...state, ...next };
    if (!disposed) onChange(state);
  };
  const element = (): AudioLike => {
    if (audio) return audio;
    const a = deps.makeAudio();
    a.addEventListener("ended", () => { markLoaded(a, false); set({ playingKey: null }); });
    a.addEventListener("error", () => { markLoaded(a, false); if (state.playingKey) set({ error: { key: state.playingKey, message: "The sample could not be played." }, playingKey: null }); });
    return (audio = a);
  };
  const start = (card: PreviewCard, url: string, last: PreviewPlay) => {
    const a = element();
    a.pause();
    markLoaded(a, true);
    a.src = url;
    a.currentTime = 0;
    set({ playingKey: card.key, loadingKey: null, last, error: null });
    a.play().catch((e: unknown) => {
      markLoaded(a, false);
      if (state.playingKey === card.key) set({ playingKey: null, error: { key: card.key, message: `The sample did not play: ${why(e)}` } });
    });
  };
  const stop = () => {
    want = null;
    if (audio) { audio.pause(); markLoaded(audio, false); }
    set({ playingKey: null, loadingKey: null });
  };
  const play = (card: PreviewCard) => {
    if (state.playingKey === card.key || state.loadingKey === card.key) return stop();
    want = card.key;
    const have = kept.get(card.key);
    if (have) return start(card, have.url, { card, cached: true, usd: 0, ms: have.ms });
    audio?.pause();
    set({ playingKey: null, loadingKey: card.key, error: null });
    deps.fetchVoice({ id: card.id, model: card.model, voice: card.voice }).then(
      (r) => {
        if (disposed) return void ("url" in r && URL.revokeObjectURL(r.url));
        if (!("url" in r)) {
          if (want === card.key) { want = null; set({ loadingKey: null, error: { key: card.key, message: r.error } }); }
          return;
        }
        kept.set(card.key, { url: r.url, ms: r.ms });
        if (want === card.key) start(card, r.url, { card, cached: r.cached, usd: r.cached ? 0 : r.usd, ms: r.ms });
      },
      (e: unknown) => { if (want === card.key) { want = null; set({ loadingKey: null, error: { key: card.key, message: `The sample did not load: ${why(e)}` } }); } },
    );
  };
  const dispose = () => {
    stop();
    disposed = true;
    for (const k of kept.values()) URL.revokeObjectURL(k.url);
    kept.clear();
  };
  return { play, stop, dispose, state: () => state };
}

const DEFAULT_DEPS: PreviewDeps = { fetchVoice: previewVoice, makeAudio: () => tabAudio("samples") };

/** The gallery's player for one page: share the result between the gallery and the mini player. */
export function usePreview(deps: PreviewDeps = DEFAULT_DEPS): Preview {
  const [state, setState] = useState<PreviewState>(IDLE);
  const player = useRef<ReturnType<typeof createPreviewPlayer> | null>(null);
  // Made on the first click and dropped on unmount, so a remount (StrictMode) gets a fresh one.
  useEffect(() => () => { player.current?.dispose(); player.current = null; }, []);
  const play = useCallback((card: PreviewCard) => (player.current ??= createPreviewPlayer(deps, setState)).play(card), [deps]);
  const stop = useCallback(() => player.current?.stop(), []);
  return { ...state, play, stop };
}
