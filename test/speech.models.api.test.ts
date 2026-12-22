import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeSpeechModelsModule, TRY_AUDIO_MAX_BYTES, TRY_GAP_MS } from "../src/server/speech.models.api.ts";
import { accessPrint } from "../src/speech/speech.address.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { resetModelCache } from "../src/speech/speech.models.fetch.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { useTempHome } from "./test.home.ts";

// T-779 group B: GET models, PUT choice/custom and the Try routes, against a fake provider. Nothing leaves this machine.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const OPENAI_KEY = "g".repeat(24); // test-only
const BAD_KEY = "b".repeat(24); // test-only
const OPENAI_MODELS = await Bun.file(`${import.meta.dir}/fixtures/speech/openai.models.json`).json();
const OR_SPEECH = await Bun.file(`${import.meta.dir}/fixtures/speech/or.speech.json`).json();
const OR_PRICED_SPEECH = await Bun.file(`${import.meta.dir}/fixtures/speech/or.priced.speech.json`).json();
const OR_KEY = "o".repeat(24); // test-only
const WAV =new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);

let db: Database;
let vault: Map<string, string>;
let cfg: Config;
let rows: UsageRow[];
let writes: [string, unknown][];
let clock: number;
let health: SpeechHealth;
let seen: { path: string; model?: unknown; voice?: unknown; lang?: unknown }[];
/** The bodies of the speaking calls. */
let spoken: object[];
let mod: ReturnType<typeof makeSpeechModelsModule>;
let fake: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  fake = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if ((req.headers.get("authorization") ?? "").endsWith(BAD_KEY)) return new Response("no", { status: 401 });
      if (path === "/audio/speech/models") return Response.json(OR_SPEECH);
      if (path === "/tts/models") return Response.json({ data: [{ id: "supertonic-3" }] }); // a TTS-only server: no listening models
      if (path === "/models") return Response.json(new URL(req.url).search.includes("output_modalities=speech") ? OR_PRICED_SPEECH : OPENAI_MODELS);
      if (path === "/audio/transcriptions") {
        const f = await req.formData();
        const lang = f.get("language") ?? f.get("languages[]");
        seen.push({ path, model: f.get("model"), ...(lang ? { lang } : {}) });
        return Response.json({ text: "halo dunia", duration: 3 });
      }
      if (path === "/audio/speech") {
        const b = (await req.json()) as { model: unknown; voice: unknown };
        seen.push({ path, model: b.model, voice: b.voice });
        spoken.push(b);
        return new Response(WAV, { headers: { "content-type": "audio/wav" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
});
afterAll(() => fake.stop(true));

beforeEach(() => {
  resetModelCache();
  db = openDb();
  vault = new Map();
  cfg = { ownerLanguage: "English" } as Config;
  rows = [];
  writes = [];
  seen = [];
  spoken = [];
  clock = 1_000_000;
  health = new SpeechHealth();
  const base = `http://127.0.0.1:${fake.port}`;
  mod = makeSpeechModelsModule({
    vault: { read: async (n) => vault.get(n) ?? null, put: async (n, v) => void vault.set(n, v), remove: async (n) => vault.delete(n) },
    config: async () => cfg,
    write: async (key, value) => void writes.push([key, value]),
    rows: async () => rows,
    usage: async (r) => void rows.push(r),
    health,
    base: { openai: base, openrouter: base },
    now: () => clock,
  });
});
afterEach(() => db.close());

interface SendOpts { agent?: boolean; headers?: Record<string, string> }
async function send(method: string, path: string, body?: BodyInit | null, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers }, body: body ?? null,
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await mod.write(req, db, new URL(req.url).pathname, { readOnly: false, token: SESSION }, PORT);
  return res;
}
const json = async (method: string, path: string, body: unknown, o?: SendOpts) => {
  const res = await send(method, path, JSON.stringify(body), o);
  return { status: res.status, body: (await res.json()) as any };
};
async function models(role: string, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}/api/speech/models?role=${role}`, { headers: { "x-cm-token": SESSION, ...o.headers } });
  if (o.agent) markActor(req, "manager:abc");
  const res = (await mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!;
  return { status: res.status, body: (await res.json()) as any };
}
function watched(): { body: ReadableStream<Uint8Array>; read: () => boolean } {
  let pulled = false;
  return { body: new ReadableStream({ pull(c) { pulled = true; c.enqueue(new Uint8Array([1, 2, 3])); c.close(); } }, { highWaterMark: 0 }), read: () => pulled };
}
const audio = { headers: { "content-type": "audio/webm" } };
const LISTEN = "/api/speech/try/listen?id=openai&model=gpt-transcribe";

describe("who may call", () => {
  test("an agent gets 409 and another machine 403, before any body is read", async () => {
    for (const path of [LISTEN, "/api/speech/try/speak", "/api/speech/preview", "/api/speech/choice", "/api/speech/custom"]) {
      const method = path.includes("try") ? "POST" : "PUT";
      const a = watched();
      expect((await send(method, path, a.body, { agent: true, ...audio })).status).toBe(409);
      expect(a.read()).toBe(false);
      const r = watched();
      expect((await send(method, path, r.body, { headers: { ...audio.headers, "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
      expect(r.read()).toBe(false);
    }
    expect((await models("listen", { agent: true })).status).toBe(409);
    expect((await models("listen", { headers: { "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
  });

  test("an unreadable audio type gets 415 before the body is read", async () => {
    const w = watched();
    const res = await send("POST", LISTEN, w.body, { headers: { "content-type": "text/plain" } });
    expect(res.status).toBe(415);
    expect(w.read()).toBe(false);
  });
});

describe("GET /api/speech/models", () => {
  test("OpenAI with a key: its listening models with prices, its preferred one in use, no key in the answer", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    const r = await models("listen");
    expect(r.status).toBe(200);
    const best = r.body.models.find((m: any) => m.id === "gpt-transcribe");
    expect(best).toMatchObject({ provider: "openai", price: { usd: 0.27, unit: "audio-hour" } });
    expect(r.body.using).toEqual({ id: "openai", model: "gpt-transcribe" });
    expect(r.body.recommended).toEqual({ id: "openai", model: "gpt-transcribe" });
    expect(r.body.providers.find((p: any) => p.id === "openai").state).toBe("ok");
    expect(JSON.stringify(r.body)).not.toContain(OPENAI_KEY);
  });

  test("no key: nothing is in use, and a bad role is refused", async () => {
    const r = await models("listen");
    expect(r.body.using).toBeNull();
    expect(r.body.providers.find((p: any) => p.id === "openai").state).toBe("needs-key");
    expect((await models("sing")).status).toBe(400);
  });

  test("speaking: a chosen model with no voice in the language is not in use; why explains the recommended voice", async () => {
    vault.set("speech-key-openrouter", OR_KEY);
    cfg = { ownerLanguage: "Indonesian", speech: { primary: { speak: "openrouter" }, models: { speak: { openrouter: "hexgrad/kokoro-82m" } } } } as unknown as Config;
    const r = await models("speak");
    expect(r.body.using).toBeNull();
    expect(r.body.recommended).toMatchObject({ id: "openrouter", voice: expect.stringMatching(/^id-ID-/) });
    expect(r.body.why).toContain("speaks Indonesian");
  });

  test("choosing Custom first for listening uses its listed listening model (not OpenRouter)", async () => {
    vault.set("speech-key-openrouter", OR_KEY);
    cfg = {
      ownerLanguage: "English", speech: { primary: { listen: "server" }, customOpen: true }, voice: { baseUrl: `http://127.0.0.1:${fake.port}` },
    } as unknown as Config;
    const r = await models("listen");
    expect(r.body.using).toEqual({ id: "server", model: "gpt-transcribe" }); // it lists only OpenAI's models: the one OpenAI recommends
    expect(r.body.recommended).toMatchObject({ id: "server", model: "gpt-transcribe" });
  });

  test("choosing Custom first for listening with no listening models keeps OpenRouter in use", async () => {
    vault.set("speech-key-openrouter", OR_KEY);
    cfg = {
      ownerLanguage: "English", speech: { primary: { listen: "server" }, customOpen: true }, voice: { baseUrl: `http://127.0.0.1:${fake.port}/tts` },
    } as unknown as Config;
    const r = await models("listen");
    expect(r.body.providers.find((p: any) => p.id === "server").state).toBe("ok");
    expect(r.body.models.filter((m: any) => m.provider === "server" && m.role === "listen")).toEqual([]);
    expect(r.body.using?.id).toBe("openrouter");
  });

  test("speaking with Automatic: the voice in use and its reasons", async () => {
    vault.set("speech-key-openrouter", OR_KEY);
    cfg = { ownerLanguage: "Indonesian" } as Config;
    const r = await models("speak");
    expect(r.body.using).toEqual(r.body.recommended);
    expect(r.body.why).toContain("speaks Indonesian");
  });
});

