import { useState } from "react";
import { CircleCheck, CircleX, Info, Mic, LoaderCircle, Play, type LucideIcon } from "lucide-react";
import { READ_ONLY_NOTE } from "@/components/settings.generic.tsx";
import { KeyField } from "@/components/speech.providers.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TalkoverTest } from "@/components/voice.talkover.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { useMic } from "@/lib/mic.record.ts";
import { vadStatusLine } from "@/lib/vad.silero.ts";
import type { SpeechRole, SpeechView } from "@/lib/speech.client.ts";
import { factsOf, heardLine, HERO_KEY, heroHoldsKey, heroLine, NOT_HEARD, secondsLeft, type CheckLine } from "@/lib/voice.abilities.ts";

// Settings › Voice › the status hero: one sentence, three live facts, "Test everything", "Try the mic" (3 seconds,
// then the transcript, who heard it and how fast) and the results checklist. The page owns the data and the checks.

/** How long Try the mic records before it stops and sends by itself. */
export const TRY_MIC_MS = 3000;
/** Buttons are full width and 44 px high on phones. */
const ACTION = "max-sm:min-h-11 max-sm:w-full";
const LINE_ICON: Readonly<Record<CheckLine["tone"], LucideIcon>> = { ok: CircleCheck, bad: CircleX, info: Info };
const LINE_TONE: Readonly<Record<CheckLine["tone"], string>> = { ok: TONE_CLASSES.success.text, bad: TONE_CLASSES.danger.text, info: "text-muted-foreground" };

/** The results of Test everything and Try the mic, one line each with an icon (colour is never the only cue). */
export function CheckList({ lines }: { lines: readonly CheckLine[] }) {
  if (!lines.length) return null;
  return (
    <ul aria-label="Test results" className="flex flex-col gap-1.5 border-t px-4 py-3">
      {lines.map((l, i) => {
        const Icon = LINE_ICON[l.tone];
        return (
          <li key={`${i}-${l.text}`} className="flex min-w-0 items-start gap-2 text-sm">
            <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", LINE_TONE[l.tone])} />
            <span className="sr-only">{l.tone === "ok" ? "Passed: " : l.tone === "bad" ? "Problem: " : ""}</span>
            <span className={cn("min-w-0 break-words", l.tone === "info" ? "text-muted-foreground" : "text-foreground")}>{l.text}</span>
          </li>
        );
      })}
    </ul>
  );
}

const FACT_ROLE: Readonly<Record<string, SpeechRole>> = { "Hears with": "listen", "Speaks with": "speak" };
/** The hero facts, with the model of the last call after the provider's name ("OpenRouter · whisper-large-v3-turbo · 0.4 s · …"). */
export function factsWithModel(view: SpeechView, now: number): { label: string; value: string }[] {
  return factsOf(view, now).map((f) => {
    const role = FACT_ROLE[f.label];
    const model = role ? view.last?.[role]?.model : null;
    if (!model) return f;
    const [who, ...rest] = f.value.split(" · ");
    return { label: f.label, value: [who, model, ...rest].join(" · ") };
  });
}

/** The mic test: records TRY_MIC_MS, counts down, then shows what was heard. */
function useTryMic(view: SpeechView | undefined) {
  const [line, setLine] = useState<CheckLine | null>(null);
  const mic = useMic({ onText: () => {}, maxMs: TRY_MIC_MS, onHeard: (h) => setLine(heardLine(view, h)) });
  const busy = mic.state !== "idle";
  const label = mic.state === "sending" ? "Writing it down…" : busy ? `Listening… ${secondsLeft(mic.elapsed, TRY_MIC_MS)}` : "Try the mic";
  const failed: CheckLine | null = mic.message ? { tone: "bad", text:mic.code === "silence" ? NOT_HEARD : mic.message } : null;
  const start = () => { setLine(null); mic.toggle(); };
  return { busy, label, start, line: busy ? null : failed ?? line };
}

/** The hero card. `checking`: Test everything (or the silent check on open) is running. */
export function VoiceStatus({ view, disabled, checking, lines, now, onTest, onChanged }: {
  view: SpeechView | undefined; disabled: boolean; checking: boolean; lines: readonly CheckLine[]; now: number;
  onTest: () => void; onChanged: (note: string | null) => void;
}) {
  const hero = heroLine(view);
  const mic = useTryMic(view);
  const first = view?.providers.find((p) => p.id === HERO_KEY);
  /** Test everything, Try the mic and the facts appear once a key is saved; before that the key field is the one action. */
  const keyed = !!view?.providers.some((p) => p.keySaved);
  const all = mic.line ? [...lines, mic.line] : lines;
  return (
    <section aria-labelledby="voice-status-line" data-spot="voice-status" className="flex flex-col overflow-hidden rounded-lg border bg-card">
      <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <p id="voice-status-line" role="status" className="flex min-w-0 items-start gap-2 text-base font-medium text-foreground">
          {hero.state === "loading"
            ? <LoaderCircle aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin" />
            : <span aria-hidden className={cn("mt-2 size-2.5 shrink-0 rounded-full", TONE_CLASSES[hero.tone].dot)} />}
          <span className="min-w-0 break-words">{hero.text}</span>
        </p>
        {(!view || keyed) && (
          <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
            <Button type="button" className={ACTION} data-spot="voice-test" disabled={disabled || !view || checking} onClick={onTest}>
              {checking ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Play aria-hidden />}{checking ? "Checking…" : "Test everything"}
            </Button>
            <Button type="button" variant="outline" className={ACTION} data-spot="voice-try-mic" aria-live="polite"
              disabled={disabled || !view?.listenReady || mic.busy} onClick={mic.start}>
              <Mic aria-hidden />{mic.label}
            </Button>
          </div>
        )}
      </div>
      {view && !keyed ? null : view ? (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 px-4 pb-4 text-sm min-[360px]:grid-cols-[auto_minmax(0,1fr)]">
          {factsWithModel(view, now).map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="mb-1 min-w-0 break-words text-foreground min-[360px]:mb-0">{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div aria-hidden className="flex flex-col gap-2 px-4 pb-4">
          {[0, 1, 2].map((i) => <div key={i} className="h-4 w-2/3 rounded bg-muted motion-safe:animate-pulse" />)}
        </div>
      )}
      {view && heroHoldsKey(view) && first && (
        // No key means no Test everything / Try the mic buttons: ⌘K for either lands on this key field instead.
        <div className="flex flex-col gap-2 border-t px-4 py-3" data-spot="voice-test">
          <div data-spot="voice-try-mic" className="flex flex-col gap-2">
            <p className="text-sm font-medium text-foreground">{first.name} key <span className="font-normal text-muted-foreground">· listens and speaks</span></p>
            <KeyField p={first} disabled={disabled} onChanged={onChanged} />
          </div>
        </div>
      )}
      {disabled && <p className="border-t px-4 py-3 text-xs text-muted-foreground">{READ_ONLY_NOTE}</p>}
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">{vadStatusLine()}</p>
      <CheckList lines={all} />
      {view && keyed && <TalkoverTest disabled={disabled} />}
    </section>
  );
}
