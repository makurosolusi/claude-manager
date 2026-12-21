import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { NO_KEY } from "../src/speech/speech.catalog.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { audioFileName, isSilence, SAY, transcribe, type ListenDeps } from "../src/speech/speech.listen.ts";
import type { Heard, HeardFail, SpeechProviderId, UsageRow } from "../src/speech/speech.types.ts";
import { LISTEN_MS_PER_AUDIO_S, LISTEN_TIMEOUT_MIN_MS, listenTimeoutMs, SPEECH_TIMEOUT_MS } from "../src/speech/speech.http.ts";
import { CONV_SAY } from "../src/web/lib/conversation.vad.ts";

const KEYS: Record<SpeechProviderId, string> = { server: "", groq: "gsk-groq-secret-1", openrouter: "sk-or-secret-2" };
const SPOKEN = "tolong cek status deploy";
type Reply = { status: number; headers?: Record<string, string>; body?: unknown; delayMs?: number };
const reply: Record<"groq" | "or", Reply> = { groq: { status: 200 }, or: { status: 200 } };
const seen: { who: string; auth: string | null; fields: Record<string, string>; fileName: string | null; fileType: string | null }[] = [];

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/or/audio/transcriptions/models") return Response.json({ data: [{ id: "openai/whisper-large-v3" }, { id: "openai/whisper-large-v3-turbo" }] });
    const who = path.startsWith("/groq/") ? "groq" : "or";
    const form = await req.formData();
    const file = form.get("file") as File | null;
    const fields: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (typeof v === "string") fields[k] = v;
    seen.push({ who, auth: req.headers.get("authorization"), fields, fileName: file?.name ?? null, fileType: file?.type ?? null });
    const r = reply[who];
    if (r.delayMs) await Bun.sleep(r.delayMs);
    if (r.status !== 200) return new Response("nope", { status: r.status, headers: r.headers });
    return Response.json(r.body ?? { text: ` ${SPOKEN} `, duration: 3.5, ...(who === "or" ? { usage: { cost: 0.0002 } } : {}) });
  },
});
afterAll(() => server.stop(true));

const AUDIO = new Uint8Array([79, 103, 103, 83, 1, 2, 3]);
let rows: UsageRow[];
let logs: string[];
let notices: (string | null)[];
let t: number;
let health: SpeechHealth;
const deps = (o: Partial<ListenDeps> = {}): ListenDeps => ({
  order: ["groq", "openrouter"], key: (id) => KEYS[id] || null, lang: "id", health,
  base: { groq: `http://127.0.0.1:${server.port}/groq`, openrouter: `http://127.0.0.1:${server.port}/or` },
  now: () => t, log: (l) => logs.push(l), usage: (r) => void rows.push(r), onNotice: (n) => notices.push(n), ...o,
});
const heard = (r: Heard | HeardFail) => r as Heard;
const failed = (r: Heard | HeardFail) => r as HeardFail;

beforeEach(() => {
  reply.groq = { status: 200 };
  reply.or = { status: 200 };
  seen.length = 0;
  rows = [];
  logs = [];
  notices = [];
  t = Date.UTC(2026, 11, 21, 6, 0, 0);
  health = new SpeechHealth(() => t);
});

