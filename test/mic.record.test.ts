import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CONV_BUTTON_SAY } from "../src/web/components/conversation.button.tsx";
import { VoiceButton } from "../src/web/components/voice.button.tsx";
import { appendTranscript, fmtClock, keepStream, MIC_MAX_MS, MIC_SAY, micError, micNote, micUnavailable, needsKey, pickMime, sendAudio, stopDue, TRANSCRIBE_PATH, watchLevel } from "../src/web/lib/mic.record.ts";
import { currentLang, setCurrentLang } from "../src/lang/lang.ts";
import { secureHint } from "../src/web/lib/secure.context.ts";
/** The SpeechView fields these readiness tests don't look at. */
const VIEW_REST = { auto: true, saved: { listen: [], speak: [] }, last: { listen: null, speak: null }, monthUsd: 0 };

test("format pick: webm/opus first, mp4 for Safari, empty when nothing is known", () => {
  expect(pickMime(() => true)).toBe("audio/webm;codecs=opus");
  expect(pickMime((t) => t === "audio/mp4")).toBe("audio/mp4");
  expect(pickMime(() => false)).toBe("");
});

test("a transcript is appended after the typed text, one space between, never replacing it", () => {
  expect(appendTranscript("", " hello there ")).toBe("hello there");
  expect(appendTranscript("Fix the", "login page")).toBe("Fix the login page");
  expect(appendTranscript("Line one\n", "line two")).toBe("Line one\nline two");
  expect(appendTranscript("keep me", "   ")).toBe("keep me");
});

test("a mic granted after the composer left is stopped at once and never records", () => {
  const stopped: string[] = [];
  const stream = { getTracks: () => ["a", "b"].map((n) => ({ stop: () => stopped.push(n) })) } as unknown as MediaStream;
  expect(keepStream(stream, () => true)).toBe(false);
  expect(stopped).toEqual(["a", "b"]);
  stopped.length = 0;
  expect(keepStream(stream, () => false)).toBe(true);
  expect(stopped).toEqual([]);
});

test("the timer reads m:ss and the cap is five minutes", () => {
  expect(fmtClock(0)).toBe("0:00");
  expect(fmtClock(65_400)).toBe("1:05");
  expect(fmtClock(MIC_MAX_MS)).toBe("5:00");
});

test("a blocked or missing microphone is explained in plain words", () => {
  expect(micError({ name: "NotAllowedError" })).toBe(MIC_SAY.blocked);
  expect(micError({ name: "NotFoundError" })).toBe(MIC_SAY.none);
  expect(micError(new Error("x"))).toBe(MIC_SAY.failed);
});

test("what a held key gets to read is there in both languages", () => {
  expect([micNote(MIC_SAY.notOpen), micNote(MIC_SAY.heldShort)]).toEqual(["The microphone was not open yet. Press the key again.", "That was too short. Hold the key while you talk."]);
  const before = currentLang();
  setCurrentLang("id");
  try {
    expect([micNote(MIC_SAY.notOpen), micNote(MIC_SAY.heldShort)]).toEqual(["Mikrofon belum siap. Tekan tombolnya lagi.", "Terlalu pendek. Tahan tombolnya sambil bicara."]);
  } finally { setCurrentLang(before); }
});

test("on plain http a refused mic names the secure address instead of saying it is blocked", () => {
  const env = { isSecureContext: false, location: { hostname: "192.168.1.20", port: "5757" } };
  const line = secureHint("mic", env)!;
  for (const name of ["NotAllowedError", "SecurityError"]) {
    const got = micError({ name }, env);
    expect(got).toBe(line);
    expect(got).toContain("On the computer that runs claude-manager open http://127.0.0.1:5757;");
    expect(got).not.toContain("Allow it in the address bar");
    expect(got).not.toContain("192.168.1.20");
  }
  expect(micError({ name: "NotFoundError" }, env)).toBe(MIC_SAY.none);
  expect(micUnavailable(env)).toBe(line);
  expect(micUnavailable({ isSecureContext: true })).toBe(MIC_SAY.unsupported);
  expect(micError({ name: "NotAllowedError" }, { isSecureContext: true })).toBe(MIC_SAY.blocked);
});

test("upload sends the raw clip with the token, audio type and length, and returns the text", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fake = (async (url: string, init: RequestInit) => { seen = { url, init }; return Response.json({ text: "hello", via: "openai", seconds: 2, ms: 10, notice: null }); }) as unknown as typeof fetch;
  const out = await sendAudio(new Blob([new Uint8Array([1, 2])], { type: "audio/webm;codecs=opus" }), 2.04, "tok", fake);
  expect(out).toEqual({ text: "hello", notice: null, via: "openai", ms: 10 }); // who heard it and how fast are kept for Try the mic
  const headers = seen!.init.headers as Record<string, string>;
  expect(seen!.url).toBe(TRANSCRIBE_PATH);
  expect(headers["X-CM-Token"]).toBe("tok");
  expect(headers["Content-Type"]).toBe("audio/webm");
  expect(headers["x-audio-seconds"]).toBe("2");
});

