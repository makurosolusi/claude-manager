import { Check, LoaderCircle, Lock, Mars, Play, Sparkles, Square, TriangleAlert, Venus, Wand2 } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { cn } from "@/lib/cn.ts";
import type { SpeechProviderId, SpeechView } from "@/lib/speech.client.ts";
import { galleryOf, startFilters, usableIn, type VoiceCard } from "@/lib/speech.gallery.ts";
import { article, estimateWords, langName, priceWords, suggestModel, type ModelsAnswer, type SpeechModel } from "@/lib/speech.models.client.ts";
import type { Preview } from "@/lib/speech.preview.play.ts";

// Settings › Voice › Speaking › Current voice: your voice now, big and playable, why it was picked (the server's reasons)
// or that you chose it (with Let it pick), and what takes over when it fails. When your choice can't speak: why, and the
// recommended voice with its reasons. With no key: the suggested voice.

const GENDER = { female: { word: "Female", icon: Venus }, male: { word: "Male", icon: Mars } } as const;

/** What the hero shows: the voice in use, else the recommended one, else the cheapest model that speaks the language. */
export interface HeroPick {
  kind: "using" | "recommended" | "suggested";
  /** The voice as a playable card; null when the model lists no voices (Custom) or none is known. */
  card: VoiceCard | null;
  model: SpeechModel | null;
  id: SpeechProviderId;
  /** The voice id when there is no card ("my-voice" on a Custom server). */
  voice: string | null;
}

/** The hero's pick from the models answer (pure). */
export function heroPick(a: ModelsAnswer, view: SpeechView): HeroPick | null {
  const cards = galleryOf(a, startFilters(""), (id) => usableIn(view, id)).groups.flatMap((g) => g.cards);
  const at = (r: { id: SpeechProviderId; model: string }) => a.models.find((m) => m.provider === r.id && m.id === r.model) ?? null;
  if (a.using) return { kind: "using", card: cards.find((c) => c.inUse) ?? null, model: at(a.using), id: a.using.id, voice: a.using.voice ?? null };
  if (a.recommended) return { kind: "recommended", card: cards.find((c) => c.recommended) ?? null, model: at(a.recommended), id: a.recommended.id, voice: a.recommended.voice ?? null };
  const fit = (m: SpeechModel) => !a.lang || m.languages === null || m.languages.includes(a.lang) || m.voices.some((v) => v.lang === a.lang);
  const hint = suggestModel(a.models.filter((m) => m.role === "speak"), fit);
  if (!hint) return null;
  const card = cards.find((c) => c.id === hint.provider && c.model === hint.id) ?? null;
  return { kind: "suggested", card, model: hint, id: hint.provider, voice: card?.voice ?? null };
}

/**
 * Why the owner's choice is silent (nothing is in use although a provider or model was chosen by hand): "Your choice, Voxtral
 * Mini TTS via OpenRouter, can't speak: it has no Indonesian voice." Null when something is in use, nothing was chosen, or
 * the chosen provider has no key (the hero's key line says that).
 */
export function silentChoice(a: ModelsAnswer, view: SpeechView): string | null {
  const c = view.choice?.speak;
  if (a.using || !c) return null;
  const id = c.primary ?? (Object.keys(c.models) as SpeechProviderId[]).find((x) => x !== "server");
  const p = id ? view.providers.find((x) => x.id === id) : undefined;
  if (!id || !p || !usableIn(view, id)) return null;
  const model = c.models[id];
  const m = model ? a.models.find((x) => x.provider === id && x.id === model) : undefined;
  const lang = a.lang ? langName(a.lang) : "your language";
  const speaks = !!m && (m.voices.some((v) => v.lang === a.lang) || !!m.languages?.includes(a.lang));
  const why = p.status === "refused" ? `${p.name} refused its key`
    : m && !speaks ? `it has no ${lang} voice`
    : model && !m ? `${p.name} doesn't list that model now`
    : "it isn't answering now";
  return `Your choice, ${m ? `${m.name} via ${p.name}` : model ? `${model} via ${p.name}` : p.name}, can't speak: ${why}.`;
}

/** "Speaks Indonesian": a server reason as a chip label. */
const chipWords = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1);

/** "Female · Indonesian · Bright": who the voice is, in the spoken language first. */
export function whoWords(c: VoiceCard, lang: string): string {
  const langs = c.langs === null ? "Many languages" : c.langs.includes(lang) && lang ? langName(lang) : c.langs.slice(0, 2).map(langName).join(", ");
  return [c.gender ? GENDER[c.gender].word : null, langs || null, c.style].filter(Boolean).join(" · ");
}