describe("GET /api/speech/models?provider=&use=", () => {
  const of = async (provider: string, use: string) => {
    const req = new Request(`http://127.0.0.1:${PORT}/api/speech/models?provider=${provider}&use=${use}`, { headers: { "x-cm-token": SESSION } });
    const res = (await mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!;
    return { status: res.status, body: (await res.json()) as any };
  };
  const ids = (r: { body: any }) => r.body.models.map((m: any) => m.id);

  test("only the asked provider's models of that use, whichever provider is chosen", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    vault.set("speech-key-openrouter", OR_KEY);
    cfg = { ownerLanguage: "Indonesian", speech: { primary: { speak: "openrouter" } } } as unknown as Config;
    const openai = await of("openai", "speak");
    expect(ids(openai)).toEqual(["tts-1", "gpt-4o-mini-tts", "gpt-4o-mini-tts-2025-12-15"]);
    expect(openai.body).toMatchObject({ provider: "openai", use: "speak", lang: "id", list: { state: "ok" }, pick: { id: "openai", model: "tts-1", voice: "alloy" }, primary: "openrouter" });
    const router = await of("openrouter", "speak");
    expect(router.body.models.length).toBeGreaterThan(0);
    expect(router.body.models.every((m: any) => m.provider === "openrouter" && m.uses.includes("speak"))).toBe(true);
  });

  test("live, realtime, other and unknown have their own lists; a model with two uses is in both", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    expect(ids(await of("openai", "listen"))).toContain("gpt-transcribe");
    expect(ids(await of("openai", "live"))).toEqual(["gpt-transcribe", "gpt-live-transcribe", "gpt-realtime-whisper"]);
    expect(ids(await of("openai", "realtime"))).toEqual(["gpt-realtime-2.1", "gpt-realtime-2.1-mini", "gpt-live-1.2"]);
    expect(ids(await of("openai", "unknown"))).toEqual(["one-of-a-kind-voice-9"]);
    expect((await of("openai", "live")).body).toMatchObject({ pick: null, primary: null });
  });

  test("no key: an empty list that says so; a bad provider or use is refused", async () => {
    expect((await of("openai", "listen")).body).toMatchObject({ models: [], list: { state: "needs-key" }, pick: null });
    expect((await of("groq", "listen")).status).toBe(400);
    expect((await of("openai", "sing")).status).toBe(400);
  });
});

