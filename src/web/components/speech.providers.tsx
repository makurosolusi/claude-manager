import { useId, useRef, useState, type FormEvent } from "react";
import { CircleCheck, CircleX, KeyRound, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { OrderEditor, OrderMode, type OnOrder } from "@/components/speech.order.tsx";
import { saveTokenField } from "@/components/telegram.steps.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import {
  healthWords, monthWords, putSpeechAuto, putSpeechKey, putSpeechOrder, removeSpeechKey, resetListenCheck, ROLE_WORDS, speechError, useSpeech,
  type ProviderView, type SpeechView,
} from "@/lib/speech.client.ts";

// Settings › Voice › Speech providers: the order control, then one card per provider with its health, this month's use and
// its key. The key field is uncontrolled and emptied after a save, so a key never sits in the DOM; a saved key is never shown.

const TAP = "max-sm:min-h-11";
const HINT: Readonly<Record<ProviderView["id"], string>> = {
  groq: "Free voice to text. Enough for everyday talking and voice notes.",
  openrouter: "Voice to text and speech, paid per use. Takes over when the others fail or hit their limit.",
  server: "Your own speech server; speaks updates. Its address is under Spoken updates › Speech server.",
};
const TONE_ICON: Readonly<Record<ToneKey, LucideIcon>> = { success: CircleCheck, warning: TriangleAlert, danger: CircleX, info: LoaderCircle, neutral: KeyRound };
const LINE_TONE: Readonly<Record<ToneKey, string>> = {
  success: "text-muted-foreground", neutral: "text-muted-foreground", info: "text-muted-foreground", warning: "text-tone-warning-fg", danger: "text-tone-danger-fg",
};

/** The masked key field of one provider. A saved, accepted key shows "Key saved" with Replace and Remove; the field opens
 * when there is no key, the key was refused, or on Replace. `spot` keeps old links (voice-key) landing on the server key. */
export function KeyField({ p, disabled, spot, onChanged }: { p: ProviderView; disabled: boolean; spot?: string; onChanged: (note: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const open = !p.keySaved || p.status === "refused" || replacing;
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true); setError(null);
    try { onChanged(await work()); setFilled(false); setReplacing(false); } catch (e) { setError(speechError(e)); } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const key = input.current?.value.trim() ?? "";
    if (key) void run(async () => { const r = await saveTokenField(input.current, key, (t) => putSpeechKey(p.id, t)); return r.works === false ? r.why ?? "The key was refused." : r.why ?? null; });
  };
  const remove = p.keySaved && (
    <Button type="button" variant="outline" size="sm" className={TAP} disabled={disabled || busy} onClick={() => void run(async () => { await removeSpeechKey(p.id); return null; })}>Remove</Button>
  );
  return (
    <div className="flex flex-col gap-2" data-spot={spot}>
      {open ? (
        <>
          <label htmlFor={id} className="sr-only">{p.name} key</label>
          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={submit}>
            <Input ref={input} id={id} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy} placeholder={p.keySaved ? "Paste the new key" : "Paste the key"}
              className={TAP} onChange={(e) => setFilled(e.target.value.trim() !== "")} />
            <div className="grid shrink-0 auto-cols-fr grid-flow-col gap-2 sm:flex">
              <Button type="submit" size="sm" className={TAP} disabled={disabled || busy || !filled}>{busy ? "Saving…" : "Save"}</Button>
              {replacing ? <Button type="button" variant="ghost" size="sm" className={TAP} disabled={busy} onClick={() => setReplacing(false)}>Cancel</Button> : remove}
            </div>
          </form>
          {p.keyUrl && <a href={p.keyUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center self-start text-sm text-primary underline sm:min-h-0">{p.free ? "Get a free key" : "Get a key"}</a>}
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-muted-foreground">Key saved</span>
          <div className="grid auto-cols-fr grid-flow-col gap-2 max-sm:w-full sm:flex">
            <Button type="button" variant="outline" size="sm" className={TAP} disabled={disabled || busy} aria-label={`Replace the ${p.name} key`} onClick={() => setReplacing(true)}>Replace</Button>
            {remove}
          </div>
        </div>
      )}
      {error && <p role="alert" className="break-words text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}

/** One provider: name, what it does, its health badge and line, this month's use and its key. */
export function ProviderCard({ p, now, disabled, checking = false, onChanged }: { p: ProviderView; now: number; disabled: boolean; checking?: boolean; onChanged: (note: string | null) => void }) {
  const w = healthWords(p, now, checking);
  const Icon = TONE_ICON[w.tone];
  const month = p.health ? monthWords(p.health.month, p.free) : "";
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-3" data-spot={`speech-${p.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium text-foreground">{p.name}</span>
          {p.can.map((r) => <ToneBadge key={r} tone="neutral" className="font-normal text-muted-foreground">{ROLE_WORDS[r]}</ToneBadge>)}
        </div>
        <span role="status" className="min-w-0 max-w-full">
          <ToneBadge tone={w.tone} lead={<Icon aria-hidden className={w.tone === "info" ? "size-3.5 shrink-0 motion-safe:animate-spin" : "size-3.5 shrink-0"} />}>{w.badge}</ToneBadge>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{HINT[p.id]}</p>
      {w.line && <p className={`break-words text-sm ${LINE_TONE[w.tone]}`}>{w.line}</p>}
      {month && <p className="break-words text-xs text-muted-foreground">This month {month}</p>}
      <KeyField p={p} disabled={disabled} spot={p.id === "server" ? "voice-key" : undefined} onChanged={onChanged} />
    </div>
  );
}

/** The order control and the provider cards. Pure; the page owns the data and the writes. */
export function SpeechProviderRows({ view, disabled, onAuto, onOrder, onChanged, note, checking = false, now = Date.now() }: {
  view: SpeechView; disabled: boolean; onAuto: (auto: boolean) => void; onOrder: OnOrder; onChanged: (note: string | null) => void;
  /** A failed write, in the server's words. */ note?: string | null;
  /** A key check is running: cards with a key read Checking…. */ checking?: boolean; now?: number;
}) {
  return (
    <>
      <OrderMode view={view} disabled={disabled} onAuto={onAuto} onOrder={onOrder} />
      {!view.auto && <OrderEditor view={view} disabled={disabled} onOrder={onOrder} />}
      {note && <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">{note}</p>}
      {view.providers.map((p) => <ProviderCard key={p.id} p={p} now={now} disabled={disabled} checking={checking} onChanged={onChanged} />)}
    </>
  );
}

/** The "Speech providers" group with its own data; read-only when the dashboard cannot write. VoicePage replaces it (T-770 Group B). */
export function SpeechProviders({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const { data, error } = useSpeech(tick);
  const [local, setLocal] = useState<SpeechView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const view = local ?? data;
  const apply = (p: Promise<SpeechView>) => p.then((v) => { setLocal(v); setNote(null); }, (e: unknown) => setNote(speechError(e)));
  const onChanged = (text: string | null) => { resetListenCheck(); setNote(text); setLocal(null); setTick((t) => t + 1); };
  return (
    <SettingGroup title="Speech providers">
      {view ? <SpeechProviderRows view={view} disabled={!write} note={note} onAuto={(a) => void apply(putSpeechAuto(a))} onOrder={(r, ids) => void apply(putSpeechOrder(r, ids))} onChanged={onChanged} />
        : error ? <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load Speech providers. {error.message}</p>
        : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>}
    </SettingGroup>
  );
}
