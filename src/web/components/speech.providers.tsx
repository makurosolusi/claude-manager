import { useId, useRef, useState, type FormEvent } from "react";
import { Check, CircleCheck, CircleX, Coins, Info, KeyRound, PlugZap, TriangleAlert, type LucideIcon } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { ActMark } from "@/components/act.mark.tsx";
import { Switch } from "@/components/claude.ui.tsx";
import { saveTokenField } from "@/components/telegram.steps.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import {
  fmtMs, healthWords, monthWords, putSpeechAddress, putSpeechKey, removeSpeechKey, speechError, testProvider, type ProviderTest, type ProviderView, type SpeechView,
} from "@/lib/speech.client.ts";
import { usableIn } from "@/lib/speech.gallery.ts";
import { putCustomOpen, USE_HINT, USE_LABEL, USES } from "@/lib/speech.models.client.ts";

// Settings › Voice › step 1: everything about one provider: its state, its key, its address and the connection test. The key
// field is uncontrolled and emptied after a save, so a key never sits in the DOM; a saved key is never shown.

const TAP = "max-sm:min-h-11";
export const HINT: Readonly<Record<ProviderView["id"], string>> = {
  local: "Listens and speaks here, free and without a key.",
  openrouter: "Many listening and speaking models with one key, paid per use.",
  openai: "Listening and speaking models straight from OpenAI, paid per use.",
  server: "Your own server, or any service that works like OpenAI's.",
};
export const TONE_ICON: Readonly<Record<ToneKey, LucideIcon>> = { success: CircleCheck, warning: TriangleAlert, danger: CircleX, info: Info, neutral: KeyRound };
const LINE_TONE: Readonly<Record<ToneKey, string>> = {
  success: "text-muted-foreground", neutral: "text-muted-foreground", info: "text-muted-foreground", warning: "text-tone-warning-fg", danger: "text-tone-danger-fg",
};
const Problem = ({ text }: { text: string | null | undefined }) => text ? <p role="alert" className="text-sm [overflow-wrap:anywhere] text-tone-danger-fg"><LineMark icon={TriangleAlert} />{text}</p> : null;

/** The masked key field of one provider. A saved, accepted key shows "Key saved" with Replace and Remove; the field opens
 * when there is no key, the key was refused, or on Replace. `spot` keeps old links (voice-key) landing on the Custom key. */