test("an answer without via or ms leaves them out; a bad ms is dropped", async () => {
  const plain = (async () => Response.json({ text: "hi", notice: null })) as unknown as typeof fetch;
  expect(await sendAudio(new Blob([]), 1, "t", plain)).toStrictEqual({ text: "hi", notice: null });
  const odd = (async () => Response.json({ text: "hi", notice: null, via: "openrouter", ms: "fast" })) as unknown as typeof fetch;
  expect(await sendAudio(new Blob([]), 1, "t", odd)).toStrictEqual({ text: "hi", notice: null, via: "openrouter" });
});

test("a try goes to its own url and keeps the provider (id), model and cost it answers", async () => {
  let url = "";
  const fake = (async (u: string) => { url = u; return Response.json({ text: "halo", id: "openai", model: "whisper-large-v3", ms: 5, seconds: 3, usd: null }); }) as unknown as typeof fetch;
  const out = await sendAudio(new Blob([new Uint8Array([1])], { type: "audio/webm" }), 3, "t", fake, "/api/speech/try/listen?id=openai&model=whisper-large-v3");
  expect(url).toBe("/api/speech/try/listen?id=openai&model=whisper-large-v3");
  expect(out).toStrictEqual({ text: "halo", notice: null, via: "openai", ms: 5, model: "whisper-large-v3", usd: null });
});

test("maxMs stops a recording sooner; it never runs past MIC_MAX_MS", () => {
  expect(stopDue(0, 2999, 3000)).toBe(false);
  expect(stopDue(0, 3000, 3000)).toBe(true);
  expect(stopDue(0, MIC_MAX_MS - 1)).toBe(false);
  expect(stopDue(0, MIC_MAX_MS)).toBe(true);
  expect(stopDue(0, MIC_MAX_MS, MIC_MAX_MS * 2)).toBe(true);
});

test("a 422 gives its plain error and notice; the no-key line points to Settings", async () => {
  const why = "To use voice, add an OpenAI or OpenRouter key in Settings › Speech providers.";
  const fake = (async () => Response.json({ error: why, notice: why }, { status: 422 })) as unknown as typeof fetch;
  const out = await sendAudio(new Blob([new Uint8Array([1])], { type: "audio/mp4" }), 1, "t", fake);
  expect(out).toEqual({ error: why, notice: why });
  expect(needsKey(why)).toBe(true);
  expect(needsKey("Didn't catch any words.")).toBe(false);
});

test("a 422 carries its code; the code decides the key hint, the text only when the code is missing", async () => {
  const fake = (async () => Response.json({ error: "No key.", notice: "No key.", code: "no-key" }, { status: 422 })) as unknown as typeof fetch;
  const out = await sendAudio(new Blob([new Uint8Array([1])], { type: "audio/mp4" }), 1, "t", fake);
  expect(out).toEqual({ error: "No key.", notice: "No key.", code: "no-key" });
  expect(needsKey("No key.", "no-key")).toBe(true);
  expect(needsKey("Add one in Settings › Speech providers.", "rate")).toBe(false);
  expect(needsKey("Add one in Settings › Speech providers.", null)).toBe(true);
});

test("a failed request or a non-JSON answer still gives a plain error", async () => {
  const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  expect(await sendAudio(new Blob([]), 1, "t", down)).toEqual({ error: MIC_SAY.network, notice: null });
  const html = (async () => new Response("<html>", { status: 502 })) as unknown as typeof fetch;
  expect(await sendAudio(new Blob([]), 1, "t", html)).toEqual({ error: "Writing it down failed (502).", notice: null });
});

test("speechReady reads both roles; a conversation says what doesn't work here and links Settings › Voice", async () => {
  const { speechReady, resetListenCheck } = await import("../src/web/lib/speech.client.ts");
  const { missingKeys, hostWhy } = await import("../src/web/lib/conversation.loop.ts");
  resetListenCheck();
  expect(await speechReady(async () => ({ ...VIEW_REST, providers: [], listenReady: true, speakReady: false }))).toEqual({ listen: true, speak: false });
  resetListenCheck();
  const { CONV_SAY } = await import("../src/web/lib/conversation.vad.ts");
  const href = "#/settings/voice";
  expect(missingKeys({ listen: true, speak: false })).toEqual({ text: CONV_SAY.noSpeakKey, href });
  expect(missingKeys({ listen: false, speak: true })).toEqual({ text: CONV_SAY.noListenKey, href });
  expect(missingKeys({ listen: false, speak: false })).toEqual({ text: CONV_SAY.noKeys, href });
  for (const say of [CONV_SAY.noSpeakKey, CONV_SAY.noListenKey, CONV_SAY.noKeys]) expect(say).not.toMatch(/\bkey\b|openai|openrouter|speech server/i);
  expect(missingKeys({ listen: true, speak: true })).toBeNull();
  expect(hostWhy("The speech server address can't be used; fix it under Speech server")).toBe("Spoken replies can't start: the speech server address can't be used; fix it under Speech server.");
});

