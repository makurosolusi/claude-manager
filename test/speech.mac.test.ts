import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync,readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAY } from "../src/speech/speech.listen.ts";
import { macVoice, parseSayVoices, sayText, type MacVoiceOptions } from "../src/speech/speech.mac.ts";
import { speakChain, type SpeakDeps } from "../src/speech/speech.speak.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { fakeEngine, fakeFiles, WAV } from "./fixtures/speech/engine.fixture.ts";

// A fake `say`: it lists `voices`, and for a clip records its arguments and stdin and writes a WAVE header to `-o`.
const root = mkdtempSync(join(tmpdir(), "cm-fakesay-"));
const clips = join(root, "clips");
const bin = join(root, "say");
const ALL = "Albert              en_US    # Hello!\nDamayanti           id_ID    # Halo!\nEddy (English (US))  en_US    # Hi\nSamantha            en_US    # Hello!\n";
const script = `#!/bin/sh
if [ "$1" = "-v" ] && [ "$2" = "?" ]; then cat "${root}/voices"; exit 0; fi
printf '%s\\n' "$@" > "${root}/argv"
cat > "${root}/stdin"
[ -f "${root}/hang" ] && exec sleep 5
[ -f "${root}/fail" ] && exit 1
while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then printf 'RIFFfake' > "$2"; fi; shift; done
`;
writeFileSync(bin, script);
chmodSync(bin, 0o700);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const argv = () => readFileSync(join(root, "argv"), "utf8").trim().split("\n");
const stdin = () => readFileSync(join(root, "stdin"), "utf8");
const mac = (o: MacVoiceOptions = {}) => macVoice({ platform: "darwin", bin, tmp: clips, ...o })!;

function rig(over: Partial<SpeakDeps> = {}) {
  const rows: UsageRow[] = [];
  const net = fakeEngine();
  const chain = speakChain({ usage: (r) => void rows.push(r), builtIn: mac(), files: fakeFiles(), ...over });
  return { rows, net, notice: chain.notice, speak: (input: string, lang = "id") => chain.speak({ voice: "F1", lang }, input, { fetch: net.fetch }) };
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);

// The engine of this computer is off unless a test turns it on.
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));
beforeEach(() => {
  writeFileSync(join(root, "voices"), ALL);
  for (const f of ["argv", "stdin", "hang", "fail"]) rmSync(join(root, f), { force: true });
  rmSync(clips, { recursive: true, force: true });
  mkdirSync(clips);
});

describe("this Mac's voice", () => {
  test("it speaks where the engine can't run, to a file that is deleted, costing nothing", async () => {
    const r = rig();
    expect(text(await r.speak("Halo, ini rahasia."))).toBe("RIFFfake");
    const args = argv();
    expect(args.slice(0, 3)).toEqual(["-v", "Damayanti", "-o"]);
    expect(args).toContain("--data-format=LEI16@22050");
    expect(args.join(" ")).not.toContain("rahasia");
    expect(stdin()).toBe("Halo, ini rahasia.");
    expect(existsSync(args[3]!)).toBe(false);
    expect(readdirSync(clips)).toEqual([]);
    expect(r.rows).toEqual([]);
    expect(r.notice()).toBeNull();
  });

  test("the engine of this computer speaks: say never runs", async () => {
    process.env.CM_LOCAL_SPEECH = "on";
    const r = rig();
    expect(await r.speak("Halo.")).toEqual(WAV);
    expect(existsSync(join(root, "argv"))).toBe(false);
  });

  test("a failing engine falls back, with a plain note, also on the next call", async () => {
    process.env.CM_LOCAL_SPEECH = "on";
    const r = rig();
    r.net.status = 500;
    for (const words of ["Satu.", "Dua."]) {
      expect(text(await r.speak(words))).toBe("RIFFfake");
      expect(r.notice()).toBe("This computer's own voice is not answering; the built-in voice of macOS speaks meanwhile.");
    }
  });

  test("not a Mac, or no say: there is no built-in voice, and without the engine nothing speaks", async () => {
    expect(macVoice({ platform: "linux", bin })).toBeNull();
    expect(macVoice({ platform: "darwin", bin: join(root, "none") })).toBeNull();
    await expect(rig({ builtIn: null }).speak("Halo.")).rejects.toMatchObject({ code: "server", message: expect.stringContaining(SAY.cantHere) });
  });

  test("the voice follows the language, never a novelty one first", async () => {
    await rig().speak("Hello.", "en");
    expect(argv().slice(0, 2)).toEqual(["-v", "Samantha"]);
    expect(await mac().lacks("id")).toBe(false);
  });

  test("no voice for the language: the default voice reads, and it is said", async () => {
    writeFileSync(join(root, "voices"), "Samantha            en_US    # Hello!\n");
    const r = rig();
    await r.speak("Halo.");
    expect(argv()[0]).toBe("-o");
    expect(r.notice()).toBe("This Mac has no Indonesian voice; its default voice reads instead.");
    expect(await mac().lacks("id")).toBe(true);
    expect(await mac().lacks("")).toBe(false);
  });

  test("embedded speech commands are broken up", async () => {
    await rig().speak("a [[slnc 9000]] b [[[rate 1]]]");
    expect(stdin()).not.toContain("[[");
    expect(stdin()).not.toContain("]]");
    expect(sayText("x".repeat(9000)).length).toBe(4096);
  });

  test("a say that hangs is stopped at the time cap and leaves no file", async () => {
    writeFileSync(join(root, "hang"), "");
    const started = Date.now();
    await expect(mac({ timeoutMs: 200 }).speak("Halo.", "id")).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(readdirSync(clips)).toEqual([]);
  });

  test("a failing say leaves the engine's own error", async () => {
    process.env.CM_LOCAL_SPEECH = "on";
    writeFileSync(join(root, "fail"), "");
    const r = rig();
    r.net.status = 500;
    await expect(r.speak("Halo.")).rejects.toMatchObject({ code: "server", message: expect.stringContaining("answered 500") });
    expect(readdirSync(clips)).toEqual([]);
  });

  test("the voice list's names may hold spaces and brackets", () => {
    expect(parseSayVoices(ALL).map((v) => v.name)).toEqual(["Albert", "Damayanti", "Eddy (English (US))", "Samantha"]);
  });
});
