import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Play, Volume2 } from "lucide-react";
import { Select } from "@/components/ui/select.tsx";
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
import { words } from "../../lang/lang.ts";

type Say = (tone: "success" | "danger", text: string) => void;
const PERCENT = 100;

const SAY = words(
  {
    legacy: (files: string) => `You already play sounds with your own hooks (${files}). Use them here and remove the old hooks?`,
    nothing: (why: string) => `Nothing was adopted${why ? `: ${why}` : "."}`,
    adopted: (n: number) => `Adopted ${n} sound${n === 1 ? "" : "s"}; the old hooks were removed.`,
    left: (n: number) => ` ${n} hook${n === 1 ? " was" : "s were"} left in place.`,
    reportHint: "Once per report. The All tasks done sound, if set, replaces it.",
    off: "Off", app: "claude-manager sounds", system: "System sounds", yours: "Your sounds",
    testOf: (label: string) => `Test sound: ${label}`, test: "Test", volume: "Volume",
    uploading: "Uploading…", add: "Add sound…", file: "Sound file", formats: "mp3, wav, aiff or m4a, up to 5 MB.",
    here: "Sounds play on this computer.", there: "Sounds play on the computer claude-manager runs on and in this page, after one click on the page.",
    title: "Sounds", loading: "Loading…", adopt: "Adopt",
    loadFailed: (why: string) => `Could not load sounds: ${why}`, addFailed: "Could not add the sound", added: (name: string) => `Added ${name}`,
    saveFailed: (label: string) => `Could not save "${label}"`, playFailed: (label: string) => `Could not play "${label}"`,
    volumeFailed: "Could not save the volume", adoptFailed: "Could not adopt your hooks", ask: "Use your sounds here?",
    askBody: "Your sound files are copied here and the old hooks that play them are removed from your Claude settings. A backup of the settings is kept.",
  },
  {
    legacy: (files) => `Anda sudah memutar suara lewat hook sendiri (${files}). Pakai di sini dan hapus hook lama?`,
    nothing: (why) => `Tidak ada yang dipindahkan${why ? `: ${why}` : "."}`,
    adopted: (n) => `${n} suara dipindahkan; hook lama sudah dihapus.`,
    left: (n) => ` ${n} hook dibiarkan.`,
    reportHint: "Sekali per laporan. Suara Semua tugas selesai, jika dipasang, menggantikannya.",
    off: "Mati", app: "Suara claude-manager", system: "Suara sistem", yours: "Suara Anda",
    testOf: (label) => `Tes suara: ${label}`, test: "Tes", volume: "Volume",
    uploading: "Sedang upload…", add: "Tambah suara…", file: "File suara", formats: "mp3, wav, aiff, atau m4a, maksimal 5 MB.",
    here: "Suara diputar di komputer ini.", there: "Suara diputar di komputer yang menjalankan claude-manager dan di halaman ini, setelah halaman diklik sekali.",
    title: "Suara", loading: "Memuat…", adopt: "Pindahkan",
    loadFailed: (why) => `Suara gagal dimuat: ${why}`, addFailed: "Suara gagal ditambahkan", added: (name) => `${name} ditambahkan`,
    saveFailed: (label) => `"${label}" gagal disimpan`, playFailed: (label) => `"${label}" gagal diputar`,
    volumeFailed: "Volume gagal disimpan", adoptFailed: "Hook Anda gagal dipindahkan", ask: "Pakai suara Anda di sini?",
    askBody: "File suara Anda disalin ke sini dan hook lama yang memutarnya dihapus dari pengaturan Claude. Backup pengaturan disimpan.",
  },
);

/** "You already play sounds…" text naming the files the old hooks play. */
export const legacyText = (legacy: readonly LegacyHook[]): string =>
  SAY().legacy([...new Set(legacy.map((l) => l.file.split(/[\\/]/).pop() ?? l.file))].join(", "));

/** Toast text after adopt: how many hooks moved, and how many were left alone. */
export const adoptText = (r: AdoptResult): string =>
  r.adopted.length === 0 ? SAY().nothing(r.skipped[0]?.reason ?? "")
    : `${SAY().adopted(r.adopted.length)}${r.skipped.length ? SAY().left(r.skipped.length) : ""}`;

const APP_SOUNDS = words(
  { quick: "Two quick notes", soft: "One soft note", rising: "Three rising notes" },
  { quick: "Dua nada cepat", soft: "Satu nada lembut", rising: "Tiga nada naik" },
);

/** The server names the app's own sounds in English; the picker shows them in the owner's language. File names stay as they are. */
export function soundLabel(label: string): string {
  const key = Object.entries(APP_SOUNDS("en")).find(([, en]) => en === label)?.[0] as keyof ReturnType<typeof APP_SOUNDS> | undefined;
  return key ? APP_SOUNDS()[key] : label;
}

