import { isLoopbackAddress, plainAddress } from "../server/own.computer.ts";
import { toVoiceFile } from "../telegram/telegram.voice.audio.ts";
import type { EarsLines } from "../messages/messages.link.ts";
import { EARS_PART_CHARS, soundType, type EarsEvent, type EarsFrame, type EarsNo, type SoundType } from "./voice.ears.types.ts";
import type { VoiceHost } from "./voice.host.ts";

// The answers of a Mac whose screen is watched play on the computer that watches it (docs/plans/voice-at-the-viewer-t2806.md): Screen
// Sharing carries no sound. Every host does both halves over its lines to the other hosts: it sends its clips to a computer that watches
// its screen, and plays the clips of a Mac whose screen it watches. The text of an answer is never sent and never logged.

/** A page's wish for ears, and a computer's word that it watches, end after this when they are not repeated. */
const KEEP_MS = 150_000;
/** No `started` after this: the clip plays here instead. */
export const STARTED_MS = 4000;
/** A computer that failed is not used again for this long. */
export const OFF_MS = 60_000;
/** How old the own look at whose screen is watched may be. */
const SCREENS_MS = 5000;
const MAX_SCREENS = 16;
export const MAX_CLIP_BYTES = 4_000_000;
const MAX_PARTS = Math.ceil((MAX_CLIP_BYTES * 4) / 3 / EARS_PART_CHARS) + 1;
/** Clips that wait to be played for one Mac. */
export const MAX_WAITING = 20;
const MAX_NAME = 40;
const CLIP_ID = /^[\w-]{1,64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

type Cancel = () => void;
export interface EarsDeps {
  voice: () => Pick<VoiceHost, "clip" | "playClip" | "canPlay" | "talking"> | undefined;
  recording: () => boolean;
  emit: (e: EarsEvent) => void;
  log: (line: string) => void;
  /** This computer's own addresses. */
  own: () => Set<string>;
  /** The addresses whose screen this computer watches now. */
  screens: () => Promise<string[]>;
  /** Makes a clip small before it is sent; the default is the Mac's own converter. */
  small?: (audio: Uint8Array) => Promise<Uint8Array>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => Cancel;
}

interface Line {
  name: string;
  say: (f: EarsFrame) => void;
  /** Out: it watches this screen until then, and is not used before `offUntil`. */
  watchesUntil: number;
  offUntil: number;
  sent: Set<string>;
  /** In: its Mac asked at, and this computer watched a screen then. */
  askedAt: number;
  parts: { id: string; of: number; got: string[]; chars: number } | null;
  ready: Map<string, { audio: Uint8Array; type: SoundType }>;
  /** The clip that is being played for it. */
  sound: { id: string; stop?: () => void } | null;
}

const unrefTimer = (fn: () => void, ms: number): Cancel => {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
};
const isId = (v: unknown): v is string => typeof v === "string" && CLIP_ID.test(v);

async function makeSmall(audio: Uint8Array): Promise<Uint8Array> {
  const r = await toVoiceFile(audio, { ffmpeg: null });
  return "file" in r ? new Uint8Array(await r.file.arrayBuffer()) : audio; // no converter: it goes as it is
}

export function createEars(d: EarsDeps) {
  const now = d.now ?? Date.now;
  const setTimer = d.setTimer ?? unrefTimer;
  const small = d.small ?? makeSmall;
  const lines = new Map<string, Line>();
  /** When a computer whose line broke in the middle of a clip may be used again: its next line comes sooner. */
  const offs = new Map<string, number>();
  let disposed = false;

  // ---- Out: this Mac's answers on the computer that watches it.
  let wantedUntil = 0;
  let mate: Line | null = null;
  /** The name the dashboard was last told; undefined: it is told at the next look, also when nothing changed. */
  let told: string | null | undefined = null;
  /** The clip the mate was told to play; `wait` until it says that it started. */
  let current: { line: Line; id: string; wait: Cancel | null } | null = null;
  /** One per stop: what was being made ready for sending is dropped. */
  let run = 0;
  let sending: Promise<void> = Promise.resolve();
  let alarm: Cancel | undefined;

  const wanted = () => now() < wantedUntil;
  function update(): void {
    alarm?.();
    alarm = undefined;
    const t = now();
    const fit = (l: Line) => l.watchesUntil > t && l.offUntil <= t;
    const all = [...lines.values()];
    mate = !wanted() || disposed ? null : mate && all.includes(mate) && fit(mate) ? mate : all.find(fit) ?? null;
    const name = mate?.name ?? null;
    if (name !== told) d.emit({ name: (told = name) });
    const next = Math.min(...[wantedUntil, ...all.flatMap((l) => [l.watchesUntil, l.offUntil])].filter((at) => at > t));
    if (wanted() && !disposed) alarm = setTimer(update, next - t);
  }

  /** The line's computer is silent and forgets the clips it was sent. */
  function hushLine(line: Line): void {
    if (line.sent.size) line.say({ stop: true });
    line.sent.clear();
  }
  function drop(): void {
    current?.wait?.();
    current = null;
  }
  function stop(): void {
    run++;
    drop();
    for (const line of lines.values()) hushLine(line);
  }
  /** The clip that was to be played there is not (or not to its end), and nothing is for a while. */
  function failed(line: Line, id: string): void {
    run++;
    drop();
    hushLine(line);
    line.offUntil = now() + OFF_MS;
    d.emit({ id, state: "no" });
    update();
  }

  /** Sends the clip if it is not there yet, in parts, each in its own frame so that reports pass between them. */
  async function send(line: Line, id: string): Promise<boolean> {
    if (line.sent.has(id)) return true;
    const mine = run;
    const clip = d.voice()?.clip(id);
    const audio = clip ? await small(clip) : null;
    if (mine !== run || !audio || audio.byteLength > MAX_CLIP_BYTES) return false;
    const data = Buffer.from(audio).toString("base64");
    const of = Math.ceil(data.length / EARS_PART_CHARS);
    line.sent.add(id);
    for (let part = 0; part < of; part++) line.say({ clip: id, part, of, data: data.slice(part * EARS_PART_CHARS, (part + 1) * EARS_PART_CHARS) });
    return of > 0;
  }
  function pass(id: string, play: boolean): void {
    const line = mate;
    if (!line) {
      if (play) d.emit({ id, state: "no" });
      return;
    }
    const mine = run;
    if (play) {
      drop();
      current = { line, id, wait: setTimer(() => failed(line, id), STARTED_MS) };
    }
    sending = sending.then(async () => {
      if (mine !== run) return;
      const there = await send(line, id);
      if (mine !== run || !play) return;
      if (there) line.say({ play: id });
      else failed(line, id);
    }).catch((err) => {
      d.log(`ears: a clip could not be sent to ${line.name}: ${err instanceof Error ? err.message : String(err)}`);
      if (play && mine === run) failed(line, id);
    });
  }

  async function verb(a: { want?: unknown; load?: unknown; play?: unknown; stop?: unknown } | undefined): Promise<{ name: string | null }> {
    if (a?.stop === true) stop();
    if (a?.want === false) wantedUntil = 0;
    if (a?.want === true) {
      wantedUntil = now() + KEEP_MS;
      told = undefined; // it may be another dashboard that asks
      for (const line of lines.values()) line.say({ ask: true });
    }
    update();
    if (isId(a?.load)) pass(a.load, false);
    if (isId(a?.play)) pass(a.play, true);
    return { name: mate?.name ?? null };
  }

  function answered(line: Line, f: Record<string, unknown>): void {
    const mine = current?.line === line ? current : null;
    if (Array.isArray(f.screens)) {
      const own = d.own();
      const here = f.screens.slice(0, MAX_SCREENS).some((s) => {
        const address = typeof s === "string" ? plainAddress(s) : "";
        return own.has(address) && !isLoopbackAddress(address);
      });
      line.watchesUntil = here ? now() + KEEP_MS : 0;
      update();
    } else if (isId(f.started) && mine?.id === f.started && mine.wait) {
      mine.wait();
      mine.wait = null;
      d.log(`ears: played at ${line.name}`);
      d.emit({ id: mine.id, state: "started" });
    } else if (isId(f.ended)) {
      line.sent.delete(f.ended);
      if (mine?.id !== f.ended) return;
      drop();
      d.emit({ id: f.ended, state: "ended" });
    } else if (typeof f.no === "string") {
      if (mine && mine.id === f.id) return failed(line, mine.id);
      if (f.id !== undefined) return; // about a clip that is over here
      line.watchesUntil = 0;
      update();
    }
  }

  // ---- In: the answers of the Mac whose screen this computer watches.
  let seen: { at: number; screens: string[] } = { at: -Infinity, screens: [] };
  async function look(): Promise<string[]> {
    if (now() - seen.at >= SCREENS_MS) seen = { at: now(), screens: await d.screens() };
    return seen.screens;
  }
  const cant = (): EarsNo | null => (d.recording() ? "recording" : d.voice()?.talking() ? "talking" : d.voice()?.canPlay() ? null : "player");

  function forget(line: Line): void {
    line.parts = null;
    line.ready.clear();
    const { sound } = line;
    line.sound = null;
    sound?.stop?.();
  }
  async function asked(line: Line): Promise<void> {
    const no = cant();
    const screens = no ? [] : await look();
    line.askedAt = screens.length ? now() : -Infinity;
    line.say(no ? { no } : { screens: screens.slice(0, MAX_SCREENS) });
  }
  /** One part of a clip; a part out of order, too much of it or something that is no sound drops the clip. */
  function part(line: Line, f: Record<string, unknown>): void {
    const { clip: id, part: n, of, data } = f;
    const p = line.parts?.id === id ? line.parts : null;
    line.parts = null;
    if (now() - line.askedAt >= KEEP_MS || !isId(id) || line.ready.size >= MAX_WAITING) return;
    if (!Number.isInteger(of) || (of as number) < 1 || (of as number) > MAX_PARTS || n !== (p?.got.length ?? 0) || (p && p.of !== of)) return;
    if (typeof data !== "string" || data.length > EARS_PART_CHARS || data.length % 4 !== 0 || !BASE64.test(data)) return;
    const next = p ?? { id, of: of as number, got: [], chars: 0 };
    next.got.push(data);
    next.chars += data.length;
    if ((next.chars * 3) / 4 > MAX_CLIP_BYTES + 2) return;
    if (next.got.length < next.of) return void (line.parts = next);
    const audio = Buffer.concat(next.got.map((s) => Buffer.from(s, "base64")));
    const type = soundType(audio);
    if (type) line.ready.set(id, { audio, type });
  }
  async function play(line: Line, id: string): Promise<void> {
    line.sound?.stop?.();
    const sound: NonNullable<Line["sound"]> = (line.sound = { id });
    const over = (f: EarsFrame) => {
      if (line.sound !== sound) return; // stopped meanwhile
      line.sound = null;
      line.ready.delete(id);
      line.say(f);
    };
    const refusal = async (): Promise<EarsNo | null> => cant() ?? ((await look()).length ? null : "screen");
    const no = await refusal();
    const clip = line.ready.get(id);
    const voice = d.voice();
    if (no || !clip || !voice) return over({ no: no ?? "player", id });
    if (line.sound !== sound) return;
    const { done, stop } = voice.playClip(clip.audio, clip.type, () => { if (line.sound === sound) line.say({ started: id }); });
    sound.stop = stop;
    await done.then(() => over({ ended: id }), (err) => {
      if (line.sound === sound) d.log(`ears: a clip of ${line.name} was not played to its end: ${err instanceof Error ? err.message : String(err)}`);
      over({ no: "player", id });
    });
  }

  function hear(who: string, raw: unknown): void {
    const line = lines.get(who);
    if (!line || typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
    const f = raw as Record<string, unknown>;
    const broke = (err: unknown) => d.log(`ears: ${err instanceof Error ? err.message : String(err)}`);
    if (f.ask === true) void asked(line).catch(broke);
    else if (f.stop === true) forget(line);
    else if (f.clip !== undefined) part(line, f);
    else if (f.play !== undefined) isId(f.play) && void play(line, f.play).catch(broke);
    else answered(line, f);
  }

  const onLines: EarsLines = {
    open(who, name, say) {
      const plain = name.replace(/\p{Cc}/gu, "").trim().slice(0, MAX_NAME);
      const line: Line = { name: plain || who.slice(0, MAX_NAME), say: (f) => { if (lines.get(who) === line) say(f); }, watchesUntil: 0, offUntil: offs.get(who) ?? 0, sent: new Set(), askedAt: -Infinity, parts: null, ready: new Map(), sound: null };
      lines.set(who, line);
      if (wanted()) line.say({ ask: true });
    },
    hear,
    close(who) {
      const line = lines.get(who);
      if (!line) return;
      lines.delete(who);
      forget(line);
      if (current?.line === line) failed(line, current.id);
      else update();
      offs.set(who, line.offUntil);
    },
  };

  return {
    lines: onLines,
    verb,
    /** The owner stopped the voice: silence there too. */
    stop,
    /** A recording began on this computer: nothing of another Mac may sound into it. */
    recordingBegan(): void {
      for (const line of lines.values()) {
        const id = line.sound?.id;
        forget(line);
        if (id) line.say({ no: "recording", id });
      }
    },
    dispose(): void {
      stop();
      for (const line of lines.values()) forget(line);
      disposed = true;
      wantedUntil = 0;
      alarm?.();
      lines.clear();
    },
  };
}

export type Ears = ReturnType<typeof createEars>;
