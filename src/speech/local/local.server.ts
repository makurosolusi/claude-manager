// The speech engine's door: a small server of the OpenAI kind on 127.0.0.1, for callers who know its token.
import { createHash, timingSafeEqual } from "node:crypto";
import { type RealtimeData, realtimeSocket } from "./local.realtime.ts";
import { EngineError, type Recognizer, type Speaker, type VoicePrinter } from "./local.types.ts";

const MAX_BYTES = 100 * 1024 * 1024;
/** What a form may add around the recording. */
const FORM_BYTES = 1024 * 1024;
const HUNG_UP = 499;
const MODELS = ["tinyasr-id-ms", "tinyasr-en-es-it-pt"];
const TOO_BIG = "A recording may be 100 MB at most.";
const FAILED: Record<string, string> = { "/v1/audio/speech": "This could not be said", "/v1/warm": "The listening model could not be loaded", "/v1/voice": "The voice could not be compared" };

export interface SpeechServerOptions {
  recognizer: Recognizer;
  speaker?: Speaker;
  printer?: VoicePrinter;
  token: string;
  version: string;
  now?: () => number;
}

export interface SpeechServer {
  port: number;
  /** A request or socket is open. */
  busy(): boolean;
  /** When somebody last asked for speech; looking at /health does not count. */
  lastUsed(): number;
  /** Takes nobody new, lets open requests finish. */
  stop(): Promise<void>;
}

const digest = (text: string) => createHash("sha256").update(text).digest();
const fail = (status: number, message: string) => Response.json({ error: { message } }, { status });

const field = (form: FormData, name: string): string | undefined => {
  const value = form.get(name);
  return typeof value === "string" ? value : undefined;
};

async function transcription(req: Request, recognizer: Recognizer): Promise<Response> {
  if (Number(req.headers.get("content-length")) > MAX_BYTES + FORM_BYTES) return fail(413, TOO_BIG);
  let form: FormData;
  try {
    form = (await req.formData()) as FormData;
  } catch {
    return fail(400, "Send the recording as a form (multipart/form-data) with a file."); // the body itself is never quoted
  }
  const file = form.get("file");
  if (!(file instanceof Blob)) return fail(400, "The form has no file.");
  if (!file.size) return fail(400, "The recording is empty.");
  if (file.size > MAX_BYTES) return fail(413, TOO_BIG);
  const clip = { bytes: await file.bytes(), mime: file.type, language: field(form, "language"), prompt: field(form, "prompt") };
  return Response.json({ text: await recognizer.transcribe(clip, req.signal) });
}

const NO_VOICE = "This computer can't speak yet.";

/** The body is the recording itself. */
async function voicePrint(req: Request, printer?: VoicePrinter): Promise<Response> {
  if (!printer) return fail(501, "This computer can't compare voices yet.");
  const bytes = await req.bytes();
  if (!bytes.length) return fail(400, "The recording is empty.");
  return Response.json(await printer.print(bytes, req.headers.get("content-type") ?? undefined, req.signal));
}

/** Answers when the voice (`speak`) or the model of the language is loaded. */
async function warm(req: Request, recognizer: Recognizer, speaker?: Speaker): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { language?: unknown; speak?: unknown } | null;
  if (body?.speak === true) {
    if (!speaker) return fail(501, NO_VOICE);
    await speaker.warm();
    return Response.json({ ok: true });
  }
  if (typeof body?.language !== "string") return fail(400, "Send the language as JSON, like {\"language\":\"id\"}.");
  await recognizer.warm({ language: body.language });
  return Response.json({ ok: true });
}

export function startSpeechServer(o: SpeechServerOptions): SpeechServer {
  const now = o.now ?? Date.now;
  const wanted = digest(`Bearer ${o.token}`);
  let used = now();

  const answer = (req: Request, route: string): Response | Promise<Response> => {
    switch (route) {
      case "GET /health":
        return Response.json({ ok: true, pid: process.pid, version: o.version });
      case "GET /v1/models":
        return Response.json({ object: "list", data: MODELS.map((id) => ({ id, object: "model", owned_by: "tinyasr" })) });
      case "POST /v1/audio/transcriptions":
        return transcription(req, o.recognizer);
      case "POST /v1/warm":
        return warm(req, o.recognizer, o.speaker);
      case "POST /v1/audio/speech":
        return o.speaker?.speak(req) ?? fail(501, NO_VOICE);
      case "POST /v1/voice":
        return voicePrint(req, o.printer);
      default:
        return fail(404, "There is nothing here.");
    }
  };

  const server = Bun.serve<RealtimeData>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0, // a long recording is silent for minutes
    maxRequestBodySize: MAX_BYTES + FORM_BYTES,
    websocket: realtimeSocket(o.recognizer),
    async fetch(req, socket) {
      if (req.headers.has("origin")) return fail(403, "Web pages may not use this.");
      if (!timingSafeEqual(digest(req.headers.get("authorization") ?? ""), wanted)) return fail(401, "The token is missing or wrong.");
      const { pathname } = new URL(req.url);
      if (pathname !== "/health") used = now();
      if (req.method === "GET" && pathname === "/v1/realtime") return socket.upgrade(req, { data: { caller: null } }) ? undefined : fail(426, "Live words need a WebSocket.");
      try {
        return await answer(req, `${req.method} ${pathname}`);
      } catch (err) {
        if (req.signal.aborted) return new Response(null, { status: HUNG_UP }); // nobody reads it
        if (err instanceof EngineError) return fail(err.status, err.message);
        return fail(500, `${FAILED[pathname] ?? "The recording could not be written down"} (${(err as Error).name}).`); // a message could hold words
      }
    },
  });

  return {
    port: server.port!,
    busy: () => server.pendingRequests + server.pendingWebSockets > 0,
    lastUsed: () => used,
    async stop() {
      void server.stop(); // its promise also waits for connections that are only kept open
      while (server.pendingRequests + server.pendingWebSockets > 0) await Bun.sleep(20);
      await server.stop(true);
    },
  };
}
