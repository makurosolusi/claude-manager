import { useId, useState } from "react";
import { LanguagePicker } from "@/components/language.picker.tsx";
import { LiveWordsRow } from "@/components/live.preview.row.tsx";
import { OrderEditor, OrderMode } from "@/components/speech.order.tsx";
import { ListenRow } from "@/components/speech.role.tsx";
import { SpeakRow } from "@/components/speech.speak.tsx";
import { Step, UseRow } from "@/components/voice.step.tsx";
import { languageName, languageOf } from "@/lib/languages.ts";
import type { ConfigView } from "@/lib/settings.client.ts";
import { orderLine, putSpeechAuto, putSpeechOrder, speechError, type SpeechView } from "@/lib/speech.client.ts";
import { useModels, useProviderModels, type ChoiceBody, type ModelsAnswer, type SpeechModel } from "@/lib/speech.models.client.ts";

// Settings › Voice › step 3 Use: who listens, who speaks, who takes over, the live words and the spoken language. One plain
// line each; a click opens the choices.

/** Settings › General › Managers write to me in. */
const OWNER_LANGUAGE_HREF = "#/settings/general?focus=ownerLanguage";
/** The languages the voice recognises in a manager's text by itself (voice.plain.ts). */
const OWN_SENTENCES: readonly string[] = ["id", "en"];

/** The languages the speaking model in use lists, itself or by its voices; empty = not known. */
function spokenBy(a: ModelsAnswer | undefined): { model: SpeechModel | undefined; codes: string[] } {
  const model = a?.models.find((m) => m.provider === a.using?.id && m.id === a.using.model && m.role === "speak");
  return { model, codes: [...new Set([...(model?.languages ?? []), ...(model?.voices ?? []).flatMap((v) => (v.lang ? [v.lang] : []))])] };
}

/**
 * What to know about the spoken language. `lang`: the saved one (null = the managers' own), `owner`: what managers write in (null =
 * they follow the owner's messages). `quiet` is no fault; `warn`: the voice in use may not manage it.
 */
export function languageNotes(lang: string | null, owner: string | null, a: ModelsAnswer | undefined): { quiet: string | null; warn: string | null } {
  const spoken = lang ?? owner;
  if (!spoken) return { quiet: null, warn: null };
  const [name, theirs] = [languageName(spoken), owner && languageName(owner)];
  const code = languageOf(spoken)?.code;
  const quiet = lang && theirs && theirs !== name ? `Your managers write in ${theirs}; this voice will read it as ${name}.`
    : !lang && code && !OWN_SENTENCES.includes(code) ? `The voice doesn't take ${name} from your managers by itself. Choose it here to have their words read as ${name}.` : null;
  const { model, codes } = spokenBy(a);
  const voice = model?.voices.find((v) => v.id === a?.using?.voice);
  const warn = !code || !model ? null : voice?.lang && voice.lang !== code ? `The voice in use, ${voice.name ?? voice.label}, speaks ${languageName(voice.lang)}, not ${name}. Choose another one under Text to speech.`
    : codes.length && !codes.includes(code) ? `${model.name} doesn't list ${name}, so it may read it badly. Choose another voice under Text to speech.` : null;
  return { quiet, warn };
}

/** The language managers' words are read in, with the languages the voice in use speaks first. */
export function LanguageRow({ lang, owner, models, disabled, onLang }: {
  /** The saved one: null = the managers' own, undefined = not read yet. */ lang: string | null | undefined;
  /** What managers write in; null = they follow the owner's messages, undefined = not read yet. */ owner: string | null | undefined;
  models: ModelsAnswer | undefined; disabled: boolean; onLang: (lang: string | null) => void;
}) {
  const id = useId();
  const same = `Same as managers${owner === undefined ? "" : ` (${owner ? languageName(owner) : "follows your messages"})`}`;
  const { quiet, warn } = lang === undefined || owner === undefined ? { quiet: null, warn: null } : languageNotes(lang, owner, models);
  const { model, codes } = spokenBy(models);
  return (
    <UseRow title="Language" spot="voice-lang" line={lang === undefined ? "Loading…" : lang ? languageName(lang) : same} warn={warn}>
      {lang !== undefined && (
        <div className="flex flex-col gap-2 px-4 py-3">
          <label htmlFor={id} className="text-sm font-medium text-foreground">Language the voice reads in</label>
          <LanguagePicker id={id} label="Language" none={same} saved={lang} disabled={disabled} onPick={onLang}
            first={model && codes.length ? { title: `${model.name} speaks`, codes } : undefined} />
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

/** Who takes over when the first one fails, on one line. */
export function fallbackLine(view: SpeechView): string {
  const { listen, speak } = orderLine(view);
  return listen === speak ? listen : `Listening: ${listen}. Speaking: ${speak}.`;
}

/** Automatic or your own order, with a failed write under it. */
function FallbackRow({ view, write, onView }: { view: SpeechView; write: boolean; onView: (v: SpeechView) => void }) {
  const [error, setError] = useState<string | null>(null);
  const save = (p: Promise<SpeechView>) => { setError(null); p.then(onView, (e: unknown) => setError(speechError(e))); };
  const onOrder = (role: Parameters<typeof putSpeechOrder>[0], ids: Parameters<typeof putSpeechOrder>[1]) => save(putSpeechOrder(role, ids));
  return (
    <UseRow title="If one fails" line={fallbackLine(view)}>
      <OrderMode view={view} disabled={!write} onAuto={(auto) => save(putSpeechAuto(auto))} onOrder={onOrder} />
      {!view.auto && <OrderEditor view={view} disabled={!write} onOrder={onOrder} />}
      {error && <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't save it: {error}</p>}
    </UseRow>
  );
}

export function UseStep({ view, write, tick, now, config, lang, onChoice, onView, onReload, onLang }: {
  view: SpeechView; write: boolean; tick: number; now: number; config: ConfigView | undefined;
  /** The spoken language: null = the managers' own, undefined = not read yet. */ lang: string | null | undefined;
  onChoice: (body: ChoiceBody) => Promise<void>; onView: (v: SpeechView) => void; onReload: () => void; onLang: (lang: string | null) => void;
}) {
  const own = useProviderModels("server", "live", tick);
  const speaking = useModels("speak", tick);
  const row = config?.settings.find((r) => r.key === "ownerLanguage");
  const owner = !row || row.hidden ? undefined : typeof row.value === "string" ? row.value : null;
  return (
    <Step n={3} title="Use it" hint="What your conversations run on. Automatic is a good start.">
      <ListenRow view={view} write={write} tick={tick} now={now} onChoice={onChoice} />
      <SpeakRow view={view} write={write} tick={tick} now={now} onChoice={onChoice} />
      <FallbackRow view={view} write={write} onView={onView} />
      <LiveWordsRow config={config} view={view} disabled={!write} onSaved={onReload} own={own} />
      <LanguageRow lang={lang} owner={owner} models={speaking.data} disabled={!write} onLang={onLang} />
    </Step>
  );
}
