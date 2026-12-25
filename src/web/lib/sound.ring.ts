import { useEffect } from "react";
import { APP_SOUND_OF, BURST_MS, SOFT_VOLUME, type Ring, type RingEvent } from "../../sounds/sounds.ring.ts";
import { appSoundWav, isAppSound, type AppSoundName } from "../../sounds/sounds.synth.ts";
import { DEFAULT_SOUND_VOLUME, isSoundEvent, soundFor, type SoundEvent } from "../../sounds/sounds.types.ts";
import { getSounds, SOUNDS_PATH } from "./sounds.api.ts";
import { useManagersSocket } from "./use.managers.ts";
import { audioUnlocked } from "./voice.browser.ts";

// The dashboard's one player: a notice sound in this page, with the sound and volume picked in Settings. The host's `sound` frames
// (what its computer played) and the message pop-ups (peer.notice.ts) both ring through here.

/** As the host's frame (host.event.types.ts). */
export interface SoundFrame { type: "sound"; id: string; event: SoundEvent; soft: boolean; port: number; at: number }

/** The app sound a page plays when the picked one cannot be had or decoded. */
const FALLBACK: Record<SoundEvent, AppSoundName> = { ...APP_SOUND_OF, turn_end: "message", all_done: "chat", browser_open: "message" };
/** When this browser last rang for a message, and when it last did for a request. */
const RANG_KEY = "cm.peer.rang";
const RANG_REQUEST_KEY = "cm.peer.rang.request";
/** The host time of the last `sound` frame this browser rang for, per kind of moment. */
const FRAME_KEY = "cm.sound.rang";
/** Frames this close in the host's time are one moment: several chats ending together, or "report", "turn ended" and "all done". */
const SAME_MOMENT_MS = 2_000;
const UNLOCK_EVENTS = ["pointerdown", "keydown", "click"] as const;
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

// What the dashboard server saw of this page's connection (own.computer.ts). For sounds only, never for access or trust.
let ownAnswer: boolean | undefined;
const ownListeners = new Set<() => void>();
export const ownComputerAnswer = (): boolean | undefined => ownAnswer;
export function onOwnComputer(changed: () => void): () => void {
  ownListeners.add(changed);
  return () => void ownListeners.delete(changed);
}

/** A `ready` frame of the socket. An older server says nothing. */
export function learnOwnComputer(ready: unknown): void {
  const own = (ready as { own?: unknown } | null)?.own;
  ownAnswer = typeof own === "boolean" ? own : undefined;
  for (const changed of ownListeners) changed();
}

/**
 * The page is on the host's own computer: the server's answer, else a loopback name at the dashboard's own port (a tunnel from
 * elsewhere uses another name or port).
 */
export const sameComputer = (at: { hostname: string; port: string }, port: number): boolean => ownAnswer ?? (LOOPBACK.includes(at.hostname) && Number(at.port) === port);

export const couldNotPlay = (err: unknown) => console.warn(`sounds: the sound could not play: ${err instanceof Error ? err.message : String(err)}`);

interface RingDeps { storage?: Pick<Storage, "getItem" | "setItem">; locks?: Pick<LockManager, "request">; now?: () => number }

/** Runs `play` in one tab of this browser per burst: the stamp in storage, under a Web Lock where there is one (secure pages). */
export async function onceAcrossTabs(event: RingEvent, play: () => unknown, d: RingDeps = { storage: globalThis.localStorage, locks: globalThis.navigator?.locks }): Promise<void> {
  const now = d.now ?? Date.now;
  const claim = () => {
    const request = event === "request"; // rings after a softer one, as on the host (createBurst)
    try {
      if (now() - Number(d.storage?.getItem(request ? RANG_REQUEST_KEY : RANG_KEY) ?? -BURST_MS) < BURST_MS) return;
      d.storage?.setItem(RANG_KEY, String(now()));
      if (request) d.storage?.setItem(RANG_REQUEST_KEY, String(now()));
    } catch {
      // storage can be off in private modes: ring anyway
    }
    play();
  };
  if (!d.locks) return claim();
  await d.locks.request(RANG_KEY, claim);
}

// One context for the page: a phone only lets a context play that was started by a touch, so a new one per sound would stay silent.
let context: AudioContext | null = null;
const decoded = new Map<string, AudioBuffer>();
const audio = (): AudioContext => (context ??= new AudioContext());

