import { useState } from "react";
import { Play, Volume2 } from "lucide-react";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { cn } from "@/lib/cn.ts";
import { playCueSound } from "@/lib/conversation.cue.ts";
import { CUE_SET_KEY, cueChoiceOf, cueKey, cuePrefsOf, resetCuePrefs, type CueOverride, type CuePrefs } from "@/lib/cue.options.ts";
import { CUE_CHOICES, CUE_NAMES, type CueChoice, type CueName } from "@/lib/cue.sets.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { putSetting, type ConfigView } from "@/lib/settings.client.ts";

// Settings › Voice › Sound cues (T-833): the set for all conversation cues (speech.cues.set) and an override per cue, each with a preview.

export const CUES_TITLE = "Sound cues";
export const CUE_LABEL: Record<CueName, string> = { turn: "Your turn", sent: "Sent", pause: "Paused", resume: "Listening again" };
const CHOICE_LABEL: Record<CueOverride, string> = { default: "Same as set", robot: "Robot", soft: "Soft", off: "Off" };
const OVERRIDES: readonly CueOverride[] = ["default", ...CUE_CHOICES];

/** Plays cue `name` in `choice` on a fresh AudioContext (made in the click, so the browser allows sound), closed once it ended. */
export async function previewCue(name: CueName, choice: CueChoice): Promise<void> {
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return;
  const ctx = new AC();
  await playCueSound(ctx, name, choice);
  ctx.close().catch((err: unknown) => console.warn(`sound cues: the preview audio could not be closed: ${err instanceof Error ? err.message : String(err)}`));
}

function Segments<T extends CueOverride>({ label, value, options, disabled, onPick }: { label: string; value: T; options: readonly T[]; disabled: boolean; onPick: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-md bg-foreground/[0.04] p-0.5">
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={o === value} disabled={disabled} onClick={() => o !== value && onPick(o)}
          className={cn("min-h-11 rounded-sm px-2.5 text-xs font-medium outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:h-7 sm:min-h-0",
            o === value ? SELECTED_FILL : "text-muted-foreground hover:text-foreground")}>
          {CHOICE_LABEL[o]}
        </button>
      ))}
    </div>
  );
}

/** The section. `view` is the loaded config (its etag guards each write); the row keeps its own values after a write. */
export function SoundCues({ view, disabled }: { view: ConfigView | undefined; disabled: boolean }) {
  const [mine, setMine] = useState<{ prefs: CuePrefs; etag: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const etag = mine?.etag ?? view?.etag;
  const save = (key: string, value: string) => {
    if (!etag) return;
    setError(null);
    putSetting(key, { value }, etag).then(
      (v) => { resetCuePrefs(); setMine({ prefs: cuePrefsOf(v.settings), etag: v.etag }); },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  return <SoundCuesView prefs={mine?.prefs ?? cuePrefsOf(view?.settings ?? [])} busy={disabled || !etag} error={error} onSave={save} play={previewCue} />;
}

/** The section's rows for `prefs`; `onSave(key, value)` writes one setting, `play` previews a cue. */
export function SoundCuesView({ prefs, busy, error, onSave: save, play }: {
  prefs: CuePrefs; busy: boolean; error: string | null; onSave: (key: string, value: string) => void; play: (name: CueName, choice: CueChoice) => void | Promise<void>;
}) {
  return (
    <SettingGroup title={CUES_TITLE} icon={Volume2}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-spot="voice-cues-set">
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">All cues</span>
          <span className="text-xs text-muted-foreground">The sounds of conversation mode. They play before the mic opens, so they are never recorded.</span>
        </span>
        <Segments label="All cues" value={prefs.set} options={CUE_CHOICES} disabled={busy} onPick={(v) => save(CUE_SET_KEY, v)} />
      </div>
      {CUE_NAMES.map((name) => (
        <div key={name} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="flex items-center gap-2 text-sm text-foreground">
            <button type="button" aria-label={`Play ${CUE_LABEL[name]}`} title={`Play ${CUE_LABEL[name]}`} disabled={cueChoiceOf(prefs, name) === "off"}
              onClick={() => void play(name, cueChoiceOf(prefs, name))}
              className="inline-flex size-7 items-center justify-center rounded-md border text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-50 max-sm:size-11">
              <Play aria-hidden className="size-3" />
            </button>
            {CUE_LABEL[name]}
          </span>
          <Segments label={CUE_LABEL[name]} value={prefs.cues[name]} options={OVERRIDES} disabled={busy} onPick={(v) => save(cueKey(name), v)} />
        </div>
      ))}
      {error && <p role="alert" className="px-4 pb-3 text-sm text-tone-danger-fg">Couldn't save. {error}</p>}
    </SettingGroup>
  );
}
