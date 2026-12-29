import { useId, useRef, useState } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { Select } from "@/components/ui/select.tsx";
import { TryRealtime } from "@/components/speech.realtime.try.tsx";
import { TryListen, TrySpeak } from "@/components/speech.try.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { Field, Step, useReveal } from "@/components/voice.step.tsx";
import { addressOf, inOrder, nameOf, speechError, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { usableIn } from "@/lib/speech.gallery.ts";
import { HERE, heardLanguages, hereCan, hereDoes } from "@/lib/speech.here.ts";
import {
  article, estimateWords, fitsLang, isRetiring, langName, pickTry, priceWords, RETIRING_NOTE, titleOfUse, tryTarget, useProviderModels,
  type ChoiceBody, type ProviderModelsState, type SpeechModel, type TryPick, type UseFilter,
} from "@/lib/speech.models.client.ts";
import { realtimeModel } from "@/lib/speech.realtime.client.ts";
import { secureHint } from "@/lib/secure.context.ts";
import { START_PROVIDER } from "@/lib/voice.abilities.ts";

// Settings › Voice › step 2 Try: a provider, what to try, its model (and voice), the price, then the try. Trying changes
// nothing that is in use; "Use this" does. The provider picked here filters the models and voices under it.

const TRY_USES: readonly UseFilter[] = ["listen", "speak", "live", "realtime"];
const isRole = (u: UseFilter): u is SpeechRole => u === "listen" || u === "speak";
const SPOT: Readonly<Record<SpeechRole, string>> = { listen: "speech-try-listen", speak: "speech-try-speak" };

/** What Try starts on: listening, with the provider the owner chose, else the first one that can be used. */
export const firstTry = (view: SpeechView): TryPick => ({
  provider: view.choice?.listen.primary ?? inOrder(view.providers).find((p) => usableIn(view, p.id) && p.can.includes("listen"))?.id ?? START_PROVIDER, use: "listen", model: null, voice: null,
});

/** "Harper · Female · Bright" */
const voiceWords = (v: SpeechModel["voices"][number]): string =>
  [v.name ?? v.label, v.gender === "female" ? "Female" : v.gender === "male" ? "Male" : null, v.style, v.lang ? langName(v.lang) : null].filter(Boolean).join(" · ");
const modelWords = (m: SpeechModel, role: SpeechRole): string => `${m.name} · ${estimateWords(m.price, role) || priceWords(m.price)}`;

/** The model select: the ones for the owner's language first. */
function ModelOptions({ models, role, lang }: { models: readonly SpeechModel[]; role: SpeechRole; lang: string }) {
  const option = (m: SpeechModel) => <option key={m.id} value={m.id}>{modelWords(m, role)}</option>;
  const fit = models.filter((m) => fitsLang(m, lang));
  const rest = models.filter((m) => !fitsLang(m, lang));
  if (!fit.length || !rest.length) return models.map(option);
  return <><optgroup label={`For ${langName(lang)}`}>{fit.map(option)}</optgroup><optgroup label="Other languages">{rest.map(option)}</optgroup></>;
}

/** The step with its models given: pure apart from the try itself and a failed write. */
export function TryView({ view, write, pick, onPick, state, onRetry, onChoice }: {
  view: SpeechView; write: boolean; pick: TryPick; onPick: (p: TryPick) => void; state: ProviderModelsState; onRetry: () => void;
  /** Writes a choice; resolves once the page has the new view. */ onChoice: (body: ChoiceBody) => Promise<void>;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const change = (patch: Partial<TryPick>) => { setError(null); onPick(pickTry(pick, patch)); };
  useReveal(box, (target) => {
    const use = (Object.keys(SPOT) as SpeechRole[]).find((r) => target.closest(`[data-spot="${SPOT[r]}"]`));
    if (use) change({ use });
  });
  const { provider, use } = pick;
  const who = nameOf(view, provider);
  const inside = provider === HERE ? "this computer" : who; // its name inside a sentence
  const role = isRole(use) ? use : null;
  const a = state.data;
  const { models, model, voice } = tryTarget(a, pick);
  const usable = usableIn(view, provider);
  const typing = !!a && !!role && !models.length && a.list.state === "ok" && provider === "server";
  const choice = role ? view.choice?.[role] : undefined;
  const inUse = !!model && choice?.primary === provider && choice.models[provider] === model.id && (role !== "speak" || choice.voices[provider] === voice);
  const recordHint = role === "listen" ? secureHint("mic") : null;
  const useThis = () => {
    if (!role || !model) return;
    setSaving(true); setError(null);
    onChoice({ role, primary: provider, id: provider, model: model.id, ...(voice ? { voice } : {}) }).catch((e: unknown) => setError(`Couldn't save it: ${speechError(e)}`)).finally(() => setSaving(false));
  };
  const list = a?.list.state;
  const lang = useRef(""); // kept while the next provider's models load, so a typed sentence stays
  if (a) lang.current = a.lang;
  // Stays in place while the next models load: the recorded clip can then go to a model of another provider.
  const shown = usable && (a ? !!model || typing : !state.error);
  const trying = (r: SpeechRole) => (r === "listen" ? <TryListen target={model} name={(x) => nameOf(view, x)} disabled={!write} />
    : <TrySpeak target={model} voice={voice} lang={lang.current} name={(x) => nameOf(view, x)} disabled={!write} />);
  const jump = "max-sm:min-h-11 text-foreground";
  const addKey = <Button type="button" variant="outline" size="sm" className={jump} onClick={() => void focusSpot(`speech-${provider}`)}>Add key</Button>;
  const own = provider === "server" ? realtimeModel(a?.models ?? []) : undefined;
  const getting = (
    <>
      {!a && !state.error && <p role="status" className="text-sm text-muted-foreground">Getting {inside}'s models…</p>}
      {(state.error || list === "failed") && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">Couldn't get {inside}'s models right now.
          <Button type="button" variant="outline" size="sm" className={jump} onClick={onRetry}>Try again</Button></p>
      )}
    </>
  );
  const quiet = (text: string) => <p className="text-sm text-muted-foreground">{text}</p>;
  const realtime = provider === "openrouter" || provider === HERE ? quiet(`${who} has no realtime voice. Pick OpenAI to try one.`)
    : !usable ? <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Add {article(who)} {who} key in step 1 to try its realtime voice.{addKey}</p>
      : provider === "openai" ? <TryRealtime saved={view.choice?.speak.voices.openai} lang={lang.current} disabled={!write} />
        : own ? <TryRealtime key={own.id} saved={view.choice?.speak.voices.server} lang={lang.current} disabled={!write} own={{ model: own.id, address: addressOf(view, provider) }} />
          : list === "ok" || list === "stale" ? quiet(a!.models.length ? `Your server lists ${a!.models.map((m) => m.name).join(", ")}, but claude-manager has no price to count for it, so it can't be tried here.`
            : "Your server lists no realtime model. If you use a proxy, turn one on there (for example gpt-realtime-2.1-mini), then test the connection in step 1 again.")
            : list === "no-address" ? quiet(`Set ${who}'s address in step 1 to list its models.`) : getting;
  const notes = (
    <>
      {getting}
      {!usable && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{hereCan(view, role ?? "listen") ? `${who} is optional: with a key you can try its models here.` : `Add ${article(who)} ${who} key in step 1 to try its models.`}{addKey}</p>
      )}
      {usable && list === "no-address" && <p className="text-sm text-muted-foreground">Set {who}'s address in step 1 to list its models.</p>}
      {role && usable && provider === HERE && !hereCan(view, role) && <p className="text-sm text-muted-foreground">{who} hears {heardLanguages()}, not your language.</p>}
      {role && list === "ok" && !models.length && provider !== "server" && (provider !== HERE || hereCan(view, role)) && <p className="text-sm text-muted-foreground">{who} offers no {role === "listen" ? "speech to text" : "text to speech"} models right now.</p>}
      {!role && a && provider !== HERE && <p className="text-sm text-muted-foreground">{a.models.length ? `${who} lists ${a.models.length} of these: ${a.models.map((m) => m.name).join(", ")}.` : `${who} lists none of these.`}</p>}
      {use === "live" && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Live words show while you talk in a chat, so there is no try here. You choose who writes them in step 3.
          <Button type="button" variant="outline" size="sm" className={jump} onClick={() => void focusSpot("speech-live")}>Open Live words</Button></p>
      )}
      {role === "speak" && model && isRetiring(model) && <p className="flex items-start gap-2 text-sm text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />{RETIRING_NOTE}</p>}
      {recordHint && <p className="text-sm [overflow-wrap:anywhere] text-tone-warning-fg">{recordHint}</p>}
    </>
  );
  return (
    <Step n={2} title="Try it" hint="Hear and compare models before you choose. Trying changes nothing.">
      <div ref={box} className="flex flex-col gap-4 px-4 py-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Provider" htmlFor={`${id}-provider`}>
            <Select id={`${id}-provider`} label="Provider" className="w-full" value={provider} onChange={(e) => change({ provider: e.target.value as TryPick["provider"] })}>
              {inOrder(view.providers).map((p) => <option key={p.id} value={p.id}>{p.name}{usableIn(view, p.id) ? "" : hereDoes(view) ? " · optional" : " · no key yet"}</option>)}
            </Select>
          </Field>
          <Field label="What to try" htmlFor={`${id}-use`}>
            <Select id={`${id}-use`} label="What to try" className="w-full" value={use} onChange={(e) => change({ use: e.target.value as UseFilter })}>
              {TRY_USES.map((u) => <option key={u} value={u}>{titleOfUse(u)}</option>)}
            </Select>
          </Field>
          {role && models.length > 0 && model && (
            <Field label={`Model from ${inside}`} htmlFor={`${id}-model`} className={role === "listen" || !model.voices.length ? "sm:col-span-2" : undefined}>
              <Select id={`${id}-model`} label={`Model from ${inside}`} className="w-full" value={model.id} onChange={(e) => change({ model: e.target.value })}><ModelOptions models={models} role={role} lang={lang.current} /></Select>
            </Field>
          )}
          {typing && <Field label="Model name" htmlFor={`${id}-model`}><Input id={`${id}-model`} value={pick.model ?? ""} placeholder="The name your server uses" autoComplete="off" spellCheck={false} className="max-sm:min-h-11" onChange={(e) => change({ model: e.target.value || null })} /></Field>}
          {role === "speak" && model && model.voices.length > 0 && (
            <Field label="Voice" htmlFor={`${id}-voice`}>
              <Select id={`${id}-voice`} label="Voice" className="w-full" value={voice ?? ""} onChange={(e) => change({ voice: e.target.value })}>
                {model.voices.map((v) => <option key={v.id} value={v.id}>{voiceWords(v)}</option>)}
              </Select>
            </Field>
          )}
          {role === "speak" && a && (typing || (model && !model.voices.length)) && <Field label="Voice name" htmlFor={`${id}-voice`}><Input id={`${id}-voice`} value={pick.voice ?? ""} placeholder="The voice your server uses" autoComplete="off" spellCheck={false} className="max-sm:min-h-11" onChange={(e) => change({ voice: e.target.value || null })} /></Field>}
        </div>
        {use === "realtime" ? realtime : !role && notes}
        {/* Both spots stay on the page for a link; the open one holds what to know and the try. */}
        {(["listen", "speak"] as const).map((r) => <div key={r} data-spot={SPOT[r]} className={role === r ? "flex flex-col gap-4" : "hidden"}>{role === r && <>{notes}{shown && trying(r)}</>}</div>)}
      </div>
      {role && model && usable && (
        <div className="flex flex-col gap-2 bg-muted/20 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <p className="min-w-0 text-sm [overflow-wrap:anywhere] text-muted-foreground">{inUse ? `This is your choice for ${role === "listen" ? "listening" : "speaking"}.` : `Like it? Make ${inside} · ${model.name} your choice for ${role === "listen" ? "listening" : "speaking"}.`}</p>
          {inUse ? <ToneBadge tone="info" icon={Check}>Chosen</ToneBadge>
            : <Button type="button" variant="outline" className="max-sm:min-h-11 shrink-0" busy={saving && "write"} disabled={!write || saving || (role === "speak" && !voice)} onClick={useThis}>{saving ? "Saving…" : "Use this"}</Button>}
        </div>
      )}
      {error && <p role="alert" className="break-words px-4 py-3 text-sm text-tone-danger-fg">{error}</p>}
    </Step>
  );
}

export function TryStep({ view, write, tick, onChoice }: { view: SpeechView; write: boolean; tick: number; onChoice: (body: ChoiceBody) => Promise<void> }) {
  const [pick, setPick] = useState<TryPick>(() => firstTry(view));
  const [again, setAgain] = useState(0);
  const state = useProviderModels(pick.provider, pick.use, tick + again);
  return <TryView view={view} write={write} pick={pick} onPick={setPick} state={state} onRetry={() => setAgain((n) => n + 1)} onChoice={onChoice} />;
}
