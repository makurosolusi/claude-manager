import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TTS_INPUT_MAX, TTS_TIMEOUT_MS, TtsError, type TtsOptions } from "../voice/voice.tts.ts";

// The voice built into macOS (/usr/bin/say): speaking's last resort when no provider with a key can. It only ever writes
// to a file in a private temporary folder (`-o`), never to the speaker; the text goes over stdin, never the command line.

const SAY_BIN = "/usr/bin/say";
/** A WAVE of TTS_INPUT_MAX characters at 22050 Hz, 16 bit (about 44 kB a second) fits in this. */
const SAY_AUDIO_MAX_BYTES = 16 * 1024 * 1024;
/** Voices taken first in a language; the alphabetical first of a language can be a novelty voice. */
const PREFERRED: Readonly<Record<string, readonly string[]>> = { id: ["Damayanti"], en: ["Samantha", "Daniel"] };

export interface MacVoice {
  /** The audio (WAVE) of `input` in a voice of `lang`, else the system's default. Throws `TtsError`. */
  speak(input: string, lang: string, o?: TtsOptions): Promise<Uint8Array<ArrayBuffer>>;
  /** True when the installed voices are known and none speaks `lang`. */
  lacks(lang: string): Promise<boolean>;
}

interface SayVoice {
  name: string;
  lang: string;
}

/** The voices in the output of `say -v '?'`: "Name   id_ID    # sample". Names may hold spaces and brackets. */
export const parseSayVoices = (text: string): SayVoice[] =>
  [...text.matchAll(/^(.+?)\s+([a-z]{2,3})[_-][A-Za-z0-9]+\s+#/gm)].map((m) => ({ name: m[1]!.trim(), lang: m[2]! }));

/** Breaks `[[` and `]]`, so say reads an embedded speech command as text instead of obeying it. */
export const sayText = (input: string): string => input.slice(0, TTS_INPUT_MAX).replace(/\[(?=\[)/g, "[ ").replace(/\](?=\])/g, "] ");

export interface MacVoiceOptions {
  platform?: NodeJS.Platform;
  bin?: string;
  timeoutMs?: number;
  /** Where the private folders are made. */
  tmp?: string;
  log?: (line: string) => void;
}

/** Null when this machine has no `say` (not a Mac). */
export function macVoice(c: MacVoiceOptions = {}): MacVoice | null {
  const bin = c.bin ?? SAY_BIN;
  if ((c.platform ?? process.platform) !== "darwin" || !existsSync(bin)) return null;
  let listed: Promise<SayVoice[]> | null = null;

  async function run(args: string[], stdin: string, o: TtsOptions): Promise<string> {
    const signal = AbortSignal.any([AbortSignal.timeout(c.timeoutMs ?? TTS_TIMEOUT_MS), ...(o.signal ? [o.signal] : [])]);
    const p = Bun.spawn([bin, ...args], { stdin: new TextEncoder().encode(stdin), stdout: "pipe", stderr: "ignore" });
    const stop = () => p.kill("SIGKILL");
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      const code = await p.exited;
      if (signal.aborted) throw new TtsError("timeout", "this Mac's voice did not finish in time");
      if (code !== 0) throw new TtsError("server", `this Mac's voice stopped with code ${code}`);
      return await new Response(p.stdout).text();
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** Read once; a failed read is tried again the next time. */
  const voices = (o: TtsOptions): Promise<SayVoice[]> =>
    (listed ??= run(["-v", "?"], "", o).then(parseSayVoices, (err: unknown) => {
      listed = null;
      c.log?.(`speech: this Mac's voices could not be listed, its default voice is used: ${(err as Error).message}`);
      return [];
    }));

  return {
    async speak(input, lang, o = {}) {
      const mine = (await voices(o)).filter((v) => v.lang === lang);
      const voice = PREFERRED[lang]?.find((n) => mine.some((v) => v.name === n)) ?? mine[0]?.name;
      const dir = await mkdtemp(join(c.tmp ?? tmpdir(), "cm-say-"));
      try {
        const file = join(dir, "clip.wav");
        await run([...(voice ? ["-v", voice] : []), "-o", file, "--file-format=WAVE", "--data-format=LEI16@22050", "-f", "-"], sayText(input), o);
        const clip = Bun.file(file);
        if (clip.size === 0 || clip.size > SAY_AUDIO_MAX_BYTES) throw new TtsError("format", `this Mac's voice made ${clip.size} bytes of audio`);
        return new Uint8Array(await clip.arrayBuffer());
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    async lacks(lang) {
      const all = await voices({});
      return lang !== "" && all.length > 0 && !all.some((v) => v.lang === lang);
    },
  };
}

let system: MacVoice | null | undefined;
/** This machine's voice, one per process (its voice list is read once). */
export const systemMacVoice = (): MacVoice | null => (system === undefined ? (system = macVoice({ log: (line) => console.warn(line) })) : system);
