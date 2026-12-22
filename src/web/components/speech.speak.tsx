import { useId, useState, type ReactNode } from "react";
import { ChevronRight, RefreshCw } from "lucide-react";
import { VoiceGallery } from "@/components/speech.gallery.tsx";
import { MiniPlayer } from "@/components/speech.player.tsx";
import { TrySpeak } from "@/components/speech.try.tsx";
import { heroPick, VoiceHero } from "@/components/speech.voice.hero.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { speechError, type SpeechProviderId, type SpeechView } from "@/lib/speech.client.ts";
import { COMPARE_MAX, usableIn, type VoiceCard } from "@/lib/speech.gallery.ts";
import { langName, useModels, type ChoiceBody, type ModelsAnswer } from "@/lib/speech.models.client.ts";
import { usePreview, type PreviewCard } from "@/lib/speech.preview.play.ts";

// Settings › Voice › Speaking · text to speech, voice first: the current voice (hero), every voice to hear and pick (gallery),
// a sticky mini player with the compare tray, then two folds: Try your own sentence and Advanced (who speaks first, the
// language, a Custom server's model and voice). The page owns the writes (onChoice).

const AUTO = "auto";
const TAP = "max-sm:min-h-11";

export interface SpeakProps {
  view: SpeechView;
  write: boolean;
  now: number;
  /** Writes a choice; resolves once the page has the new view. */
  onChoice: (body: ChoiceBody) => Promise<void>;
  /** Under Advanced: the Language row. */
  extra?: ReactNode;
  /** The section title and this month's spend (from speech.role.tsx). */
  title: string;
  month: string;
  /** The "Choose with" control (speech.role.tsx's ProviderPick), given its handler. */
  providerPick: (onPick: (id: SpeechProviderId | null) => void) => ReactNode;
}

/** The providers whose speaking model or voice the owner set by hand (Custom's are its setup, not a pick). */
export function handPicked(view: SpeechView): SpeechProviderId[] {
  const c = view.choice?.speak;
  if (!c) return [];
  const own = (r: Partial<Record<SpeechProviderId, string>>) => Object.entries(r).filter(([id, v]) => id !== "server" && v && v !== AUTO).map(([id]) => id as SpeechProviderId);
  return [...new Set([...own(c.models), ...own(c.voices)])];
}

/** The writes "Let it pick for me" sends: back to Automatic, and each hand-picked model and voice back to automatic. */
export function autoBodies(view: SpeechView): ChoiceBody[] {
  const ids = handPicked(view);
  if (!ids.length) return [{ role: "speak", primary: null }];
  return ids.map((id, i) => ({ role: "speak", id, model: AUTO, voice: AUTO, ...(i === 0 ? { primary: null } : {}) }));
}

/** The write "Use" sends: the voice, and its provider first when another provider speaks first now. */
export function useBody(card: Pick<PreviewCard, "id" | "model" | "voice">, view: SpeechView, a: ModelsAnswer | undefined): ChoiceBody {
  const lead = view.choice?.speak.primary ?? a?.using?.id ?? null;
  return { role: "speak", id: card.id, model: card.model, voice: card.voice, ...(lead && lead !== card.id ? { primary: card.id } : {}) };
}

