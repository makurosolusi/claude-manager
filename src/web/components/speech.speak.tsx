import { useId, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { VoiceGallery } from "@/components/speech.gallery.tsx";
import { MiniPlayer } from "@/components/speech.player.tsx";
import { monthLine, NowFirst, ProviderPick, underPrimary, useDraft, usingLine, whyNotUsed, type RoleModels, type RoleProps } from "@/components/speech.role.tsx";
import { VoiceHero } from "@/components/speech.voice.hero.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { UseRow } from "@/components/voice.step.tsx";
import { cn } from "@/lib/cn.ts";
import { nameOf, speechError, type SpeechProviderId, type SpeechView } from "@/lib/speech.client.ts";
import { COMPARE_MAX, usableIn, type VoiceCard } from "@/lib/speech.gallery.ts";
import { isRetiring, RETIRING_NOTE, titleOfUse, useModels, type ChoiceBody, type ModelsAnswer } from "@/lib/speech.models.client.ts";
import { usePreview, type PreviewCard } from "@/lib/speech.preview.play.ts";

// Settings › Voice › step 3 › Text to speech: who speaks now, and on a click the provider to choose with, the current voice,
// that provider's voices to hear and pick, and a sticky mini player with the compare tray. The page owns the writes.

const AUTO = "auto";
const TAP = "max-sm:min-h-11";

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

/** A Custom server that lists no voices: type its model and voice. */
function CustomVoice({ view, write, onUse }: { view: SpeechView; write: boolean; onUse: (model: string, voice: string) => void }) {
  const id = useId();
  const [model, setModel] = useDraft(view.choice?.speak.models.server ?? "");
  const [voice, setVoice] = useDraft(view.choice?.speak.voices.server ?? "");
  return (
    <form className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-end" onSubmit={(e) => { e.preventDefault(); if (model.trim() && voice.trim()) onUse(model.trim(), voice.trim()); }}>
      <p className="w-full text-sm text-muted-foreground">Your Custom server lists no voices. Type the model and voice it speaks with:</p>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor={`${id}-model`}>Model
        <Input id={`${id}-model`} value={model} disabled={!write} className={cn(TAP, "sm:w-56")} onChange={(e) => setModel(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground" htmlFor={`${id}-voice`}>Voice
        <Input id={`${id}-voice`} value={voice} disabled={!write} className={cn(TAP, "sm:w-48")} onChange={(e) => setVoice(e.target.value)} />
      </label>
      <Button type="submit" variant="outline" className={TAP} disabled={!write || !model.trim() || !voice.trim()}>Use</Button>
    </form>
  );
}

/** Text to speech with its models fetched. */
export function SpeakRow(props: RoleProps & { tick: number }) {
  const [refresh, setRefresh] = useState(0);
  const models = useModels("speak", props.tick + refresh, refresh > 0);
  return <SpeakView {...props} models={models} onRefresh={() => setRefresh((n) => n + 1)} />;
}

/** SpeakRow with its models given: pure apart from the player, the compare tray and a failed write. */
export function SpeakView({ view, write, onChoice, models, onRefresh }: RoleProps & { models: RoleModels; onRefresh: () => void }) {
  const preview = usePreview();
  const [compare, setCompare] = useState<VoiceCard[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The provider that a picked voice just put first. */
  const [first, setFirst] = useState<SpeechProviderId | null>(null);
  const answer = models.data;
  const primary = view.choice?.speak.primary ?? null;
  /** What every list below shows: the chosen provider's voices only. */
  const a = answer && underPrimary(answer, primary);
  const save = (bodies: ChoiceBody[]) => {
    setError(null); setBusy(true);
    bodies.reduce((p, b) => p.then(() => onChoice(b)), Promise.resolve())
      .then(() => { const b = bodies.find((x) => x.primary !== undefined); if (b) setFirst(b.voice && b.voice !== AUTO ? b.primary ?? null : null); })
      .catch((e: unknown) => setError(`Couldn't save the voice: ${speechError(e)}`)).finally(() => setBusy(false));
  };
  const use = (c: PreviewCard) => save([useBody(c, view, answer)]);
  const toggle = (c: VoiceCard) => setCompare((list) => (list.some((x) => x.key === c.key) ? list.filter((x) => x.key !== c.key) : list.length >= COMPARE_MAX ? list : [...list, c]));
  const using = answer?.using ?? null;
  const usingKey = using?.voice ? `${using.id}|${using.model}|${using.voice}` : null;
  const custom = !primary || primary === "server";
  const customTyped = custom && usableIn(view, "server") && !answer?.models.some((m) => m.provider === "server" && m.role === "speak" && m.voices.length > 0);
  const failed = a?.providers.filter((l) => l.state === "failed" || l.state === "stale") ?? [];
  const ends = !!using && isRetiring({ provider: using.id, id: using.model });
  const month = monthLine(view, "speak");
  return (
    <UseRow title={titleOfUse("speak")} warn={(answer && !models.loading ? whyNotUsed(answer, view) : null) ?? (ends ? RETIRING_NOTE : null)}
      line={answer ? usingLine(answer, view) : models.error ? `Couldn't get the voices: ${models.error.message}.` : "Getting the voices…"}>
      <div className="flex flex-col gap-3 px-4 py-3" data-spot="speech-speak">
        <ProviderPick role="speak" view={view} lang={a?.lang ?? ""} disabled={!write} onPick={(id) => save([{ role: "speak", primary: id }])} />
        {first && first === primary && <NowFirst role="speak" name={nameOf(view, first)} disabled={!write || busy} onBack={() => save([{ role: "speak", primary: null }])} />}
        {!ends && a?.models.some(isRetiring) && <p className="flex items-start gap-2 text-sm text-tone-warning-fg"><TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />{RETIRING_NOTE}</p>}
        {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
        {models.error && !a && <Button type="button" variant="outline" size="sm" className={cn(TAP, "self-start")} onClick={onRefresh}>Try again</Button>}
      </div>
      {/* The voice in use may be another provider's while the chosen one can't speak: the line above says why. */}
      <div data-spot="speech-voice">
        {a && answer ? <VoiceHero answer={using ? answer : a} view={view} write={write} preview={preview} byHand={primary !== null || handPicked(view).length > 0} busy={busy} onAuto={() => save(autoBodies(view))} />
          : !models.error && <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Getting the voices…</p>}
      </div>
      {failed.map((l) => (
        <p key={l.id} role="alert" className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm text-tone-warning-fg">
          {l.state === "failed" ? `Couldn't get ${nameOf(view, l.id)}'s voices right now.` : `Showing ${nameOf(view, l.id)}'s older list; it isn't answering.`}
          <Button type="button" variant="outline" size="sm" className={TAP} onClick={onRefresh}>Try again</Button>
        </p>
      ))}
      <div>
        <h3 className="mx-4 mt-3 text-sm font-medium text-foreground" data-spot="speech-model-speak">Voices and prices</h3>
        {/* A new provider starts with fresh filters, so none of them can hide its voices. */}
        {a && a.models.length > 0 && <VoiceGallery key={primary ?? AUTO} answer={a} view={view} write={write} preview={preview} compare={compare} onUse={use} onCompare={toggle} />}
      </div>
      {a && <MiniPlayer preview={preview} compare={compare} onUse={use} usingKey={usingKey} write={write} lang={a.lang} onRemove={toggle} />}
      {customTyped && <CustomVoice view={view} write={write} onUse={(model, voice) => save([{ role: "speak", ...(primary === "server" ? {} : { primary: "server" as const }), id: "server", model, voice }])} />}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <span className="text-xs tabular-nums text-muted-foreground">{month}</span>
        <Button type="button" variant="ghost" size="sm" className={TAP} onClick={onRefresh}><RefreshCw aria-hidden />Refresh the voice lists</Button>
      </div>
    </UseRow>
  );
}
