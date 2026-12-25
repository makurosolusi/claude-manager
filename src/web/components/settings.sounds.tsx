import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Play } from "lucide-react";
import { SELECT } from "@/components/budget.panel.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  adoptSounds, EVENTS, getSounds, setSound, setVolume, soundsError, soundSpot, testSound, uploadProblem, uploadSound, UPLOAD_ACCEPT,
  type AdoptResult, type LegacyHook, type SoundEvent, type SoundOption, type SoundsView,
} from "@/lib/sounds.api.ts";
import { onOwnComputer, ownComputerAnswer, playSound, sameComputer, unlockSound } from "@/lib/sound.ring.ts";
import { noteInput } from "@/lib/voice.browser.ts";
import { DASHBOARD_PORT } from "../../sounds/sounds.ring.ts";

type Say = (tone: "success" | "danger", text: string) => void;
const PERCENT = 100;

/** "You already play sounds…" text naming the files the old hooks play. */
export const legacyText = (legacy: readonly LegacyHook[]): string =>
  `You already play sounds with your own hooks (${[...new Set(legacy.map((l) => l.file.split(/[\\/]/).pop() ?? l.file))].join(", ")}). Use them here and remove the old hooks?`;

/** Toast text after adopt: how many hooks moved, and how many were left alone. */
export const adoptText = (r: AdoptResult): string =>
  r.adopted.length === 0 ? `Nothing was adopted${r.skipped.length ? `: ${r.skipped[0]!.reason}` : "."}`
    : `Adopted ${r.adopted.length} sound${r.adopted.length === 1 ? "" : "s"}; the old hooks were removed.${r.skipped.length ? ` ${r.skipped.length} hook${r.skipped.length === 1 ? " was" : "s were"} left in place.` : ""}`;

