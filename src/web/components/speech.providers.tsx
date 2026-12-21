import { useId, useRef, useState, type FormEvent } from "react";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { saveTokenField } from "@/components/telegram.steps.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import {
  firstOf, putSpeechKey, putSpeechOrder, removeSpeechKey, resetListenCheck, ROLE_WORDS, speechError, statusWords, toggled, useSpeech,
  type ProviderView, type SpeechProviderId, type SpeechRole, type SpeechView,
} from "@/lib/speech.client.ts";

// Settings › Voice › Speech providers: per provider its status, what it does (Listens / Speaks) in which place, and its
// key. The key field is uncontrolled and emptied after a save, so a key never sits in the DOM; a saved key is never shown.

const TAP = "max-sm:min-h-11";
const PLACE = ["1st", "2nd", "3rd"];
const HINT: Readonly<Record<SpeechProviderId, string>> = {
  groq: "Turns your voice into text. The free tier is enough for everyday voice notes.",
  openrouter: "Turns your voice into text and speaks updates; takes over when the others are at their limit.",
  server: "Your own speech server from Manager voice; speaks updates.",
};

/** Why the last provider of a role cannot be switched off; shown as a line (a `title` never shows on a phone). */
const keepOne = (role: SpeechRole) => `Keep at least one provider that ${ROLE_WORDS[role].toLowerCase()}`;

/** The masked key field of one provider; `spot` keeps old links (voice-key) landing on the server key. */
function KeyField({ p, disabled, spot, onChanged }: { p: ProviderView; disabled: boolean; spot?: string; onChanged: (note: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true); setError(null);
    try { onChanged(await work()); setFilled(false); } catch (e) { setError(speechError(e)); } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const key = input.current?.value.trim() ?? "";
    if (key) void run(async () => { const r = await saveTokenField(input.current, key, (t) => putSpeechKey(p.id, t)); return r.works === false ? r.why ?? "The key was refused." : r.why ?? null; });
  };
  return (
    <div className="flex flex-col gap-2" data-spot={spot}>
      <label htmlFor={id} className="sr-only">{p.name} key</label>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={submit}>
        <Input ref={input} id={id} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy} placeholder={p.keySaved ? "Key saved; paste a new one to replace it" : "Paste the key"}
          className={TAP} onChange={(e) => setFilled(e.target.value.trim() !== "")} />
        <div className="flex shrink-0 gap-2">
          <Button type="submit" size="sm" className={TAP} disabled={disabled || busy || !filled}>{busy ? "Saving…" : "Save"}</Button>
          {p.keySaved && <Button type="button" variant="outline" size="sm" className={TAP} disabled={disabled || busy} onClick={() => void run(async () => { await removeSpeechKey(p.id); return null; })}>Remove</Button>}
        </div>
      </form>
      {p.keyUrl && <a href={p.keyUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm text-primary underline sm:min-h-0">Get a free key</a>}
      {error && <p role="alert" className="break-words text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}

/** One provider row. */
function ProviderRow({ view, p, disabled, onOrder, onChanged }: { view: SpeechView; p: ProviderView; disabled: boolean; onOrder: (role: SpeechRole, ids: SpeechProviderId[]) => void; onChanged: (note: string | null) => void }) {
  const state = statusWords(p);
  return (
    <div className="flex flex-col gap-3 px-4 py-3" data-spot={`speech-${p.id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5"><span className="text-sm font-medium text-foreground">{p.name}</span><span className="text-xs text-muted-foreground">{HINT[p.id]}</span></div>
        <span role="status" className={state.bad ? "text-sm text-tone-danger-fg" : p.status === "ready" ? "text-sm text-tone-success-fg" : "text-sm text-muted-foreground"}>{state.text}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {p.can.map((role) => {
          const place = p[role];
          const next = toggled(view, role, p.id);
          return (
            <div key={role} className="flex items-center gap-2">
              <Button type="button" size="sm" variant={place !== null ? "default" : "outline"} aria-pressed={place !== null} className={TAP} disabled={disabled || next === null}
                title={next === null ? keepOne(role) : undefined} onClick={() => next && onOrder(role, next)}>
                {ROLE_WORDS[role]}{place !== null ? ` · ${PLACE[place] ?? `${place + 1}th`}` : ""}
              </Button>
              {place !== null && place > 0 && (
                <Button type="button" size="sm" variant="outline" className={TAP} disabled={disabled} aria-label={`Use ${p.name} first for ${role === "listen" ? "listening" : "speaking"}`} onClick={() => onOrder(role, firstOf(view, role, p.id))}>Use first</Button>
              )}
            </div>
          );
        })}
      </div>
      {p.can.map((role) => toggled(view, role, p.id) === null && <p key={role} className="text-xs text-muted-foreground">{keepOne(role)}</p>)}
      <KeyField p={p} disabled={disabled} spot={p.id === "server" ? "voice-key" : undefined} onChanged={onChanged} />
    </div>
  );
}

const SPEAK_TOO = "Spoken replies and Conversation also need a key that speaks: OpenRouter or the speech server.";
/** The card's top line: what is missing for listening and for speaking, or that both work. */
export function summaryOf(view: SpeechView): string {
  if (!view.listenReady) return `Voice input needs a key that listens: add a free Groq key below (or OpenRouter).${view.speakReady ? "" : ` ${SPEAK_TOO}`}`;
  if (!view.speakReady) return `Ready to listen. ${SPEAK_TOO}`;
  return "Ready to listen and speak. When one provider fails or hits its limit, the next one takes over.";
}

/** The provider rows. Pure; the API-bound wrapper is SpeechProviders. */
export function SpeechProviderRows({ view, disabled, note, onOrder, onChanged }: { view: SpeechView; disabled: boolean; note?: string | null; onOrder: (role: SpeechRole, ids: SpeechProviderId[]) => void; onChanged: (note: string | null) => void }) {
  const summary = summaryOf(view);
  return (
    <>
      <p role="status" className={view.listenReady ? "px-4 py-3 text-sm text-foreground" : "px-4 py-3 text-sm text-muted-foreground"}>{summary}</p>
      {note && <p role="alert" className="px-4 pb-3 text-sm text-tone-danger-fg">{note}</p>}
      {view.providers.map((p) => <ProviderRow key={p.id} view={view} p={p} disabled={disabled} onOrder={onOrder} onChanged={onChanged} />)}
    </>
  );
}

/** The "Speech providers" group of Settings › Voice; read-only when the dashboard cannot write. */
export function SpeechProviders({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const { data, error } = useSpeech(tick);
  const [local, setLocal] = useState<SpeechView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const view = local ?? data;
  const onOrder = (role: SpeechRole, ids: SpeechProviderId[]) => {
    putSpeechOrder(role, ids).then((v) => { setLocal(v); setNote(null); }, (e: unknown) => setNote(speechError(e)));
  };
  const onChanged = (text: string | null) => { resetListenCheck(); setNote(text); setLocal(null); setTick((t) => t + 1); };
  return (
    <SettingGroup title="Speech providers">
      {view ? <SpeechProviderRows view={view} disabled={!write} note={note} onOrder={onOrder} onChanged={onChanged} />
        : error ? <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load Speech providers. {error.message}</p>
        : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>}
    </SettingGroup>
  );
}
