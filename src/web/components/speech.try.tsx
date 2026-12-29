import { useEffect, useId, useRef, useState } from "react";
import { Mic, Play, Upload, Volume2 } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtClock, getReady, useMic } from "@/lib/mic.record.ts";
import { fmtMs } from "@/lib/speech.client.ts";
import { sampleText, tryListen, TRY_LISTEN_API, trySpeak, TRY_TEXT_MAX } from "@/lib/speech.models.client.ts";
import { NOT_HEARD } from "@/lib/voice.abilities.ts";

// Settings › Voice › Try it: record or upload a clip and read what was heard, or type a sentence and hear it. Nothing is saved.

/** A try works like the chat's mic: talk, then press Stop. It stops by itself after this long. */
export const TRY_HERE_MS = 30_000;
/** Transcripts kept side by side. */
export const TRY_CARDS = 2;
const ACTION = "max-sm:min-h-11 max-sm:w-full";
const noop = () => {};

/** A failed try in the page's words: silence reads friendlier, everything else is the server's own sentence. */
export const tryError = (error: string, code?: string | null): string => (code === "silence" ? NOT_HEARD : error);
/** "This computer · 0.6 s" under a try. */
export const tryLine = (ms: number | null | undefined): string => ["This computer", fmtMs(ms)].filter(Boolean).join(" · ");

export function TryListen({ disabled }: { disabled: boolean }) {
  const [cards, setCards] = useState<{ text: string; line: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(""); // the words so far
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!disabled) getReady(); }, [disabled]);
  const add = (text: string, ms: number | null | undefined) => setCards((c) => [{ text, line: tryLine(ms) }, ...c].slice(0, TRY_CARDS));
  const mic = useMic({ onText: noop, onLive: setLive, here: true, maxMs: TRY_HERE_MS, url: TRY_LISTEN_API, onHeard: (h) => add(h.text, h.waitedMs) });
  const upload = (f: File) => {
    setBusy(true); setError(null);
    tryListen(f, f.type || "audio/webm")
      .then((r) => ("text" in r ? add(r.text, r.ms) : setError(tryError(r.error, r.code))), (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  const recording = mic.state !== "idle";
  const writing = busy || mic.state === "sending";
  const label = writing ? "Writing it down…" : mic.state === "recording" ? `Stop · ${fmtClock(mic.elapsed)}` : mic.state === "asking" ? "Cancel" : `Record up to ${TRY_HERE_MS / 1000} seconds`;
  const problem = error ?? (mic.message && !recording ? tryError(mic.message, mic.code) : null);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" className={`${ACTION} tabular-nums`} disabled={disabled || writing} onClick={() => { setError(null); mic.toggle(); }}>
          {writing ? <ActMark act="hear" className="text-current" /> : recording ? <ActMark act="speak" className="text-current" /> : <Mic aria-hidden />}{label}
        </Button>
        <Button type="button" variant="outline" className={ACTION} disabled={disabled || busy || recording} onClick={() => file.current?.click()}><Upload aria-hidden />Upload a clip</Button>
        <input ref={file} type="file" accept="audio/*" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) upload(f);
        }} />
      </div>
      {problem && <p role="alert" className="break-words text-sm text-tone-danger-fg">{problem}</p>}
      {(cards.length > 0 || live) && (
        <ul aria-label="What was heard" aria-live={live ? "off" : "polite"} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {[...(live ? [{ text: live, line: writing ? "Writing it down…" : "Listening…" }] : []), ...cards].slice(0, TRY_CARDS).map((c, i) => (
            <li key={`${i}-${c.line}`} className="flex min-w-0 flex-col gap-1 rounded-md bg-foreground/[0.04] px-3 py-2">
              <span className="text-sm [overflow-wrap:anywhere] text-foreground">“{c.text}”</span>
              <span className="text-xs text-muted-foreground">{c.line}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function TrySpeak({ voice, lang, disabled }: { /** The voice in use; null = not read yet. */ voice: string | null; lang: string; disabled: boolean }) {
  const fieldId = useId();
  const [text, setText] = useState(() => sampleText(lang));
  const [langSeen, setLangSeen] = useState(lang);
  if (lang !== langSeen) { setLangSeen(lang); setText(sampleText(lang)); }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ url: string; line: string; of: string } | null>(null);
  const kept = useRef<string | null>(null);
  useEffect(() => () => { if (kept.current) URL.revokeObjectURL(kept.current); }, []);
  const mine = result?.of === voice ? result : null; // the last sentence belongs to the voice that said it
  const play = (url: string) => new Audio(url).play().catch((e: unknown) => setError(`The browser did not play it: ${e instanceof Error ? e.message : String(e)}`));
  const speak = () => {
    if (!voice) return;
    setBusy(true); setError(null);
    trySpeak({ voice, text: text.trim() }).then((r) => {
      if (!("url" in r)) { setError(tryError(r.error, r.code)); return; }
      if (kept.current) URL.revokeObjectURL(kept.current);
      kept.current = r.url;
      setResult({ url: r.url, of: voice, line: tryLine(r.ms) });
      void play(r.url);
    }, (e: unknown) => setError(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={fieldId} className="text-xs font-medium text-muted-foreground">What it should say</label>
        <textarea id={fieldId} rows={2} maxLength={TRY_TEXT_MAX} value={text} disabled={disabled || busy} onChange={(e) => setText(e.target.value)}
          className="min-h-11 w-full min-w-0 resize-y rounded-md border bg-background px-3 py-2 text-sm shadow-xs focus-ring disabled:opacity-50" />
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="button" variant="outline" className={ACTION} disabled={disabled || busy || !voice || !text.trim()} onClick={speak}>
          {busy ? <ActMark act="speak" className="text-current" /> : <Volume2 aria-hidden />}{busy ? "Speaking…" : "Play"}
        </Button>
        {mine && <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={() => void play(mine.url)}><Play aria-hidden />Play again</Button>}
        {mine && <span role="status" className="min-w-0 break-words text-sm text-muted-foreground">{mine.line}</span>}
      </div>
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
    </div>
  );
}
