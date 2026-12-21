import { useId, useRef, useState, type FormEvent } from "react";
import { CircleCheck, CircleX, KeyRound, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { OrderEditor, OrderMode, type OnOrder } from "@/components/speech.order.tsx";
import { Switch } from "@/components/claude.ui.tsx";
import { saveTokenField } from "@/components/telegram.steps.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import {
  healthWords, monthWords, putSpeechKey, removeSpeechKey, ROLE_WORDS, speechError, type ProviderView, type SpeechView,
} from "@/lib/speech.client.ts";
import { HERO_KEY, heroHoldsKey } from "@/lib/voice.abilities.ts";

// Settings › Voice › Providers: one card per provider with its health, this month's use and its key (Custom also its
// address and "No key needed"), then the folded Fallback order. The key field is uncontrolled and emptied after a save, so a key never sits in the DOM; a saved key is never shown.

const TAP = "max-sm:min-h-11";
export const HINT: Readonly<Record<ProviderView["id"], string>> = {
  openrouter: "Many listening and speaking models, paid per use.",
  groq: "Fast voice to text with a free tier. Its speaking models are English and Arabic only.",
  server: "Any OpenAI-compatible server: your own, or a service you pay for.",
};
/** Custom's address and "No key needed" writes; each resolves once the page has the new view. */
export interface CustomWrites { onAddress: (baseUrl: string) => Promise<void>; onOpen: (open: boolean) => Promise<void> }
type Custom = NonNullable<SpeechView["custom"]>;

/** The Custom card's Address (saved when it loses focus, only if changed) and its "No key needed" switch. */
function CustomFields({ custom, disabled, writes }: { custom: Custom; disabled: boolean; writes: CustomWrites }) {
  const id = useId();
  const [text, setText] = useState(custom.baseUrl);
  const [seen, setSeen] = useState(custom.baseUrl);
  if (custom.baseUrl !== seen) { setSeen(custom.baseUrl); setText(custom.baseUrl); }
  const [error, setError] = useState<string | null>(null);
  const save = (work: () => Promise<void>) => { setError(null); work().catch((e: unknown) => setError(speechError(e))); };
  return (
    <div className="flex flex-col gap-2" data-spot="voice-server">
      {custom.addressProblem && <p role="alert" className="break-words text-sm text-tone-danger-fg">{custom.addressProblem}</p>}
      <label htmlFor={id} className="text-sm font-medium text-foreground">Address</label>
      <Input id={id} value={text} disabled={disabled} placeholder="https://your-server/v1" inputMode="url" spellCheck={false} className={TAP}
        onChange={(e) => setText(e.target.value)} onBlur={() => { if (text.trim() !== custom.baseUrl) save(() => writes.onAddress(text.trim())); }} />
      <div className="flex items-center gap-2 text-sm">
        <Switch on={custom.open} label="No key needed" busy={disabled} onToggle={() => save(() => writes.onOpen(!custom.open))} />
        <span className="text-foreground">No key needed</span>
      </div>
      {error && <p role="alert" className="break-words text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}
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
            <Input ref={input} id={id} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy} placeholder={p.keySaved ? "Paste the new key" : p.id === "server" ? "Paste the key (optional)" : "Paste the key"}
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
export function ProviderCard({ p, now, disabled, checking = false, keyAbove = false, onChanged, custom }: {
  p: ProviderView; now: number; disabled: boolean; checking?: boolean; onChanged: (note: string | null) => void;
  /** The voice status hero holds this key's field, so the card only points there (one field on the page). */ keyAbove?: boolean;
  /** Custom only: its address and "No key needed". */ custom?: { view: Custom; writes: CustomWrites };
}) {
  const w = healthWords(p, now, checking);
  const Icon = TONE_ICON[w.tone];
  const month = p.health ? monthWords(p.health.month, p.free) : "";
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-3" data-spot={`speech-${p.id}`}>
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium text-foreground">{p.name}</span>
          {p.can.map((r) => <ToneBadge key={r} tone="neutral" className="font-normal text-muted-foreground">{ROLE_WORDS[r]}</ToneBadge>)}
        </div>
        <span role="status" className="min-w-0 max-w-full sm:shrink-0">
          <ToneBadge wrap tone={w.tone} lead={<Icon aria-hidden className={w.tone === "info" ? "size-3.5 shrink-0 motion-safe:animate-spin" : "size-3.5 shrink-0"} />}>{w.badge}</ToneBadge>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{HINT[p.id]}</p>
      {w.line && <p className={`break-words text-sm ${LINE_TONE[w.tone]}`}>{w.line}</p>}
      {month && <p className="break-words text-xs text-muted-foreground">This month {month}</p>}
      {custom && <CustomFields custom={custom.view} disabled={disabled} writes={custom.writes} />}
      {keyAbove ? <p className="text-sm text-muted-foreground">Paste its key in the voice status at the top of this page.</p>
        : <KeyField p={p} disabled={disabled} spot={p.id === "server" ? "voice-key" : undefined} onChanged={onChanged} />}
    </div>
  );
}

/** Cards ready or free to start first; the own speech server (optional) last unless it has a key. Stable otherwise. */
const cardRank = (p: ProviderView) => (p.keySaved ? 0 : p.id === "server" ? 3 : p.free ? 1 : 2);
export const inOrder = (providers: readonly ProviderView[]): ProviderView[] => [...providers].sort((a, b) => cardRank(a) - cardRank(b));

/** The provider cards, then the folded fallback order. Pure; the page owns the data and the writes. */
export function SpeechProviderRows({ view, disabled, onAuto, onOrder, onChanged, note, checking = false, now = Date.now(), custom }: {
  view: SpeechView; disabled: boolean; onAuto: (auto: boolean) => void; onOrder: OnOrder; onChanged: (note: string | null) => void;
  /** A failed write, in the server's words. */ note?: string | null;
  /** A key check is running: cards with a key read Checking…. */ checking?: boolean; now?: number;
  /** Custom's address and "No key needed" writes; without them the card shows its key only. */ custom?: CustomWrites;
}) {
  return (
    <>
      {note && <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">{note}</p>}
      {inOrder(view.providers).map((p) => <ProviderCard key={p.id} p={p} now={now} disabled={disabled} checking={checking} onChanged={onChanged}
        keyAbove={p.id === HERO_KEY && heroHoldsKey(view)} custom={p.id === "server" && view.custom && custom ? { view: view.custom, writes: custom } : undefined} />)}
      <Fold title="Fallback order">
        <OrderMode view={view} disabled={disabled} onAuto={onAuto} onOrder={onOrder} />
        {!view.auto && <OrderEditor view={view} disabled={disabled} onOrder={onOrder} />}
      </Fold>
    </>
  );
}