describe("PUT /api/speech/choice and /custom", () => {
  test("a model the provider doesn't list is refused; a listed one is written", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    expect((await json("PUT", "/api/speech/choice", { role: "listen", primary: "openai", model: "nope-model" })).status).toBe(400);
    expect(writes).toEqual([]);
    expect((await json("PUT", "/api/speech/choice", { role: "listen", primary: "openai", model: "whisper-1" })).status).toBe(200);
    expect(writes).toEqual([["speech.primary.listen", "openai"], ["speech.models.listen.openai", "whisper-1"]]);
  });

  test("Custom speaking writes voice.model and voice.voice; Automatic writes null", async () => {
    expect((await json("PUT", "/api/speech/choice", { role: "speak", primary: "server", model: "supertonic-3", voice: "F1" })).status).toBe(200);
    expect(writes).toEqual([["speech.primary.speak", "server"], ["voice.model", "supertonic-3"], ["voice.voice", "F1"]]);
    writes = [];
    expect((await json("PUT", "/api/speech/choice", { role: "speak", primary: null })).status).toBe(200);
    expect(writes).toEqual([["speech.primary.speak", null]]);
  });

  test("bad shapes are refused: a model with no provider, a listening voice, a bad id", async () => {
    for (const body of [{ role: "listen", model: "x" }, { role: "listen", id: "openai", voice: "v" }, { role: "listen", primary: "nobody" }, { role: "speak", id: "openai", model: "has space" }]) {
      expect((await json("PUT", "/api/speech/choice", body)).status).toBe(400);
    }
    expect(writes).toEqual([]);
  });

  test("custom open is written; anything but a boolean is refused", async () => {
    expect((await json("PUT", "/api/speech/custom", { open: "yes" })).status).toBe(400);
    expect((await json("PUT", "/api/speech/custom", { open: true })).status).toBe(200);
    expect(writes).toEqual([["speech.customOpen", true]]);
  });
});

