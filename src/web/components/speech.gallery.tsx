import { useId, useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Lock, Search } from "lucide-react";
import { VoiceCardView } from "@/components/speech.voice.card.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import type { SpeechProviderId, SpeechView } from "@/lib/speech.client.ts";
import {
  CHEAP_HOUR_USD, COMPARE_MAX, countWords, galleryOf, peekWords, SHOW_GROUPS, startFilters, usableIn,
  type GalleryFilters, type GenderFilter, type PriceFilter, type VoiceCard, type VoiceGroup,
} from "@/lib/speech.gallery.ts";
import { estimateWords, langName, priceWords, type ModelsAnswer } from "@/lib/speech.models.client.ts";
import type { Preview } from "@/lib/speech.preview.play.ts";

// Settings › Voice › Speaking › Voice gallery: a toolbar (search, gender, language, provider, price), a count line, and the
// voices grouped by model, best first, each playable in place. The section (speech.speak.tsx) owns the player, the compare
// tray and the writes.

export interface VoiceGalleryProps {
  answer: ModelsAnswer;
  view: SpeechView;
  write: boolean;
  /** The page's one player (usePreview), shared with the mini player. */
  preview: Preview;
  /** The voices in the compare tray (at most COMPARE_MAX). */
  compare: readonly VoiceCard[];
  onUse: (card: VoiceCard) => void;
  /** Adds the card to the compare tray, or removes it when it is there. */
  onCompare: (card: VoiceCard) => void;
}

interface Chip<T extends string> { value: T; label: string; icon?: ReactNode }

/** A row of chips as a native radio group (arrow keys move); it scrolls sideways on phones. */
function Chips<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: readonly Chip<T>[]; onPick: (v: T) => void }) {
  const name = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
      <span id={name} className="w-20 shrink-0 text-xs font-medium text-muted-foreground">{label}</span>
      <div role="radiogroup" aria-labelledby={name} className="-mx-1 flex min-w-0 gap-1.5 overflow-x-auto px-1 py-0.5 max-sm:flex-nowrap sm:flex-wrap">
        {options.map((o) => (
          <label key={o.value} className={cn("inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border bg-background px-3 text-sm text-muted-foreground transition-colors sm:min-h-8",
            "hover:border-foreground/25 hover:text-foreground has-[:checked]:border-tone-info-border has-[:checked]:bg-tone-info-bg has-[:checked]:font-medium has-[:checked]:text-tone-info-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring")}>
            <input type="radio" className="sr-only" name={name} checked={value === o.value} onChange={() => onPick(o.value)} />{o.icon}{o.label}
          </label>
        ))}
      </div>
    </div>
  );
}

const GENDERS: readonly Chip<GenderFilter>[] = [{ value: "any", label: "Any" }, { value: "female", label: "Female" }, { value: "male", label: "Male" }];
const PRICES: readonly Chip<PriceFilter>[] = [
  { value: "any", label: "Any price" }, { value: "cheap", label: `Up to $${CHEAP_HOUR_USD} per hour of speech` }, { value: "free", label: "Free tier" },
];
const ANY_LANG = "*";
const groupKey = (g: VoiceGroup) => `${g.model.provider}|${g.model.id}`;

