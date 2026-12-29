import { useId } from "react";
import { LanguagePicker } from "@/components/language.picker.tsx";
import { LiveWordsRow } from "@/components/live.preview.row.tsx";
import { VoiceCards } from "@/components/speech.speak.tsx";
import { Step, UseRow } from "@/components/voice.step.tsx";
import { languageName, languageOf } from "@/lib/languages.ts";
import type { ConfigView } from "@/lib/settings.client.ts";
import type { SpeechView } from "@/lib/speech.client.ts";
import { cantOf } from "@/lib/speech.here.ts";
import type { ModelsAnswer, ModelsState, SpeechModel } from "@/lib/speech.models.client.ts";

// Settings › Voice › Your voice: the voice managers speak with, the language it reads in, and the live words.

/** Settings › General › Managers write to me in. */
const OWNER_LANGUAGE_HREF = "#/settings/general?focus=ownerLanguage";

/** The languages the speaking model in use lists (none in use: all speaking models), itself or by its voices; empty = not known. */
export function spokenBy(a: ModelsAnswer | undefined): { codes: string[] } {
  const speaking = a?.models.filter((m) => m.role === "speak") ?? [];
  const used = speaking.find((m) => m.provider === a?.using?.id && m.id === a.using.model);
  return { codes: [...new Set((used ? [used] : speaking).flatMap((m: SpeechModel) => [...(m.languages ?? []), ...(m.voices ?? []).flatMap((v) => (v.lang ? [v.lang] : []))]))] };
}

/**
 * What to know about the spoken language. `lang`: the saved one (null = the managers' own), `owner`: what managers write in (null =
 * they follow the owner's messages). `quiet` shows when the row is open; `missing`: the voice may not manage it.
 */
export function languageNotes(lang: string | null, owner: string | null, a: ModelsAnswer | undefined): { quiet: string | null; missing: string | null } {
  const spoken = lang ?? owner;
  if (!spoken) return { quiet: null, missing: null };
  const [name, theirs] = [languageName(spoken), owner && languageName(owner)];
  const code = languageOf(spoken)?.code;
  const quiet = lang && theirs && theirs !== name ? `Your managers write in ${theirs}; this voice will read it as ${name}.` : null;
  const { codes } = spokenBy(a);
  return { quiet, missing: code && codes.length && !codes.includes(code) ? `These voices don't speak ${name}, so they may read it badly.` : null };
}

/** The language managers' words are read in, with the languages the voices speak first. */
export function LanguageRow({ lang, owner, models, disabled, mute = false, onLang }: {
  /** The saved one: null = the managers' own, undefined = not read yet. */ lang: string | null | undefined;
  /** What managers write in; null = they follow the owner's messages, undefined = not read yet. */ owner: string | null | undefined;
  models: ModelsAnswer | undefined; disabled: boolean; /** This computer can't speak the language. */ mute?: boolean; onLang: (lang: string | null) => void;
}) {
  const id = useId();
  const same = `Same as managers${owner === undefined ? "" : ` (${owner ? languageName(owner) : "follows your messages"})`}`;
  const spoken = lang ?? owner;
  const cantSpeak = `This computer can't speak ${spoken ? languageName(spoken) : "your language"} yet. Pick another language here.`;
  const { quiet, missing } = lang === undefined ? { quiet: null, missing: null }
    : mute ? { quiet: null, missing: cantSpeak } : owner === undefined ? { quiet: null, missing: null } : languageNotes(lang, owner, models);
  const { codes } = spokenBy(models);
  return (
    <UseRow title="Language" spot="voice-lang" line={lang === undefined ? "Loading…" : lang ? languageName(lang) : same} note={missing}>
      {lang !== undefined && (
        <div className="flex flex-col gap-2 px-4 py-3">
          <label htmlFor={id} className="text-sm font-medium text-foreground">Language the voice reads in</label>
          <LanguagePicker id={id} label="Language" none={same} saved={lang} disabled={disabled} onPick={onLang}
            first={codes.length ? { title: "This computer speaks", codes } : undefined} />
          {quiet && <p role="status" className="text-sm text-muted-foreground">{quiet}</p>}
          {owner !== undefined && (
            <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">{owner ? `Managers write to you in ${languageName(owner)}.` : "Managers write to you in the language of your messages."}
              <a href={OWNER_LANGUAGE_HREF} className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-ring sm:min-h-0">Change</a></p>
          )}
        </div>
      )}
    </UseRow>
  );
}

export function UseStep({ view, write, voices, config, lang, owner, onVoice, onConfig, onReload, onLang }: {
  view: SpeechView; write: boolean; voices: ModelsState; config: ConfigView | undefined;
  /** The spoken language: null = the managers' own, undefined = not read yet. */ lang: string | null | undefined; owner: string | null | undefined;
  onVoice: (voice: string) => Promise<void>; /** The settings after a write. */ onConfig: (c: ConfigView) => void;
  onReload: () => void; onLang: (lang: string | null) => void;
}) {
  const speaks = !cantOf(view, "speak");
  return (
    <Step title="Your voice" hint="How your managers sound. The next words use it.">
      {speaks && <VoiceCards voices={voices} write={write} onVoice={onVoice} onRetry={onReload} />}
      <LanguageRow lang={lang} owner={owner} models={voices.data} disabled={!write} mute={cantOf(view, "speak") === "language"} onLang={onLang} />
      {!cantOf(view, "listen") && <LiveWordsRow config={config} disabled={!write} onConfig={onConfig} />}
    </Step>
  );
}
