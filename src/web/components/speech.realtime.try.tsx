import { useEffect, useId, useRef, useState } from "react";
import { Check, Coins, ListChecks, Play, Square, TriangleAlert, Volume2 } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { Field } from "@/components/voice.step.tsx";
import { fmtMs } from "@/lib/speech.client.ts";
import { sampleText } from "@/lib/speech.models.client.ts";
import {
  checkAllPrice, FAULT_WORDS, READ_MAX_CHARS, readAloud, readPrice, REALTIME_VOICES, realtimeVoice, runCheck, sumCheck, TRIAL_SENTENCES, usdWords, type RealtimeVoice, type TrialRead,
} from "@/lib/speech.realtime.client.ts";

// Settings › Voice › step 2, Realtime: the owner's trial of OpenAI's realtime voice reading a sentence aloud. Each reading is
// compared word for word with the text; the check of 20 shows how often it holds. Nothing here changes what is in use.

const ACTION = "max-sm:min-h-11 max-sm:w-full";
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const SameBadge = ({ read }: { read: TrialRead }) => (read.fault === null
  ? <ToneBadge tone="success" icon={Check}>Word for word</ToneBadge> : <ToneBadge tone="warning" icon={TriangleAlert}>{FAULT_WORDS[read.fault]}</ToneBadge>);

/** What was asked and what was said, one under the other. */
export const BothTexts = ({ read }: { read: TrialRead }) => (
  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
    <dt className="text-muted-foreground">Text</dt><dd className="[overflow-wrap:anywhere]">{read.text}</dd>
    <dt className="text-muted-foreground">It said</dt><dd className="[overflow-wrap:anywhere]">{read.transcript || "Nothing that could be checked"}</dd>
  </dl>
);

/** The check's numbers and every sentence that was not read word for word. `state`: still running, stopped by the owner, or over. */
export function CheckResult({ reads, state }: { reads: readonly TrialRead[]; state: "running" | "stopped" | "over" }) {
  const s = sumCheck(reads);
  const total = TRIAL_SENTENCES.length;
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="text-sm text-foreground">
        <span className="font-medium tabular-nums">{s.same} of {s.read} read word for word.</span>
        <span className="text-muted-foreground">{s.medianMs === null ? "" : ` Middle time ${fmtMs(s.medianMs)} a sentence.`} {usdWords(s.usd)} {state === "running" ? `so far, ${total - s.read} to go.` : "in total."}</span>
        {state === "stopped" && <span className="text-muted-foreground"> You stopped it after {s.read} of {total}; the one being read also costs a little.</span>}
      </p>
      {s.missed.length > 0 && (
        <ul aria-label="Not read word for word" className="flex flex-col gap-2">
          {s.missed.map((r) => <li key={r.text} className="flex min-w-0 flex-col items-start gap-2 rounded-md bg-foreground/[0.04] px-3 py-2"><SameBadge read={r} /><BothTexts read={r} /></li>)}
        </ul>
      )}
    </div>
  );
}

