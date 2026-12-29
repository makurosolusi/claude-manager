import { cleanTranscript } from "./speech.clean.ts";
import { authHeader } from "./speech.http.ts";
import { type LiveWriterId, lineWords } from "./speech.line.ts";
import { LIVE_BYTES_PER_S, LIVE_RATE, type LiveMeter } from "./speech.live.meter.ts";
import { liveLanguage } from "./speech.openai.ts";
import type { LiveEndCode, LiveServerFrame } from "./speech.types.ts";

// One live transcription session: the host's WebSocket to OpenAI, to the owner's server that passes it on (Custom), or to this computer's own engine, which speaks the same protocol. Audio goes in, words come out while the owner speaks, and a
// committed turn answers with its final text. The key stays here; every byte is counted (speech.live.meter.ts) before it is sent.
//
// Protocol checked 2026-12-22: https://developers.openai.com/api/docs/guides/realtime-transcription (wss /v1/realtime with
// intent=transcription and no model in the URL; session.created, session.update, session.updated; input_audio_buffer.append and
// .commit; input_audio_buffer.committed names the item; transcription .delta / .completed / .failed per item, completions of
// different turns in any order; `languages` for gpt-live-transcribe; no server turn detection) and
// https://developers.openai.com/api/docs/guides/realtime-websocket (the API key in Authorization, from a server).

export interface LiveLimits {
  /** No audio for this long ends the session. */
  idleMs: number;
  /** A session never runs longer. */
  maxMs: number;
  /** The cost is written down this often, so a crash loses at most this much. */
  flushMs: number;
  /** OpenAI must take the session within this. */
  readyMs: number;
  /** A committed turn must have its final text within this. */
  finalMs: number;
  /** Bytes waiting for a slow line before the session is given up. */
  sendMax: number;
}
export const LIVE_LIMITS: Readonly<LiveLimits> = { idleMs: 60_000, maxMs: 600_000, flushMs: 10_000, readyMs: 8_000, finalMs: 5_000, sendMax: 1_000_000 };

/** The live endpoint under a provider's saved address. */
export const liveUrl = (base: string): string => `${base.replace(/^http/, "ws")}/realtime?intent=transcription`;

export const capWhy = (capUsd: number): string => `this month's limit for live voice ($${capUsd}) is reached`;

interface ProviderEvent { type?: unknown; item_id?: unknown; delta?: unknown; text?: unknown; transcript?: unknown; error?: { code?: unknown } }
/** A committed turn waiting for its final text. */
interface Turn { item: string | null; bytes: number; text: string | null }

export interface LiveSession {
  audio(pcm: Uint8Array): void;
  /** The owner's turn is over: its final text follows as a `final` frame. Nothing sent since the last one: does nothing. */
  commit(): void;
  /** Ends at once; resolves when the cost is written down. */
  end(code: LiveEndCode, why: string): Promise<void>;
}

