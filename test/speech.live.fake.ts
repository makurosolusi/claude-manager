import type { ServerWebSocket } from "bun";

// A local stand-in for OpenAI's live transcription, following the documented events (src/speech/speech.live.ts cites the pages): session.created,
// session.update -> session.updated, append -> one delta per chunk, commit -> committed (names the item) -> completed. A test switches on
// what goes wrong. `words` are what each chunk says.

export const FAKE_KEY = "k".repeat(24); // test-only
export interface FakeProvider {
  base: string;
  /** Upgrades seen: path with query, and whether the key came as Authorization. */
  calls: { url: string; auth: string | null }[];
  updates: Record<string, unknown>[];
  /** Audio bytes per append. */
  audio: number[];
  commits: number;
  open: () => number;
  /** Refuse the upgrade, never take the session, answer an error event to the update, or cut the line at the n-th chunk. */
  mode: { refuse?: number; /** Takes the upgrade and says nothing, or closes at once: a proxy that doesn't pass sockets on. */ dead?: "silent" | "closes"; mute?: boolean; error?: string; dropAt?: number; failItem?: boolean; noFinal?: boolean; finalAfterMs?: number; reversed?: boolean };
  models: string[];
  words: string[];
  /** Answers as this computer's engine does: the turn's whole text after each chunk, corrected; the last one is its final text. */
  corrects?: string[];
  stop: () => void;
}

export function fakeProvider(): FakeProvider {
  const live = new Set<ServerWebSocket<unknown>>();
  let turn: string[] = [];
  let held: (() => void)[] = [];
  let said = 0; // chunks of this turn, for `corrects`
  const f: FakeProvider = {
    base: "", calls: [], updates: [], audio: [], commits: 0, open: () => live.size, mode: {}, models: ["gpt-transcribe", "gpt-live-transcribe", "tts-1"],
    words: ["tolong ", "cek ", "server ", "ya "], stop: () => void server.stop(true),
  };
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
      open(ws) {
        live.add(ws); turn = []; held = []; said = 0;
        if (f.mode.dead) return void (f.mode.dead === "closes" && ws.close());
 ws.send(JSON.stringify({ type: "session.created", session: { type: "transcription" } }));
      },
      close(ws) { live.delete(ws); },
      message(ws, raw) {
        const say = (o: object): void => { ws.send(JSON.stringify(o)); };
        const m = JSON.parse(String(raw)) as { type: string; audio?: string; session?: Record<string, unknown> };
        const item = `item_${f.commits + 1}`;
        if (m.type === "session.update") {
          f.updates.push(m.session!);
          if (f.mode.mute) return;
          if (f.mode.error) return say({ type: "error", error: { type: "invalid_request_error", code: f.mode.error, message: `no: ${FAKE_KEY}` } });
          say({ type: "session.updated", session: m.session });
        } else if (m.type === "input_audio_buffer.append") {
          f.audio.push(Buffer.from(m.audio!, "base64").length);
          if (f.mode.dropAt === f.audio.length) return ws.terminate();
          if (f.corrects) {
            turn = [f.corrects[Math.min(said++, f.corrects.length - 1)]!];
            return say({ type: "claude-manager.words", text: turn[0] });
          }
          const word = f.words[(f.audio.length - 1) % f.words.length]!;
          turn.push(word);
          say({ type: "conversation.item.input_audio_transcription.delta", item_id: item, content_index: 0, delta: word });
        } else if (m.type === "input_audio_buffer.commit") {
          f.commits++;
          const text = turn.join("").trim();
          turn = [];
          said = 0;
          say({ type: "input_audio_buffer.committed", item_id: item });
          if (f.mode.noFinal) return;
          const answer = () => say(f.mode.failItem ? { type: "conversation.item.input_audio_transcription.failed", item_id: item, error: { code: "x" } }
            : { type: "conversation.item.input_audio_transcription.completed", item_id: item, content_index: 0, transcript: `${text}.` });
          if (f.mode.reversed) { held.unshift(answer); if (held.length === 2) held.forEach((h) => h()); }
          else if (f.mode.finalAfterMs) setTimeout(answer, f.mode.finalAfterMs);
          else answer();
        }
      },
    },
  });
  f.base = `http://127.0.0.1:${server.port}/v1`;
  return f;
}

/** Waits until `ok()`; fails after `ms`. */
export async function until(ok: () => boolean, what: string, ms = 3_000): Promise<void> {
  const end = performance.now() + ms;
  while (!ok()) {
    if (performance.now() > end) throw new Error(`never happened: ${what}`);
    await Bun.sleep(5);
  }
}
