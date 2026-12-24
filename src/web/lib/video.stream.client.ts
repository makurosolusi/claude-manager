// T-1169: the smooth picture and sound of the Video widget, received over local WebRTC (browser/video.stream.ts sends
// them). Whatever comes on the data channel was written inside the site's own page: it is untrusted, and only numbers
// and two booleans are taken from it. Every failure ends the same way: nothing is laid over the live picture.
import { useSyncExternalStore } from "react";
import { call, ManagersApiError, whyOf } from "@/lib/managers.client.ts";
import { HOLE_MAX_SHARE, HOLES_MAX, joinBoxes, type Box } from "../../browser/video.stream.ts";
import { createRecorder, createReporter, STATS_PATH, WINDOW_MS } from "./video.stats.ts";

// One for the tab, so a new stream does not start the post limits over.
const reporter = createReporter((body) => call("POST", STATS_PATH, body));

const STREAM = "/api/browser/video/stream";
const SOUND_KEY = "cm-video-sound";
/** A rect, a page size and HOLES_MAX holes are well under this. */
const MESSAGE_MAX_CHARS = 800;
/** The page sends at most 10 a second; faster ones wait, and only the newest is read. */
const MESSAGE_GAP_MS = 100;
const PAGE_MAX = 10_000;
/** How long a browser may take to list its own loopback candidates before the answer goes as it is. */
const GATHER_MS = 1_000;

export type Rect = Box;
/** `video` counts the videos shown so far: it changes on a swipe. */
export interface Place { rect: Rect | null; holes: Rect[]; page: { w: number; h: number }; playing: boolean; video?: number }
/** Where to lay the video now, and where to leave the live picture seen through it: page pixels. */
export interface Shown { rect: Rect; holes: Rect[]; page: { w: number; h: number } }

export interface StreamTiming {
  tickMs: number;
  /** No new picture for this long: the video is taken away. */
  stallMs: number;
  /** A playing video without a picture, or a connection that dropped, for this long: a new stream. */
  lostMs: number;
  /** A new connection that is not up for this long: a new stream. Longer, since another device takes longer. */
  connectMs: number;
  /** Pauses before each new try; after the last one it gives up. */
  retryMs: readonly number[];
  /** How long one window of the lag numbers is (video.stats.ts). */
  statsMs?: number;
}
const TIMING: StreamTiming = { tickMs: 500, stallMs: 2_000, lostMs: 6_000, connectMs: 10_000, retryMs: [500, 1_000, 2_000, 4_000, 8_000] };

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high);

/** The holes cut to the video, none bigger than a control may be and none over another (that would fill it again). */
function holesOf(list: unknown, video: Rect): Rect[] {
  if (!Array.isArray(list)) return [];
  const max = video.w * video.h * HOLE_MAX_SHARE;
  const inside = list.slice(0, HOLES_MAX).flatMap((hole: unknown) => {
    if (!Array.isArray(hole) || hole.length !== 4 || !hole.every(finite)) return [];
    const [hx, hy, hw, hh] = hole as [number, number, number, number];
    const x = Math.max(hx, video.x), y = Math.max(hy, video.y);
    const w = Math.min(hx + hw, video.x + video.w) - x, h = Math.min(hy + hh, video.y + video.h) - y;
    return w > 0 && h > 0 && w * h <= max ? [{ x, y, w, h }] : [];
  });
  const over = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  return joinBoxes(inside, 0, max).filter((hole, i, all) => !all.slice(0, i).some((other) => over(other, hole)));
}

/** A channel message as far as it can be trusted: bounded numbers, or null for anything else. */
export function parsePlace(data: unknown): Place | null {
  if (typeof data !== "string" || data.length > MESSAGE_MAX_CHARS) return null;
  let m: { rect?: Partial<Record<keyof Rect, unknown>> | null; holes?: unknown; page?: { w?: unknown; h?: unknown } | null; playing?: unknown; video?: unknown } | null;
  try {
    m = JSON.parse(data);
  } catch {
    return null; // not the sender's: dropped
  }
  const { w: pw, h: ph } = m?.page ?? {};
  if (!finite(pw) || !finite(ph) || pw < 1 || ph < 1 || pw > PAGE_MAX || ph > PAGE_MAX) return null;
  const { x, y, w, h } = m?.rect ?? {};
  const rect = finite(x) && finite(y) && finite(w) && finite(h) && w > 0 && h > 0
    ? { x: clamp(x, -pw, pw), y: clamp(y, -ph, ph), w: Math.min(w, 2 * pw), h: Math.min(h, 2 * ph) }
    : null;
  const video = m?.video;
  return { rect, holes: rect ? holesOf(m?.holes, rect) : [], page: { w: pw, h: ph }, playing: m?.playing === true, ...(finite(video) && { video }) };
}