/** A fold: a native <details>, so a settings search result inside opens it (spotlight). */
function Fold({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2 transition-colors hover:bg-muted/50 focus-ring-inset [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open:rotate-90" />
        <span className="flex min-w-0 flex-col">
          <span className="text-sm font-medium text-foreground">{title}</span>
          <span className="break-words text-xs text-muted-foreground">{hint}</span>
        </span>
      </summary>
      <div className="flex flex-col divide-y border-t">{children}</div>
    </details>
  );
}

/** A Custom server that lists no voices: type its model and voice. */
function CustomVoice({ view, write, onUse }: { view: SpeechView; write: boolean; onUse: (model: string, voice: string) => void }) {
  const id = useId();
  const [model, setModel] = useState(view.choice?.speak.models.server ?? "");
  const [voice, setVoice] = useState(view.choice?.speak.voices.server ?? "");
  return (
    <form className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-end" onSubmit={(e) => { e.preventDefault(); if (model.trim() && voice.trim()) onUse(model.trim(), voice.trim()); }}>
      <p className="w-full text-sm text-muted-foreground">Your Custom server lists no voices. Type the model and voice it speaks with:</p>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor={`${id}-model`}>Model
        <Input id={`${id}-model`} value={model} disabled={!write} className={cn(TAP, "sm:w-56")} onChange={(e) => setModel(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor={`${id}-voice`}>Voice
        <Input id={`${id}-voice`} value={voice} disabled={!write} className={cn(TAP, "sm:w-48")} onChange={(e) => setVoice(e.target.value)} />
      </label>
      <Button type="submit" size="sm" className={TAP} disabled={!write || !model.trim() || !voice.trim()}>Use</Button>
    </form>
  );
}

/** The section with its models fetched. */
export function SpeakSection(props: SpeakProps & { tick: number }) {
  const [refresh, setRefresh] = useState(0);
  const models = useModels("speak", props.tick + refresh, refresh > 0);
  return <SpeakView {...props} models={models} onRefresh={() => setRefresh((n) => n + 1)} />;
}

/** SpeakSection with its models given: pure apart from the player, the compare tray and a failed write. */
export function SpeakView({ view, write, onChoice, extra, title, month, providerPick, models, onRefresh }: SpeakProps & {
  models: { data: ModelsAnswer | undefined; error: Error | undefined; loading: boolean }; onRefresh: () => void;
}) {
  const preview = usePreview();
  const [compare, setCompare] = useState<VoiceCard[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const a = models.data;
  const name = (id: SpeechProviderId) => view.providers.find((p) => p.id === id)?.name ?? id;
  const primary = view.choice?.speak.primary ?? null;
  const save = (bodies: ChoiceBody[]) => {
    setError(null); setBusy(true);
    bodies.reduce((p, b) => p.then(() => onChoice(b)), Promise.resolve())
      .catch((e: unknown) => setError(`Couldn't save the voice: ${speechError(e)}`)).finally(() => setBusy(false));
  };
  const use = (c: PreviewCard) => save([useBody(c, view, a)]);
  const toggle = (c: VoiceCard) => setCompare((list) => (list.some((x) => x.key === c.key) ? list.filter((x) => x.key !== c.key) : list.length >= COMPARE_MAX ? list : [...list, c]));
  const pick = a ? heroPick(a, view) : null;
  const heard = preview.last?.card;
  const tryRef = heard ? { id: heard.id, model: heard.model, voice: heard.voice } : pick ? { id: pick.id, model: pick.model?.id ?? "", voice: pick.card?.voice ?? pick.voice } : null;
  const target = (a && tryRef && a.models.find((m) => m.provider === tryRef.id && m.id === tryRef.model)) || null;
  const usingKey = a?.using?.voice ? `${a.using.id}|${a.using.model}|${a.using.voice}` : null;
  const server = a?.models.filter((m) => m.provider === "server" && m.role === "speak") ?? [];
  const customTyped = usableIn(view, "server") && !server.some((m) => m.voices.length > 0);
  const failed = a?.providers.filter((l) => l.state === "failed" || l.state === "stale") ?? [];
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex flex-col gap-0.5 px-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        {month && <span className="text-xs tabular-nums text-muted-foreground">{month}</span>}
      </div>
      <div className="flex flex-col divide-y overflow-clip rounded-lg border bg-card">
        {!a && (
          <div className="flex flex-col gap-2 px-4 py-4">
            <p role="status" className="text-sm text-muted-foreground">{models.error ? `Couldn't get the voices: ${models.error.message}.` : "Getting the voices…"}</p>
            {models.error && <Button type="button" variant="outline" size="sm" className={cn(TAP, "self-start")} onClick={onRefresh}>Try again</Button>}
          </div>
        )}
        {a && <VoiceHero answer={a} view={view} write={write} preview={preview} byHand={primary !== null || handPicked(view).length > 0} busy={busy} onAuto={() => save(autoBodies(view))} />}
        {error && <p role="alert" className="break-words px-4 py-2 text-sm text-tone-danger-fg">{error}</p>}
        {failed.map((l) => (
          <p key={l.id} role="alert" className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm text-tone-warning-fg">
            {l.state === "failed" ? `Couldn't get ${name(l.id)}'s voices right now.` : `Showing ${name(l.id)}'s older list; it isn't answering.`}
            <Button type="button" variant="outline" size="sm" className={TAP} onClick={onRefresh}>Try again</Button>
          </p>
        ))}
        {a && (
          <div data-spot="speech-model-speak">
            <VoiceGallery answer={a} view={view} write={write} preview={preview} compare={compare} onUse={use} onCompare={toggle} />
          </div>
        )}
        {a && <MiniPlayer preview={preview} compare={compare} onUse={use} usingKey={usingKey} write={write} lang={a.lang} onRemove={toggle} />}
        {a && (
          <Fold title="Try your own sentence" hint="Type anything and hear it in the voice you last played, or the current one.">
            <TrySpeak target={target} voice={tryRef?.voice ?? null} lang={a.lang} name={name} disabled={!write} />
          </Fold>
        )}
        <Fold title="Advanced" hint={`Who speaks first, the language${a?.lang ? ` (${langName(a.lang)})` : ""}, and a Custom server's voice.`}>
          <div className="flex flex-col gap-2 px-4 py-3">
            {providerPick((id) => save([{ role: "speak", primary: id }]))}
            {!primary && <p className="text-xs text-muted-foreground">Automatic uses the providers you connected reliable first, free tiers before paid, each with its cheapest voice that speaks your language, and switches when one fails.</p>}
            <Button type="button" variant="ghost" size="sm" className={cn(TAP, "self-start")} onClick={onRefresh}><RefreshCw aria-hidden />Refresh the voice lists</Button>
          </div>
          {extra}
          {customTyped && <CustomVoice view={view} write={write} onUse={(model, voice) => save([{ role: "speak", id: "server", model, voice }])} />}
        </Fold>
      </div>
    </section>
  );
}