export function openLiveSession(o: { provider: LiveWriterId; url: string; key: string; model: string; lang: string; capUsd: number; meter: LiveMeter; sink: (f: LiveServerFrame) => void; limits?: Partial<LiveLimits> }): LiveSession {
  const lim = { ...LIVE_LIMITS, ...o.limits };
  const words = lineWords(o.provider, o.model);
  const { who } = words;
  let heard = false; // something came over the line
  let ready = false;
  let finishing: { code: LiveEndCode; why: string } | null = null; // takes no more audio, waits for the final text
  let ended: Promise<void> | null = null;
  let turnBytes = 0; // audio since the last commit
  let turns: Turn[] = [];
  let idle: ReturnType<typeof setTimeout> | undefined;
  let final: ReturnType<typeof setTimeout> | undefined;

  const ws = new WebSocket(o.url, { headers: authHeader(o.key) } as unknown as string[]); // Bun's option; the DOM type knows only protocols
  const give = (msg: object) => ws.send(JSON.stringify(msg));
  const opening = setTimeout(() => void end("slow", words.notReady(heard)), lim.readyMs);
  const longest = setTimeout(() => finish("max", "the live session reached its longest time"), lim.maxMs);
  const flusher = setInterval(() => {
    o.meter.flush().catch((err: Error) => {
      console.error(`speech: live session of ${o.model} ended, its cost could not be recorded: ${err.message}`);
      void end("ledger", "its cost could not be recorded"); // an unrecorded cost would slip past the cap
    });
  }, lim.flushMs);
  const heardAudio = () => { clearTimeout(idle); idle = setTimeout(() => finish("idle", "nobody spoke for a while"), lim.idleMs); };

  function end(code: LiveEndCode, why: string): Promise<void> {
    return (ended ??= (async () => {
      for (const t of [opening, longest, idle, final]) clearTimeout(t);
      clearInterval(flusher);
      ws.close();
      o.sink({ type: "end", code, why });
      await o.meter.flush().catch((err: Error) => console.error(`speech: the last seconds of a live session of ${o.model} were not recorded: ${err.message}`));
    })());
  }

  /** Ends once the audio sent so far has its final text. */
  function finish(code: LiveEndCode, why: string): void {
    if (ended || finishing) return;
    if (ready) commit();
    finishing = { code, why };
    if (!turns.length) void end(code, why);
  }

  function commit(): void {
    if (ended || finishing || !ready || !turnBytes) return;
    turns.push({ item: null, bytes: turnBytes, text: null });
    turnBytes = 0;
    give({ type: "input_audio_buffer.commit" });
    clearTimeout(final);
    final = setTimeout(() => void end("slow", `the final text from ${who} did not come in time`), lim.finalMs);
  }

  function completed(item: string, text: string): void {
    const turn = turns.find((t) => t.item === item) ?? turns.find((t) => t.item === null);
    if (!turn) return;
    turn.text = text;
    while (turns[0] && turns[0].text !== null) { // in the order they were spoken
      const t = turns.shift()!;
      o.sink({ type: "final", text: cleanTranscript(t.text!, { speechMs: (t.bytes / LIVE_BYTES_PER_S) * 1000 }), bytes: t.bytes });
    }
    if (turns.length) return;
    clearTimeout(final);
    if (finishing) void end(finishing.code, finishing.why);
  }

  ws.onmessage = (m) => {
    if (ended) return;
    let ev: ProviderEvent;
    try {
      ev = JSON.parse(String(m.data)) as ProviderEvent;
    } catch {
      return void end("provider", `${who} sent something unreadable`);
    }
    heard = true;
    const item = typeof ev.item_id === "string" ? ev.item_id : "";
    switch (ev.type) {
      case "session.created":
        return give({ type: "session.update", session: { type: "transcription", audio: { input: {
          format: { type: "audio/pcm", rate: LIVE_RATE }, transcription: { model: o.model, ...liveLanguage(o.model, o.lang) }, turn_detection: null,
        } } } });
      case "session.updated":
        if (ready) return;
        ready = true;
        clearTimeout(opening);
        heardAudio();
        return o.sink({ type: "ready", model: o.model, by: o.provider });
      case "input_audio_buffer.committed": {
        const turn = turns.find((t) => t.item === null);
        if (turn) turn.item = item;
        return;
      }
      case "conversation.item.input_audio_transcription.delta":
        if (typeof ev.delta === "string") o.sink({ type: "delta", text: ev.delta });
        return;
      case "claude-manager.words": // this computer's own event: the whole turn so far, corrected (local/local.realtime.ts)
        if (typeof ev.text === "string") o.sink({ type: "words", text: ev.text });
        return;
      case "conversation.item.input_audio_transcription.completed":
        return completed(item, typeof ev.transcript === "string" ? ev.transcript : "");
      case "conversation.item.input_audio_transcription.failed":
        return void end("provider", `${who} could not write this down`);
      case "error": {
        const code = typeof ev.error?.code === "string" ? ev.error.code : "";
        console.warn(`speech: live session of ${o.model}: ${who} answered with an error (${code || "no code"})`); // its message may echo the request
        return void end("provider", words.error(code));
      }
    }
  };
  ws.onclose = () => void end("provider", ready ? `the connection to ${who} dropped` : heard ? `${who} closed the connection` : words.closedEarly);
  ws.onerror = (e) => void end("provider", ready ? `the connection to ${who} failed` : words.notOpened((e as ErrorEvent).message ?? ""));

  return {
    audio(pcm) {
      if (ended || finishing) return; // the page sees from `final.bytes` that this part was not heard
      if (!ready) return void end("protocol", "audio came before the session was ready");
      if (!o.meter.add(pcm.byteLength)) return void end("cap", capWhy(o.capUsd));
      turnBytes += pcm.byteLength;
      heardAudio();
      give({ type: "input_audio_buffer.append", audio: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64") });
      if (ws.bufferedAmount > lim.sendMax) void end("slow", `the connection to ${who} is too slow`);
    },
    commit,
    end,
  };
}