// Sound: the owner's choice (remembered), and whether this browser refused to play it without a click.
export interface SoundState {
  on: boolean;
  blocked: boolean;
  /** The smooth video was given up: no sound can come to this tab. */
  gone: boolean;
}
const wantsSound = (): boolean => {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true; // storage is off: the default
  }
};
let flags = { blocked: false, gone: false };
let snapshot: SoundState = { on: true, ...flags };
const listeners = new Set<() => void>();
const soundState = (): SoundState => {
  const on = wantsSound();
  if (on !== snapshot.on || flags.blocked !== snapshot.blocked || flags.gone !== snapshot.gone) snapshot = { on, ...flags };
  return snapshot;
};
const mark = (next: Partial<typeof flags>) => {
  flags = { ...flags, ...next };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };
export const useVideoSound = (): SoundState => useSyncExternalStore(subscribe, soundState, soundState);

/** The running stream, so a click on a sound button reaches its element inside the click itself. */
let running: (() => void) | null = null;

export function setVideoSound(on: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  } catch (e) {
    console.warn(`video stream: the sound choice could not be saved: ${whyOf(e)}`);
  }
  mark({ blocked: false });
  running?.();
}

/** A click in the picture: the moment a browser allows the sound it refused before. */
export const unlockVideoSound = (): void => {
  if (flags.blocked) setVideoSound(true);
};

/**
 * The answer asking for the sound as music. Unasked, Chrome sends Opus as a voice call (mono, 32 kbit/s), which adds
 * noise and clipped peaks to loud sound. The page encodes, and this tab decodes, by what its own answer says.
 */
export function musicSdp(sdp: string): string {
  const opus = /^a=rtpmap:(\d+) opus\//im.exec(sdp)?.[1];
  if (!opus) return sdp;
  return sdp.replace(new RegExp(`^(a=fmtp:${opus} )([^\r\n]*)`, "m"), (_, head: string, params: string) => {
    const kept = params.split(";").filter((p) => !/^(stereo|sprop-stereo|maxaveragebitrate)=/.test(p));
    return head + [...kept, "stereo=1", "sprop-stereo=1", "maxaveragebitrate=128000"].join(";");
  });
}

/**
 * Connects `video` to the running session's stream and keeps it connected. `onShow` gets where to lay it, or null
 * while it must not be seen. Returns the function that closes everything.
 */
