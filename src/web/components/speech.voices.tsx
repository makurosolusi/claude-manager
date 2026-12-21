import { useId, useState } from "react";
import { LoaderCircle, Play } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { langName, sampleText, trySpeak, type SpeechModel } from "@/lib/speech.models.client.ts";

// Settings › Voice › Speaking › Voice: the voices of the chosen speaking model, in the spoken language first, with Show
// all, Find (long lists) and ▶ to hear a sample (a real, paid try of the sample sentence).

/** Find a voice appears above this many voices. */
export const FIND_OVER = 12;
const TAP = "max-sm:min-h-11";
const GENDER = { female: "Female", male: "Male" } as const;

/** "Female · English (US)": what a voice row says under its label. */
export const voiceFacts = (v: SpeechModel["voices"][number]): string =>
  [v.gender ? GENDER[v.gender] : null, v.lang ? langName(v.lang) : null].filter(Boolean).join(" · ");

/** Plays an object URL once and frees it after. */
export function playUrl(url: string): Promise<void> {
  const audio = new Audio(url);
  const free = () => URL.revokeObjectURL(url);
  audio.addEventListener("ended", free, { once: true });
  audio.addEventListener("error", free, { once: true });
  return audio.play();
}

export function VoicePicker({ model, lang, selected, disabled, onPick }: {
  model: SpeechModel; lang: string; selected: string | null; disabled: boolean; onPick: (voice: string) => void;
}) {
  const name = useId();
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const voices = model.voices;
  const inLang = lang ? voices.filter((v) => v.lang === lang) : voices;
  const pool = all || !lang ? voices : inLang;
  const q = query.trim().toLowerCase();
  const shown = q ? pool.filter((v) => `${v.label} ${v.id} ${voiceFacts(v)}`.toLowerCase().includes(q)) : pool;
  const play = (id: string) => {
    setPlaying(id); setError(null);
    trySpeak({ id: model.provider, model: model.id, voice: id, text: sampleText(lang) })
      .then((r) => ("url" in r ? playUrl(r.url) : setError(r.error)))
      .catch((e: unknown) => setError(`The sample did not play: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setPlaying(null));
  };
  return (
    <div className="flex flex-col gap-2 px-4 py-3" data-spot="speech-voice">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">Voice <span className="font-normal text-muted-foreground">for {model.name}</span></span>
        {voices.length > 0 && lang && (
          <span className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {`${inLang.length} voice${inLang.length === 1 ? "" : "s"} in ${langName(lang)}`}
            {inLang.length < voices.length && (
              <Button type="button" variant="link" size="sm" className={cn(TAP, "px-0")} aria-pressed={all} onClick={() => setAll(!all)}>
                {all ? `Only ${langName(lang)}` : `Show all ${voices.length} voices`}
              </Button>
            )}
          </span>
        )}
      </div>
      {voices.length > FIND_OVER && (
        <Input type="search" aria-label="Find a voice" placeholder="Find a voice…" value={query} className={cn(TAP, "sm:w-64")} onChange={(e) => setQuery(e.target.value)} />
      )}
      {voices.length === 0 && model.provider === "server" && (
        <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) onPick(typed.trim()); }}>
          <label htmlFor={`${name}-typed`} className="text-sm text-muted-foreground">This server doesn't list its voices. Type one:</label>
          <Input id={`${name}-typed`} value={typed} disabled={disabled} className={cn(TAP, "sm:w-48")} onChange={(e) => setTyped(e.target.value)} />
          <Button type="submit" size="sm" className={TAP} disabled={disabled || !typed.trim()}>Use</Button>
        </form>
      )}
      {voices.length > 0 && !all && lang && inLang.length === 0 && (
        <p className="text-sm text-muted-foreground">This model has no {langName(lang)} voice. Pick another model, or show all voices.</p>
      )}
      {shown.length > 0 && (
        <ul role="radiogroup" aria-label={`Voice for ${model.name}`} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {shown.map((v) => (
            <li key={v.id} className="flex min-h-11 min-w-0 items-center gap-1 rounded-md border pl-2">
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1">
                <input type="radio" name={name} value={v.id} checked={selected === v.id} disabled={disabled} onChange={() => onPick(v.id)} />
                <span className="flex min-w-0 flex-col">
                  <span className="break-words text-sm text-foreground">{v.label}</span>
                  {voiceFacts(v) && <span className="break-words text-xs text-muted-foreground">{voiceFacts(v)}</span>}
                </span>
              </label>
              <Button type="button" variant="ghost" size="sm" className="size-11 shrink-0 p-0" aria-label={`Play a sample of ${v.label}`}
                disabled={disabled || playing !== null} onClick={() => play(v.id)}>
                {playing === v.id ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Play aria-hidden />}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {q && shown.length === 0 && <p className="text-sm text-muted-foreground">No voice matches “{query.trim()}”.</p>}
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
    </div>
  );
}