test("listenReady: asks once, caches briefly, asks again after the TTL, and says yes when it cannot check", async () => {
  const { listenReady, resetListenCheck, LISTEN_CHECK_TTL_MS } = await import("../src/web/lib/speech.client.ts");
  resetListenCheck();
  let calls = 0;
  let t = 1000;
  const load = (ready: boolean) => async () => { calls++; return { ...VIEW_REST, providers: [], listenReady: ready, speakReady: true }; };
  expect(await listenReady(load(false), () => t)).toBe(false);
  expect(await listenReady(load(true), () => t + 1)).toBe(false); // cached
  expect(calls).toBe(1);
  t += LISTEN_CHECK_TTL_MS + 1;
  expect(await listenReady(load(true), () => t)).toBe(true);
  resetListenCheck();
  expect(await listenReady(async () => { throw new Error("offline"); }, () => t)).toBe(true); // the 422 stays the backstop
  expect(needsKey(MIC_SAY.noKey, "no-key")).toBe(true);
  expect(needsKey(MIC_SAY.noKey)).toBe(true);
  expect(MIC_SAY.noKey).toContain("Settings › Voice");
  expect(MIC_SAY.noKey).not.toContain("Speech providers");
  resetListenCheck();
});

/** The part to send of a clip that was read at `at` (ms after its start) and heard nothing at those moments. */
function readsAt(at: number[], clipMs: number, hidden: (ms: number) => boolean = () => true) {
  const realNow = Date.now, realInterval = globalThis.setInterval;
  const realDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  let ms0 = 0;
  Object.defineProperty(globalThis, "document", { configurable: true, value: { get visibilityState() { return hidden(ms0) ? "hidden" : "visible"; } } });
  let now = 1000, read: () => void = () => {};
  Date.now = () => now;
  globalThis.setInterval = ((fn: () => void) => { read = fn; return 0; }) as unknown as typeof setInterval;
  try {
    const ctx = { state: "running", createAnalyser: () => ({ fftSize: 0, getFloatTimeDomainData() {} }), createMediaStreamSource: () => ({ connect() {} }), close: async () => {} };
    const level = watchLevel(ctx as unknown as AudioContext, {} as MediaStream, now, () => {});
    for (const ms of at) { ms0 = ms; now = 1000 + ms; read(); }
    ms0 = clipMs;
    const speech = level.speech(clipMs);
    level.close();
    return speech;
  } finally {
    Date.now = realNow;
    globalThis.setInterval = realInterval;
    if (realDocument) Object.defineProperty(globalThis, "document", realDocument);
    else delete (globalThis as { document?: unknown }).document;
  }
}

test("a page in front that was busy for a moment still sends only its speech", () => {
  const visible = () => false;
  expect(readsAt([1000, 2000, 3000], 3000, visible)).toEqual([]);
  expect(readsAt([50, 100], 1500, visible)).toEqual([]); // the end of the clip too
  expect(readsAt([50, 1100], 1120, (ms) => ms === 50)).toBeUndefined(); // hidden as the gap began
  expect(readsAt([50, 1100], 1120, (ms) => ms === 1100)).toBeUndefined(); // hidden as it ended
  expect(readsAt([50], 1500, (ms) => ms === 1500)).toBeUndefined(); // hidden only at the end of the clip
});

test("a clip read only now and then is sent whole; one read all along is cut to its speech", () => {
  const every = (step: number, until: number) => Array.from({ length: until / step }, (_, i) => (i + 1) * step);
  expect(readsAt(every(50, 3000), 3000)).toEqual([]); // no speech in it: never sent, as before
  expect(readsAt(every(300, 3000), 3000)).toEqual([]);
  expect(readsAt(every(1000, 3000), 3000)).toBeUndefined();
  expect(readsAt([50, 100, 1100, 1150], 1180)).toBeUndefined(); // one gap is enough
  expect(readsAt([900], 950)).toBeUndefined(); // a short clip with one late reading
  expect(readsAt([50, 100], 1500)).toBeUndefined(); // the readings stopped before the clip did
});

test("the voice button starts off, dictates on a click, and says what a conversation does", () => {
  const html = renderToStaticMarkup(createElement(VoiceButton, { managerId: "m-1", canConverse: true, canSwitch: true, working: false, send: () => undefined, onText: () => undefined }));  expect(html).toContain('aria-label="Conversation"');
  expect(html).toContain('aria-label="Talk"');
  expect(html).not.toContain(" title="); // each button has one tooltip, not the browser's as well
  expect(html).toContain('aria-pressed="false"');
  expect(html).toContain("max-sm:h-11 max-sm:min-w-11"); // 44 px on phones
  expect(html.match(/<button[^>]*focus-visible:ring-\[3px\]/g)).toHaveLength(5); // a visible focus ring on mic, conversation, the call, read-aloud and the phone's arrow
  expect(html).not.toContain('role="status"'); // no state label while off
  expect(html).not.toMatch(/aria-label="Talk"[^>]*disabled/);
  expect(CONV_BUTTON_SAY("en").tip).toContain("Esc ends it");
});