describe("transcribe", () => {
  test("Groq answers first: OpenAI-style multipart with the key, language and verbose json; usage priced from the catalog", async () => {
    const r = heard(await transcribe(AUDIO, "audio/ogg; codecs=opus", {}, deps()));
    expect(r).toMatchObject({ text: SPOKEN, via: "groq", seconds: 3.5, notice: null });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ who: "groq", auth: `Bearer ${KEYS.groq}`, fileName: "voice.ogg", fields: { model: "whisper-large-v3-turbo", language: "id", response_format: "verbose_json", temperature: "0" } });
    expect(rows).toEqual([{ at: new Date(t).toISOString(), role: "listen", id: "groq", ok: true, seconds: 3.5, usd: (10 / 3600) * 0.04, ms: 0, model: "whisper-large-v3-turbo" }]); // the test clock stands still
  });

  test("429 with retry-after moves to OpenRouter, shows one notice, and skips Groq until it recovers", async () => {
    reply.groq = { status: 429, headers: { "retry-after": "3600" } };
    const r = heard(await transcribe(AUDIO, "audio/webm", {}, deps()));
    expect(r.via).toBe("openrouter");
    expect(r.notice).toContain("Listening now uses OpenRouter: Groq's free limit is used up until");
    expect(notices).toEqual([r.notice]);
    expect(seen.map((s) => s.who)).toEqual(["groq", "or"]);
    expect(seen[1]!.fields.model).toBe("openai/whisper-large-v3-turbo");
    expect(rows.map((x) => [x.id, x.ok, x.cls, x.fallback])).toEqual([["groq", false, "rate", undefined], ["openrouter", true, undefined, true]]);
    expect(rows[0]!.until).toBe(new Date(t + 3600_000).toISOString());
    expect(rows[1]!.usd).toBe(0.0002);

    seen.length = 0;
    const again = heard(await transcribe(AUDIO, "audio/webm", {}, deps()));
    expect(again.notice).toBeNull(); // shown once
    expect(seen.map((s) => s.who)).toEqual(["or"]);

    t += 3601_000;
    reply.groq = { status: 200 };
    seen.length = 0;
    expect(heard(await transcribe(AUDIO, "audio/webm", {}, deps())).via).toBe("groq");
    expect(notices.at(-1)).toBeNull(); // withdrawn on recovery
  });

  test("401 is refused until the key changes", async () => {
    reply.groq = { status: 401 };
    const r = heard(await transcribe(AUDIO, "audio/ogg", {}, deps()));
    expect(r.via).toBe("openrouter");
    expect(r.notice).toBe("Groq refused its key. Paste a new one in Settings › Speech providers. Listening uses OpenRouter meanwhile.");
    seen.length = 0;
    await transcribe(AUDIO, "audio/ogg", {}, deps());
    expect(seen.map((s) => s.who)).toEqual(["or"]);
    reply.groq = { status: 200 };
    seen.length = 0;
    const fresh = heard(await transcribe(AUDIO, "audio/ogg", {}, deps({ key: (id) => (id === "groq" ? "gsk-new-key" : KEYS[id] || null) })));
    expect(fresh.via).toBe("groq");
  });

  test("a 400 tries the next provider once, not the whole list", async () => {
    reply.groq = { status: 400 };
    reply.or = { status: 415 };
    const r = failed(await transcribe(AUDIO, "audio/ogg", {}, deps({ order: ["groq", "openrouter", "groq"] })));
    expect(r.why).toBe("The audio could not be read; try again or type it.");
    expect(seen.map((s) => s.who)).toEqual(["groq", "or"]);
    expect(health.view("groq", "x").status).toBe("ready"); // no cooldown for input
  });

  test("server errors move on; the second in a row cools down 5 minutes", async () => {
    reply.groq = { status: 503 };
    expect(heard(await transcribe(AUDIO, "audio/ogg", {}, deps())).via).toBe("openrouter");
    expect(rows[0]!.until).toBeUndefined();
    await transcribe(AUDIO, "audio/ogg", {}, deps());
    expect(rows[2]!.until).toBe(new Date(t + 300_000).toISOString());
  });

  test("a provider too slow moves on to the next; all too slow says the service is slow (T-877)", async () => {
    reply.groq = { status: 200, delayMs: 300 };
    const r = heard(await transcribe(AUDIO, "audio/ogg", {}, deps({ timeoutMs: 50 })));
    expect(r).toMatchObject({ text: SPOKEN, via: "openrouter" });
    expect(rows.map((x) => [x.id, x.ok, x.cls ?? null])).toEqual([["groq", false, "timeout"], ["openrouter", true, null]]);
    reply.or = { status: 200, delayMs: 300 };
    t += 10 * 60_000; // past any cooldown: both are tried again
    const f = failed(await transcribe(AUDIO, "audio/ogg", {}, deps({ timeoutMs: 50 })));
    expect(f.why).toBe(SAY.slow);
  });

  test("the timeout follows the clip: a short turn gives up after 15 s, a long voice note waits up to 60 s, unknown waits 60 s", () => {
    expect(listenTimeoutMs(0)).toBe(LISTEN_TIMEOUT_MIN_MS);
    expect(LISTEN_TIMEOUT_MIN_MS).toBe(15_000);
    expect(listenTimeoutMs(6)).toBe(15_000 + 6 * LISTEN_MS_PER_AUDIO_S);
    expect(listenTimeoutMs(600)).toBe(SPEECH_TIMEOUT_MS);
    expect(listenTimeoutMs(undefined)).toBe(SPEECH_TIMEOUT_MS);
    expect(SPEECH_TIMEOUT_MS).toBe(60_000);
  });

  test("the slow-service line matches the conversation's, so the talk listens on instead of ending", () => {
    expect(SAY.slow).toBe(CONV_SAY.slow);
  });

  test("no key anywhere: a plain line pointing to Settings, and no request", async () => {
    const r = failed(await transcribe(AUDIO, "audio/ogg", {}, deps({ key: () => null })));
    expect(r.why).toBe("To use voice, add a free Groq key in Settings › Speech providers.");
    expect(seen).toHaveLength(0);
  });

  test("unreadable type, too long or too big: a plain answer and no request", async () => {
    expect(failed(await transcribe(AUDIO, "image/png", {}, deps())).why).toBe(SAY.type);
    expect(failed(await transcribe(AUDIO, "audio/ogg", { seconds: 601 }, deps())).why).toBe(SAY.big);
    expect(failed(await transcribe(new Uint8Array(20 * 1024 * 1024 + 1), "audio/ogg", {}, deps())).why).toBe(SAY.big);
    expect(seen).toHaveLength(0);
  });

  test("an invented silence phrase reads as no words", async () => {
    reply.groq = { status: 200, body: { text: "Terima kasih telah menonton!" } };
    expect(failed(await transcribe(AUDIO, "audio/ogg", { seconds: 2 }, deps())).why).toBe(SAY.silence);
    expect(rows[0]).toMatchObject({ ok: true, seconds: 2 }); // still billed
  });

  test("every transcript is cleaned of edge words; a lone thanks in a short clip is no words, in a long one it stays", async () => {
    reply.groq = { status: 200, body: { text: "*sateng*  Manager, jangan dengarkan.  Terima kasih.  Terima kasih." } };
    expect(heard(await transcribe(AUDIO, "audio/ogg", { seconds: 3 }, deps())).text).toBe("Manager, jangan dengarkan.");
    reply.groq = { status: 200, body: { text: "Terima kasih. Terima kasih." } };
    expect(failed(await transcribe(AUDIO, "audio/ogg", { seconds: 0.5 }, deps())).why).toBe(SAY.silence);
    expect(heard(await transcribe(AUDIO, "audio/ogg", { seconds: 2 }, deps())).text).toBe("Terima kasih.");
  });

  test("logs and usage rows never hold the transcript or a key", async () => {
    reply.groq = { status: 500 };
    await transcribe(AUDIO, "audio/ogg", {}, deps());
    const all = JSON.stringify([logs, rows]);
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [SPOKEN, KEYS.groq, KEYS.openrouter]) expect(all).not.toContain(secret);
  });

  test("model(): its model is sent and priced when the provider reports no cost; null skips the provider", async () => {
    const model: ListenDeps["model"] = async (id) => (id === "groq" ? null : { model: "openai/whisper-1", price: { usd: 0.36, unit: "audio-hour" } });
    reply.or = { status: 200, body: { text: SPOKEN, duration: 10 } };
    const r = heard(await transcribe(AUDIO, "audio/ogg", {}, deps({ model })));
    expect(r.via).toBe("openrouter");
    expect(seen.map((s) => [s.who, s.fields.model])).toEqual([["or", "openai/whisper-1"]]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "openrouter", model: "openai/whisper-1", seconds: 10 });
    expect(rows[0]!.usd).toBeCloseTo(0.001);
    expect(logs).toContain("speech: listen groq has no model; skipped");
  });

  test("a NO_KEY key (Custom with no key needed) sends no Authorization header", async () => {
    await transcribe(AUDIO, "audio/ogg", {}, deps({ order: ["groq"], key: () => NO_KEY }));
    expect(seen.map((s) => s.auth)).toEqual([null]);
  });

  test("a non-local address is refused under test, so no real provider is called", async () => {
    const r = failed(await transcribe(AUDIO, "audio/ogg", {}, deps({ base: {} })));
    expect(r.why).toBe("Listening is not answering right now; try again or type it.");
    expect(rows.every((x) => x.cls === "network")).toBe(true);
  });
});

describe("helpers", () => {
  test("audio type to upload file name", () => {
    expect(["audio/webm;codecs=opus", "audio/ogg", "audio/opus", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/mpeg", "audio/wav", "AUDIO/WEBM"].map(audioFileName))
      .toEqual(["voice.webm", "voice.ogg", "voice.ogg", "voice.m4a", "voice.m4a", "voice.m4a", "voice.mp3", "voice.wav", "voice.webm"]);
    expect(audioFileName("audio/flac")).toBeNull();
  });
  test("silence filter", () => {
    expect(["", "  ...  ", "Thanks for watching.", "terima kasih sudah menonton"].every(isSilence)).toBe(true);
    expect(isSilence("terima kasih, lanjutkan")).toBe(false);
  });
});
