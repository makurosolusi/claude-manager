import { useEffect, useRef, useState } from "react";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { listenReady } from "@/lib/speech.client.ts";

// The chat mic: record a clip in the browser, send it to POST /api/speech/transcribe, hand back the text. Audio stays in memory.

export const TRANSCRIBE_PATH = "/api/speech/transcribe";
/** Recording stops by itself after this long (docs/plans/speech-providers-t736.md). */
export const MIC_MAX_MS = 300_000;
/** Clips shorter than this are dropped: a click on and off by mistake. */
export const MIC_MIN_MS = 700;
const TICK_MS = 250;
/** Recording formats in order of preference: webm/opus (Chrome, Firefox), then mp4 for Safari. */
export const MIC_FORMATS = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"] as const;

export const MIC_SAY = {
  blocked: "Microphone is blocked for this page. Allow it in the address bar, then try again.",
  none: "No microphone was found. Plug one in, then try again.",
  unsupported: "This browser can't record audio here.",
  short: "That was too short. Click the mic, talk, then click it again to stop.",
  failed: "The microphone could not start. Try again.",
  noKey: "Voice input needs a free key first. Add one in Settings › Voice.",
  network: "The recording did not reach the dashboard. Try again.",
} as const;

/** The first format the browser records, or "" to let it choose. */
export const pickMime = (supported: (type: string) => boolean): string => MIC_FORMATS.find((t) => supported(t)) ?? "";

/** The box after a transcript: added at the end, one space between, never replacing what was typed. */
export function appendTranscript(cur: string, text: string): string {
  const t = text.trim();
  if (!t) return cur;
  if (!cur.trim()) return t;
  return /\s$/.test(cur) ? `${cur}${t}` : `${cur} ${t}`;
}

/** Elapsed time as m:ss. */
export const fmtClock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Plain words for a getUserMedia / MediaRecorder failure. */
export function micError(err: unknown): string {
  const name = (err as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return MIC_SAY.blocked;
  if (name === "NotFoundError" || name === "OverconstrainedError") return MIC_SAY.none;
  return MIC_SAY.failed;
}

/** True when no listening key is saved: the server's `code`, else (no code) the message pointing at Settings › Voice (or its old name, Speech providers). */
export const needsKey = (msg: string, code?: string | null): boolean => (code ? code === "no-key" : /Settings › (?:Voice|Speech providers)/.test(msg));
export const SPEECH_SETTINGS_HREF = "#/settings/voice?focus=speech-groq";

export type MicResult = { text: string; notice: string | null } | { error: string; notice: string | null; code?: string };

/** Uploads one clip (same headers as `uploadFile`: the session token and the audio type) and reads the answer. */
export async function sendAudio(clip: Blob, seconds: number, token: string, fetcher: typeof fetch = fetch): Promise<MicResult> {
  let res: Response;
  try {
    res = await fetcher(TRANSCRIBE_PATH, {
      method: "POST",
      headers: { "X-CM-Token": token, "Content-Type": clip.type.split(";")[0] || "audio/webm", "x-audio-seconds": String(Math.round(seconds * 10) / 10) },
      body: clip,
    });
  } catch {
    return { error: MIC_SAY.network, notice: null };
  }
  const body = (await res.json().catch(() => null)) as { text?: unknown; error?: unknown; notice?: unknown; code?: unknown } | null;
  const notice = typeof body?.notice === "string" ? body.notice : null;
  if (res.ok && typeof body?.text === "string") return { text: body.text, notice };
  const error = typeof body?.error === "string" ? body.error : `Writing it down failed (${res.status}).`;
  return typeof body?.code === "string" ? { error, notice, code: body.code } : { error, notice };
}

/** False (and every track stopped) when the composer left while the permission prompt was open: nothing may record unseen. */
export function keepStream(stream: MediaStream, gone: () => boolean): boolean {
  if (!gone()) return true;
  stream.getTracks().forEach((t) => t.stop());
  return false;
}

export type MicState = "idle" | "asking" | "recording" | "sending";

/** A toggle recorder: `toggle()` starts (asking for the mic the first time) and stops-and-sends; `discard()` drops the clip (Esc). */
export function useMic({ onText }: { onText: (text: string) => void }) {
  const [state, setState] = useState<MicState>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const rec = useRef<{ r: MediaRecorder; stream: MediaStream; started: number; keep: boolean; timers: ReturnType<typeof setInterval>[] } | null>(null);
  const cb = useRef(onText);
  cb.current = onText;

  const release = () => {
    const cur = rec.current;
    if (!cur) return;
    cur.timers.forEach(clearInterval);
    cur.stream.getTracks().forEach((t) => t.stop());
  };
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);
  useEffect(() => () => { if (rec.current) { rec.current.keep = false; if (rec.current.r.state !== "inactive") rec.current.r.stop(); release(); } }, []);

  const stop = (keep: boolean) => {
    const cur = rec.current;
    if (!cur || cur.r.state === "inactive") return;
    cur.keep = keep;
    cur.r.stop();
  };

  const start = async () => {
    setMessage(null);
    setCode(null);
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) { setMessage(MIC_SAY.unsupported); return; }
    setState("asking");
    if (!(await listenReady())) {
      setState("idle");
      setMessage(MIC_SAY.noKey);
      setCode("no-key");
      return;
    }
    if (gone.current) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setState("idle");
      setMessage(micError(err));
      return;
    }
    if (!keepStream(stream, () => gone.current)) return;
    const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    const started = Date.now();
    const cur = { r, stream, started, keep: true, timers: [] as ReturnType<typeof setInterval>[] };
    r.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    r.onstop = () => {
      release();
      rec.current = null;
      const ms = Date.now() - started;
      if (!cur.keep) { setState("idle"); return; }
      if (ms < MIC_MIN_MS) { setState("idle"); setMessage(MIC_SAY.short); return; }
      setState("sending");
      void (async () => {
        const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
        const out = await sendAudio(new Blob(chunks, { type: r.mimeType || mime }), ms / 1000, token);
        setState("idle");
        if ("text" in out) cb.current(out.text);
        setMessage("error" in out ? out.error : out.notice);
        setCode("error" in out ? out.code ?? null : null);
      })();
    };
    r.start();
    rec.current = cur;
    setElapsed(0);
    setState("recording");
    cur.timers.push(setInterval(() => setElapsed(Date.now() - started), TICK_MS));
    cur.timers.push(setInterval(() => { if (Date.now() - started >= MIC_MAX_MS) stop(true); }, TICK_MS));
  };

  const toggle = () => {
    if (state === "recording") stop(true);
    else if (state === "idle") void start();
  };
  return { state, elapsed, message, code, toggle, discard: () => stop(false), dismiss: () => setMessage(null) };
}
