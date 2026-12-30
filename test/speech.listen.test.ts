import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanTranscript } from "../src/speech/speech.clean.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { audioFileName, type ListenDeps, SAY, transcribe } from "../src/speech/speech.listen.ts";
import type { Heard, HeardFail, UsageRow } from "../src/speech/speech.types.ts";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Audio to text by this computer; its engine is a stand-in.

useTempHome();
const SPOKEN = "tolong cek status deploy";
const AUDIO = new Uint8Array([79, 103, 103, 83, 1, 2, 3]);
let reply: { status: number; headers?: Record<string, string>; body?: unknown; hangs?: boolean };
let seen: { fields: Record<string, string>; fileName: string; auth: string | null }[];
let rows: UsageRow[];
let logs: string[];
let t: number;
let health: SpeechHealth;

const engine = (async (_url: string, init: RequestInit) => {
  const form = init.body as FormData;
  const fields = Object.fromEntries([...form.entries()].flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
  seen.push({ fields, fileName: (form.get("file") as File).name, auth: new Headers(init.headers).get("authorization") });
  if (reply.hangs) return new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)));
  return reply.status === 200 ? Response.json(reply.body ?? { text: ` ${SPOKEN} `, duration: 3.5 }) : new Response("nope", { status: reply.status, headers: reply.headers });
}) as unknown as typeof fetch;
const deps = (o: Partial<ListenDeps> = {}): ListenDeps => ({ lang: "id", health, fetch: engine, files: fakeFiles(), now: () => t, log: (l) => logs.push(l), usage: (r) => void rows.push(r), ...o });
const heard = (r: Heard | HeardFail) => r as Heard;
const failed = (r: Heard | HeardFail) => r as HeardFail;

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  reply = { status: 200 };
  [seen, rows, logs] = [[], [], []];
  t = Date.UTC(2026, 11, 21, 6, 0, 0);
  health = new SpeechHealth(() => t);
});
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