describe("POST /api/speech/try/listen", () => {
  test("the chosen model hears it; the row is marked try, with model and cost", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    const res = await send("POST", LISTEN, new Uint8Array([1, 2, 3]), audio);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ text: "halo dunia", id: "openai", model: "gpt-transcribe", seconds: 3 });
    expect(body.usd).toBeCloseTo((3 / 3600) * 0.27, 10);
    expect(seen).toEqual([{ path: "/audio/transcriptions", model: "gpt-transcribe", lang: "en" }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "openai", role: "listen", ok: true, try: true, model: "gpt-transcribe" });
    expect(JSON.stringify(rows)).not.toContain("halo");
  });

  test("a language other than Indonesian and English is left to the provider, as in listening itself", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    for (const [ownerLanguage, lang] of [["ja", null], ["id", "id"]] as const) {
      cfg = { ownerLanguage, voice: { lang: "ja" } } as unknown as Config;
      clock += 5_000;
      expect((await send("POST", LISTEN, new Uint8Array([1, 2, 3]), audio)).status).toBe(200);
      expect(seen.at(-1)!.lang ?? null).toBe(lang);
    }
  });

  test("one try at a time per role: a second within the gap gets 429, after the gap it runs", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    expect((await send("POST", LISTEN, new Uint8Array([1]), audio)).status).toBe(200);
    const busy = await send("POST", LISTEN, new Uint8Array([1]), audio);
    expect(busy.status).toBe(429);
    expect(((await busy.json()) as any).error).toBe("One try at a time.");
    clock += TRY_GAP_MS;
    expect((await send("POST", LISTEN, new Uint8Array([1]), audio)).status).toBe(200);
  });

  test("over 2 MB is refused; no key and a refused key say so with a code", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    expect((await send("POST", LISTEN, new Uint8Array(TRY_AUDIO_MAX_BYTES + 1), audio)).status).toBe(413);
    clock += TRY_GAP_MS;
    const none = await send("POST", "/api/speech/try/listen?id=openrouter&model=openai/whisper-1", new Uint8Array([1]), audio);
    expect(await none.json()).toMatchObject({ code: "no-key" });
    clock += TRY_GAP_MS;
    vault.set("speech-key-openai", BAD_KEY);
    const refused = await send("POST", LISTEN, new Uint8Array([1]), audio);
    expect(refused.status).toBe(422);
    const body = (await refused.json()) as any;
    expect(body).toEqual({ error: "OpenAI refused the key. Replace it in Settings › Voice, step 1.", code: "refused" });
    expect(JSON.stringify(body)).not.toContain(BAD_KEY);
    expect(health.view("openai", accessPrint("openai", BAD_KEY, `http://127.0.0.1:${fake.port}`)).status).toBe("ready"); // a try never marks health
    expect(rows.at(-1)).toMatchObject({ ok: false, cls: "auth", try: true });
  });
});

