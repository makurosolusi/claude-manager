import { useEffect, useId, useRef, useState } from "react";
import { Coins, Mic, Play, RotateCcw, Upload, Volume2 } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtClock, getReady, useMic, type Clip } from "@/lib/mic.record.ts";
import { fmtMs, type SpeechProviderId } from "@/lib/speech.client.ts";
import { HERE } from "@/lib/speech.here.ts";
import { costWords, sampleText, tryListen, tryListenUrl, tryPriceWords, trySpeak, TRY_TEXT_MAX, type SpeechModel, type TryHeard } from "@/lib/speech.models.client.ts";
import { NOT_HEARD, secondsLeft } from "@/lib/voice.abilities.ts";

// Settings › Voice › step 2, the try itself: record or upload a clip and read what the model wrote (and send the same clip to
// another model, kept in memory only), or type a sentence and hear the model say it. Real, paid calls; the price comes first.

/** How long Record records before it stops and sends by itself. */
export const TRY_RECORD_MS = 5000;
const TRY_SECONDS = TRY_RECORD_MS / 1000;
/** On this computer a try is free and works like the chat's mic: talk, then press Stop. It stops by itself after this long. */
export const TRY_HERE_MS = 30_000;
/** Transcripts kept side by side, to compare models. */
export const TRY_CARDS = 2;
const ACTION = "max-sm:min-h-11 max-sm:w-full";
const noop = () => {};

/** A failed try in the plan's words: silence reads friendlier, everything else is the server's own sentence. */
export const tryError = (error: string, code?: string | null): string => (code === "silence" ? NOT_HEARD : error);

/** "OpenRouter · whisper-large-v3-turbo · 0.6 s · $0.0001" under a transcript; `model` is the one that wrote it, when it is still the one looked at. */
export function heardLine(h: TryHeard, name: (id: SpeechProviderId) => string, model?: SpeechModel | null): string {
  const m = model?.provider === h.id && model.id === h.model ? model : null;
  return [name(h.id), m?.name ?? h.model, fmtMs(h.ms), costWords(h.usd, { freeTier: !!m?.price?.freeTier, here: h.id === HERE })].filter(Boolean).join(" · ");
}

/** What the next try costs, always above its button. */
const Price = ({ model, amount }: { model: SpeechModel; amount: number }) => (
  <p className="text-sm text-muted-foreground"><Coins aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />Price: <span className="tabular-nums text-foreground">{tryPriceWords(model, amount)}</span></p>
);

