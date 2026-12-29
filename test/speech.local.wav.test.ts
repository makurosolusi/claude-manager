import { expect, test } from "bun:test";
import { wavOf } from "../src/speech/local/local.wav.ts";

const ascii = (b: Uint8Array, from: number) => new TextDecoder().decode(b.subarray(from, from + 4));

test("a 44 byte header for mono 16 bit sound at the given rate", () => {
  const wav = wavOf(new Float32Array(100), 44_100);
  const v = new DataView(wav.buffer);
  expect(wav.length).toBe(244);
  expect([ascii(wav, 0), ascii(wav, 8), ascii(wav, 12), ascii(wav, 36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
  expect([v.getUint32(4, true), v.getUint32(16, true), v.getUint32(40, true)]).toEqual([236, 16, 200]);
  expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint16(32, true), v.getUint16(34, true)]).toEqual([1, 1, 2, 16]);
  expect([v.getUint32(24, true), v.getUint32(28, true)]).toEqual([44_100, 88_200]);
});

test("samples are scaled, held at full scale, and NaN is silence", () => {
  const wav = wavOf(new Float32Array([0, 1, -1, 0.5, 2, -7, NaN, Infinity, -Infinity]), 8000);
  expect([...new Int16Array(wav.buffer, 44)]).toEqual([0, 32767, -32767, 16384, 32767, -32767, 0, 32767, -32767]);
});

test("no sound is a header alone", () => {
  expect(wavOf(new Float32Array(0), 44_100).length).toBe(44);
});