export function VoiceHero({ answer: a, view, write, preview, byHand, busy, onAuto }: {
  answer: ModelsAnswer; view: SpeechView; write: boolean; preview: Preview;
  /** The owner chose the provider, model or voice: shows "Your choice" and Let it pick. */ byHand: boolean;
  /** A choice is being saved. */ busy: boolean;
  onAuto: () => void;
}) {
  const name = (id: SpeechProviderId) => view.providers.find((p) => p.id === id)?.name ?? id;
  const pick = heroPick(a, view);
  if (!pick) {
    return <p role="status" className="px-4 py-4 text-sm text-muted-foreground" data-spot="speech-voice">Nothing can speak yet. Add a key in Providers.</p>;
  }
  const c = pick.card;
  const usable = usableIn(view, pick.id);
  const playing = !!c && preview.playingKey === c.key;
  const loading = !!c && preview.loadingKey === c.key;
  const error = c && preview.error?.key === c.key ? preview.error.message : null;
  const voiceName = c?.name ?? pick.model?.voices.find((v) => v.id === pick.voice)?.label ?? pick.voice ?? pick.model?.name ?? "";
  const Gender = c?.gender ? GENDER[c.gender].icon : null;
  const price = pick.model ? estimateWords(pick.model.price, "speak") || priceWords(pick.model.price) : "";
  const via = [pick.model ? `${pick.model.name} via ${name(pick.id)}` : name(pick.id), price].filter(Boolean).join(" · ");
  const then = a.then.length ? `If it fails: ${a.then.map(name).join(" → ")}.` : "Nothing takes over if it fails.";
  const action = playing ? "Stop" : loading ? "Stop loading" : "Play";
  const using = pick.kind === "using";
  const alsoRecommended = using && !!a.recommended && a.recommended.id === pick.id && a.recommended.model === pick.model?.id && a.recommended.voice === pick.voice;
  const silent = silentChoice(a, view);
  const why = a.why && a.why.length > 0 && !(using && byHand) && pick.kind !== "suggested" ? a.why : null;
  return (
    <div className="flex flex-col gap-3 bg-gradient-to-br from-tone-info-bg/60 via-card to-card px-4 py-4" data-spot="speech-voice">
      <div className="flex min-w-0 items-center gap-4">
        <Button type="button" variant={playing ? "default" : "outline"} className="relative size-14 shrink-0 rounded-full p-0 [&_svg]:size-6"
          aria-label={`${action} a sample of ${voiceName}`} aria-pressed={playing} disabled={!c || !usable || !write} onClick={() => c && preview.play(c)}>
          {loading ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : playing ? <Square aria-hidden className="fill-current" /> : <Play aria-hidden className="translate-x-0.5" />}
          {playing && <span aria-hidden className="absolute inset-0 rounded-full ring-2 ring-primary/30 motion-safe:animate-ping" />}
        </Button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {using ? "Your voice" : pick.kind === "recommended" ? "Recommended voice" : "Suggested voice"}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-xl font-semibold text-foreground">{voiceName}</span>
            {using && <ToneBadge tone="info" icon={Check}>In use</ToneBadge>}
            {(!using || alsoRecommended) && <ToneBadge tone="success" icon={Sparkles}>{pick.kind === "suggested" ? "Suggested" : "Recommended"}</ToneBadge>}
          </span>
          {c && whoWords(c, a.lang) && (
            <span className="flex min-w-0 items-center gap-1 break-words text-sm text-muted-foreground">{Gender && <Gender aria-hidden className="size-3.5 shrink-0" />}{whoWords(c, a.lang)}</span>
          )}
          <span className="break-words text-xs tabular-nums text-muted-foreground">{via}</span>
        </div>
      </div>
      {(silent || (using && byHand)) && (
        <p className={cn("flex flex-wrap items-center gap-2 text-sm", silent && "text-tone-warning-fg")}>
          {silent ? <><TriangleAlert aria-hidden className="size-4 shrink-0" /><span className="break-words">{silent}</span></> : <span className="font-medium text-foreground">Your choice.</span>}
          <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" disabled={!write || busy} onClick={onAuto}><Wand2 aria-hidden />Let it pick for me</Button>
        </p>
      )}
      {why ? (
        <p className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="font-medium text-foreground">{using ? "Picked for you:" : "Why this one:"}</span>
          {why.map((w) => <span key={w} className="inline-flex min-h-6 items-center rounded-full border border-tone-info-border bg-tone-info-bg px-2.5 text-xs text-tone-info-fg">{chipWords(w)}</span>)}
        </p>
      ) : using && !byHand && <p className="text-sm text-muted-foreground">Picked for you automatically.</p>}
      {using && <p className={cn("break-words text-xs", a.then.length ? "text-muted-foreground" : "text-tone-warning-fg")}>{then}</p>}
      {!usable && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Lock aria-hidden className="size-3.5" />Add {article(name(pick.id))} {name(pick.id)} key in Providers to use it.
          <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" onClick={() => void focusSpot(`speech-${pick.id}`)}>Add key</Button>
        </p>
      )}
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
    </div>
  );
}