export function TryRealtime({ saved, lang, disabled, own }: {
  /** The owner's voice at this provider. */ saved: string | undefined; lang: string; disabled: boolean;
  /** His own server (Custom) reads: with which of its models, and where the text goes. Absent = OpenAI. */ own?: { model: string; address: string };
}) {
  const id = useId();
  const provider = own ? "server" : undefined;
  const [voice, setVoice] = useState<RealtimeVoice>(() => realtimeVoice(saved));
  const [text, setText] = useState(() => sampleText(lang));
  const [langSeen, setLangSeen] = useState(lang);
  if (lang !== langSeen) { setLangSeen(lang); setText(sampleText(lang)); }
  const [busy, setBusy] = useState<"one" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [heard, setHeard] = useState<(TrialRead & { url: string }) | null>(null);
  const [reads, setReads] = useState<TrialRead[]>([]);
  const [ended, setEnded] = useState<"stopped" | "over">("over");
  const run = useRef<AbortController | null>(null);
  const url = useRef<string | null>(null);
  useEffect(() => () => { run.current?.abort(); if (url.current) URL.revokeObjectURL(url.current); }, []); // leaving stops a paid check
  const play = (src: string) => new Audio(src).play().catch((e: unknown) => setError(`The browser did not play it: ${e instanceof Error ? e.message : String(e)}`));
  const forget = () => { if (url.current) URL.revokeObjectURL(url.current); url.current = null; setHeard(null); };
  const one = () => {
    setBusy("one"); setError(null); forget();
    readAloud(voice, text.trim(), provider).then((r) => {
      if ("error" in r) return setError(r.error);
      url.current = r.url;
      setHeard(r);
      void play(r.url);
    }, (e: unknown) => setError(e instanceof Error ? e.message : String(e))).finally(() => setBusy(null));
  };
  const check = () => {
    const ctrl = (run.current = new AbortController());
    setBusy("check"); setError(null); setReads([]);
    runCheck(voice, (r) => setReads((all) => [...all, r]), ctrl.signal, provider)
      .then((why) => { setEnded(ctrl.signal.aborted ? "stopped" : "over"); setError(why); }, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };
  const off = disabled || busy !== null;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">This is only a trial of the voice.</span> {own ? <span className="[overflow-wrap:anywhere]">{own.model} on your server ({own.address})</span> : "OpenAI's realtime model"} reads a sentence, and claude-manager checks that it said exactly that. Your manager keeps the voice it has now.</p>
      <Field label="Voice" htmlFor={`${id}-voice`}>
        <Select id={`${id}-voice`} label="Voice" className="w-full" value={voice} disabled={off} onChange={(e) => { forget(); setReads([]); setVoice(e.target.value as RealtimeVoice); }}>
          {REALTIME_VOICES.map((v) => <option key={v} value={v}>{cap(v)}</option>)}
        </Select>
      </Field>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-text`} className="text-xs font-medium text-muted-foreground">What it should say</label>
        <textarea id={`${id}-text`} rows={2} maxLength={READ_MAX_CHARS} value={text} disabled={off} onChange={(e) => setText(e.target.value)}
          className="min-h-11 w-full min-w-0 resize-y rounded-md border bg-background px-3 py-2 text-sm shadow-xs focus-ring disabled:opacity-50" />
      </div>
      <p className="text-sm text-muted-foreground"><Coins aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />Price: <span className="tabular-nums text-foreground">{readPrice(text.trim(), own?.model)}</span>{own && ", counted at OpenAI's price. Your server may charge something else."}</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="button" className={ACTION} disabled={off || !text.trim()} onClick={one}>
          {busy === "one" ? <ActMark act="speak" className="text-current" /> :<Volume2 aria-hidden />}{busy === "one" ? "Reading…" : "Read it aloud"}
        </Button>
        {heard && <Button type="button" variant="outline" className={ACTION} disabled={busy === "one"} onClick={() => void play(heard.url)}><Play aria-hidden />Play again, free</Button>}
      </div>
      {heard && (
        <div role="status" className="flex min-w-0 flex-col items-start gap-2 rounded-md bg-foreground/[0.04] px-3 py-2">
          <SameBadge read={heard} />
          <BothTexts read={heard} />
          <span className="text-xs tabular-nums text-muted-foreground">{fmtMs(heard.ms)} · {usdWords(heard.usd)}</span>
        </div>
      )}
      <div className="flex flex-col gap-3 border-t pt-4">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-foreground">Check {TRIAL_SENTENCES.length} sentences</h3>
          <p className="text-sm text-muted-foreground">Fixed sentences in Indonesian and English with numbers, names, and words like "belum", "jangan" and "approved". You see how many were read word for word; nothing is played.</p>
        </div>
        <p className="text-sm text-muted-foreground"><Coins aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />Price: <span className="tabular-nums text-foreground">{checkAllPrice(own?.model)}</span></p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button type="button" variant="outline" className={ACTION} disabled={off} onClick={check}>
            {busy === "check" ? <ActMark act="look" className="text-current" /> :<ListChecks aria-hidden />}{busy === "check" ? `Checking ${Math.min(reads.length + 1, TRIAL_SENTENCES.length)} of ${TRIAL_SENTENCES.length}…` : `Check ${TRIAL_SENTENCES.length} sentences`}
          </Button>
          {busy === "check" && <Button type="button" variant="outline" className={ACTION} onClick={() => run.current?.abort()}><Square aria-hidden />Stop</Button>}
        </div>
        {reads.length > 0 && <CheckResult reads={reads} state={busy === "check" ? "running" : ended} />}
      </div>
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
    </div>
  );
}
