import { useState } from "react";
import { CircleCheck, CircleX, Info, ListChecks, Mic, OctagonX, Play, TriangleAlert, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { readOnlyNote, SettingGroup } from "@/components/settings.generic.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { TalkoverTest } from "@/components/voice.talkover.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { useMic } from "@/lib/mic.record.ts";
import { vadStatusLine } from "@/lib/vad.silero.ts";
import type { SpeechRole, SpeechView } from "@/lib/speech.client.ts";
import { usableIn } from "@/lib/speech.gallery.ts";
import { factsOf, heardLine, heroFix, heroLine, NOT_HEARD, secondsLeft, type CheckLine } from "@/lib/voice.abilities.ts";

// Settings › Voice: the status line on top (works, or what is missing with the one button that fixes it), and under More voice
// settings the checks: the facts, "Test everything", "Try the mic" (3 seconds, then what was heard) and the talk-over test.

/** How long Try the mic records before it stops and sends by itself. */
export const TRY_MIC_MS = 3000;
/** Buttons are full width and 44 px high on phones. */
const ACTION = "max-sm:min-h-11 max-sm:w-full";
const LINE_ICON: Readonly<Record<CheckLine["tone"], LucideIcon>> = { ok: CircleCheck, bad: CircleX, info: Info };
const LINE_TONE: Readonly<Record<CheckLine["tone"], string>> = { ok: TONE_CLASSES.success.text, bad: TONE_CLASSES.danger.text, info: "text-muted-foreground" };

/** The status line's picture by tone. */
const HERO_ICON: Partial<Record<keyof typeof TONE_CLASSES, LucideIcon>> = { success: CircleCheck, warning: TriangleAlert, danger: OctagonX };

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
/** The facts, with the model of the last call after the provider's name ("OpenRouter · whisper-large-v3-turbo · 0.4 s · …"). */
export function factsWithModel(view: SpeechView, now: number): { label: string; value: string }[] {
  return factsOf(view, now).map((f) => {
    const role = FACT_ROLE[f.label];
    const model = role ? view.last?.[role]?.model : null;
    if (!model) return f;
    const [who, ...rest] = f.value.split(" · ");
    return { label: f.label, value: [who, model, ...rest].join(" · ") };
  });
}

/** Whether voice works: one sentence, at most one button that fixes it, and the server's notice when there is one. */
export function StatusLine({ view, error, disabled, onRetry }: { view: SpeechView | undefined; error?: Error; disabled: boolean; onRetry: () => void }) {
  const failed = !view && error;
  const hero = heroLine(view);
  const fix = view && heroFix(view);
  const tone = failed ? "danger" : hero.tone;
  const HeroIcon = HERO_ICON[tone] ?? Info;
  return (
    <section aria-labelledby="voice-status-line" data-spot="voice-status" className="flex flex-col gap-1 overflow-hidden rounded-lg bg-card">
      <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <p id="voice-status-line" role={failed ? "alert" : "status"} className="flex min-w-0 items-start gap-2.5 text-base font-medium text-foreground">
            {hero.state === "loading" && !failed
              ? <ActMark act="look" size={16} className="mt-1" />
              : <HeroIcon aria-hidden className={cn("mt-[5px] size-3.5 shrink-0", TONE_CLASSES[tone].text)} />}
            <span className="min-w-0 [overflow-wrap:anywhere]">{failed ? `Couldn't load voice. ${error.message}` : hero.text}</span>
          </p>
          {view?.notice && <p className="pl-6 text-sm text-tone-warning-fg">{view.notice}</p>}
        </div>
        {failed ? <Button type="button" variant="outline" className={ACTION} onClick={onRetry}>Try again</Button>
          : fix && !disabled && <Button type="button" className={cn(ACTION, "shrink-0")} onClick={() => void focusSpot(fix.spot)}>{fix.label}</Button>}
      </div>
      {disabled && <p className="px-4 py-2 text-xs text-muted-foreground">{readOnlyNote()}</p>}
    </section>
  );
}

/** The mic test: records TRY_MIC_MS, counts down, then shows what was heard. */
function useTryMic(view: SpeechView) {
  const [line, setLine] = useState<CheckLine | null>(null);
  const mic = useMic({ onText: () => {}, maxMs: TRY_MIC_MS, onHeard: (h) => setLine(heardLine(view, h)) });
  const busy = mic.state !== "idle";
  const label = mic.state === "sending" ? "Writing it down…" : busy ? `Listening… ${secondsLeft(mic.elapsed, TRY_MIC_MS)}` : "Try the mic";
  const failed: CheckLine | null = mic.message ? { tone: "bad", text: mic.code === "silence" ? NOT_HEARD : mic.message } : null;
  const start = () => { setLine(null); mic.toggle(); };
  return { busy, state: mic.state, label, start, line: busy ? null : failed ?? line };
}

/** The checks. `checking`: Test everything (or the silent check on open) is running. */
export function VoiceChecks({ view, disabled, checking, lines, now, onTest }: {
  view: SpeechView; disabled: boolean; checking: boolean; lines: readonly CheckLine[]; now: number; onTest: () => void;
}) {
  const mic = useTryMic(view);
  const keyed = view.providers.some((p) => usableIn(view, p.id));
  return (
    <SettingGroup title="Check it all" icon={ListChecks}>
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="outline" className={ACTION} data-spot="voice-test" disabled={disabled || !keyed || checking} onClick={onTest}>
            {checking ? <ActMark act="look" className="text-current" /> : <Play aria-hidden />}{checking ? "Checking…" : "Test everything"}
          </Button>
          <Button type="button" variant="outline" className={ACTION} data-spot="voice-try-mic" aria-live="polite" disabled={disabled || !view.listenReady || mic.busy} onClick={mic.start}>
            {mic.state === "sending" ? <ActMark act="hear" className="text-current" /> : mic.state === "recording" ? <ActMark act="speak" className="text-tone-danger-fg" /> : <Mic aria-hidden />}{mic.label}
          </Button>
        </div>
        {!keyed && <p className="text-sm text-muted-foreground">Add a key in step 1 first.</p>}
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm min-[360px]:grid-cols-[auto_minmax(0,1fr)]">
          {factsWithModel(view, now).map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="mb-1 min-w-0 break-words text-foreground min-[360px]:mb-0">{f.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">{vadStatusLine()}</p>
      </div>
      <CheckList lines={mic.line ? [...lines, mic.line] : lines} />
      <TalkoverTest disabled={disabled || !keyed} />
    </SettingGroup>
  );
}
