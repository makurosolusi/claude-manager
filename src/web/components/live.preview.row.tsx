import { useId, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { UseRow } from "@/components/voice.step.tsx";
import { fmtUsd } from "@/lib/format.ts";
import { resetLiveOptions } from "@/lib/live.options.ts";
import { resetLiveWords } from "@/lib/live.words.ts";
import { putSetting, type ConfigView } from "@/lib/settings.client.ts";
import type { SpeechView } from "@/lib/speech.client.ts";

// Settings › Voice › step 3 › Live words: who writes the chat box's words while the owner speaks (nobody, the browser or
// OpenAI), one choice over two settings (speech.livePreview and speech.live), and the monthly limit of the paid one.

const LIVE_KEY = "speech.livePreview";
const SOURCE_KEY = "speech.live";
const CAP_KEY = "speech.monthlyCapUsd";
const CAP_MAX = 1000; // the setting's range (LIVE_CAP_RANGE)
const TAP = "max-sm:min-h-11";
export type LiveChoice = "off" | "browser" | "openai";
export const LIVE_CHOICES: readonly { id: LiveChoice; label: string }[] = [
  { id: "off", label: "Nobody" }, { id: "browser", label: "This browser (free)" }, { id: "openai", label: "OpenAI (paid, about $0.017 a minute of speech)" },
];
const LINE: Readonly<Record<LiveChoice, string>> = { off: "Off", browser: "This browser writes them, free", openai: "OpenAI writes them, paid" };
export const LIVE_NOTE = "Where your browser can't do it (some Chromium browsers, Firefox), the chat mic sends the audio so far to your listening provider every 3 seconds instead: a small extra cost. The final text comes from your listening provider.";
const NOTE: Readonly<Record<LiveChoice, string>> = {
  off: "No words show while you talk. The text comes when you stop.",
  browser: LIVE_NOTE,
  openai: "Your speech goes to OpenAI while you talk, and nothing while it is quiet. When OpenAI caught everything you said, that is your message; if not, your listening provider writes it down.",
};

const valueOf = (view: ConfigView | undefined, key: string) => view?.settings.find((r) => r.key === key)?.value;
/** The one choice behind the two settings. */
export const liveChoiceOf = (view: ConfigView | undefined): LiveChoice => (valueOf(view, LIVE_KEY) === false ? "off" : valueOf(view, SOURCE_KEY) === "openai" ? "openai" : "browser");
/** The settings a choice writes, in order; off keeps who wrote them before. */
export const liveWrites = (to: LiveChoice, now: LiveChoice): [key: string, value: unknown][] =>
  (to === "off" ? [[LIVE_KEY, false]] : [[SOURCE_KEY, to], ...(now === "off" ? [[LIVE_KEY, true] as [string, unknown]] : [])]);

/** The monthly limit: what is used and what it is. That it is reached stands on the row's own line. */
function MonthlyLimit({ live, cap, disabled, onSave }: { live: NonNullable<SpeechView["live"]>; cap: number; disabled: boolean; onSave: (usd: number) => void }) {
  const id = useId();
  const [text, setText] = useState(String(cap));
  const [seen, setSeen] = useState(cap);
  if (cap !== seen) { setSeen(cap); setText(String(cap)); }
  const n = Number(text);
  const bad = !text.trim() || !Number.isFinite(n) || n < 0 || n > CAP_MAX;
  return (
    <form className="flex flex-col gap-2 px-4 py-3" onSubmit={(e) => { e.preventDefault(); if (!bad && n !== cap) onSave(n); }}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <label htmlFor={id} className="flex flex-col text-sm font-medium text-foreground">Monthly limit in dollars
          <span className="font-normal tabular-nums text-muted-foreground">{fmtUsd(live.usedUsd)} of {fmtUsd(cap)} used this month</span></label>
        <span className="flex gap-2">
          <Input id={id} value={text} disabled={disabled} inputMode="decimal" autoComplete="off" aria-invalid={bad || undefined} className={`${TAP} w-24`} onChange={(e) => setText(e.target.value)} />
          {text !== String(cap) && <Button type="submit" variant="outline" className={TAP} disabled={disabled || bad}>Save</Button>}
        </span>
      </div>
      {bad && <p role="alert" className="text-sm text-tone-danger-fg">Type an amount from 0 to {CAP_MAX}.</p>}
    </form>
  );
}

/** `config` is the loaded config (its etag guards each write); the row keeps the newest answer after a write. */
export function LiveWordsRow({ config, view, disabled, onSaved }: { config: ConfigView | undefined; view: SpeechView; disabled: boolean; /** Read the speech view again (the limit). */ onSaved: () => void }) {
  const name = useId();
  const [mine, setMine] = useState<ConfigView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false); // OpenAI was picked without its key
  const now = mine ?? config;
  const choice = liveChoiceOf(now);
  const keyed = view.providers.some((p) => p.id === "openai" && p.keySaved);
  const live = view.live;
  const savedCap = valueOf(mine ?? undefined, CAP_KEY);
  const cap = typeof savedCap === "number" ? savedCap : live?.capUsd ?? 0;
  const save = async (writes: readonly [key: string, value: unknown][]) => {
    if (!now) return;
    setBusy(true); setError(null);
    try {
      let at = now;
      for (const [key, value] of writes) { at = await putSetting(key, { value }, at.etag); setMine(at); }
      resetLiveOptions(); resetLiveWords();
      onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const pick = (to: LiveChoice) => {
    setAsked(to === "openai" && !keyed);
    if (to !== "openai" || keyed) void save(liveWrites(to, choice));
  };
  const off = disabled || busy || !now;
  const needsKey = !keyed && (asked || choice === "openai");
  const limit = !!live && (choice === "openai" || live.usedUsd > 0);
  const warn = choice !== "openai" ? null : !keyed ? "OpenAI has no key yet: add one in step 1." : live?.reached ? "This month's limit is reached: OpenAI stops until next month, or until you raise it. Talking goes on the usual way." : null;
  return (
    <UseRow title="Live words" line={now ? LINE[choice] : "Loading…"} warn={warn} spot={limit ? undefined : "speech-live-cap"}>
      <div className="flex flex-col gap-2 px-4 py-3" data-spot="speech-live">
        <span id={name} className="text-sm font-medium text-foreground">Who writes your words while you speak</span>
        <div role="radiogroup" aria-labelledby={name} className="flex flex-col">
          {LIVE_CHOICES.map((o) => (
            <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-foreground sm:min-h-9">
              <input type="radio" name={name} className="size-4 shrink-0" checked={choice === o.id} disabled={off} onChange={() => pick(o.id)} />{o.label}
            </label>
          ))}
        </div>
        {needsKey && (
          <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-tone-warning-fg">OpenAI needs its key first: add one in step 1, then choose it here.
            <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => void focusSpot("speech-openai")}>Add key</Button></p>
        )}
        <p className="text-sm text-muted-foreground">{NOTE[choice]}</p>
        {error && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't save. {error}</p>}
      </div>
      {limit && <div data-spot="speech-live-cap"><MonthlyLimit live={live} cap={cap} disabled={off} onSave={(usd) => void save([[CAP_KEY, usd]])} /></div>}
    </UseRow>
  );
}
