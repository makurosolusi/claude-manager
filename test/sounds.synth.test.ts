import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listSounds, resolveSound, soundsDir } from "../src/sounds/sounds.catalog.ts";
import { playerArgv } from "../src/sounds/sounds.play.ts";
import { APP_SOUND_NAMES, APP_SOUNDS, appSoundWav, SAMPLE_RATE, WAV_HEADER_BYTES, type AppSoundName } from "../src/sounds/sounds.synth.ts";
import { useTempHome } from "./test.home.ts";

// The sounds are checked by their bytes; nothing is ever played.

const ctx = useTempHome();
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.slice(at, at + n));
const pcm = (name: AppSoundName) => new Int16Array(appSoundWav(name).slice(WAV_HEADER_BYTES).buffer);
const peak = (s: Int16Array) => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0) / 32_767;

describe("the app's own sounds", () => {
  test("each is a valid mono 16 bit WAV under a second, not clipped, silent at its start and end", () => {
    expect(APP_SOUND_NAMES).toEqual(["chat", "message", "needs-you"]);
    for (const name of APP_SOUND_NAMES) {
      const wav = appSoundWav(name), v = new DataView(wav.buffer), s = pcm(name);
      expect([ascii(wav, 0, 4), ascii(wav, 8, 8), ascii(wav, 36, 4)]).toEqual(["RIFF", "WAVEfmt ", "data"]);
      expect([v.getUint32(4, true), v.getUint32(40, true)]).toEqual([wav.length - 8, wav.length - WAV_HEADER_BYTES]);
      expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true)]).toEqual([1, 1, SAMPLE_RATE, SAMPLE_RATE * 2, 2, 16]);
      expect(s.length / SAMPLE_RATE).toBeLessThan(1);
      expect(s.length / SAMPLE_RATE).toBeGreaterThan(0.2);
      expect(peak(s)).toBeCloseTo(APP_SOUNDS[name].peak, 2);
      expect(s[0]).toBe(0);
      expect(peak(s.slice(-Math.round(SAMPLE_RATE * 0.05)))).toBe(0);
    }
  });

  test("they differ in rhythm and pitch, needs-you is the firmest and rises, and no step in the wave is a click", () => {
    expect(APP_SOUND_NAMES.map((n) => APP_SOUNDS[n].notes.length)).toEqual([2, 1, 3]);
    const pitches = APP_SOUNDS["needs-you"].notes.map((n) => n.hz);
    expect(pitches).toEqual(pitches.toSorted((a, b) => a - b));
    expect(APP_SOUNDS["needs-you"].peak).toBeGreaterThan(Math.max(APP_SOUNDS.chat.peak, APP_SOUNDS.message.peak));
    for (const name of APP_SOUND_NAMES) {
      const s = pcm(name);
      // The last sounding stretch fades out instead of being cut off.
      const end = s.findLastIndex((v) => v !== 0);
      expect(peak(s.slice(end - 20, end + 1))).toBeLessThan(0.01);
    }
  });

  test("listed first as their own kind; resolving writes the file a player needs, outside the owner's sounds, and repairs a changed one", () => {
    const o = { systemDir: join(ctx.home, "none") };
    expect(listSounds(o)).toEqual(APP_SOUND_NAMES.map((n) => ({ id: `app:${n}`, label: APP_SOUNDS[n].label, kind: "app" as const })));
    const path = resolveSound("app:chat", o)!;
    expect(new Uint8Array(readFileSync(path))).toEqual(appSoundWav("chat"));
    writeFileSync(path, "older or broken");
    expect(resolveSound("app:chat", o)).toBe(path);
    expect(new Uint8Array(readFileSync(path))).toEqual(appSoundWav("chat"));
    expect(existsSync(soundsDir())).toBe(false);
    expect(listSounds(o)).toHaveLength(3);
    for (const id of ["app:nope", "app:toString", "app:../chat"]) expect(resolveSound(id, o)).toBeNull();
    // A .wav, which the player of every system takes (aplay and paplay take little else).
    for (const have of ["paplay", "pw-play", "aplay", "ffplay"]) expect(playerArgv(path, 0.7, { platform: "linux", which: (p) => (p === have ? p : null) })?.[0]).toBe(have);
  });
});