/** Call from a click or key: lets later sounds play. */
export function unlockSound(): void {
  if (typeof AudioContext !== "undefined") audio().resume().catch(couldNotPlay);
}

export function resetSoundRing(): void {
  context = null;
  decoded.clear();
  ownAnswer = undefined;
}

async function bytesOf(id: string): Promise<ArrayBuffer> {
  const app = id.startsWith("app:") ? id.slice("app:".length) : "";
  if (isAppSound(app)) return appSoundWav(app).buffer;
  const path = `${SOUNDS_PATH}/file?id=${encodeURIComponent(id)}`;
  const res = await fetch(path);
  if (!res.ok) throw new Error(`GET ${path} failed (${res.status})`);
  return res.arrayBuffer();
}

async function load(id: string): Promise<AudioBuffer> {
  const hit = decoded.get(id);
  if (hit) return hit;
  const buffer = await audio().decodeAudioData(await bytesOf(id));
  decoded.set(id, buffer);
  return buffer;
}

/** Plays the sound of `event` as picked in Settings; settles when it has ended. An event set to Off plays nothing. */
export async function playSound(event: SoundEvent, soft = false): Promise<void> {
  const view = await getSounds().catch((err: unknown) => (couldNotPlay(err), null)); // unreachable settings: the built-in sound
  const builtIn = `app:${FALLBACK[event]}`;
  const id = view ? soundFor(view.events, event) : builtIn;
  if (!id) return;
  const ctx = audio();
  await ctx.resume();
  const source = ctx.createBufferSource(), volume = ctx.createGain();
  source.buffer = await load(id).catch((err: unknown) => (couldNotPlay(err), load(builtIn)));
  volume.gain.value = (view?.volume ?? DEFAULT_SOUND_VOLUME) * (soft ? SOFT_VOLUME : 1);
  source.connect(volume).connect(ctx.destination);
  const ended = new Promise<void>((done) => { source.onended = () => done(); });
  source.start();
  await ended;
}

/** A message's ring. */
export const ring = (r: Ring): Promise<void> => playSound(r.event, r.soft);

const isSoundFrame = (ev: unknown): ev is SoundFrame => {
  const e = ev as Partial<SoundFrame> | null;
  return !!e && e.type === "sound" && isSoundEvent(e.event) && typeof e.port === "number" && typeof e.at === "number";
};

export interface HearDeps extends Pick<RingDeps, "storage" | "locks"> {
  at: { hostname: string; port: string };
  unlocked: () => boolean;
  play: (event: SoundEvent, soft: boolean) => Promise<unknown>;
}

const here = (): HearDeps => ({ at: location, unlocked: audioUnlocked, play: playSound, storage: globalThis.localStorage, locks: globalThis.navigator?.locks });

/** One `sound` frame: silent on the host's own computer and before a first click, else one tab of this browser rings. */
export async function hearSound(ev: unknown, d: HearDeps = here()): Promise<void> {
  if (!isSoundFrame(ev) || !d.unlocked() || sameComputer(d.at, ev.port)) return;
  const key = `${FRAME_KEY}.${ev.event === "all_done" || ev.event === "report" ? "turn_end" : ev.event}`;
  const claim = () => {
    try {
      if (Math.abs(ev.at - Number(d.storage?.getItem(key) ?? NaN)) < SAME_MOMENT_MS) return false;
      d.storage?.setItem(key, String(ev.at));
    } catch {
      // storage can be off in private modes: ring anyway
    }
    return true;
  };
  if (d.locks ? await d.locks.request(key, claim) : claim()) await d.play(ev.event, ev.soft);
}

/** Mounted once on the app shell. */
export function useSoundRing(): void {
  const socket = useManagersSocket();
  useEffect(() => {
    for (const type of UNLOCK_EVENTS) document.addEventListener(type, unlockSound, true);
    const off = socket.on("sound", (ev: unknown) => void hearSound(ev).catch(couldNotPlay));
    const offReady = socket.on("ready", learnOwnComputer);
    return () => {
      off();
      offReady();
      for (const type of UNLOCK_EVENTS) document.removeEventListener(type, unlockSound, true);
    };
  }, [socket]);
}