/** Select value of a sound id: "" is Off. */
function Choices({ available }: { available: readonly SoundOption[] }) {
  const group = (kind: SoundOption["kind"], label: string) => {
    const items = available.filter((s) => s.kind === kind);
    return items.length > 0 && <optgroup label={label}>{items.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</optgroup>;
  };
  return <><option value="">Off</option>{group("app", "claude-manager sounds")}{group("system", "System sounds")}{group("custom", "Your sounds")}</>;
}

/** One event: label, sound select and a test button. */
export function EventRow({ id, label, value, available, disabled, onPick, onTest }: {
  id: SoundEvent; label: string; value: string | null; available: readonly SoundOption[]; disabled: boolean;
  onPick: (event: SoundEvent, sound: string | null) => void; onTest: (event: SoundEvent) => void;
}) {
  const name = useId();
  return (
    <div data-spot={soundSpot(id)} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <label htmlFor={name} className="text-sm font-medium text-foreground">{label}</label>
      <div className="flex items-center gap-2">
        <select id={name} className={SELECT} value={value ?? ""} disabled={disabled} onChange={(e) => onPick(id, e.target.value || null)}>
          <Choices available={available} />
        </select>
        <Button type="button" variant="outline" size="icon-sm" className="max-sm:size-11" aria-label={`Test sound: ${label}`} title="Test" disabled={disabled || value === null} onClick={() => onTest(id)}>
          <Play aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** Volume slider (0–100 %); `onCommit` fires on release or after a key press, not on every step. */
export function VolumeRow({ volume, disabled, onCommit }: { volume: number; disabled: boolean; onCommit: (volume: number) => void }) {
  const name = useId();
  const [pct, setPct] = useState(Math.round(volume * PERCENT));
  useEffect(() => setPct(Math.round(volume * PERCENT)), [volume]);
  const commit = () => { if (pct !== Math.round(volume * PERCENT)) onCommit(pct / PERCENT); };
  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <label htmlFor={name} className="text-sm font-medium text-foreground">Volume</label>
      <div className="flex items-center gap-3">
        <input id={name} type="range" min={0} max={PERCENT} step={1} value={pct} disabled={disabled} aria-valuetext={`${pct} %`} className="h-11 w-44 accent-primary sm:h-9"
          onChange={(e) => setPct(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
        <span className="w-10 text-right text-sm tabular-nums text-muted-foreground" aria-hidden>{pct} %</span>
      </div>
    </div>
  );
}

/** "Add sound…": a button over a hidden file input; the file is checked before it is sent. */
function AddSound({ disabled, busy, onFile }: { disabled: boolean; busy: boolean; onFile: (f: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-1 px-4 py-3">
      <div>
        <Button type="button" variant="outline" disabled={disabled || busy} onClick={() => ref.current?.click()}>{busy ? "Uploading…" : "Add sound…"}</Button>
        <input ref={ref} type="file" accept={UPLOAD_ACCEPT} className="sr-only" tabIndex={-1} aria-label="Sound file" disabled={disabled}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
      </div>
      <p className="text-xs text-muted-foreground">mp3, wav, aiff or m4a, up to 5 MB.</p>
    </div>
  );
}

/** Whether this page is on the computer that plays the sounds itself. */
const onThatComputer = (at: { hostname: string; port: string } | undefined = globalThis.location): boolean => !!at && sameComputer(at, DASHBOARD_PORT);

/** The line under the title: where sounds are heard. */
export const whereSoundsPlay = (here: boolean): string =>
  here ? "Sounds play on this computer." : "Sounds play on the computer claude-manager runs on and in this page, after one click on the page.";

/** The test button: on that computer its player plays; on another device this page does. */
export function testEvent(event: SoundEvent, here: boolean = onThatComputer()): Promise<unknown> {
  if (here) return testSound({ event });
  noteInput();
  unlockSound();
  return playSound(event);
}

/** The "Sounds" settings group; read-only when the dashboard cannot write. */
export function SoundsSettings({ write }: { write: boolean }) {
  const [view, setView] = useState<SoundsView | null>(null);
  const [toast, setToast] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const say: Say = (tone, text) => setToast({ tone, text });
  const closeToast = useCallback(() => setToast(null), []);
  useSyncExternalStore(onOwnComputer, ownComputerAnswer, ownComputerAnswer); // the line below follows the server's answer
  const refresh = useCallback(() => getSounds().then(setView).catch((e) => say("danger", `Could not load sounds: ${soundsError(e)}`)), []);
  useEffect(() => { void refresh(); }, [refresh]);

  /** Runs a write, shows its failure, and reloads so the controls show what is really saved. */
  const run = async (what: string, job: () => Promise<unknown>, ok?: (r: never) => string) => {
    try { const r = await job(); if (ok) say("success", ok(r as never)); } catch (e) { say("danger", `${what}: ${soundsError(e)}`); }
    await refresh();
  };
  const onFile = async (file: File) => {
    const problem = uploadProblem(file);
    if (problem) return say("danger", `${file.name}: ${problem}`);
    setBusy(true);
    await run("Could not add the sound", async () => { const { id } = await uploadSound(file); say("success", `Added ${file.name}`); return id; });
    setBusy(false);
  };

  if (!view) return <SettingGroup title="Sounds"><p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p><ToastHost toast={toast} onClose={closeToast} /></SettingGroup>;
  return (
    <SettingGroup title="Sounds">
      <p className="px-4 py-3 text-xs text-muted-foreground">{whereSoundsPlay(onThatComputer())}</p>
      {view.legacy.length > 0 && (
        <div role="note" className="flex flex-col gap-2 bg-tone-info-bg px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          <p className="text-sm">{legacyText(view.legacy)}</p>
          <Button type="button" disabled={!write || busy} onClick={() => setAsking(true)}>Adopt</Button>
        </div>
      )}
      {EVENTS.map((e) => (
        <EventRow key={e.id} id={e.id} label={e.label} value={view.events[e.id]} available={view.available} disabled={!write}
          onPick={(ev, sound) => void run(`Could not save "${e.label}"`, () => setSound(ev, sound))}
          onTest={(ev) => void run(`Could not play "${e.label}"`, () => testEvent(ev))} />
      ))}
      <VolumeRow volume={view.volume} disabled={!write} onCommit={(v) => void run("Could not save the volume", () => setVolume(v))} />
      <AddSound disabled={!write} busy={busy} onFile={(f) => void onFile(f)} />
      <ConfirmDialog open={asking} title="Use your sounds here?" confirmLabel="Adopt" busy={busy}
        body="Your sound files are copied here and the old hooks that play them are removed from your Claude settings. A backup of the settings is kept."
        onCancel={() => setAsking(false)}
        onConfirm={() => { setAsking(false); setBusy(true); void run("Could not adopt your hooks", () => adoptSounds(), adoptText).then(() => setBusy(false)); }} />
      <ToastHost toast={toast} onClose={closeToast} />
    </SettingGroup>
  );
}

function ToastHost({ toast, onClose }: { toast: { tone: "success" | "danger"; text: string } | null; onClose: () => void }) {
  return toast ? <Toast tone={toast.tone} onClose={onClose}><p role={toast.tone === "danger" ? "alert" : undefined}>{toast.text}</p></Toast> : null;
}