describe("transcribe", () => {
  test("the language and its model are asked for, no key is sent, and a free usage row is written", async () => {
    expect(await transcribe(AUDIO, "audio/ogg; codecs=opus", {}, deps())).toEqual({ text: SPOKEN, via: "local", seconds: 3.5, ms: 0, notice: null });
    expect(seen).toEqual([{ fileName: "voice.ogg", auth: null, fields: { model: "tinyasr-id-ms", language: "id", response_format: "verbose_json", temperature: "0" } }]);
    expect(rows).toEqual([{ at: new Date(t).toISOString(), role: "listen", id: "local", ok: true, seconds: 3.5, usd: 0, ms: 0, model: "tinyasr-id-ms" }]);
  });

  test("edge words go by default and stay with keepEdges", async () => {
    reply.body = { text: "Ya. Rilis Jumat. Oke.", duration: 30 };
    expect(heard(await transcribe(AUDIO, "audio/ogg", {}, deps())).text).toBe("Rilis Jumat.");
    expect(heard(await transcribe(AUDIO, "audio/ogg", {}, deps({ keepEdges: true }))).text).toBe("Ya. Rilis Jumat. Oke.");
  });

  test("a failure is one plain sentence and a row; the next recording is tried again, also while the page reads Down", async () => {
    reply = { status: 503 };
    for (let i = 0; i < 3; i++) expect(failed(await transcribe(AUDIO, "audio/ogg", {}, deps())).why).toBe("This computer could not listen just now; try again or type it.");
    expect(rows).toHaveLength(3);
    expect(rows[1]!.until).toBe(new Date(t + 300_000).toISOString());
    reply = { status: 200 };
    expect(heard(await transcribe(AUDIO, "audio/ogg", {}, deps())).via).toBe("local");
  });

  test("audio the engine can't read says so and pauses nothing", async () => {
    reply = { status: 400 };
    expect(failed(await transcribe(AUDIO, "audio/ogg", {}, deps())).why).toBe("The audio could not be read; try again or type it.");
    expect(health.view("local", "x").status).toBe("ready");
  });

  test("too slow has its own sentence, the one the conversation knows, so the talk listens on instead of ending", async () => {
    reply = { status: 200, hangs: true };
    expect(failed(await transcribe(AUDIO, "audio/ogg", {}, deps({ timeoutMs: 20 }))).why).toBe(SAY.slow);
    expect(rows).toMatchObject([{ ok: false, cls: "timeout" }]);
    expect(SAY.slow).toBe(CONV_SAY.slow);
  });

  test("a machine without the engine, or a language it can't hear: why, and nothing is asked", async () => {
    expect(failed(await transcribe(AUDIO, "audio/ogg", {}, deps({ lang: "fr" })))).toMatchObject({ cant: "language", why: expect.stringContaining("French") });
    process.env.CM_LOCAL_SPEECH = "off";
    expect(failed(await transcribe(AUDIO, "audio/ogg", {}, deps()))).toEqual({ why: SAY.cantHere, notice: null, cant: "machine" });
    expect([seen, rows]).toEqual([[], []]);
  });

  test("unreadable type, empty, too long or too big: a plain answer and no request", async () => {
    expect(failed(await transcribe(AUDIO, "image/png", {}, deps())).why).toBe(SAY.type);
    expect(failed(await transcribe(new Uint8Array(), "audio/ogg", {}, deps())).why).toBe(SAY.silence);
    expect(failed(await transcribe(AUDIO, "audio/ogg", { seconds: 601 }, deps())).why).toBe(SAY.big);
    expect(failed(await transcribe(new Uint8Array(20 * 1024 * 1024 + 1), "audio/ogg", {}, deps())).why).toBe(SAY.big);
    expect(seen).toHaveLength(0);
  });

  test("an invented silence phrase reads as no words", async () => {
    reply.body = { text: "Terima kasih telah menonton!" };
    expect(failed(await transcribe(AUDIO, "audio/ogg", { seconds: 2 }, deps())).why).toBe(SAY.silence);
    expect(rows[0]).toMatchObject({ ok: true, seconds: 2 });
  });

  test("every transcript is cleaned of edge words; a lone thanks in a short clip is no words, in a long one it stays", async () => {
    reply.body = { text: "*sateng*  Manager, jangan dengarkan.  Terima kasih.  Terima kasih." };
    expect(heard(await transcribe(AUDIO, "audio/ogg", { seconds: 3 }, deps())).text).toBe("Manager, jangan dengarkan.");
    reply.body = { text: "Terima kasih. Terima kasih." };
    expect(failed(await transcribe(AUDIO, "audio/ogg", { seconds: 0.5 }, deps())).why).toBe(SAY.silence);
    expect(heard(await transcribe(AUDIO, "audio/ogg", { seconds: 2 }, deps())).text).toBe("Terima kasih.");
  });

  test("logs and usage rows never hold the transcript", async () => {
    await transcribe(AUDIO, "audio/ogg", {}, deps());
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify([logs, rows])).not.toContain(SPOKEN);
  });
});

describe("helpers", () => {
  test("audio type to upload file name", () => {
    expect(["audio/webm;codecs=opus", "audio/ogg", "audio/opus", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/mpeg", "audio/wav", "AUDIO/WEBM"].map(audioFileName))
      .toEqual(["voice.webm", "voice.ogg", "voice.ogg", "voice.m4a", "voice.m4a", "voice.m4a", "voice.mp3", "voice.wav", "voice.webm"]);
    expect(audioFileName("audio/flac")).toBeNull();
  });
  test("silence filter", () => {
    for (const t of ["", "  ...  ", "Thanks for watching.", "terima kasih sudah menonton"]) expect(cleanTranscript(t)).toBe("");
    expect(cleanTranscript("terima kasih, lanjutkan")).not.toBe("");
  });
});