/** Select value of a sound id: "" is Off. */
function Choices({ available }: { available: readonly SoundOption[] }) {
  const group = (kind: SoundOption["kind"], label: string) => {
    const items = available.filter((s) => s.kind === kind);
    return items.length > 0 && <optgroup label={label}>{items.map((s) => <option key={s.id} value={s.id}>{soundLabel(s.label)}</option>)}</optgroup>;
  };
  const t = SAY();
  return <><option value="">{t.off}</option>{group("app", t.app)}{group("system", t.system)}{group("custom", t.yours)}</>;
}

/** One event: label, sound select and a test button. */
export function EventRow({ id, label, hint, value, available, disabled, onPick, onTest }: {
  id: SoundEvent; label: string; hint?: string; value: string | null; available: readonly SoundOption[]; disabled: boolean;
  onPick: (event: SoundEvent, sound: string | null) => void; onTest: (event: SoundEvent) => void;
}) {
  const name = useId();
  const hintId = `${name}-hint`;
  const title = <label htmlFor={name} className="text-sm font-medium text-foreground">{label}</label>;
  return (
    <div data-spot={soundSpot(id)} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      {hint ? <div className="flex flex-col gap-1">{title}<p id={hintId} className="text-xs text-muted-foreground">{hint}</p></div> : title}
      <div className="flex items-center gap-2">
        <Select id={name} label={label} aria-describedby={hint ? hintId : undefined} value={value ?? ""} disabled={disabled} onChange={(e) => onPick(id, e.target.value || null)}>
          <Choices available={available} />
        </Select>
        <Button type="button" variant="outline" size="icon-sm" className="max-sm:size-11" aria-label={SAY().testOf(label)} title={SAY().test} disabled={disabled || value === null} onClick={() => onTest(id)}>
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
      <label htmlFor={name} className="text-sm font-medium text-foreground">{SAY().volume}</label>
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
        <Button type="button" variant="outline" disabled={disabled || busy} busy={busy && "write"} onClick={() => ref.current?.click()}>{busy ? SAY().uploading : SAY().add}</Button>
        <input ref={ref} type="file" accept={UPLOAD_ACCEPT} className="sr-only" tabIndex={-1} aria-label={SAY().file} disabled={disabled}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
      </div>
      <p className="text-xs text-muted-foreground">{SAY().formats}</p>
    </div>
  );
}

/** Whether this page is on the computer that plays the sounds itself. */
const onThatComputer = (at: { hostname: string; port: string } | undefined = globalThis.location): boolean => !!at && sameComputer(at, DASHBOARD_PORT);

/** The line under the title: where sounds are heard. */
export const whereSoundsPlay = (here: boolean): string =>
  here ? SAY().here : SAY().there;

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
  const refresh = useCallback(() => getSounds().then(setView).catch((e) => say("danger", SAY().loadFailed(soundsError(e)))), []);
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
    await run(SAY().addFailed, async () => { const { id } = await uploadSound(file); say("success", SAY().added(file.name)); return id; });
    setBusy(false);
  };

  const t = SAY();
  if (!view) return <SettingGroup title={t.title} icon={Volume2}><p role="status" className="px-4 py-3 text-sm text-muted-foreground">{t.loading}</p><ToastHost toast={toast} onClose={closeToast} /></SettingGroup>;
  return (
    <SettingGroup title={t.title} icon={Volume2}>
      <p className="px-4 py-3 text-xs text-muted-foreground">{whereSoundsPlay(onThatComputer())}</p>
      {view.legacy.length > 0 && (
        <div role="note" className="flex flex-col gap-2 bg-tone-info-bg px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          <p className="text-sm">{legacyText(view.legacy)}</p>
          <Button type="button" disabled={!write || busy} onClick={() => setAsking(true)}>{t.adopt}</Button>
        </div>
      )}
      {EVENTS.map((e) => (
        <EventRow key={e.id} id={e.id} label={e.label} hint={e.id === "report" ? t.reportHint : undefined} value={view.events[e.id]} available={view.available} disabled={!write}
          onPick={(ev, sound) => void run(t.saveFailed(e.label), () => setSound(ev, sound))}
          onTest={(ev) => void run(t.playFailed(e.label), () => testEvent(ev))} />
      ))}
      <VolumeRow volume={view.volume} disabled={!write} onCommit={(v) => void run(t.volumeFailed, () => setVolume(v))} />
      <AddSound disabled={!write} busy={busy} onFile={(f) => void onFile(f)} />
      <ConfirmDialog open={asking} title={t.ask} confirmLabel={t.adopt} busy={busy} body={t.askBody}
        onCancel={() => setAsking(false)}
        onConfirm={() => { setAsking(false); setBusy(true); void run(t.adoptFailed, () => adoptSounds(), adoptText).then(() => setBusy(false)); }} />
      <ToastHost toast={toast} onClose={closeToast} />
    </SettingGroup>
  );
}

function ToastHost({ toast, onClose }: { toast: { tone: "success" | "danger"; text: string } | null; onClose: () => void }) {
  return toast ? <Toast tone={toast.tone} onClose={onClose}><p role={toast.tone === "danger" ? "alert" : undefined}>{toast.text}</p></Toast> : null;
}