describe("POST /api/speech/preview", () => {
  const PREVIEW = "/api/speech/preview";
  const want = { id: "openai", model: "tts-1", voice: "nova" };

  test("a miss pays once and stores; the second preview is a hit with no provider call and no usage row", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    const first = await send("POST", PREVIEW, JSON.stringify(want));
    expect(first.status).toBe(200);
    expect(first.headers.get("x-speech-cached")).toBe("0");
    expect(first.headers.get("content-type")).toBe("audio/wav");
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(WAV);
    expect(seen).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "speak", try: true, ok: true });

    const second = await send("POST", PREVIEW, JSON.stringify(want)); // same clock: a hit takes no lock, so no 429
    expect(second.status).toBe(200);
    expect(second.headers.get("x-speech-cached")).toBe("1");
    expect(second.headers.get("x-speech-usd")).toBe("0");
    expect(second.headers.get("x-speech-ms")).not.toBeNull();
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(WAV);
    expect(seen).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  test("another voice is another sample; a miss right after a miss is 429", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    expect((await send("POST", PREVIEW, JSON.stringify(want))).status).toBe(200);
    expect((await send("POST", PREVIEW, JSON.stringify({ ...want, voice: "echo" }))).status).toBe(429);
    clock += TRY_GAP_MS;
    expect((await send("POST", PREVIEW, JSON.stringify({ ...want, voice: "echo" }))).status).toBe(200);
    expect(seen.map((s) => s.voice)).toEqual(["nova", "echo"]);
  });

  test("an agent gets 409 and nothing is called", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    expect((await json("POST", PREVIEW, want, { agent: true })).status).toBe(409);
    expect(seen).toEqual([]);
  });

  test("no key is a 422 no-key; a bad voice is a 400; a refused key is a 422 refused with a row", async () => {
    expect(await json("POST", PREVIEW, want)).toMatchObject({ status: 422, body: { code: "no-key" } });
    vault.set("speech-key-openai", OPENAI_KEY);
    expect((await json("POST", PREVIEW, { ...want, voice: "no spaces!" })).status).toBe(400);
    vault.set("speech-key-openai", BAD_KEY);
    clock += TRY_GAP_MS;
    const r = await json("POST", PREVIEW, want);
    expect(r).toMatchObject({ status: 422, body: { code: "refused" } });
    expect(JSON.stringify(r.body)).not.toContain(BAD_KEY);
    expect(rows.at(-1)).toMatchObject({ ok: false, cls: "auth", try: true });
  });
});

describe("POST /api/speech/try/speak", () => {
  test("answers the audio with its type and the cost headers; the row is marked try", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    const res = await send("POST", "/api/speech/try/speak", JSON.stringify({ id: "openai", model: "tts-1", voice: "nova", text: "Hello there." }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(res.headers.get("x-speech-ms")).toBe("0");
    expect(Number(res.headers.get("x-speech-usd"))).toBeCloseTo((12 / 1_000_000) * 15, 12);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(WAV);
    expect(seen).toEqual([{ path: "/audio/speech", model: "tts-1", voice: "nova" }]);
    expect(rows[0]).toMatchObject({ id: "openai", role: "speak", ok: true, chars: 12, try: true, model: "tts-1" });
  });

  test("OpenAI gets no lang field, which its API doesn't have; the others still do", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    vault.set("speech-key-openrouter", OR_KEY);
    for (const id of ["openai", "openrouter"]) {
      await send("POST", "/api/speech/try/speak", JSON.stringify({ id, model: "tts-1", voice: "nova", text: "Hello." }));
      clock += TRY_GAP_MS;
    }
    expect(spoken.map((b) => "lang" in b)).toEqual([false, true]);
  });

  test("text over 300 characters is refused before any call", async () => {
    vault.set("speech-key-openai", OPENAI_KEY);
    expect((await json("POST", "/api/speech/try/speak", { id: "openai", model: "tts-1", voice: "nova", text: "a".repeat(301) })).status).toBe(400);
    expect(seen).toEqual([]);
  });
});
