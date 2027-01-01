import { useState, useSyncExternalStore } from "react";
import { authedFetch } from "./chat.paths.lookup.ts";

// Plays a file of this computer while it still loads: the element gets a short-lived link (POST /api/files/media), asked for when
// play is pressed. One player at a time holds a link: paused ones with a link kept every connection of the browser, and no other
// call of the page was answered. Who has to stop gives its link back, keeps its second and goes on from there.

const MEDIA = "/api/files/media";
const NOT_FOUND = 404;
/** Nothing new for this long while it should play: the page says so. */
export const SLOW_MS = 8000;
/** Played this many seconds past the place where its link ran out: the new link works. */
const MOVED_S = 1;

/** The file is no longer on this computer. */
export class GoneError extends Error {}

/** A link to `file` that a media element or a download can open without the page token. */
export async function askMedia(file: string, signal?: AbortSignal): Promise<string> {
  const res = await authedFetch(MEDIA, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: file }), signal });
  if (res.status === NOT_FOUND) throw new GoneError(`${file} is gone`);
  if (!res.ok) throw new Error(`POST ${MEDIA} failed (${res.status})`);
  return ((await res.json()) as { url: string }).url;
}

/** What the element can't tell by itself, because it forgets it without a link. */
export interface MediaState {
  /** Play was pressed and nothing stopped it: it plays, or will once something has loaded. */
  on: boolean;
  /** The element has its link. */
  linked: boolean;
  /** It is on, but nothing is heard or seen yet. */
  waiting: boolean;
  slow: boolean;
  bad: "gone" | "failed" | null;
  /** Seconds. */
  at: number;
  /** Seconds, once the file has said so. */
  length: number | null;
}

export interface Tuning { speed: number; volume: number; muted: boolean }

/** The one player that holds a link. */
let holder: MediaPlayer | null = null;

export class MediaPlayer {
  /** It played to its end. */
  onEnd: () => void = () => {};
  /** The file it should play is gone. */
  onGone: () => void = () => {};
  /** Seconds of each file that has been loaded. */
  readonly lengths = new Map<string, number>();
  #file: string;
  #el: HTMLMediaElement | null = null;
  #tuning: Tuning | null = null;
  #state: MediaState = { on: false, linked: false, waiting: false, slow: false, bad: null, at: 0, length: null };
  #subs = new Set<() => void>();
  /** The request for a link that counts; an aborted one's answer is dropped. */
  #asking: AbortController | null = null;
  /** The element knows its file, so its time is the real one. */
  #ready = false;
  /** Where the last link ran out, until it has played past that. */
  #renewedAt: number | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(file: string) { this.#file = file; }