/** One model's voices: a header that opens and closes it, then its cards. */
function GroupView({ g, open, onToggle, provider, props, lang }: {
  g: VoiceGroup; open: boolean; onToggle: () => void; provider: string; props: VoiceGalleryProps; lang: string;
}) {
  const body = useId();
  const n = g.cards.length;
  return (
    <section className="flex flex-col" aria-label={`${g.model.name} voices`}>
      <button type="button" aria-expanded={open} aria-controls={body} onClick={onToggle}
        className="flex min-h-11 w-full min-w-0 items-center gap-2 px-4 py-2 text-left transition-colors hover:bg-muted/50 focus-ring-inset">
        <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="break-words text-sm font-medium text-foreground">{g.model.name}</span>
            {g.inUse && <ToneBadge tone="info">In use</ToneBadge>}
            {g.recommended && !g.inUse && <ToneBadge tone="success">Recommended</ToneBadge>}
            {!g.usable && <ToneBadge tone="neutral" icon={Lock}>Needs a key</ToneBadge>}
          </span>
          <span className="break-words text-xs text-muted-foreground">
            {[provider, estimateWords(g.model.price, "speak") || priceWords(g.model.price),`${n} voice${n === 1 ? "" : "s"}`, !open ? peekWords(g.cards) : null].filter(Boolean).join(" · ")}
          </span>
        </span>
      </button>
      {open && (
        <ul id={body} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13.75rem),1fr))] gap-2 px-4 pb-3">
          {g.cards.map((c) => (
            <VoiceCardView key={c.key} card={c} provider={provider} preview={props.preview} write={props.write} lang={lang}
              compared={props.compare.some((x) => x.key === c.key)} compareFull={props.compare.length >= COMPARE_MAX} onUse={props.onUse} onCompare={props.onCompare} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** The voice gallery. Plays only from a click on a card; nothing starts on its own. */
export function VoiceGallery(props: VoiceGalleryProps) {
  const { answer: a, view } = props;
  const [filters, setFilters] = useState<GalleryFilters>(() => startFilters(a.lang));
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [more, setMore] = useState(false);
  const usable = (id: SpeechProviderId) => usableIn(view, id);
  const { groups, count } = useMemo(() => galleryOf(a, filters, (id) => usableIn(view, id)), [a, filters, view]);
  const name = (id: SpeechProviderId) => view.providers.find((p) => p.id === id)?.name ?? id;
  // A new filter starts from each group's own open state (a search or gender filter opens every group with a match).
  const filter = (next: Partial<GalleryFilters>) => { setFilters((f) => ({ ...f, ...next })); setOpened({}); };
  const speakers = [...new Set(a.models.filter((m) => m.role === "speak" && m.voices.length).map((m) => m.provider))];
  const providers: Chip<SpeechProviderId | "all">[] = [{ value: "all", label: "All" },
    ...speakers.map((id) => ({ value: id, label: name(id), icon: usable(id) ? undefined : <Lock aria-label="No key yet" className="size-3.5" /> }))];
  const langs: Chip<string>[] = a.lang ? [{ value: a.lang, label: langName(a.lang) }, { value: ANY_LANG, label: "Any language" }] : [];
  const shown = more ? groups : groups.slice(0, SHOW_GROUPS);
  const clean = JSON.stringify(filters) === JSON.stringify(startFilters(a.lang));
  return (
    <div className="flex flex-col" data-spot="speech-gallery">
      <div className="flex flex-col gap-2 px-4 py-3">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" aria-label="Search voices" placeholder="Search by name, style or language" value={filters.q}
            className="max-sm:min-h-11 pl-9" onChange={(e) => filter({ q: e.target.value })} />
        </div>
        <Chips label="Gender" value={filters.gender} options={GENDERS} onPick={(gender) => filter({ gender })} />
        {langs.length > 0 && <Chips label="Language" value={filters.lang || ANY_LANG} options={langs} onPick={(l) => filter({ lang: l === ANY_LANG ? "" : l })} />}
        {speakers.length > 1 && <Chips label="Provider" value={filters.provider} options={providers} onPick={(provider) => filter({ provider })} />}
        <Chips label="Price" value={filters.price} options={PRICES} onPick={(price) => filter({ price })} />
        <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="tabular-nums">{count ? countWords(count, groups.length) : "No voice matches these filters."}</span>
          {!clean && <Button type="button" variant="link" size="sm" className="h-auto px-0 max-sm:min-h-11" onClick={() => filter(startFilters(a.lang))}>Clear filters</Button>}
        </p>
      </div>
      {shown.length > 0 && (
        <div className="flex flex-col divide-y border-t">
          {shown.map((g) => {
            const k = groupKey(g);
            const open = opened[k] ?? g.open;
            return <GroupView key={k} g={g} open={open} onToggle={() => setOpened((o) => ({ ...o, [k]: !open }))} provider={name(g.model.provider)} props={props} lang={filters.lang} />;
          })}
        </div>
      )}
      {groups.length > SHOW_GROUPS && (
        <Button type="button" variant="ghost" size="sm" className="min-h-11 rounded-none border-t" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "Show fewer models" : `Show ${groups.length - SHOW_GROUPS} more model${groups.length - SHOW_GROUPS === 1 ? "" : "s"}`}
        </Button>
      )}
    </div>
  );
}
