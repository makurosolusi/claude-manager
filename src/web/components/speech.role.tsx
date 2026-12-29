import { useId, useState } from "react";
import { Check, CircleCheck, Coins, RefreshCw, ThumbsUp, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { UseRow } from "@/components/voice.step.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtUsd } from "@/lib/format.ts";
import { usableIn } from "@/lib/speech.gallery.ts";
import { inOrder, nameOf, speechError, type ProviderView, type SpeechProviderId, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { AUTO_HERE, HERE, hereCan, notYet } from "@/lib/speech.here.ts";
import {
  article, checkPrice, estimateWords, fitsLang, langName, langWords, priceWords, rankModels, suggestModel, titleOfUse, useModels, type ChoiceBody, type ModelsAnswer, type SpeechModel,
} from "@/lib/speech.models.client.ts";
import { agoText } from "@/lib/voice.client.ts";

// Settings › Voice › step 3 › Speech to text: who listens now, and on a click the provider to choose with and its models with
// their prices. The provider pick and the words here also serve Text to speech (speech.speak.tsx). The page owns the writes.

const WORDS = { listen: { can: "listen", does: "understands", until: "listens" }, speak: { can: "speak", does: "speaks", until: "speaks" } } as const;
/** OpenAI's API gives no prices: they come from the built-in table of speech.openai.ts. */
const OPENAI_PRICE_SOURCE = "Prices from OpenAI's price list (Dec 2026).";
const AUTO = "auto";
const TAP = "max-sm:min-h-11";
/** Models a provider shows before "Show all n". */
const TOP_MODELS = 3;

/** A field that starts from the saved value and follows it until it is changed; a changed draft stays. */
export function useDraft(saved: string): [string, (next: string) => void] {
  const [typed, setTyped] = useState<string | null>(null);
  if (typed === saved) setTyped(null);
  return [typed ?? saved, setTyped];
}

/** "This month $0.03 · 42 min" /"$0.01 · 3,100 characters"; "" while the view has no per-role month. */
export function monthLine(view: SpeechView, role: SpeechRole): string {
  const m = view.monthByRole;
  if (!m) return "";
  return role === "listen" ? `This month ${fmtUsd(m.listen.usd)} · ${Math.round(m.listen.seconds / 60)} min` : `This month ${fmtUsd(m.speak.usd)} · ${fmtInt(m.speak.chars)} characters`;
}

/** Who does the role now ("OpenAI · gpt-transcribe · $0.27 per hour of audio"), or that nobody can yet. */
export function usingLine(a: ModelsAnswer, view: SpeechView): string {
  const u = a.using;
  if (!u) {
    const able = view.providers.filter((p) => p.can.includes(a.role) && usableIn(view, p.id));
    if (!able.length) return `Nothing can ${WORDS[a.role].can} yet. Add a key in step 1.`;
    return able.some((p) => a.providers.some((l) => l.id === p.id && l.state === "failed")) ? "Couldn't get the models right now." : `Nothing can ${WORDS[a.role].can} right now.`;
  }
  const m = a.models.find((x) => x.provider === u.id && x.id === u.model);
  const v = m?.voices.find((x) => x.id === u.voice);
  const voice = u.voice ? `${v?.name ?? v?.label ?? u.voice}${v?.gender ? ` (${v.gender})` : ""}` : null;
  const price = estimateWords(m?.price ?? null, a.role) || priceWords(m?.price ?? null);
  return [nameOf(view, u.id), m?.name ?? u.model, voice, price, u.id === HERE ? notYet(view, a.role) : ""].filter(Boolean).join(" · ");
}

/** The model a provider runs for this role: the owner's pick, else what is used or recommended there. */
export function chosenModel(a: ModelsAnswer, view: SpeechView, id: SpeechProviderId): string | null {
  const own = view.choice?.[a.role]?.models[id];
  if (own && own !== AUTO) return own;
  if (a.using?.id === id) return a.using.model;
  return a.recommended?.id === id ? a.recommended.model : null;
}

/** What picking a model writes: its provider goes first too when another one leads now, so the pick is what runs. */
export const useModelBody = (id: SpeechProviderId, model: string, primary: SpeechProviderId | null, using: SpeechProviderId | undefined): Omit<ChoiceBody, "role"> =>
  ({ id, model, ...((primary ?? using) !== id ? { primary: id } : {}) });

/** `a` with only the models of the owner's chosen provider; all of them in Automatic. Every list of step 3 is drawn from this. */
export function underPrimary(a: ModelsAnswer, primary: SpeechProviderId | null): ModelsAnswer {
  if (!primary) return a;
  return { ...a, models: a.models.filter((m) => m.provider === primary), providers: a.providers.filter((l) => l.id === primary), recommended: a.recommended?.id === primary ? a.recommended : null };
}

/** Why the provider the owner chose is not the one in use, and who does it until then; null when it is in use or Automatic. */
export function whyNotUsed(a: ModelsAnswer, view: SpeechView): string | null {
  const primary = view.choice?.[a.role].primary;
  const p = primary ? view.providers.find((x) => x.id === primary) : undefined;
  if (!p || a.using?.id === p.id) return null;
  const list = a.providers.find((l) => l.id === p.id)?.state;
  const w = WORDS[a.role];
  const named = p.id === "server" && !!view.choice?.[a.role].models.server;
  const why = !p.can.includes(a.role) ? `doesn't ${a.role === "listen" ? "hear" : "speak"} your language`
    : !usableIn(view, p.id) ? (hereCan(view, a.role) ? "has no key" : "has no key yet: add one in step 1")
    : p.status === "refused" ? "refused its key: paste a new one in step 1"
    : list === "no-address" ? "has no usable address: fix it in step 1"
    : p.id === "server" && !named && !a.models.some((m) => m.provider === "server" && m.role === a.role) ? `has no ${a.role === "listen" ? "listening" : "speaking"} model yet: type its name here`
    : `can't ${w.can} right now`;
  return `You chose ${p.name}, but it ${why}. ${a.using ? `${nameOf(view, a.using.id)} ${w.until} until then.` : `Nothing ${w.until} until then.`}`;
}

/** Automatic or one provider, as a native radio group (arrow keys move); 2×2 on phones. Shows SpeechChoice.primary and nothing else. */
export function ProviderPick({ role, view, lang, disabled, onPick }: { role: SpeechRole; view: SpeechView; /** "" until the models are read. */ lang: string; disabled: boolean; onPick: (id: SpeechProviderId | null) => void }) {
  const label = useId();
  const primary = view.choice?.[role].primary ?? null;
  const options: { id: SpeechProviderId | null; name: string }[] = [{ id: null, name: "Automatic" }, ...inOrder(view.providers.filter((p) => p.can.includes(role))).map((p) => ({ id: p.id, name: p.name }))];
  return (
    <div className="flex flex-col gap-2">
      <span id={label} className="text-sm font-medium text-foreground">Provider</span>
      <div role="radiogroup" aria-labelledby={label} className="grid grid-cols-2 gap-0.5 rounded-md bg-muted p-0.5 sm:flex sm:self-start">
        {options.map((o) => (
          <label key={o.name} className={cn("flex min-h-11 cursor-pointer items-center justify-center rounded-sm px-3 text-center text-sm font-medium text-muted-foreground transition-colors sm:min-h-8",
            "hover:text-foreground has-[:checked]:bg-tone-info-bg has-[:checked]:text-tone-info-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60")}>
            <input type="radio" className="sr-only" name={label} checked={primary === o.id} disabled={disabled} onChange={() => onPick(o.id)} />{o.name}
          </label>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">{primary ? `You chose ${nameOf(view, primary)}. If it fails, the next one takes over.`
        : hereCan(view, role) ? AUTO_HERE : `Automatic picks the most reliable provider you connected, with its cheapest ${role === "listen" ? "model" : "voice"} that ${WORDS[role].does} ${lang ? langName(lang) : "your language"}.`}</p>
    </div>
  );
}

/** Said where the owner picked: that pick put its provider first, and one click goes back to Automatic. */
export function NowFirst({ role, name, disabled, onBack }: { role: SpeechRole; name: string; disabled: boolean; onBack: () => void }) {
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium text-foreground">
      <span className="flex items-center gap-1.5"><CircleCheck aria-hidden className="size-4 shrink-0 text-tone-success-fg" />{name} now {WORDS[role].until} first.</span>
      <Button type="button" variant="outline" size="sm" className={TAP} disabled={disabled} onClick={onBack}>Back to Automatic</Button>
    </p>
  );
}

interface Group { p: ProviderView; usable: boolean; list: ModelsAnswer["providers"][number] | undefined; models: SpeechModel[] }
type Ref = { id: SpeechProviderId; model: string } | null;
const is = (r: Ref, m: SpeechModel) => !!r && r.id === m.provider && r.model === m.id;

/** A provider whose model list failed, in plain words: a refusal (401/403) points at the address or key. */
export function failWords(p: Pick<ProviderView, "id" | "name">, why: string | undefined): string {
  const who = p.id === "server" ? "Custom server" : p.name;
  if (/\b40[13]\b/.test(why ?? "")) return `${who} didn't accept the request. Check its ${p.id === "server" ? "address or key" : "key"} in step 1.`;
  return `Couldn't get ${who}'s models right now.`;
}

/**
 * One provider's listening models, best first: the top few (the chosen and suggested pinned), the rest behind Show all; price,
 * languages and tags. `rec` carries the Recommended badge; in Automatic (`auto`) only the model in use is checked, across all providers.
 */
function ModelGroup({ g, a, view, now, write, rec, auto, suggested, onUse, onRefresh }: {
  g: Group; a: ModelsAnswer; view: SpeechView; now: number; write: boolean; rec: Ref; auto: boolean; suggested: Ref;
  onUse: (id: SpeechProviderId, model: string) => void; onRefresh: () => void;
}) {
  const name = useId();
  const [all, setAll] = useState(false);
  const [typed, setTyped] = useDraft(view.choice?.listen.models.server ?? "");
  const { p, list } = g;
  const lang = a.lang;
  const fit = (m: SpeechModel) => fitsLang(m, lang);
  const chosen = chosenModel(a, view, p.id);
  const pinned = (m: SpeechModel) => m.id === chosen || is(rec, m) || is(suggested, m);
  const ranked = rankModels(g.models, fit);
  const ordered = [...ranked.filter(pinned), ...ranked.filter((m) => !pinned(m))];
  const top = ordered.filter((m) => fit(m) || pinned(m)).slice(0, TOP_MODELS);
  const shown = all ? ordered : top;
  const inLang = g.models.filter(fit).length;
  const state = list?.state;
  const source = p.id === HERE ? "Free: it runs on this computer." : p.id === "openai" ? OPENAI_PRICE_SOURCE : p.id === "server" ? "Your own server: no price." : list?.fetchedAt ? `Prices from ${p.name}, updated ${agoText(list.fetchedAt, now)}.` : "";
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-sm text-foreground">{g.models.length ? `${g.models.length} listening model${g.models.length === 1 ? "" : "s"} from ${p.name}${lang && inLang !== g.models.length ? `, ${inLang} in ${langName(lang)}` : ""}` : p.name}</span>
        {p.id !== HERE && <Button type="button" variant="ghost" size="sm" className={TAP} aria-label={`Refresh ${p.name}'s models`} onClick={onRefresh}><RefreshCw aria-hidden />Refresh</Button>}
      </div>
      {!g.usable && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{hereCan(view, "listen") ? "Another model? Add a key." : `Add ${article(p.name)} ${p.name} key in step 1 to use these models.`}
          <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => void focusSpot(`speech-${p.id}`)}>Add key</Button></p>
      )}
      {state === "failed" && <p role="alert" className="flex flex-wrap items-center gap-2 break-words text-sm text-tone-danger-fg"><TriangleAlert aria-hidden className="size-3.5 shrink-0" />{failWords(p, list?.why)}
        <Button type="button" variant="outline" size="sm" className={TAP} onClick={onRefresh}>Try again</Button></p>}
      {state === "stale" && <p className="text-sm text-tone-warning-fg"><LineMark icon={TriangleAlert} />Showing the list from {agoText(list?.fetchedAt, now)}; {p.name} isn't answering.</p>}
      {state === "no-address" && <p className="text-sm text-muted-foreground">Set {p.name}'s address in step 1 to list its models.</p>}
      {state === "ok" && !g.models.length && p.id !== "server" && <p className="text-sm text-muted-foreground">{p.name} offers no listening models right now.</p>}
      {state === "ok" && g.usable && !g.models.length && p.id === "server" && (
        <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) onUse(p.id, typed.trim()); }}>
          <label htmlFor={`${name}-typed`} className="text-sm text-muted-foreground">This server lists no listening models. Type the model name:</label>
          <Input id={`${name}-typed`} value={typed} disabled={!write} autoComplete="off" spellCheck={false} className={cn(TAP, "sm:w-56")} onChange={(e) => setTyped(e.target.value)} />
          <Button type="submit" variant="outline" className={TAP} disabled={!write || !typed.trim()}>Use</Button>
        </form>
      )}
      {shown.length > 0 && (
        <ul role="radiogroup" aria-label={`${p.name} listening model`} className="-mx-4 flex flex-col gap-1">
          {shown.map((m) => (
            <li key={m.id} className="flex flex-col gap-1 px-4 py-1.5 hover:bg-foreground/[0.04] has-[:checked]:bg-tone-info-bg/40 sm:flex-row sm:items-center sm:gap-3">
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input type="radio" name={name} className="size-4 shrink-0" checked={auto ? is(a.using ?? rec, m) : chosen === m.id} disabled={!write || !g.usable} onChange={() => onUse(p.id, m.id)} />
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm font-medium [overflow-wrap:anywhere] text-foreground">{m.name}</span>
                  <span className="break-words text-xs text-muted-foreground">{(priceWords(m.price) || estimateWords(m.price, "listen")) && <LineMark icon={Coins} small />}{[priceWords(m.price), estimateWords(m.price, "listen"), langWords(m, lang)].filter(Boolean).join(" · ")}</span>
                </span>
              </label>
              <span className="flex flex-wrap items-center gap-1.5 max-sm:pb-1.5 max-sm:pl-7">
                {is(rec, m) && <ToneBadge tone="success" icon={ThumbsUp}>Recommended</ToneBadge>}
                {!rec && is(suggested, m) && <ToneBadge tone="success" icon={ThumbsUp}>Suggested</ToneBadge>}
                {checkPrice(m.price) && <ToneBadge tone="warning" icon={Coins}>Check price</ToneBadge>}
                {is(a.using, m) && <ToneBadge tone="info" icon={Check}>In use</ToneBadge>}
                {m.id.endsWith(":free") && <ToneBadge tone="neutral" icon={Coins}>Free variant, limited</ToneBadge>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {ordered.length > top.length && (
        <Button type="button" variant="link" size="sm" className={cn(TAP, "self-start px-0")} aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${ordered.length}`}</Button>
      )}
      {source && g.models.length > 0 && <p className="text-xs text-muted-foreground">{source}</p>}
    </div>
  );
}

export interface RoleProps {
  view: SpeechView; write: boolean; now: number;
  /** Writes a choice; resolves once the page has the new view. */ onChoice: (body: ChoiceBody) => Promise<void>;
}
export interface RoleModels { data: ModelsAnswer | undefined; error: Error | undefined; loading: boolean }

/** Speech to text with its models fetched. */
export function ListenRow(props: RoleProps & { tick: number }) {
  const [refresh, setRefresh] = useState(0);
  const models = useModels("listen", props.tick + refresh, refresh > 0);
  return <ListenView {...props} models={models} onRefresh={() => setRefresh((n) => n + 1)} />;
}

/** ListenRow with its models given: pure apart from a failed write. */
export function ListenView({ view, write, now, onChoice, models, onRefresh }: RoleProps & { models: RoleModels; onRefresh: () => void }) {
  const [error, setError] = useState<string | null>(null);
  /** The provider that a picked model just put first. */
  const [first, setFirst] = useState<SpeechProviderId | null>(null);
  const answer = models.data;
  const primary = view.choice?.listen.primary ?? null;
  const a = answer && underPrimary(answer, primary);
  const choose = (body: Omit<ChoiceBody, "role">, byModel = false) => {
    setError(null);
    onChoice({ role: "listen", ...body }).then(() => { if (body.primary !== undefined) setFirst(byModel ? body.primary : null); }, (e: unknown) => setError(speechError(e)));
  };
  const lead = a ? [a.using?.id, ...a.then] : [];
  const rank = (id: SpeechProviderId) => { const i = lead.indexOf(id); return i < 0 ? lead.length : i; };
  const failed = (id: SpeechProviderId) => Number(a?.providers.find((l) => l.id === id)?.state === "failed");
  const groups: Group[] = inOrder(view.providers.filter((p) => p.can.includes("listen") && (!primary || p.id === primary)))
    .sort((x, y) => failed(x.id) - failed(y.id) || rank(x.id) - rank(y.id))
    .map((p) => ({ p, usable: usableIn(view, p.id), list: a?.providers.find((l) => l.id === p.id), models: a?.models.filter((m) => m.provider === p.id && m.role === "listen") ?? [] }));
  // Without a key nothing is recommended: suggest the cheapest known price in the language, so a fresh install has a start.
  // In Automatic the Recommended badge sits on the model in use, so the badge, the checked radio and the line agree.
  const rec: Ref = a ? (!primary && a.using ? a.using : a.recommended) : null;
  const hint = a && !rec ? suggestModel(a.models.filter((m) => m.role === "listen"), (m) => fitsLang(m, a.lang)) : null;
  const suggested: Ref = rec ?? (hint ? { id: hint.provider, model: hint.id } : null);
  const month = monthLine(view, "listen");
  return (
    <UseRow title={titleOfUse("listen")} warn={answer && !models.loading ? whyNotUsed(answer, view) : null}
      line={answer ? usingLine(answer, view) : models.error ? `Couldn't get the models: ${models.error.message}.` : "Getting the models…"}>
      <div className="flex flex-col gap-3 px-4 py-3" data-spot="speech-listen">
        <ProviderPick role="listen" view={view} lang={a?.lang ?? ""} disabled={!write} onPick={(id) => choose({ primary: id })} />
        {first && first === primary && <NowFirst role="listen" name={nameOf(view, first)} disabled={!write} onBack={() => choose({ primary: null })} />}
        {error && <p role="alert" className="break-words text-sm text-tone-danger-fg"><LineMark icon={TriangleAlert} />Couldn't save it: {error}</p>}
        {models.error && !a && <Button type="button" variant="outline" size="sm" className={cn(TAP, "self-start")} onClick={onRefresh}>Try again</Button>}
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="px-4 py-3 text-sm font-medium text-foreground" data-spot="speech-model-listen">Models and prices</h3>
        {a ? groups.map((g) => (
          <ModelGroup key={g.p.id} g={g} a={a} view={view} now={now} write={write} rec={rec} auto={!primary} suggested={suggested} onUse={(id, model) => choose(useModelBody(id, model, primary, a.using?.id), true)} onRefresh={onRefresh} />
        )) : models.loading && <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Getting the models…</p>}
      </div>
      {month && <p className="px-4 py-2 text-xs tabular-nums text-muted-foreground">{month}</p>}
    </UseRow>
  );
}