export function startVideoStream(video: HTMLVideoElement, onShow: (shown: Shown | null) => void, timing: StreamTiming = TIMING): () => void {
  if (typeof RTCPeerConnection === "undefined") return () => {};
  let closed = false;
  let tries = 0;
  let turn = 0;
  let pc: RTCPeerConnection | null = null;
  let channel: RTCDataChannel | null = null;
  let place: Place | null = null;
  let frameAt: number | null = null;
  /** Since when a playing video is waited for, or the connection is down. */
  let waitingSince: number | null = null;
  /** Whether the current connection has been up. */
  let wasUp = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let pending: string | null = null;
  let gate: ReturnType<typeof setTimeout> | null = null;
  let recorder: ReturnType<typeof createRecorder> | null = null;

  const show = () => {
    const fresh = frameAt !== null && Date.now() - frameAt < timing.stallMs;
    onShow(fresh && place?.rect && pc?.connectionState === "connected" ? { rect: place.rect, holes: place.holes, page: place.page } : null);
  };

  const sendSound = () => {
    if (channel?.readyState === "open") channel.send(JSON.stringify({ sound: wantsSound() }));
  };
  const play = () => {
    if (!video.srcObject) return;
    video.muted = !wantsSound() || flags.blocked;
    void video.play()?.catch((e: Error) => {
      if (e.name !== "NotAllowedError") return; // a newer stream replaced this one
      mark({ blocked: true });
      video.muted = true;
      void video.play()?.catch((again: Error) => console.warn(`video stream: muted play failed: ${again.message}`));
    });
  };
  const applySound = () => { play(); sendSound(); };

  const onFrame = () => {
    if (closed) return;
    frameAt = Date.now();
    tries = 0;
    recorder?.frame();
    show();
    video.requestVideoFrameCallback(onFrame);
  };

  const teardown = () => {
    turn++;
    if (gate) clearTimeout(gate);
    gate = pending = null;
    pc?.close();
    recorder?.close();
    recorder = null;
    pc = channel = place = frameAt = waitingSince = null;
    wasUp = false;
    video.srcObject = null;
    onShow(null);
  };

  const lost = (why: string) => {
    if (closed) return;
    teardown();
    const pause = timing.retryMs[tries++];
    if (pause === undefined) {
      console.warn(`video stream: given up, the live picture stays: ${why}`);
      mark({ gone: true });
      return;
    }
    retry = setTimeout(() => void connect(), pause);
  };

  const read = () => {
    const next = pending === null ? null : parsePlace(pending);
    pending = null;
    if (!next) return;
    place = next;
    recorder?.place(next);
    show();
  };
  const receive = (data: unknown) => {
    if (typeof data !== "string" || data.length > MESSAGE_MAX_CHARS) return;
    // The page's numbers go aside: only the newest place message is kept, and they must not take its place.
    if (data.startsWith(`{"stats":`)) {
      recorder?.sender(data);
      return;
    }
    pending = data;
    if (gate) return;
    read();
    gate = setTimeout(() => { gate = null; read(); }, MESSAGE_GAP_MS);
  };

  async function connect(): Promise<void> {
    retry = null;
    const mine = ++turn;
    const current = () => !closed && mine === turn;
    try {
      const { offer, key } = await call<{ offer: RTCSessionDescriptionInit; key: string }>("POST", STREAM, {});
      if (!current()) return;
      const peer = new RTCPeerConnection();
      pc = peer;
      recorder = createRecorder(reporter, timing.statsMs ?? WINDOW_MS, timing.tickMs);
      waitingSince = Date.now();
      const media = new MediaStream();
      peer.ontrack = (e) => {
        media.addTrack(e.track);
        video.srcObject = media;
        play();
      };
      peer.ondatachannel = (e) => {
        if (e.channel.label !== "cm") return;
        channel = e.channel;
        channel.onopen = sendSound;
        channel.onmessage = (m) => { if (current()) receive(m.data); };
        channel.onclose = () => { if (current()) lost("the page closed the channel"); };
        sendSound();
      };
      peer.onconnectionstatechange = () => {
        if (!current()) return;
        if (peer.connectionState === "failed" || peer.connectionState === "closed") lost(`connection ${peer.connectionState}`);
        else show();
      };
      await peer.setRemoteDescription(offer);
      const made = await peer.createAnswer();
      await peer.setLocalDescription({ type: made.type, sdp: musicSdp(made.sdp ?? "") });
      await new Promise<void>((done) => {
        const check = () => peer.iceGatheringState === "complete" && done();
        peer.onicegatheringstatechange = check;
        check();
        setTimeout(done, GATHER_MS);
      });
      if (!current()) return;
      const answer = peer.localDescription!;
      await call("POST", `${STREAM}/answer`, { key, answer: { type: answer.type, sdp: answer.sdp } });
    } catch (e) {
      // 409: a newer stream took the page over; it is asked again like any other failure.
      if (current()) lost(e instanceof ManagersApiError ? `HTTP ${e.status}: ${e.message}` : whyOf(e));
    }
  }

  const tick = setInterval(() => {
    if (!pc) return;
    show();
    // Only once the connection has been up; it goes on while it is down, which is a lag too.
    if (wasUp) void recorder?.tick(pc);
    // A tab in the background presents no pictures: that is no stall.
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      waitingSince = null;
      return;
    }
    const now = Date.now();
    const down = pc.connectionState !== "connected";
    wasUp ||= !down;
    const starved = !!place?.playing && !!place.rect && (frameAt === null || now - frameAt >= timing.stallMs);
    if (!down && !starved) waitingSince = null;
    else if (waitingSince === null) waitingSince = now;
    else if (now - waitingSince >= (wasUp ? timing.lostMs : timing.connectMs)) lost(down ? "not connected" : "no picture arrives");
  }, timing.tickMs);

  running = applySound;
  mark({ blocked: false, gone: false });
  video.requestVideoFrameCallback?.(onFrame);
  void connect();

  return () => {
    closed = true;
    clearInterval(tick);
    if (retry) clearTimeout(retry);
    teardown();
    if (running === applySound) running = null;
    mark({ blocked: false, gone: false });
  };
}
