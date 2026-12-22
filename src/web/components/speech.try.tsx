import { useEffect, useId, useRef, useState } from "react";
import { LoaderCircle, Mic, Play, Upload, Volume2 } from "lucide-react";
import { SELECT } from "@/components/budget.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { useMic } from "@/lib/mic.record.ts";
import { fmtMs, type SpeechProviderId } from "@/lib/speech.client.ts";
import { costWords, sampleText, tryListen, tryListenUrl, trySpeak, TRY_TEXT_MAX, type SpeechModel, type TryHeard } from "@/lib/speech.models.client.ts";
import { secondsLeft } from "@/lib/voice.abilities.ts";

// Settings › Voice › Try it: record or upload a clip and read what a listening model wrote (and compare it with another
// model on the same clip, kept in memory only), or type a sentence and hear a speaking model say it. Real, paid calls.

/** How long Record records before it stops and sends by itself. */
export const TRY_RECORD_MS = 5000;
/** Result cards kept for a compare. */
export const TRY_CARDS = 2;
export const SILENCE = "Didn't catch any words. Try again a bit closer.";
const ACTION = "max-sm:min-h-11 max-sm:w-full";
const keyOf = (m: Pick<SpeechModel, "provider" | "id">) => `${m.provider}|${m.id}`;
const noop = () => {};

/** A failed try in the plan's words: silence reads friendlier, everything else is the server's own sentence. */
export const tryError = (error: string, code?: string | null): string => (code === "silence" ? SILENCE : error);

/** "OpenRouter · Whisper Large v3 Turbo · 0.6 s · $0.0001" under a transcript. */
export function heardLine(h: TryHeard, name: (id: SpeechProviderId) => string, models: readonly SpeechModel[]): string {
  const m = models.find((x) => x.provider === h.id && x.id === h.model);
  return [name(h.id), m?.name ?? h.model, fmtMs(h.ms), costWords(h.usd, { freeTier: !!m?.price?.freeTier })].filter(Boolean).join(" · ");
}

export function TryListen({ target, models, name, disabled }: {
  target: SpeechModel | null; models: readonly SpeechModel[]; name: (id: SpeechProviderId) => string; disabled: boolean;
}) {
  const [cards, setCards] = useState<TryHeard[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [other, setOther] = useState("");
  const clip = useRef<{ blob: Blob; seconds: number } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const pickId = useId();
  const add = (h: TryHeard) => setCards((c) => [h, ...c].slice(0, TRY_CARDS));
  const mic = useMic({
    onText: noop, maxMs: TRY_RECORD_MS, url: target ? tryListenUrl(target.provider, target.id) : undefined,
    onHeard: (h) => {
      const seconds = TRY_RECORD_MS / 1000;
      if (h.clip) clip.current = { blob: h.clip, seconds };
      if (target) add({ text: h.text, id: h.via ?? target.provider, model: h.model ?? target.id, ms: h.ms ?? 0, seconds, usd: h.usd ?? null });
    },
  });
  const run = (blob: Blob, m: SpeechModel, seconds: number) => {
    setBusy(true); setError(null);
    tryListen(blob, blob.type || "audio/webm", m.provider, m.id, seconds)
      .then((r) => ("text" in r ? add(r) : setError(tryError(r.error, r.code))), (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  const recording = mic.state !== "idle";
  const label = mic.state === "sending" ? "Writing it down…" : recording ? `Listening… ${secondsLeft(mic.elapsed, TRY_RECORD_MS)}` : "Record 5 seconds";
  const others = models.filter((m) => !target || keyOf(m) !== keyOf(target));
  const compare = others.find((m) => keyOf(m) === other) ?? others[0];
  const off = disabled || !target || busy || recording;
  const micError = mic.message && !recording ? tryError(mic.message, mic.code) : null;
  return (
    <div className="flex flex-col gap-3 px-4 py-3" data-spot="speech-try-listen">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <span className="text-sm font-medium text-foreground">Try it{target && <span className="font-normal text-muted-foreground"> with {target.name}</span>}</span>
        <div className="flex flex-col gap-2 sm:ml-auto sm:flex-row">
          <Button type="button" className={ACTION} aria-live="polite" disabled={disabled || !target || busy || mic.state === "sending" || mic.state === "asking"} onClick={() => { setError(null); mic.toggle(); }}>
            {recording ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Mic aria-hidden />}{label}
          </Button>
          <Button type="button" variant="outline" className={ACTION} disabled={off} onClick={() => file.current?.click()}><Upload aria-hidden />Upload a clip</Button>
          <input ref={file} type="file" accept="audio/*" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f && target) { clip.current = { blob: f, seconds: 0 }; run(f, target, 0); }
          }} />
        </div>
      </div>
      {(error ?? micError) && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error ?? micError}</p>}
      {cards.length > 0 && (
        <ul aria-label="Transcripts" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {cards.map((h, i) => (
            <li key={`${i}-${h.id}-${h.model}`} className="flex min-w-0 flex-col gap-1 rounded-md border px-3 py-2">
              <span className="break-words text-sm text-foreground">“{h.text}”</span>
              <span className="break-words text-xs text-muted-foreground">{heardLine(h, name, models)}</span>
            </li>
          ))}
        </ul>
      )}
      {clip.current && compare && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label htmlFor={pickId} className="text-sm text-muted-foreground">Same clip with</label>
          <select id={pickId} className={cn(SELECT, "max-sm:min-h-11 min-w-0")} value={keyOf(compare)} disabled={off} onChange={(e) => setOther(e.target.value)}>
            {others.map((m) => <option key={keyOf(m)} value={keyOf(m)}>{`${name(m.provider)} · ${m.name}`}</option>)}
          </select>
          <Button type="button" variant="outline" className={ACTION} disabled={off} onClick={() => clip.current && run(clip.current.blob, compare, clip.current.seconds)}>{busy ? "Writing it down…" : "Run"}</Button>
        </div>
      )}
    </div>
  );
}

