import { useId, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { SpeakSection } from "@/components/speech.speak.tsx";
import { TryListen } from "@/components/speech.try.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtUsd } from "@/lib/format.ts";
import { speechError, type ProviderView, type SpeechProviderId, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { inOrder } from "@/components/speech.providers.tsx";
import {
  article, checkPrice, estimateWords, langName, langWords, priceWords, rankModels, suggestModel, useModels, type ChoiceBody, type ModelsAnswer, type SpeechModel,
} from "@/lib/speech.models.client.ts";
import { agoText } from "@/lib/voice.client.ts";

// Settings › Voice › Listening and Speaking: what is used now and what takes over, the provider to choose with, each
// provider's live models with their prices, and Try it under them. Speaking is voice first: RoleSection hands it to
// SpeakSection (speech.speak.tsx). The page owns the writes.

export const ROLE_TITLE: Readonly<Record<SpeechRole, string>> = { listen: "Listening · speech to text", speak: "Speaking · text to speech" };
const WORDS = {
  listen: { can: "listen", does: "understands", list: "listening" },
  speak: { can: "speak", does: "speaks", list: "speaking" },
} as const;
/** Groq publishes no prices in its API: they come from the built-in table of speech.models.ts (GROQ_PRICES_AS_OF). */
const GROQ_PRICE_SOURCE = "Prices from Groq's price list (Dec 2026).";
const AUTO = "auto";
const TAP = "max-sm:min-h-11";
/** Models a provider shows before "Show all n". */
const TOP_MODELS = 3;
const keyOf = (id: SpeechProviderId, model: string) => `${id}|${model}`;

/** True when a model serves `lang`: any language, the language listed, or (speaking) a voice in it. */
export const fitsLang = (m: SpeechModel, lang: string): boolean =>
  !lang || m.languages === null || m.languages.includes(lang) || m.voices.some((v) => v.lang === lang);

/** "This month $0.03 · 42 min" / "$0.01 · 3,100 characters"; "" while the view has no per-role month. */
export function monthLine(view: SpeechView, role: SpeechRole): string {
  const m = view.monthByRole;
  if (!m) return "";
  return role === "listen" ? `This month ${fmtUsd(m.listen.usd)} · ${Math.round(m.listen.seconds / 60)} min` : `This month ${fmtUsd(m.speak.usd)} · ${fmtInt(m.speak.chars)} characters`;
}

/** The Using line and the fallback line, in the plan's words; a provider with a free tier (`free`) runs free until its limit. */
export function usingWords(a: ModelsAnswer, role: SpeechRole, name: (id: SpeechProviderId) => string, free: (id: SpeechProviderId) => boolean = () => false): { using: string; then: string } {
  const then = a.then.length ? `If it fails: ${a.then.map(name).join(" → ")}.` : "Nothing takes over if it fails. Add another provider's key.";
  if (!a.using) return { using: `Nothing can ${WORDS[role].can} yet. Add a key in Providers.`, then: "" };
  const m = a.models.find((x) => x.provider === a.using!.id && x.id === a.using!.model);
  const voice = a.using.voice ? m?.voices.find((v) => v.id === a.using!.voice)?.label ?? a.using.voice : null;
  const price = priceWords(m?.price ?? null);
  const cost = free(a.using.id) ? `free tier, then ${price.charAt(0).toLowerCase()}${price.slice(1)}` : price;
  return { using: ["Using " + name(a.using.id), m?.name ?? a.using.model, voice, cost].filter(Boolean).join(" · "), then };
}

/** The model a provider runs for this role: the owner's pick, else what is used or recommended there. */
export function chosenModel(a: ModelsAnswer, view: SpeechView, id: SpeechProviderId): string | null {
  const own = view.choice?.[a.role]?.models[id];
  if (own && own !== AUTO) return own;
  if (a.using?.id === id) return a.using.model;
  return a.recommended?.id === id ? a.recommended.model : null;
}

/** Choose with: Automatic or one provider, as a native radio group (arrow keys move); 2×2 on phones. */
function ProviderPick({ role, primary, providers, disabled, onPick }: { role: SpeechRole; primary: SpeechProviderId | null; providers: readonly ProviderView[]; disabled: boolean; onPick: (id: SpeechProviderId | null) => void }) {
  const label = useId();
  const options: { id: SpeechProviderId | null; name: string }[] = [{ id: null, name: "Automatic" }, ...providers.map((p) => ({ id: p.id, name: p.name }))];
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
      <span id={label} className="text-sm text-muted-foreground">Choose with</span>
      <div role="radiogroup" aria-labelledby={label} className="grid grid-cols-2 gap-0.5 rounded-md border bg-muted p-0.5 sm:flex">
        {options.map((o) => (
          <label key={o.name} className={cn("flex min-h-11 cursor-pointer items-center justify-center rounded-sm px-3 text-center text-sm font-medium text-muted-foreground transition-colors sm:min-h-8",
            "hover:text-foreground has-[:checked]:bg-tone-info-bg has-[:checked]:text-tone-info-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60")}>
            <input type="radio" className="sr-only" name={label} checked={primary === o.id} disabled={disabled} onChange={() => onPick(o.id)} />{o.name}
          </label>
        ))}
      </div>
    </div>
  );
}

interface Group { p: ProviderView; usable: boolean; list: ModelsAnswer["providers"][number] | undefined; models: SpeechModel[] }
type Ref = { id: SpeechProviderId; model: string } | null;
const is = (r: Ref, m: SpeechModel) => !!r && r.id === m.provider && r.model === m.id;

/** A provider whose model list failed, in plain words: a refusal (401/403) points at the address or key. */
export function failWords(p: Pick<ProviderView, "id" | "name">, why: string | undefined): string {
  const who = p.id === "server" ? "Custom server" : p.name;
  if (/\b40[13]\b/.test(why ?? "")) return `${who} didn't accept the request — check its ${p.id === "server" ? "address or key" : "key"} in Providers.`;
  return `Couldn't get ${who}'s models right now.`;
}

/**
 * One provider's models, best first: the top few (the chosen and suggested pinned), the rest behind Show all; price, languages,
 * tags and Try. `rec` carries the Recommended badge; in Automatic (`auto`) only the model in use is checked, across all providers.
 */
function ModelGroup({ g, a, role, view, now, write, focusKey, rec, auto, suggested, onUse, onTry, onRefresh }: {
  g: Group; a: ModelsAnswer; role: SpeechRole; view: SpeechView; now: number; write: boolean; focusKey: string | null; rec: Ref; auto: boolean; suggested: Ref;
  onUse: (id: SpeechProviderId, model: string) => void; onTry: (m: SpeechModel) => void; onRefresh: () => void;
}) {
  const name = useId();
  const [all, setAll] = useState(false);
  const [typed, setTyped] = useState("");
  const { p, list } = g;
  const lang = a.lang;
  const fit = (m: SpeechModel) => fitsLang(m, lang);
  const chosen = chosenModel(a, view, p.id);
  const pinned = (m: SpeechModel) => m.id === chosen || is(rec, m) || is(suggested, m);
  const ranked = rankModels(g.models, fit);
  const ordered = [...ranked.filter(pinned), ...ranked.filter((m) => !pinned(m))];
  const fitting = ordered.filter((m) => fit(m) || pinned(m));
  const top = fitting.slice(0, TOP_MODELS);
  const shown = all ? ordered : top;
  const inLang = g.models.filter(fit).length;
  const state = list?.state;
  const source = p.id === "groq" ? GROQ_PRICE_SOURCE : p.id === "server" ? "Your own server: no price." : list?.fetchedAt ? `Prices from ${p.name}, updated ${agoText(list.fetchedAt, now)}.` : "";
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">{g.models.length ? `${g.models.length} ${WORDS[role].list} model${g.models.length === 1 ? "" : "s"} from ${p.name}${lang && inLang !== g.models.length ? `, ${inLang} in ${langName(lang)}` : ""}` : p.name}</span>
        <Button type="button" variant="ghost" size="sm" className={TAP} aria-label={`Refresh ${p.name}'s models`} onClick={onRefresh}><RefreshCw aria-hidden />Refresh</Button>
      </div>
      {!g.usable && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Add {article(p.name)} {p.name} key in Providers to use these models.
          <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => void focusSpot(`speech-${p.id}`)}>Add key</Button></p>
      )}
      {state === "failed" && <p role="alert" className="flex flex-wrap items-center gap-2 break-words text-sm text-tone-danger-fg">{failWords(p, list?.why)}
        <Button type="button" variant="outline" size="sm" className={TAP} onClick={onRefresh}>Try again</Button></p>}
      {state === "stale" && <p className="text-sm text-tone-warning-fg">Showing the list from {agoText(list?.fetchedAt, now)}; {p.name} isn't answering.</p>}
      {state === "no-address" && <p className="text-sm text-muted-foreground">Set {p.name}'s address in Providers to list its models.</p>}
      {state === "ok" && !g.models.length && p.id !== "server" && <p className="text-sm text-muted-foreground">{p.name} offers no {WORDS[role].list} models right now.</p>}
      {state === "ok" && !g.models.length && p.id === "server" && (
        <form className="flex flex-col gap-2 sm:flex-row sm:items-center" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) onUse(p.id, typed.trim()); }}>
          <label htmlFor={`${name}-typed`} className="text-sm text-muted-foreground">This server lists no {WORDS[role].list} models. Type the model name:</label>
          <Input id={`${name}-typed`} value={typed} disabled={!write} className={cn(TAP, "sm:w-56")} onChange={(e) => setTyped(e.target.value)} />
          <Button type="submit" size="sm" className={TAP} disabled={!write || !typed.trim()}>Use</Button>
        </form>
      )}
      {shown.length > 0 && (
        <ul role="radiogroup" aria-label={`${p.name} ${WORDS[role].list} model`} className="flex flex-col divide-y rounded-md border">
          {shown.map((m) => (
            <li key={m.id} className={cn("flex flex-col gap-1 px-3 py-1.5 sm:flex-row sm:items-center sm:gap-3", focusKey === keyOf(m.provider, m.id) && "bg-muted/50")}>
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2">
                <input type="radio" name={name} checked={auto ? is(a.using ?? rec, m) : chosen === m.id} disabled={!write || !g.usable} onChange={() => onUse(p.id, m.id)} />
                <span className="flex min-w-0 flex-col">
                  <span className="break-words text-sm font-medium text-foreground">{m.name}</span>
                  <span className="break-words text-xs text-muted-foreground">{[priceWords(m.price), estimateWords(m.price, role)].filter(Boolean).join(" · ")}</span>
                  <span className="break-words text-xs text-muted-foreground">{langWords(m, lang)}</span>
                </span>
              </label>
              <span className="flex flex-wrap items-center gap-1.5">
                {is(rec, m) && <ToneBadge tone="success">Recommended</ToneBadge>}
                {!rec && is(suggested, m) && <ToneBadge tone="success">Suggested</ToneBadge>}
                {checkPrice(m.price) && <ToneBadge tone="warning">Check price</ToneBadge>}
                {is(a.using, m) && <ToneBadge tone="info">In use</ToneBadge>}
                {m.id.endsWith(":free") && <ToneBadge tone="neutral">Free variant, limited</ToneBadge>}
              </span>
              <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11 max-sm:w-full" aria-label={`Try ${m.name}`} disabled={!write || !g.usable} onClick={() => onTry(m)}>Try</Button>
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

/** A provider may be used: it has a key, or it is Custom with "No key needed". */
const usableOf = (view: SpeechView, p: ProviderView) => p.keySaved || (p.id === "server" && !!view.custom?.open);

/** One role: speaking goes to SpeakSection; listening gets the Using line, Choose with, the models of the chosen provider
 * (all providers in Automatic) and Try it. `extra` sits above Try (listening) or under Advanced (speaking: Language). */
export function RoleSection(props: RoleProps & { tick: number }) {
  if (props.role === "speak") {
    const { view, write } = props;
    return <SpeakSection {...props} title={ROLE_TITLE.speak} month={monthLine(view, "speak")}
      providerPick={(onPick) => <ProviderPick role="speak" primary={view.choice?.speak.primary ?? null} providers={inOrder(view.providers.filter((p) => p.can.includes("speak")))} disabled={!write} onPick={onPick} />} />;
  }
  return <ListenSection {...props} />;
}

function ListenSection(props: RoleProps & { tick: number }) {
  const [refresh, setRefresh] = useState(0);
  const models = useModels(props.role, props.tick + refresh, refresh > 0);
  return <RoleView {...props} models={models} onRefresh={() => setRefresh((n) => n + 1)} />;
}

interface RoleProps {
  role: SpeechRole; view: SpeechView; write: boolean; now: number;
  /** Writes a choice; resolves once the page has the new view. */ onChoice: (body: ChoiceBody) => Promise<void>; extra?: ReactNode;
}

/** RoleSection with its models given: pure apart from which model is in focus and a failed write. */
export function RoleView({ role, view, write, now, onChoice, extra, models, onRefresh }: RoleProps & {
  models: { data: ModelsAnswer | undefined; error: Error | undefined; loading: boolean }; onRefresh: () => void;
}) {
  const [focus, setFocus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const a = models.data;
  const providers = view.providers.filter((p) => p.can.includes(role));
  const name = (id: SpeechProviderId) => view.providers.find((p) => p.id === id)?.name ?? id;
  const primary = view.choice?.[role].primary ?? null;
  const choose = (body: Omit<ChoiceBody, "role">) => { setError(null); onChoice({ role, ...body }).catch((e: unknown) => setError(speechError(e))); };
  const lead = a ? [a.using?.id, ...a.then] : [];
  const rank = (id: SpeechProviderId) => { const i = lead.indexOf(id); return i < 0 ? lead.length : i; };
  const failed = (id: SpeechProviderId) => Number(a?.providers.find((l) => l.id === id)?.state === "failed");
  const groups: Group[] = (primary ? providers.filter((p) => p.id === primary) : [...providers].sort((x, y) => failed(x.id) - failed(y.id) || rank(x.id) - rank(y.id)))
    .map((p) => ({ p, usable: usableOf(view, p), list: a?.providers.find((l) => l.id === p.id), models: a?.models.filter((m) => m.provider === p.id && m.role === role) ?? [] }));
  const pickRef = a ? (focus ?? (a.using ? keyOf(a.using.id, a.using.model) : a.recommended ? keyOf(a.recommended.id, a.recommended.model) : null)) : null;
  const listed = a?.models.find((m) => keyOf(m.provider, m.id) === pickRef) ?? null;
  // A Custom model typed by hand is in use though the server lists none: Try still sends its name to the server.
  const target = listed ?? (a?.using && pickRef === keyOf(a.using.id, a.using.model)
    ? { id: a.using.model, provider: a.using.id, role, name: a.using.model, languages: null, voices: [], price: null, source: "live" as const } satisfies SpeechModel : null);
  const words = a && usingWords(a, role, name, (id) => view.providers.some((p) => p.id === id && p.free));
  const serverList = a?.providers.find((l) => l.id === "server");
  const serverListens = a?.models.some((m) => m.provider === "server" && m.role === "listen") ?? false;
  // Custom chosen for listening with no model yet: say so instead of showing another provider's model as if it were chosen.
  // The rebuilt page must keep this rule: a provider shown as chosen is the one in use, or the page says why it is not.
  const customWaiting = role === "listen" && primary === "server" && a && !view.choice?.listen.models.server
    && a.using?.id !== "server" && !a.then.includes("server") && serverList?.state === "ok" && !serverListens;
  const month = monthLine(view, role);
  const usableId = (id: SpeechProviderId) => providers.some((p) => p.id === id && usableOf(view, p));
  const tryable = a ? a.models.filter((m) => usableId(m.provider)) : [];
  const onTry = (m: SpeechModel) => { setFocus(keyOf(m.provider, m.id)); void focusSpot(`speech-try-${role}`); };
  // Without a key nothing is recommended: suggest the cheapest known price in the language, so a fresh install has a start.
  // In Automatic the Recommended badge sits on the model in use, so the badge, the checked radio and the Using line agree.
  const rec: Ref = a ? (!primary && a.using ? a.using : a.recommended) : null;
  const hint = a && !rec ? suggestModel(a.models.filter((m) => m.role === role), (m) => fitsLang(m, a.lang)) : null;
  const suggested: Ref = rec ?? (hint ? { id: hint.provider, model: hint.id } : null);
  const top = a && suggested ? a.models.find((m) => is(suggested, m)) : undefined;
  const topUsable = top ? usableId(top.provider) : false;
  return (
    <section className="flex flex-col gap-2" aria-label={ROLE_TITLE[role]}>
      <div className="flex flex-col gap-0.5 px-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
        <h2 className="text-base font-semibold text-foreground">{ROLE_TITLE[role]}</h2>
        {month && <span className="text-xs tabular-nums text-muted-foreground">{month}</span>}
      </div>
      <div className="flex flex-col divide-y overflow-hidden rounded-lg border bg-card">
        <div className="flex flex-col gap-3 px-4 py-3">
          <div role="status" className="flex min-w-0 flex-col gap-0.5 text-sm">
            {words ? <><span className="break-words font-medium text-foreground">{words.using}</span>{words.then && <span className="break-words text-muted-foreground">{words.then}</span>}</>
              : <span className="text-muted-foreground">{models.error ? `Couldn't get the models: ${models.error.message}.` : "Getting the models…"}</span>}
          </div>
          {customWaiting && (
            <p className="break-words text-sm text-tone-warning-fg">
              Custom has no listening model yet: type its model name under Custom below to use it{a.using ? ` (${name(a.using.id)} listens until then)` : ""}.
            </p>
          )}
          {!primary && a && !a.using && top && (
            <p className="flex flex-wrap items-center gap-2 break-words text-sm">
              <ToneBadge tone="success">Suggested</ToneBadge>
              <span className="font-medium text-foreground">{[name(top.provider), top.name, estimateWords(top.price, role) || priceWords(top.price)].join(" · ")}</span>
              {!topUsable && <span className="text-muted-foreground">Add {article(name(top.provider))} {name(top.provider)} key in Providers to use it.</span>}
            </p>
          )}
          <ProviderPick role={role} primary={primary} providers={inOrder(providers)} disabled={!write} onPick={(id) => choose({ primary: id })} />
          {!primary && a && <p className="text-xs text-muted-foreground">Automatic uses the providers you connected reliable first, free tiers before paid, then faster, each with its cheapest model that {WORDS[role].does} {langName(a.lang)}, and switches when one fails.</p>}
          {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
          {models.error && !a && <Button type="button" variant="outline" size="sm" className={cn(TAP, "self-start")} onClick={onRefresh}>Try again</Button>}
        </div>
        {!a && models.loading && groups.map((g) => <p key={g.p.id} role="status" className="px-4 py-3 text-sm text-muted-foreground">Getting {g.p.name}'s models…</p>)}
        {a && (
          <div className="flex flex-col divide-y" data-spot={`speech-model-${role}`}>
            {groups.map((g) => (
              <ModelGroup key={g.p.id} g={g} a={a} role={role} view={view} now={now} write={write} focusKey={pickRef} rec={rec} auto={!primary} suggested={suggested}
                onUse={(id, model) => { setFocus(keyOf(id, model)); choose({ id, model }); }} onTry={onTry} onRefresh={onRefresh} />
            ))}
          </div>
        )}
        {extra}
        {a && role === "listen" && <TryListen target={target} models={tryable} name={name} disabled={!write} />}
      </div>
    </section>
  );
}