export function KeyField({ p, disabled, spot, optional = false, onChanged }: {
  p: ProviderView; disabled: boolean; spot?: string; /** Custom with "No key needed". */ optional?: boolean; onChanged: (what: "saved" | "removed") => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const open = !p.keySaved || p.status === "refused" || replacing;
  const run = async (what: "saved" | "removed", work: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await work(); setFilled(false); setReplacing(false); onChanged(what); } catch (e) { setError(speechError(e)); } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const key = input.current?.value.trim() ?? "";
    if (key) void run("saved", () => saveTokenField(input.current, key, (t) => putSpeechKey(p.id, t)));
  };
  const remove = p.keySaved && (
    <Button type="button" variant="outline" className={TAP} disabled={disabled || busy} aria-label={`Remove the ${p.name} key`} onClick={() => void run("removed", () => removeSpeechKey(p.id))}>Remove</Button>
  );
  return (
    <div className="flex flex-col gap-1.5" data-spot={spot}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        {open ? <label htmlFor={id} className="text-sm font-medium text-foreground">Key{optional && <span className="font-normal text-muted-foreground"> (optional)</span>}</label> : <span className="text-sm font-medium text-foreground">Key</span>}
        {open && p.keyUrl && <a href={p.keyUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm text-primary underline underline-offset-4 sm:min-h-0">Get {/^[aeiou]/i.test(p.name) ? "an" : "a"} {p.name} key</a>}
      </div>
      {open ? (
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={submit}>
          <Input ref={input} id={id} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy} placeholder={p.keySaved ? "Paste the new key" : "Paste the key"}
            className={TAP} onChange={(e) => setFilled(e.target.value.trim() !== "")} />
          <div className="grid shrink-0 auto-cols-fr grid-flow-col gap-2 sm:flex">
            <Button type="submit" variant={replacing ? "outline" : "default"} className={TAP} busy={busy && "write"} disabled={disabled || busy || !filled}>{busy ? "Saving…" : "Save key"}</Button>
            {replacing ? <Button type="button" variant="ghost" className={TAP} disabled={busy} onClick={() => setReplacing(false)}>Cancel</Button> : remove}
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground"><CircleCheck aria-hidden className="size-4 text-tone-success-fg" />Key saved. It is never shown again.</span>
          <div className="grid auto-cols-fr grid-flow-col gap-2 sm:flex">
            <Button type="button" variant="outline" className={TAP} disabled={disabled || busy} aria-label={`Replace the ${p.name} key`} onClick={() => setReplacing(true)}>Replace</Button>
            {remove}
          </div>
        </div>
      )}
      <Problem text={error} />
    </div>
  );
}

/** A server that answers but lists nothing for voice: what it lists instead, and what to do about it. */
function NoVoiceModels({ p, result, none }: { p: Pick<ProviderView, "id" | "name">; result: ProviderTest; none: NonNullable<ProviderTest["none"]> }) {
  const own = p.id === "server";
  const who = own ? "Your server" : p.name;
  const { listed, names } = none;
  // An unknown name may still be a voice model, so nothing is claimed about it.
  const verdict = listed === 1 ? (result.counts.unknown ? "it is not a known voice model" : "it is not for voice") : result.counts.unknown ? "no known voice model is among them" : "none of them is for voice";
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="flex items-start gap-2 font-medium text-foreground"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-tone-warning-fg" />
        <span className="min-w-0">Connected{fmtMs(result.ms) && ` in ${fmtMs(result.ms)}`}. {listed ? `${who} lists ${listed} model${listed === 1 ? "" : "s"}, but ${verdict}.` : `${who} lists no models.`}</span></p>
      {own && <p className="text-muted-foreground">If you use a proxy, turn its voice models on there (for example gpt-transcribe, tts-1, gpt-realtime-2.1-mini), then test again. If you know a model's name, you can also type it in step 2 or 3.</p>}
      {names.length > 0 && (
        <details>
          <summary className="flex min-h-11 w-fit cursor-pointer items-center text-foreground underline underline-offset-4 focus-ring sm:min-h-0">Show the name{names.length === 1 ? "" : "s"}</summary>
          <ul className="mt-2 grid max-h-60 grid-cols-1 gap-x-4 gap-y-1 overflow-y-auto text-muted-foreground sm:grid-cols-2">
            {names.map((n) => <li key={n} className="[overflow-wrap:anywhere]">{n}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

/** What the connection test found: how many models per use, or the plain reason it failed. */
export function TestResult({ p, result }: { p: Pick<ProviderView, "id" | "name">; result: ProviderTest }) {
  if (!result.ok) return <p className="flex items-start gap-2 text-sm text-tone-danger-fg"><CircleX aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{result.reason ?? `${p.name} didn't accept the connection.`}</span></p>;
  if (p.id === "local") return <p className="flex items-center gap-2 text-sm font-medium text-foreground"><CircleCheck aria-hidden className="size-4 shrink-0 text-tone-success-fg" />It works{fmtMs(result.ms) && `, answered in ${fmtMs(result.ms)}`}.</p>;
  if (result.none) return <NoVoiceModels p={p} result={result} none={result.none} />;
  const shown = USES.filter((u) => u !== "unknown" || result.counts.unknown > 0);
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-2 text-sm font-medium text-foreground"><CircleCheck aria-hidden className="size-4 shrink-0 text-tone-success-fg" />Connected{fmtMs(result.ms) && ` in ${fmtMs(result.ms)}`}. Models found:</p>
      <dl className="grid grid-cols-1 gap-x-4 max-sm:gap-y-1 sm:grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))]">
        {shown.map((u) => (
          <div key={u} className="flex items-center justify-between gap-3 py-1.5 sm:flex-col-reverse sm:items-start sm:justify-end sm:gap-0">
            <dt className="flex min-w-0 flex-col text-sm text-foreground">{USE_LABEL[u]}<span className="text-xs text-muted-foreground">{USE_HINT[u]}</span></dt>
            <dd className={result.counts[u] ? "text-lg font-semibold tabular-nums text-foreground" : "text-lg tabular-nums text-muted-foreground"}>{result.counts[u]}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const plainUrl = (s: string) => s.trim().replace(/\/+$/, "");

/** One provider's panel. `onView`: a write answered the new view; `onReload`: read the view and the models again. */
export function ProviderPanel({ p, view, now, disabled, checking, onView, onReload }: {
  p: ProviderView; view: SpeechView; now: number; disabled: boolean; /** The silent check on opening runs. */ checking: boolean; onView: (v: SpeechView) => void; onReload: () => void;
}) {
  const id = useId();
  const custom = p.id === "server" ? view.custom : undefined;
  const saved = p.address?.baseUrl || custom?.baseUrl || "";
  const fallback = p.address?.defaultUrl ?? "";
  const [text, setText] = useState(saved);
  const [seen, setSeen] = useState(saved);
  if (saved !== seen) { setSeen(saved); setText(saved); }
  const [busy, setBusy] = useState<"address" | "open" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ProviderTest | null>(null);
  const runs = useRef(0); // only the newest test may answer
  const dirty = plainUrl(text) !== plainUrl(saved);
  const ready = usableIn(view, p.id);
  const w = healthWords(p, now, checking);
  const month = p.health ? monthWords(p.health.month, p.free) : "";
  const off = disabled || busy !== null;

  const work = async (what: "address" | "open" | "test", run: (current: () => boolean) => Promise<void>) => {
    const mine = ++runs.current;
    const current = () => mine === runs.current;
    setBusy(what); setError(null); setResult(null);
    try { await run(current); } catch (e) { if (current()) setError(speechError(e)); } finally { if (current()) setBusy(null); }
  };
  const saveAddress = async (to: string | null) => onView(await putSpeechAddress(p.id, to));
  /** Saves a changed address first: the key only goes to a saved address. */
  const test = () => work("test", async (current) => {
    if (dirty) await saveAddress(plainUrl(text));
    const r = await testProvider(p.id);
    if (current()) setResult(r);
    onReload();
  });
  // A key saved before its server has an address: there is nothing to test yet.
  const onKey = (what: "saved" | "removed") => { if (what === "saved" && text.trim()) void test(); else { setResult(null); onReload(); } };
  /** Without a default address, saving an emptied field clears the saved one. */
  const savable = !!text.trim() || !fallback;

  return (
    <div className="flex min-w-0 flex-col gap-5 px-4 py-4">
      <div className="flex flex-col gap-1">
        <p className="min-w-0 text-sm text-foreground">{HINT[p.id]}</p>
        {/* The tab above names the state; this line adds what to know about it. */}
        {w.line && <p role="status" className={`break-words text-sm ${LINE_TONE[w.tone]}`}>{w.tone === "success" ? <LineMark icon={Check} /> : w.tone === "warning" || w.tone === "danger" ? <LineMark icon={TriangleAlert} /> : null}{p.status === "limit" || p.status === "refused" ? `${w.badge}. ` : ""}{w.line}</p>}
        {month && <p className="break-words text-xs text-muted-foreground"><LineMark icon={Coins} small />This month {month}</p>}
      </div>
      <KeyField p={p} disabled={disabled} optional={!!custom?.open} spot={p.id === "server" ? "voice-key" : undefined} onChanged={onKey} />
      <div className="flex flex-col gap-1.5" data-spot={p.id === "server" ? "voice-server" : undefined}>
        <label htmlFor={id} className="text-sm font-medium text-foreground">Address</label>
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); if (dirty && savable) void work("address", () => saveAddress(plainUrl(text) || null)); }}>
          <Input id={id} value={text} disabled={off} placeholder="https://your-server/v1" inputMode="url" autoComplete="off" spellCheck={false} aria-describedby={`${id}-hint`} className={TAP} onChange={(e) => setText(e.target.value)} />
          {(dirty || (fallback && saved !== fallback)) && (
            <div className="grid shrink-0 auto-cols-fr grid-flow-col gap-2 sm:flex">
              {dirty && <Button type="submit" variant="outline" className={TAP} busy={busy === "address" && "write"} disabled={off || !savable}>{busy === "address" ? "Saving…" : "Save"}</Button>}
              {fallback && saved !== fallback ? <Button type="button" variant="outline" className={TAP} disabled={off} aria-label={`Reset the ${p.name} address`} onClick={() => void work("address", () => saveAddress(null))}>Reset</Button>
                : <Button type="button" variant="ghost" className={TAP} disabled={off} onClick={() => setText(saved)}>Undo</Button>}
            </div>
          )}
        </form>
        <p id={`${id}-hint`} className="text-xs [overflow-wrap:anywhere] text-muted-foreground">
          Your key and your voice go only to this address.{fallback && saved !== fallback && ` Reset goes back to ${fallback}.`}
        </p>
        <Problem text={p.address?.problem ?? custom?.addressProblem} />
      </div>
      {custom && (
        <div className="flex items-center gap-2 text-sm">
          <Switch on={custom.open} label="No key needed" busy={off} onToggle={() => void work("open", async () => { onView(await putCustomOpen(!custom.open)); })} />
          <span className="text-foreground">This server needs no key</span>
        </div>
      )}
      <div className="flex flex-col gap-3 empty:hidden" aria-live="polite">
        {ready && !text.trim() ? null : ready ? ( // no address: nothing to test, the problem above says so
          <Button type="button" variant={p.status === "refused" ? "outline" : "default"} className="w-full sm:w-auto sm:self-start" disabled={off} onClick={() => void test()}>
            {busy === "test" ? <ActMark act="web" className="text-current" /> : <PlugZap aria-hidden />}{busy === "test" ? "Testing…" : dirty ? "Save and test" : "Test connection"}
          </Button>
        ) : <p className="text-sm text-muted-foreground">Save the key and the connection is tested at once{p.id === "server" ? ", or turn on “This server needs no key”" : ""}. The test is free.</p>}
        <Problem text={error} />
        {result && <TestResult p={p} result={result} />}
      </div>
    </div>
  );
}
