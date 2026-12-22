// A local stand-in for an OpenAI-style proxy behind Custom (T-997): it answers ids only, takes multipart and JSON calls, and may or may
// not pass sockets. For the sockets themselves see speech.live.fake.ts and speech.reader.fake.ts.

export const CUSTOM_KEY = "c".repeat(24); // test-only
/** Shaped like OpenAI's own list, one id with the vendor in front. */
export const OPENAI_LIKE = [
  "gpt-5", "gpt-5-mini", "gpt-4o", "o3", "gpt-image-1", "text-embedding-3-small", "omni-moderation-latest",
  "whisper-1", "gpt-transcribe", "tts-1", "gpt-live-transcribe", "gpt-realtime-2.1-mini", "openai/gpt-realtime-2.1",
];
/** What a proxy with its voice models off lists: 24 text models. */
export const TEXT_ONLY = Array.from({ length: 24 }, (_, i) => `gpt-5.${i}`);

export interface FakeCustom {
  /** `http://127.0.0.1:<port>/v1` */
  base: string;
  ids: string[];
  /** Answers GET /v1/audio/voices; null = the route is missing. */
  voices: string[] | null;
  calls: { path: string; auth: string | null; fields: Record<string, string> }[];
  stop: () => void;
}
export function fakeCustom(ids: string[] = OPENAI_LIKE): FakeCustom {
  const f: FakeCustom = { base: "", ids, voices: null, calls: [], stop: () => void server.stop(true) };
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const fields: Record<string, string> = {};
      if (path === "/v1/audio/transcriptions") for (const [k, v] of (await req.formData()).entries()) if (typeof v === "string") fields[k] = v;
      if (path === "/v1/audio/speech") Object.assign(fields, await req.json());
      f.calls.push({ path, auth: req.headers.get("authorization"), fields });
      if (path === "/v1/models") return Response.json({ object: "list", data: f.ids.map((id) => ({ id, object: "model", created: 1_760_000_000, owned_by: "system" })) });
      if (path === "/v1/audio/voices" && f.voices) return Response.json({ voices: f.voices });
      if (path === "/v1/audio/transcriptions") return Response.json({ text: "tolong cek server", duration: 2 });
      if (path === "/v1/audio/speech") return new Response(new Uint8Array([0x49, 0x44, 0x33, 9]));
      return new Response("not found", { status: 404 }); // also /v1/realtime: this proxy passes no sockets
    },
  });
  f.base = `http://127.0.0.1:${server.port}/v1`;
  return f;
}
