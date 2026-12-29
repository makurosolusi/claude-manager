import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { UseRow } from "@/components/voice.step.tsx";
import { getJson } from "@/lib/api.client.ts";
import { fmtUsd } from "@/lib/format.ts";
import { resetLiveOptions } from "@/lib/live.options.ts";
import { resetLiveWords } from "@/lib/live.words.ts";
import { CONFIG_PATH, putSetting, type ConfigView } from "@/lib/settings.client.ts";
import { addressOf, nameOf, type SpeechView } from "@/lib/speech.client.ts";
import { firstOf, gotWords, HERE, hereCan, hereOf, postSpeechFiles } from "@/lib/speech.here.ts";
import { titleOfUse, type ProviderModelsState } from "@/lib/speech.models.client.ts";
import { liveModel } from "../../speech/speech.openai.ts";

// Settings › Voice › step 3 › Live words: who writes the chat box's words while the owner speaks (this computer, nobody, the
// browser, OpenAI, or his own server when it lists a model for it), one choice over two settings (speech.livePreview and
// speech.live), and the monthly limit the last two share.

const LIVE_KEY = "speech.livePreview";
const SOURCE_KEY = "speech.live";
const CAP_KEY = "speech.monthlyCapUsd";
const CAP_MAX = 1000; // the setting's range (LIVE_CAP_RANGE)
const TAP = "max-sm:min-h-11";
export type LiveChoice = "off" | "local" | "browser" | "openai" | "server";
/** The choices: this computer first where it hears the owner's language (`here`); the owner's own server only with the model it lists for live words (`own`), or while it is the choice. */
export const liveChoices = (own: string | undefined, choice: LiveChoice, here: boolean): { id: LiveChoice; label: string }[] => [
  ...(here ? [{ id: "local" as const, label: "This computer (free)" }] : []), { id: "off", label: "Nobody" }, { id: "browser", label: "This browser (free)" }, { id: "openai", label: "OpenAI (paid, about $0.017 a minute of speech)" },
  ...(own ? [{ id: "server" as const, label: `Your server, ${own} (counted at OpenAI's price, about $0.017 a minute of speech)` }]
    : choice === "server" ? [{ id: "server" as const, label: "Your server" }] : []),
];
const LINE: Readonly<Record<LiveChoice, string>> = { off: "Off", local: "This computer writes them, free", browser: "This browser writes them, free", openai: "OpenAI writes them, paid", server: "Your server writes them" };
export const LIVE_NOTE = "Where your browser can't do it (some Chromium browsers, Firefox), the chat mic sends the audio so far to your listening provider every 3 seconds instead: a small extra cost. The final text comes from your listening provider.";
const sentTo = (where: string, who: string): string =>
  `Your speech goes to ${where} while you talk, and nothing while it is quiet. When ${who} caught everything you said, that is your message; if not, your listening provider writes it down.`;
/** Why the other writers can't be picked while the owner chose this computer for listening. */
const HERE_NOTE = `This computer listens for you, so it also writes these words. To let another service write them, pick another one under ${titleOfUse("listen")}.`;
/** The browser's note while this computer listens first: what stands in for the browser costs nothing. */
const LIVE_NOTE_HERE = "Where your browser can't do it (some Chromium browsers, Firefox), this computer listens along instead. The final text comes from this computer.";
const noteOf = (choice: LiveChoice, address: string, hears: string | undefined): string => ({
  off: "No words show while you talk. The text comes when you stop.",
  local: `For these words nothing you say leaves this computer. The final text comes from ${hears ?? "whoever listens for you"}.`,
  browser: hears === "this computer" ? LIVE_NOTE_HERE : LIVE_NOTE,
  openai: sentTo("OpenAI", "OpenAI"),
  server: `${sentTo(`your server at ${address}`, "it")} What it really costs is up to your server.`,
})[choice];
const isPaid = (c: LiveChoice): boolean => c === "openai" || c === "server";
/** Why the owner's own server can't write the words now; null = it can, or it is still being asked. */
export function ownProblem(own: ProviderModelsState | undefined): string | null {
  const list = own?.data?.list.state;
  if (list === "needs-key") return "Your server has no key yet: add one in step 1.";
  if (list === "no-address") return "Your server's address can't be used: fix it in step 1.";
  if (own?.error || list === "failed") return "Your server's models can't be read right now.";
  return own?.data && !liveModel(own.data.models) ? "Your server lists no model for live words. If you use a proxy, turn one on there (for example gpt-live-transcribe)." : null;
}

const valueOf = (view: ConfigView | undefined, key: string) => view?.settings.find((r) => r.key === key)?.value;
/**
 * The one choice over the two settings. `here`: this computer hears the owner's language; the browser writes when it doesn't.
 * `mine`: this computer is chosen for listening, so it alone writes, whatever speech.live says.
 */
