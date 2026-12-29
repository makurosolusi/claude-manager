// `GET /v1/realtime` of the speech engine: OpenAI's transcription protocol (speech.live.ts names its pages), so the app speaks
// to this computer as it does to OpenAI. One event is our own, because the words here correct themselves:
// `claude-manager.words {text}` is the whole text of the turn so far and replaces the one before.
import type { WebSocketHandler } from "bun";
import { EngineError, type LiveListening, type Recognizer } from "./local.types.ts";

const RATE = 16_000;
/** More unread sound than this means the computer can't keep up. */
const MAX_WAITING = 10 * RATE;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** 24 kHz to 16 kHz: 3 samples become 2, each the average of the time it covers. What is over waits for the next part, so there is no seam. */
export function createDownsampler(): (pcm: Buffer) => Float32Array {
  let rest = Buffer.alloc(0);
  return (pcm) => {
    const all = Buffer.concat([rest, pcm]);
    const groups = Math.floor(all.length / 6);
    rest = all.subarray(groups * 6);
    const out = new Float32Array(groups * 2);
    for (let i = 0; i < groups; i++) {
      const [a, b, c] = [all.readInt16LE(i * 6), all.readInt16LE(i * 6 + 2), all.readInt16LE(i * 6 + 4)];
      out[i * 2] = (a + b / 2) / 1.5 / 32_768;
      out[i * 2 + 1] = (b / 2 + c) / 1.5 / 32_768;
    }
    return out;
  };
}

interface ClientEvent {
  type?: unknown;
  audio?: unknown;
  session?: { audio?: { input?: { transcription?: { language?: unknown; languages?: unknown; prompt?: unknown } } } };
}

const text = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** The samples of an append, or null for what is no whole number of them. */
function soundOf(audio: unknown): Buffer | null {
  if (typeof audio !== "string" || !BASE64.test(audio)) return null;
  const pcm = Buffer.from(audio, "base64");
  return pcm.length % 2 ? null : pcm;
}

/** One caller: `send` answers him, `hangUp` ends the connection. */
export function createRealtime(recognizer: Recognizer, send: (event: object) => void, hangUp: () => void) {
  let state: "new" | "opening" | "open" | "closed" = "new";
  let live: LiveListening | null = null;
  let toModelRate = createDownsampler();
  let spoken = false; // sound came since the last commit
  let waiting = 0; // samples not read yet
  let items = 0;

  const refuse = (code: string, message: string) => send({ type: "error", error: { type: "invalid_request_error", code, message } });

  function close(): void {
    state = "closed";
    live?.close();
    live = null;
  }
  function giveUp(code: string, message: string): void {
    if (state === "closed") return;
    refuse(code, message);
    close();
    hangUp();
  }
  /** A message of the recogniser could hold words: only its own plain sentences are passed on. */
  const failed = (err: unknown) => giveUp("failed", err instanceof EngineError ? err.message : `This could not be written down (${(err as Error).name}).`);

  async function open(ev: ClientEvent): Promise<void> {
    if (state !== "new") return refuse("session_exists", "The session is set already.");
    state = "opening";
    const t = ev.session?.audio?.input?.transcription;
    const language = text(t?.language) ?? (Array.isArray(t?.languages) ? text(t.languages[0]) : undefined);
    try {
      const session = await recognizer.live({ language, prompt: text(t?.prompt) }, (words) => {
        if (state === "open") send({ type: "claude-manager.words", text: words });
      });
      if ((state as string) === "closed") return session.close(); // he left while the model was loading
      live = session;
      state = "open";
      send({ type: "session.updated", session: { type: "transcription" } });
    } catch (err) {
      failed(err);
    }
  }

  function append(session: LiveListening, ev: ClientEvent): void {
    const pcm = soundOf(ev.audio);
    if (!pcm) return refuse("invalid_audio", "The audio must be base64 of 16-bit samples.");
    if (!pcm.length) return;
    spoken = true;
    const sound = toModelRate(pcm);
    waiting += sound.length;
    if (waiting > MAX_WAITING) return giveUp("too_slow", "This computer is too slow for live words right now.");
    session.push(sound).then(() => void (waiting -= sound.length), failed);
  }

  function commit(session: LiveListening): void {
    if (!spoken) return refuse("input_audio_buffer_commit_empty", "There is no audio to commit.");
    spoken = false;
    toModelRate = createDownsampler();
    const item_id = `item_${++items}`;
    send({ type: "input_audio_buffer.committed", item_id });
    session.commit().then((transcript) => {
      if (state === "open") send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
    }, failed);
  }

  return {
    begin: () => send({ type: "session.created", session: { type: "transcription" } }),
    message(raw: string | Buffer): void {
      if (state === "closed") return;
      let ev: ClientEvent | null;
      try {
        ev = JSON.parse(String(raw)) as ClientEvent | null;
      } catch {
        return refuse("invalid_json", "This is no JSON."); // never quoted
      }
      switch (ev?.type) {
        case "session.update":
          return void open(ev);
        case "input_audio_buffer.append":
        case "input_audio_buffer.commit":
          if (!live) return refuse("session_not_ready", "Wait for session.updated first.");
          return ev.type === "input_audio_buffer.append" ? append(live, ev) : commit(live);
        default:
          return refuse("unknown_event", "This event is not known here.");
      }
    },
    close,
  };
}

/** What Bun keeps with each connection. */
export interface RealtimeData { caller: ReturnType<typeof createRealtime> | null }

export const realtimeSocket = (recognizer: Recognizer): WebSocketHandler<RealtimeData> => ({
  maxPayloadLength: MAX_MESSAGE_BYTES,
  open(ws) {
    ws.data.caller = createRealtime(recognizer, (event) => void ws.send(JSON.stringify(event)), () => ws.close());
    ws.data.caller.begin();
  },
  message: (ws, raw) => ws.data.caller?.message(raw),
  close: (ws) => ws.data.caller?.close(),
});