export function TryListen({ target, name, disabled }: { target: SpeechModel | null; name: (id: SpeechProviderId) => string; disabled: boolean }) {
  const [cards, setCards] = useState<{ h: TryHeard; line: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const clip = useRef<(() => Promise<Clip>) | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [asked, setAsked] = useState<SpeechModel | null>(null); // the model a recording was started for: another one may be picked meanwhile
  const [live, setLive] = useState(""); // the words so far
  const here = target?.provider === HERE;
  const to = asked ?? target;
  useEffect(() => { if (here && !disabled) getReady(); }, [here, disabled]);
  const add = (h: TryHeard, m: SpeechModel) => setCards((c) => [{ h, line: heardLine(h, name, m) }, ...c].slice(0, TRY_CARDS));
  const mic = useMic({
    onText: noop, onLive: setLive, here, maxMs: here ? TRY_HERE_MS : TRY_RECORD_MS, url: to ? tryListenUrl(to.provider, to.id) : undefined,
    onHeard: (h) => {
      clip.current = h.clip;
      if (asked) add({ text: h.text, id: h.via ?? asked.provider, model: h.model ?? asked.id, ms: asked.provider === HERE ? h.waitedMs : h.ms ?? 0, seconds: null, usd: h.usd ?? null }, asked);
    },
  });
  const run = (get: () => Promise<Clip>, m: SpeechModel) => {
    setBusy(true); setError(null);
    get().then(({ blob, seconds }) => tryListen(blob, blob.type || "audio/webm", m.provider, m.id, seconds))
      .then((r) => ("text" in r ? add(r, m) : setError(tryError(r.error, r.code))), (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  const recording = mic.state !== "idle";
  const hereNow = (recording ? asked : target)?.provider === HERE;
  const label = mic.state === "sending" ? "Writing it down…"
    : hereNow ? (mic.state === "recording" ? `Stop · ${fmtClock(mic.elapsed)}` : `Record up to ${TRY_HERE_MS / 1000} seconds`)
      : recording ? `Listening… ${secondsLeft(mic.elapsed, TRY_RECORD_MS)}` : `Record ${TRY_SECONDS} seconds`;
  const off = disabled || !target || busy || recording;
  const problem = error ?? (mic.message && !recording ? tryError(mic.message, mic.code) : null);
  const again = !!clip.current && !!target && cards.length > 0 && !(cards[0]!.h.id === target.provider && cards[0]!.h.model === target.id);
  return (
    <div className="flex flex-col gap-3">
      {target && <Price model={target} amount={TRY_SECONDS} />}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" className={`${ACTION} tabular-nums`} aria-live={hereNow ? undefined : "polite"} disabled={disabled || !target || busy || mic.state === "sending" || mic.state === "asking"} onClick={() => { setError(null); if (!recording) setAsked(target); mic.toggle(); }}>
          {busy || mic.state === "sending" ? <ActMark act="hear" className="text-current" /> : recording ? <ActMark act="speak" className="text-current" /> : <Mic aria-hidden />}{busy ? "Writing it down…" : label}
        </Button>
        <Button type="button" variant="outline" className={ACTION} disabled={off} onClick={() => file.current?.click()}><Upload aria-hidden />Upload a clip</Button>
        {again && <Button type="button" variant="outline" className={ACTION} disabled={off} onClick={() => clip.current && run(clip.current, target)}><RotateCcw aria-hidden />Same clip with this model</Button>}
        <input ref={file} type="file" accept="audio/*" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f && target) run((clip.current = async () => ({ blob: f, seconds: 0 })), target);
        }} />
      </div>
      {problem && <p role="alert" className="break-words text-sm text-tone-danger-fg">{problem}</p>}
      {(cards.length > 0 || live) && (
        <ul aria-label="What was heard" aria-live={live ? "off" : "polite"} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {live && (
            <li className="flex min-w-0 flex-col gap-1 rounded-md bg-foreground/[0.04] px-3 py-2">
              <span className="text-sm [overflow-wrap:anywhere] text-foreground">“{live}”</span>
              <span className="text-xs text-muted-foreground">{mic.state === "sending" ? "Writing it down…" : "Listening…"}</span>
            </li>
          )}
          {(live ? cards.slice(0, TRY_CARDS - 1) : cards).map((c, i) => (
            <li key={`${i}-${c.line}`} className="flex min-w-0 flex-col gap-1 rounded-md bg-foreground/[0.04] px-3 py-2">
              <span className="text-sm [overflow-wrap:anywhere] text-foreground">“{c.h.text}”</span>
              <span className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{c.line}</span>
            </li>
          ))}
        </ul>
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
  const [result, setResult] = useState<{ url: string; line: string; of: string } | null>(null);
  const kept = useRef<string | null>(null);
  useEffect(() => () => { if (kept.current) URL.revokeObjectURL(kept.current); }, []);
  const limit = target ? tooLong(target, text) : null;
  const of = target ? `${target.provider}|${target.id}|${voice}` : "";
  const mine = result?.of === of ? result : null; // the last sentence belongs to the voice that said it
  const play = (url: string) => new Audio(url).play().catch((e: unknown) => setError(`The browser did not play it: ${e instanceof Error ? e.message : String(e)}`));
  const speak = () => {
    if (!target || !voice) return;
    const voiceLabel = target.voices.find((v) => v.id === voice)?.label ?? voice;
    setBusy(true); setError(null);
    trySpeak({ id: target.provider, model: target.id, voice, text: text.trim() }).then((r) => {
      if (!("url" in r)) { setError(tryError(r.error, r.code)); return; }
      if (kept.current) URL.revokeObjectURL(kept.current);
      kept.current = r.url;
      setResult({ url: r.url, of, line: [name(target.provider), target.name, voiceLabel, fmtMs(r.ms), costWords(r.usd, { approx: true, here: target.provider === HERE })].filter(Boolean).join(" · ") });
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
      {limit && <p role="alert" className="text-sm text-tone-danger-fg">{limit}</p>}
      {target && <Price model={target} amount={text.trim().length} />}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="button" className={ACTION} disabled={disabled || busy || !target || !voice || !!limit || !text.trim()} onClick={speak}>
          {busy ? <ActMark act="speak" className="text-current" /> : <Volume2 aria-hidden />}{busy ? "Speaking…" : "Play"}
        </Button>
        {mine && <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={() => void play(mine.url)}><Play aria-hidden />Play again, free</Button>}
        {mine && <span role="status" className="min-w-0 break-words text-sm text-muted-foreground">{mine.line}</span>}
      </div>
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
    </div>
  );
}
