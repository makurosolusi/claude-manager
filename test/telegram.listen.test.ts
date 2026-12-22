import { afterEach, describe, expect, test } from "bun:test";
import { AUDIO_MAX_BYTES } from "../src/speech/speech.listen.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { listenVoice, SAY_VOICE, voiceOnWords, type Transcribe } from "../src/telegram/telegram.listen.ts";
import type { TgApi, TgMessage } from "../src/telegram/telegram.types.ts";
import { plainLang } from "../src/voice/voice.plain.ts";
import { voiceSwitch } from "../src/voice/voice.words.ts";

const TOKEN = "123456:listen-test-token"; // test-only
const voiceMsg = (voice: Partial<NonNullable<TgMessage["voice"]>> = {}): TgMessage => ({
  message_id: 5, chat: { id: 42, type: "private" }, date: 1, voice: { file_id: "f1", duration: 4, ...voice },
});

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => (server?.stop(true), (server = undefined)));

/** A Bot API stand-in: getFile answers `voice/f1.oga`, the file is `bytes` long; every method name is kept. */
function serve(bytes: number, calls: string[]): string {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      calls.push(path.replace(TOKEN, "<token>"));
      if (path === `/bot${TOKEN}/getFile`) return Response.json({ ok: true, result: { file_id: "f1", file_path: "voice/f1.oga" } });
      if (path === `/file/bot${TOKEN}/voice/f1.oga`) return new Response(new Uint8Array(bytes).fill(7));
      return Response.json({ ok: true, result: true });
    },
  });
  return `http://127.0.0.1:${server.port}`;
}

function hearing(answer: Awaited<ReturnType<Transcribe>> = { text: "halo dunia", via: "openai", seconds: 4, ms: 10, notice: null }) {
  const got: { size: number; mime: string; seconds?: number }[] = [];
  const transcribe: Transcribe = async (audio, mime, hint) => (got.push({ size: audio.length, mime, seconds: hint.seconds }), answer);
  return { got, transcribe };
}

describe("listenVoice", () => {
  test("downloads the note into memory and hands it over as ogg with its length", async () => {
    const calls: string[] = [];
    const api = createTgApi(TOKEN, serve(16, calls));
    const h = hearing();
    const r = await listenVoice(voiceMsg(), { api: () => api, transcribe: h.transcribe, log: () => undefined });
    expect(r).toEqual({ text: "halo dunia", notice: null });
    expect(h.got).toEqual([{ size: 16, mime: "audio/ogg", seconds: 4 }]);
    expect(calls).toContain("/bot<token>/getFile");
    expect(calls).toContain("/file/bot<token>/voice/f1.oga");
  });

  test("a note over 10 minutes is refused before any download", async () => {
    const calls: string[] = [];
    const h = hearing();
    const r = await listenVoice(voiceMsg({ duration: 14 * 60 - 5 }), { api: () => createTgApi(TOKEN, serve(1, calls)), transcribe: h.transcribe, log: () => undefined });
    expect(r).toEqual({ why: "Voice notes up to 10 minutes are read; this one is 14 minutes. Send it in parts or type it." });
    expect([calls, h.got]).toEqual([[], []]);
  });

  test("a note Telegram says is over the cap is refused before any download", async () => {
    const calls: string[] = [];
    const h = hearing();
    const r = await listenVoice(voiceMsg({ file_size: AUDIO_MAX_BYTES + 1 }), { api: () => createTgApi(TOKEN, serve(1, calls)), transcribe: h.transcribe, log: () => undefined });
    expect(r).toEqual({ why: SAY_VOICE.big });
    expect(calls).toEqual([]);
  });

  test("a download past the cap stops; the log names the note, never the token", async () => {
    const logs: string[] = [];
    const real = createTgApi(TOKEN, serve(64, []));
    const api: TgApi = { call: real.call, file: (path, _max, ms) => real.file!(path, 32, ms) }; // the cap shrunk so the test stays small
    const h = hearing();
    const r = await listenVoice(voiceMsg(), { api: () => api, transcribe: h.transcribe, log: (l) => void logs.push(l) });
    expect(r).toEqual({ why: SAY_VOICE.fetch });
    expect(h.got).toEqual([]);
    expect(logs.join("\n")).toContain("voice note 5 not downloaded: telegram file: larger than 32 bytes");
    expect(logs.join("\n")).not.toContain(TOKEN.split(":")[1]!);
  });

  test("a client without downloads, or no client, gives a plain line", async () => {
    const h = hearing();
    for (const api of [null, { call: async <T,>() => true as T }]) {
      expect(await listenVoice(voiceMsg(), { api: () => api, transcribe: h.transcribe, log: () => undefined })).toEqual({ why: SAY_VOICE.fetch });
    }
  });

  test("no transcript: its reason, with a different notice on the next line", async () => {
    const api = createTgApi(TOKEN, serve(4, []));
    const run = (answer: Awaited<ReturnType<Transcribe>>) => listenVoice(voiceMsg(), { api: () => api, transcribe: hearing(answer).transcribe, log: () => undefined });
    expect(await run({ why: "add a key", notice: "add a key" })).toEqual({ why: "add a key" });
    expect(await run({ why: "busy", notice: "OpenAI is down" })).toEqual({ why: "busy\nOpenAI is down" });
  });
});

describe("voiceOnWords", () => {
  test("stands for a voice-mode switch in the language he spoke", () => {
    for (const spoken of ["tolong cek yang tadi", "please check the build"]) {
      const words = voiceOnWords(spoken);
      expect(voiceSwitch(words)).toBe("on");
      expect(plainLang(words)).toBe(plainLang(spoken));
    }
  });
});
