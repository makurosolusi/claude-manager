import { AudioLines, Check, LoaderCircle, Lock, Mars, Play, Plus, Sparkles, Square, Venus } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusSpot } from "@/components/voice.abilities.tsx";
import { cn } from "@/lib/cn.ts";
import type { VoiceCard } from "@/lib/speech.gallery.ts";
import { article, estimateWords, langName, priceWords } from "@/lib/speech.models.client.ts";
import type { Preview } from "@/lib/speech.preview.play.ts";

// One voice of the gallery: play it in place, see who it is (gender, style, languages), what its model costs, and Use or
// Compare it. A provider without a key dims the card and points to its key.

/** Language chips a card shows before "+n". */
const LANG_CHIPS = 3;
const GENDER = { female: { word: "Female", icon: Venus }, male: { word: "Male", icon: Mars } } as const;
const CHIP = "inline-flex h-5 items-center rounded-full border px-2 text-xs text-muted-foreground";

/** The model's price in the card's words: the per-hour estimate when there is one, else the raw price. */
const priceOf = (c: VoiceCard) => estimateWords(c.price, "speak") || priceWords(c.price);

export function VoiceCardView({ card: c, provider, preview, write, compared, compareFull, lang, onUse, onCompare }: {
  card: VoiceCard;
  /** The provider's display name ("OpenRouter"). */ provider: string;
  preview: Preview;
  write: boolean;
  compared: boolean;
  /** The compare tray is full: only removing is possible. */ compareFull: boolean;
  /** The language filter, shown first among the chips. */ lang: string;
  onUse: (card: VoiceCard) => void;
  onCompare: (card: VoiceCard) => void;
}) {
  const playing = preview.playingKey === c.key;
  const loading = preview.loadingKey === c.key;
  const error = preview.error?.key === c.key ? preview.error.message : null;
  const locked = !c.usable;
  const langs = c.langs === null ? null : [...c.langs].sort((x, y) => Number(y === lang) - Number(x === lang));
  const Gender = c.gender ? GENDER[c.gender] : null;
  const action = playing ? "Stop" : loading ? "Stop loading" : "Play";
  return (
    <li data-voice={c.key}
      className={cn("flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3 transition-colors hover:border-foreground/25",
        c.inUse && "border-tone-info-border bg-tone-info-bg/40", playing && "ring-2 ring-tone-info/40", locked && "bg-muted/30")}>
      <div className={cn("flex min-w-0 items-start gap-3", locked && "opacity-60")}>
        <Button type="button" variant={playing ? "default" : "outline"} className="relative size-11 shrink-0 rounded-full p-0" aria-label={`${action} a sample of ${c.name}`}
          aria-pressed={playing} disabled={locked || !write} onClick={() => preview.play(c)}>
          {loading ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : playing ? <Square aria-hidden className="fill-current" /> : <Play aria-hidden className="translate-x-px" />}
          {playing && <span aria-hidden className="absolute inset-0 rounded-full ring-2 ring-primary/30 motion-safe:animate-ping" />}
        </Button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground" title={c.voice}>{c.name}</span>
            {playing && <AudioLines aria-hidden className="size-4 text-tone-info-fg motion-safe:animate-pulse" />}
            {c.inUse && <ToneBadge tone="info" icon={Check}>In use</ToneBadge>}
            {c.recommended && !c.inUse && <ToneBadge tone="success" icon={Sparkles}>Recommended</ToneBadge>}
          </span>
          <span className="break-words text-xs text-muted-foreground">{c.modelName} · {provider}</span>
          <span className="break-words text-xs tabular-nums text-muted-foreground">{priceOf(c)}</span>
        </div>
      </div>
      <ul aria-label={`About ${c.name}`} className={cn("flex flex-wrap items-center gap-1", locked && "opacity-60")}>
        {Gender ? <li><ToneBadge tone="neutral" icon={Gender.icon}>{Gender.word}</ToneBadge></li> : <li className={CHIP}>Gender not listed</li>}
        {c.style && <li><ToneBadge tone="neutral">{c.style}</ToneBadge></li>}
        {langs === null ? <li className={CHIP}>Many languages</li> : langs.slice(0, LANG_CHIPS).map((l) => (
          <li key={l} className={cn(CHIP, l === lang && "border-tone-info-border text-tone-info-fg")}>{langName(l)}</li>
        ))}
        {langs && langs.length > LANG_CHIPS && <li className={CHIP} title={langs.slice(LANG_CHIPS).map(langName).join(", ")}>+{langs.length - LANG_CHIPS}</li>}
      </ul>
      {locked ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Lock aria-hidden className="size-3.5" />Add {article(provider)} {provider} key to hear it.
          <Button type="button" variant="link" size="sm" className="h-auto px-0 max-sm:min-h-11" onClick={() => void focusSpot(`speech-${c.id}`)}>Add key</Button>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant={c.inUse ? "secondary" : "default"} className="max-sm:min-h-11 max-sm:flex-1" disabled={!write || c.inUse}
            aria-label={c.inUse ? `${c.name} is in use` : `Use ${c.name}`} onClick={() => onUse(c)}>{c.inUse ? "In use" : "Use"}</Button>
          <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11 max-sm:flex-1" aria-pressed={compared} disabled={!write || (compareFull && !compared)}
            aria-label={compared ? `Remove ${c.name} from compare` : `Add ${c.name} to compare`} onClick={() => onCompare(c)}>
            {compared ? <Check aria-hidden /> : <Plus aria-hidden />}{compared ? "Comparing" : "Compare"}
          </Button>
        </div>
      )}
      {error && <p role="alert" className="break-words text-xs text-tone-danger-fg">{error}</p>}
    </li>
  );
}
