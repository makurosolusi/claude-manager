import { expect, test } from "bun:test";
import { existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeSound, sweepSound, UnreadableSound } from "../src/speech/local/local.decode.ts";

// The samples are one second of a 440 Hz tone.

const sample = async (name: string) => new Uint8Array(await Bun.file(join(import.meta.dir, "fixtures/speech", name)).arrayBuffer());
const converter = existsSync("/usr/bin/afconvert") || !!Bun.which("ffmpeg");

/** Upward zero crossings per second: the pitch of a tone. */
const pitch = (sound: Float32Array) => sound.reduce((n, v, i) => (i && v >= 0 && sound[i - 1]! < 0 ? n + 1 : n), 0) / (sound.length / 16_000);

function expectTone(sound: Float32Array) {
  expect(sound.length / 16_000).toBeGreaterThan(0.95);
  expect(sound.length / 16_000).toBeLessThan(1.1);
  expect(pitch(sound)).toBeGreaterThan(420);
  expect(pitch(sound)).toBeLessThan(460);
}

/** A WAV of the tone; every channel carries `level` of it. */
function wav(rate: number, bits: 8 | 16 | 24 | 32, float: boolean, levels = [0.5], dataSize?: number): Uint8Array {
  const width = bits / 8;
  const data = rate * levels.length * width;
  const out = new Uint8Array(44 + data);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode("RIFF"), 0);
  out.set(new TextEncoder().encode("WAVEfmt "), 8);
  out.set(new TextEncoder().encode("data"), 36);
  view.setUint32(4, 36 + data, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, float ? 3 : 1, true);
  view.setUint16(22, levels.length, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * levels.length * width, true);
  view.setUint16(32, levels.length * width, true);
  view.setUint16(34, bits, true);
  view.setUint32(40, dataSize ?? data, true);
  for (let i = 0; i < rate; i++) {
    levels.forEach((level, c) => {
      const v = level * Math.sin((2 * Math.PI * 440 * i) / rate);
      const at = 44 + (i * levels.length + c) * width;
      if (float) view.setFloat32(at, v, true);
      else if (bits === 8) view.setUint8(at, Math.round(v * 127) + 128);
      else if (bits === 16) view.setInt16(at, v * 32767, true);
      else if (bits === 24) {
        const n = Math.round(v * 8388607);
        view.setUint16(at, n & 0xffff, true);
        view.setInt8(at + 2, n >> 16);
      } else view.setInt32(at, v * 2147483647, true);
    });
  }
  return out;
}

const peak = (sound: Float32Array) => sound.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test.each([
  [8_000, 8, false],
  [16_000, 16, false],
  [44_100, 24, false],
  [48_000, 32, false],
  [22_050, 32, true],
] as const)("WAV at %i Hz, %i bit, float %p", async (rate, bits, float) => {
  const sound = await decodeSound(wav(rate, bits, float));
  expectTone(sound);
  expect(peak(sound)).toBeCloseTo(0.5, 1);
});

test("stereo is mixed, and a size never written means all that is there", async () => {
  const sound = await decodeSound(wav(16_000, 16, false, [0.8, 0.2], 0xffffffff));
  expect(sound.length).toBe(16_000);
  expect(peak(sound)).toBeCloseTo(0.5, 2);
});

test.each(["tone.ogg", "tone.webm"])("%s is read without any program, whatever the mime says", async (name) => {
  expectTone(await decodeSound(await sample(name), "audio/wav", { afconvert: null, ffmpeg: null }));
});

test.skipIf(!converter)("m4a goes through this computer's converter", async () => {
  expectTone(await decodeSound(await sample("tone.m4a")));
});

test("without a converter m4a is unreadable", async () => {
  await expect(decodeSound(await sample("tone.m4a"), "audio/mp4", { afconvert: null, ffmpeg: null })).rejects.toThrow(UnreadableSound);
});

test("empty and random bytes are unreadable", async () => {
  await expect(decodeSound(new Uint8Array())).rejects.toThrow(UnreadableSound);
  await expect(decodeSound(new Uint8Array(4_000).map((_, i) => (i * 7919) % 251))).rejects.toThrow(UnreadableSound);
  await expect(decodeSound(wav(16_000, 16, false).subarray(0, 44))).rejects.toThrow(UnreadableSound);
});

test.each(["tone.webm", "tone.ogg"])("a cut %s gives what could be read, or is unreadable", async (name) => {
  const whole = await sample(name);
  for (const keep of [4, 60, 400, whole.length / 2]) {
    const got = await decodeSound(whole.subarray(0, keep)).catch((err: unknown) => err);
    if (got instanceof Float32Array) expect(got.length).toBeLessThan(17_600);
    else expect(got).toBeInstanceOf(UnreadableSound);
  }
});

// Case 10.
test("leftover recordings that are old or of a dead process go; of a link only the link does", async () => {
  const root = mkdtempSync(join(tmpdir(), "cm-sweep-"));
  const at = (name: string) => join(root, name);
  const old = new Date(Date.now() - 2 * 3_600_000);
  const kept = at("elsewhere");
  mkdirSync(kept);
  writeFileSync(join(kept, "file"), "x");
  for (const name of ["cm-sound-old", "cm-sound-999999999-dead", `cm-sound-${process.pid}-mine`, "other-old"]) mkdirSync(at(name));
  symlinkSync(kept, at("cm-sound-x"));
  for (const name of ["cm-sound-old", "other-old"]) lutimesSync(at(name), old, old);
  lutimesSync(at("cm-sound-x"), old, old);
  await sweepSound(root);
  expect(readdirSync(root).sort()).toEqual([`cm-sound-${process.pid}-mine`, "elsewhere", "other-old"].sort());
  expect(lstatSync(join(kept, "file")).isFile()).toBe(true);
  rmSync(root, { recursive: true, force: true });
});

// Only WebM: the Ogg sample holds its whole second in one page, so a cut leaves nothing whole.
test("a WebM cut near its end still gives most of the sound", async () => {
  const whole = await sample("tone.webm");
  expect((await decodeSound(whole.subarray(0, whole.length * 0.75))).length).toBeGreaterThan(8_000);
});