/** Why a sentence can't be spoken by `m`, or null. */
export const tooLong = (m: SpeechModel, text: string): string | null => {
  const max = Math.min(TRY_TEXT_MAX, m.maxChars ?? TRY_TEXT_MAX);
  return text.length > max ? `${m.name} speaks at most ${max} characters at a time.` : null;
};

export function TrySpeak({ target, voice, lang, name, disabled }: {
  target: SpeechModel | null; voice: string | null; lang: string; name: (id: SpeechProviderId) => string; disabled: boolean;
}) {
  const fieldId = useId();
  const [text, setText] = useState(() => sampleText(lang));
  const [langSeen, setLangSeen] = useState(lang);
  if (lang !== langSeen) { setLangSeen(lang); setText(sampleText(lang)); }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ url: string; line: string } | null>(null);
  const kept = useRef<string | null>(null);
  useEffect(() => () => { if (kept.current) URL.revokeObjectURL(kept.current); }, []);
  const limit = target ? tooLong(target, text) : null;
  const voiceLabel = target?.voices.find((v) => v.id === voice)?.label ?? voice ?? "";
  const play = (url: string) => new Audio(url).play().catch((e: unknown) => setError(`The browser did not play it: ${e instanceof Error ? e.message : String(e)}`));
  const speak = () => {
    if (!target || !voice) return;
    setBusy(true); setError(null);
    trySpeak({ id: target.provider, model: target.id, voice, text: text.trim() }).then((r) => {
      if (!("url" in r)) { setError(tryError(r.error, r.code)); return; }
      if (kept.current) URL.revokeObjectURL(kept.current);
      kept.current = r.url;
      setResult({ url: r.url, line: [name(target.provider), target.name, voiceLabel, fmtMs(r.ms), costWords(r.usd, { approx: true })].filter(Boolean).join(" · ") });
      void play(r.url);
    }, (e: unknown) => setError(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-2 px-4 py-3" data-spot="speech-try-speak">
      <label htmlFor={fieldId} className="text-sm font-medium text-foreground">Try it{target && <span className="font-normal text-muted-foreground"> with {target.name}{voiceLabel && ` · ${voiceLabel}`}</span>}</label>
      <textarea id={fieldId} rows={2} maxLength={TRY_TEXT_MAX} value={text} disabled={disabled || busy} onChange={(e) => setText(e.target.value)}
        className="min-h-11 w-full min-w-0 resize-y rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs focus-ring disabled:opacity-50" />
      {limit && <p role="alert" className="text-sm text-tone-danger-fg">{limit}</p>}
      {target && !voice && <p className="text-sm text-muted-foreground">Pick a voice first.</p>}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="button" className={ACTION} disabled={disabled || busy || !target || !voice || !!limit || !text.trim()} onClick={speak}>
          {busy ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Volume2 aria-hidden />}{busy ? "Speaking…" : "Speak it"}
        </Button>
        {result && <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={() => void play(result.url)}><Play aria-hidden />Play again</Button>}
        {result && <span role="status" className="min-w-0 break-words text-sm text-muted-foreground">{result.line}</span>}
      </div>
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
    </div>
  );
}
