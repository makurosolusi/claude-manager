import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toVoiceFile, type VoiceFileOptions } from "../src/telegram/telegram.voice.audio.ts";
import { removeTempDir } from "./test.home.ts";

/** A silent 0.1 s mono 16 bit WAV. */
function silentWav(rate = 22050): Uint8Array {
  const data = (rate / 10) * 2;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + data, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(data, 40);
  return new Uint8Array(b);
}

let tmp: string;
beforeEach(() => void (tmp = mkdtempSync(join(tmpdir(), "cm-note-test-"))));
afterEach(() => removeTempDir(tmp));

/** A converter that writes its last argument, standing in for afconvert and ffmpeg. */
const writes = (seen: string[][] = []): VoiceFileOptions["run"] => async (argv) => {
  seen.push(argv);
  await Bun.write(argv.at(-1)!, "converted");
  return 0;
};

describe("toVoiceFile", () => {
  test("mp3 goes as it is", async () => {
    const out = await toVoiceFile(new Uint8Array([0x49, 0x44, 0x33, 1]));
    if ("why" in out) throw new Error(out.why);
    expect(out.filename).toBe("voice.mp3");
    expect(out.file.type).toBe("audio/mpeg");
    expect(out.file.size).toBe(4);
  });

  test("wav becomes m4a with afconvert, and the private folder is removed", async () => {
    const seen: string[][] = [];
    const out = await toVoiceFile(silentWav(), { afconvert: process.execPath, tmp, run: writes(seen) });
    if ("why" in out) throw new Error(out.why);
    expect([out.filename, out.file.type, await out.file.text()]).toEqual(["voice.m4a", "audio/mp4", "converted"]);
    expect(seen[0]!.slice(1, 5)).toEqual(["-f", "m4af", "-d", "aac"]);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("without afconvert ffmpeg makes ogg; with neither there is a plain why", async () => {
    const none = join(tmp, "no-afconvert");
    const out = await toVoiceFile(silentWav(), { afconvert: none, ffmpeg: "ffmpeg", tmp, run: writes() });
    expect("filename" in out && [out.filename, out.file.type]).toEqual(["voice.ogg", "audio/ogg"]);
    expect(await toVoiceFile(silentWav(), { afconvert: none, ffmpeg: null })).toEqual({ why: expect.stringContaining("neither afconvert nor ffmpeg") });
  });

  test("a failing or hanging converter gives why and leaves nothing behind", async () => {
    const o = { afconvert: process.execPath, tmp };
    expect(await toVoiceFile(silentWav(), { ...o, run: async () => 1 })).toEqual({ why: "afconvert could not convert the audio (code 1)" });
    expect(await toVoiceFile(silentWav(), { ...o, run: async () => { throw new Error("did not finish within 30000 ms"); } })).toEqual({ why: expect.stringContaining("did not finish") });
    expect(readdirSync(tmp)).toEqual([]);
  });

  test.skipIf(!existsSync("/usr/bin/afconvert"))("the real afconvert makes an m4a of a silent wav", async () => {
    const out = await toVoiceFile(silentWav(), { tmp });
    if ("why" in out) throw new Error(out.why);
    expect(new TextDecoder().decode((await out.file.arrayBuffer()).slice(4, 8))).toBe("ftyp");
  });
});
