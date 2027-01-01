import { useSyncExternalStore } from "react";
import type { Tuning } from "./media.link.ts";

// How he likes to listen: speed, volume and mute, one choice for every audio player, kept in this browser.

export const AUDIO_PREFS_KEY = "cm-audio-player";
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const PLAIN: Tuning = { speed: 1, volume: 1, muted: false };

/** The stored choice; anything unset, junk or blocked is the plain one. */
function read(): Tuning {
  try {
    const v = JSON.parse(localStorage.getItem(AUDIO_PREFS_KEY) ?? "{}") as Partial<Tuning> | null;
    return {
      speed: SPEEDS.find((s) => s === v?.speed) ?? PLAIN.speed,
      volume: typeof v?.volume === "number" && v.volume >= 0 && v.volume <= 1 ? v.volume : PLAIN.volume,
      muted: v?.muted === true,
    };
  } catch {
    return PLAIN; // storage blocked or an edited value
  }
}

let prefs: Tuning | null = null;
const subs = new Set<() => void>();
const get = (): Tuning => (prefs ??= read());
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; };

export function setAudioPrefs(patch: Partial<Tuning>): void {
  prefs = { ...get(), ...patch };
  try { localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage blocked: the choice holds for this page view only */ }
  for (const fn of subs) fn();
}

/** Forgets what was read, as a reload does (tests). */
export function resetAudioPrefs(): void { prefs = null; }

export const useAudioPrefs = (): Tuning => useSyncExternalStore(subscribe, get, get);
