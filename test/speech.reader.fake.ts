import type { ServerWebSocket } from "bun";

// A local stand-in for OpenAI's Realtime API as a reader (src/speech/speech.reader.ts cites the pages): session.created, session.update ->
// session.updated, response.create -> response.created, audio and transcript deltas, response.done with usage, which also comes after a
// response.cancel. A test switches on what goes wrong. `say` turns the text asked for into what the model says.

export const READER_KEY = "r".repeat(24); // test-only
export interface Sent { type: string; session?: Record<string, unknown>; response?: { instructions: string; metadata: Record<string, string> } & Record<string, unknown>; response_id?: string }
export interface FakeReader {
  base: string;
  calls: { url: string; auth: string | null }[];
  /** Every event the host sent, in order. */
  sent: Sent[];
  open: () => number;
  /** What the model says for `text`. */
  say: (text: string) => string;
  /** Seconds of audio per answer. */
  seconds: number;
  usage: object | null;
  /** What GET /models lists. */
  models: string[];
  mode: {
    refuse?: number; mute?: boolean; /** An error event instead of session.updated / of a response. */ sessionError?: string; error?: string;
    /** After the first audio: cut the line, or say nothing more until a cancel. */ after?: "drop" | "hang"; /** Never answers a cancel. */ deaf?: boolean;
    status?: "failed" | "incomplete"; code?: string;
  };
  stop: () => void;
}
/** 100 text in (40 cached), 60 audio and 10 text out. */
export const USAGE = { total_tokens: 170, input_tokens: 100, output_tokens: 70, input_token_details: { text_tokens: 100, audio_tokens: 0, cached_tokens: 40, cached_tokens_details: { text_tokens: 40, audio_tokens: 0 } }, output_token_details: { text_tokens: 10, audio_tokens: 60 } };
/** USAGE at the mini's prices: 60 × $0.60 + 40 × $0.06 + 10 × $2.40 + 60 × $20, per 1M. */
export const USAGE_USD = (60 * 0.6 + 40 * 0.06 + 10 * 2.4 + 60 * 20) / 1e6;
const BYTES_PER_S = 48_000;

export const askedText = (instructions: string): string => /<text>\n([\s\S]*)\n<\/text>/.exec(instructions)?.[1] ?? "";

export function fakeReader(): FakeReader {
  const live = new Set<ServerWebSocket<unknown>>();
  let n = 0;
  let hanging: ((status: string) => void) | null = null;
  const f: FakeReader = { base: "", calls: [], sent: [], open: () => live.size, say: (t) => t, seconds: 1, usage: USAGE, models: [], mode: {}, stop: () => void server.stop(true) };
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: f.models.map((id) => ({ id })) });
      if (url.pathname !== "/v1/realtime") return new Response("no", { status: 404 });
      f.calls.push({ url: url.pathname + url.search, auth: req.headers.get("authorization") });
      if (f.mode.refuse) return new Response("no", { status: f.mode.refuse });
      return srv.upgrade(req) ? undefined : new Response("no", { status: 400 });
    },
    websocket: {
      open(ws) { live.add(ws); ws.send(JSON.stringify({ type: "session.created", session: { type: "realtime" } })); },
      close(ws) { live.delete(ws); },
      message(ws, raw) {
        const tell = (o: object): void => { ws.send(JSON.stringify(o)); };
        const refuse = (code: string) => tell({ type: "error", error: { type: "invalid_request_error", code, message: `no: ${READER_KEY}` } });
        const m = JSON.parse(String(raw)) as Sent;
        f.sent.push(m);
        if (m.type === "session.update") {
          if (f.mode.mute) return;
          return f.mode.sessionError ? refuse(f.mode.sessionError) : tell({ type: "session.updated", session: m.session });
        }
        if (m.type === "response.cancel") {
          if (!f.mode.deaf) hanging?.("cancelled");
          return;
        }
        if (m.type !== "response.create") return refuse("unknown_event");
        if (f.mode.error) return refuse(f.mode.error);
        const id = `resp_${++n}`;
        const response = { id, object: "realtime.response", metadata: m.response!.metadata };
        const at = { response_id: id, item_id: `item_${n}`, output_index: 0, content_index: 0 };
        tell({ type: "response.created", response: { ...response, status: "in_progress", usage: null } });
        const half = Buffer.alloc((f.seconds * BYTES_PER_S) / 2, 1).toString("base64");
        tell({ type: "response.output_audio.delta", ...at, delta: half });
        const done = (status: string) => {
          hanging = null;
          tell({ type: "response.done", response: { ...response, status, status_details: { type: status, ...(f.mode.code ? { error: { code: f.mode.code } } : {}) }, usage: f.usage } });
        };
        if (f.mode.after === "drop") return void setTimeout(() => ws.terminate(), 20);
        if (f.mode.after === "hang") { hanging = done; return; }
        const said = f.say(askedText(m.response!.instructions));
        tell({ type: "response.output_audio_transcript.delta", ...at, delta: said.slice(0, 4) });
        tell({ type: "response.output_audio.delta", ...at, delta: half });
        tell({ type: "response.output_audio_transcript.done", ...at, transcript: said });
        done(f.mode.status ?? "completed");
      },
    },
  });
  f.base = `http://127.0.0.1:${server.port}/v1`;
  return f;
}