export function liveChoiceOf(view: ConfigView | undefined, here: boolean, mine = false): LiveChoice {
  const source = valueOf(view, SOURCE_KEY);
  if (valueOf(view, LIVE_KEY) === false) return "off";
  return mine ? "local" : source === "openai" || source === "server" || (source === "local" && here) ? source : "browser";
}
/** What the line says instead of "This computer writes them" while it can't yet; null = it writes. */
export function untilHere(view: SpeechView): string | null {
  const files = hereOf(view)?.files?.listen;
  const coming = files && files.state !== "ready" ? files : null;
  if (view.live?.onlyHere !== "waiting") return coming && `Your browser writes them until this computer is ready (${gotWords(coming)}).`;
  if (!hereCan(view, "listen")) return "No words show: this computer can't hear your language.";
  return `No words show until this computer is ready${coming ? ` (${gotWords(coming)})` : ""}.`;
}
/** The settings a choice writes, in order; off keeps who wrote them before. With `mine`, speech.live is never written. */
export const liveWrites = (to: LiveChoice, now: LiveChoice, mine = false): [key: string, value: unknown][] => {
  if (to === "off") return [[LIVE_KEY, false]];
  const on: [string, unknown][] = now === "off" ? [[LIVE_KEY, true]] : [];
  return mine ? on : [[SOURCE_KEY, to], ...on];
};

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

/** `config` is the newest config the page has (its etag guards each write); a write's answer goes back to the page. */
export function LiveWordsRow({ config, view, disabled, onConfig, onView, onSaved, own }: {
  config: ConfigView | undefined; view: SpeechView; disabled: boolean; onConfig: (c: ConfigView) => void;
  /** The view after this computer started getting its files. */ onView: (v: SpeechView) => void; /** Read the speech view again (the limit). */ onSaved: () => void;
  /** The live models the owner's own server (Custom) lists. */ own?: ProviderModelsState;
}) {
  const name = useId();
  const [savedCap, setSavedCap] = useState<number | null>(null); // the limit just written, until the view has it
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false); // OpenAI was picked without its key
  const here = hereCan(view, "listen");
  const primary = view.choice?.listen.primary;
  const mine = primary === HERE;
  const choice = liveChoiceOf(config, here, mine);
  const listened = useRef(primary);
  useEffect(() => { // who listens changed on this page: speech.live reads differently and the settings' etag is new
    if (listened.current === primary) return;
    listened.current = primary;
    resetLiveOptions(); resetLiveWords();
    getJson<ConfigView>(CONFIG_PATH).then(onConfig, (e: unknown) => setError(`The settings could not be read again: ${e instanceof Error ? e.message : String(e)}`));
  }, [primary]); // eslint-disable-line react-hooks/exhaustive-deps -- only a change of who listens
  const keyed = view.providers.some((p) => p.id === "openai" && p.keySaved);
  const live = view.live;
  const cap = savedCap ?? live?.capUsd ?? 0;
  const save = async (writes: readonly [key: string, value: unknown][]) => {
    if (!config) return;
    setBusy(true); setError(null);
    try {
      let at = config;
      for (const [key, value] of writes) {
        at = await putSetting(key, { value }, at.etag);
        onConfig(at);
        if (key === CAP_KEY) setSavedCap(value as number);
      }
      resetLiveOptions(); resetLiveWords();
      const picked = writes.some(([key, value]) => value === HERE || (mine && key === LIVE_KEY && value === true));
      if (picked && here && untilHere(view)) onView(await postSpeechFiles("listen")); // chosen: its files come now
      else onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const pick = (to: LiveChoice) => {
    setAsked(to === "openai" && !keyed);
    if (to !== "openai" || keyed) void save(liveWrites(to, choice, mine));
  };
  const off = disabled || busy || !config;
  const needsKey = !keyed && (asked || choice === "openai");
  const limit = !!live && (isPaid(choice) || live.usedUsd > 0);
  const missing = choice === "openai" && !keyed ? "OpenAI has no key yet: add one in step 1." : choice === "server" ? ownProblem(own) : null;
  const full = isPaid(choice) && live?.reached ? `This month's limit is reached: ${choice === "openai" ? "OpenAI" : "your server"} stops until next month, or until you raise it. Talking goes on the usual way.` : null;
  const first = firstOf(view, "listen");
  const hears = first === HERE ? "this computer" : first && nameOf(view, first);
  return (
    <UseRow title="Live words" line={config ? (choice === "local" && untilHere(view)) || LINE[choice] : "Loading…"} warn={missing ?? full} spot={limit ? undefined : "speech-live-cap"}>
      <div className="flex flex-col gap-2 px-4 py-3" data-spot="speech-live">
        <span id={name} className="text-sm font-medium text-foreground">Who writes your words while you speak</span>
        <div role="radiogroup" aria-labelledby={name} className="flex flex-col">
          {liveChoices(liveModel(own?.data?.models ?? [])?.id, choice, here || mine).map((o) => (
            <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm [overflow-wrap:anywhere] text-foreground has-[:disabled]:cursor-default has-[:disabled]:text-muted-foreground sm:min-h-9">
              <input type="radio" name={name} className="size-4 shrink-0" checked={choice === o.id} disabled={off || (mine && o.id !== "local" && o.id !== "off")} onChange={() => pick(o.id)} />{o.label}
            </label>
          ))}
        </div>
        {needsKey && (
          <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-tone-warning-fg">OpenAI needs its key first: add one in step 1, then choose it here.
            <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => void focusSpot("speech-openai")}>Add key</Button></p>
        )}
        {!(mine && choice === "local") && <p className="text-sm [overflow-wrap:anywhere] text-muted-foreground">{noteOf(choice, addressOf(view, "server"), hears)}</p>}
        {mine && <p className="text-sm [overflow-wrap:anywhere] text-muted-foreground">{HERE_NOTE}</p>}
        {error && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't save. {error}</p>}
      </div>
      {limit && <div data-spot="speech-live-cap"><MonthlyLimit live={live} cap={cap} disabled={off} onSave={(usd) => void save([[CAP_KEY, usd]])} /></div>}
    </UseRow>
  );
}