  subscribe = (fn: () => void): (() => void) => { this.#subs.add(fn); return () => { this.#subs.delete(fn); }; };
  get = (): MediaState => this.#state;

  /** The `ref` of the element; when the element leaves the page it is silent and its link is given back. */
  attach = (el: HTMLMediaElement | null): (() => void) | undefined => {
    if (!el) return;
    this.#el = el;
    if (this.#tuning) this.tune(this.#tuning);
    const events = Object.entries(this.#events);
    for (const [name, fn] of events) el.addEventListener(name, fn);
    return () => {
      for (const [name, fn] of events) el.removeEventListener(name, fn);
      this.park();
      this.#el = null;
    };
  };

  /** Plays on from its second, or `file` from `from`. */
  play(file = this.#file, from?: number): void {
    const el = this.#el;
    if (!el) return;
    if (file !== this.#file) {
      this.#drop();
      this.#file = file;
      this.#set({ length: this.lengths.get(file) ?? null });
      from ??= 0;
    }
    if (holder !== this) holder?.park();
    holder = this;
    const { at, length } = this.#state;
    if (from === undefined && length !== null && at >= length) from = 0;
    if (from !== undefined) this.seek(from);
    this.#renewedAt = null;
    this.#set({ on: true, waiting: true, bad: null });
    this.#watch();
    if (this.#state.linked) return this.#start();
    // Safari lets sound start later only on an element that was touched during the press itself.
    el.load();
    void this.#link();
  }

  pause(): void {
    if (!this.#state.linked) this.#drop();
    this.#el?.pause();
    this.#rest();
  }

  /** Goes to second `at`; without a link it is where play will start. */
  seek(at: number): void {
    const to = Math.min(Math.max(0, at), this.#state.length ?? Infinity);
    if (this.#ready && this.#el) this.#el.currentTime = to;
    this.#set({ at: to });
  }

  /** A new link, and on from the same second. */
  retry(): void {
    this.#drop();
    this.play();
  }

  /** Silent, without a link, its second kept. */
  park(): void {
    if (holder === this) holder = null;
    this.#drop();
    this.#rest();
  }

  tune(tuning: Tuning): void {
    this.#tuning = tuning;
    const el = this.#el;
    if (!el) return;
    el.preservesPitch = true;
    el.defaultPlaybackRate = el.playbackRate = tuning.speed;
    el.volume = tuning.volume;
    el.muted = tuning.muted;
  }

  /** Moves the keyboard to the element, so its own keys work. */
  focus(): void { this.#el?.focus(); }

  #set(patch: Partial<MediaState>): void {
    if (Object.entries(patch).every(([k, v]) => this.#state[k as keyof MediaState] === v)) return;
    this.#state = { ...this.#state, ...patch };
    for (const fn of this.#subs) fn();
  }

  /** Something arrived or was asked for: the wait counts from now. */
  #watch(): void {
    clearTimeout(this.#timer);
    this.#set({ slow: false });
    if (this.#state.on) this.#timer = setTimeout(() => this.#set({ slow: true }), SLOW_MS);
  }

  #rest(): void {
    clearTimeout(this.#timer);
    this.#set({ on: false, waiting: false, slow: false });
  }

  /** Lets go of the link and of a request for one. */
  #drop(): void {
    this.#asking?.abort();
    this.#asking = null;
    const el = this.#el;
    if (el && this.#state.linked) {
      if (this.#ready) this.#set({ at: el.currentTime });
      this.#set({ linked: false });
      el.defaultPlaybackRate = el.playbackRate; // load() goes back to the default
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
    this.#ready = false;
  }

  #fail(bad: "gone" | "failed", why: string): void {
    console.warn(`media: could not play ${this.#file}: ${why}`);
    this.park();
    this.#set({ bad });
    if (bad === "gone") this.onGone();
  }

  async #link(): Promise<void> {
    this.#asking?.abort(); // play pressed again before the first link came: one request at a time
    const asking = (this.#asking = new AbortController());
    try {
      const url = await askMedia(this.#file, asking.signal);
      if (asking.signal.aborted || !this.#el) return;
      this.#el.setAttribute("src", url);
      this.#set({ linked: true });
      this.#start();
    } catch (err) {
      if (asking.signal.aborted) return; // paused, stopped or asked again meanwhile
      this.#fail(err instanceof GoneError ? "gone" : "failed", (err as Error).message);
    }
  }

  #start(): void {
    const asking = this.#asking;
    this.#el!.play().catch((err: unknown) => {
      // The browser wants another press: it stays ready. A file it can't play also fires `error`; a pause in between is no fault.
      if ((err as Error).name === "NotAllowedError" && asking === this.#asking) this.#rest();
    });
  }

  #length = (): void => {
    const length = this.#el!.duration;
    if (!this.#ready || !Number.isFinite(length)) return;
    this.lengths.set(this.#file, length);
    this.#set({ length });
  };

  #moved = (): void => {
    const at = this.#el!.currentTime;
    if (!this.#ready || at === this.#state.at) return;
    if (this.#renewedAt !== null && Math.abs(at - this.#renewedAt) > MOVED_S) this.#renewedAt = null;
    this.#set({ at });
    this.#watch();
  };

  #events: Record<string, () => void> = {
    loadedmetadata: () => {
      this.#ready = true;
      if (this.#state.at > 0) this.#el!.currentTime = this.#state.at;
      this.#length();
    },
    durationchange: this.#length,
    timeupdate: this.#moved,
    seeking: this.#moved,
    progress: () => this.#watch(),
    waiting: () => { if (this.#state.on) this.#set({ waiting: true }); },
    playing: () => { this.#set({ waiting: false }); this.#watch(); },
    // The browser's own buttons, a headset or the system.
    play: () => { if (this.#state.linked && !this.#state.on) { this.#set({ on: true }); this.#watch(); } },
    pause: () => { if (this.#state.linked && this.#el!.paused) this.#rest(); },
    ended: () => {
      this.#set({ at: this.#state.length ?? this.#el!.currentTime });
      this.#rest();
      this.onEnd();
    },
    error: () => {
      const { linked, on } = this.#state;
      if (!linked) return;
      const why = this.#el!.error?.message || "the player stopped";
      this.#drop();
      if (!on) return; // the next press gets a new link
      if (this.#renewedAt !== null) return this.#fail("failed", why);
      this.#renewedAt = this.#state.at;
      this.#set({ waiting: true });
      void this.#link();
    },
  };
}

/** A player of `file` for one element (`ref={player.attach}`) and what it is doing. */
export function useMedia(file: string): [MediaPlayer, MediaState] {
  const [player] = useState(() => new MediaPlayer(file));
  return [player, useSyncExternalStore(player.subscribe, player.get, player.get)];
}
