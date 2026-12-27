import { useId, useState, type ReactNode } from "react";
import { Lock, RotateCcw, TriangleAlert, type LucideIcon } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { Select } from "@/components/ui/select.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { LanguagePicker } from "@/components/language.picker.tsx";
import { AddDevicesFirst,BIND_KEYS, BindApply } from "@/components/settings.bind.apply.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { appliesNote, draftOf, parseDraft, putSetting, sameValue, type ConfigRowView, type RowLock, type SettingChange } from "@/lib/settings.client.ts";
import { exposureWarning, isLoopbackAddress } from "@/lib/settings.exposure.ts";
import { valueLabel, visibleValues, type SettingEntry } from "@/lib/settings.registry.ts";
import { failureOf, type SaveFailure } from "@/lib/smart.client.ts";
import { refreshMeta } from "@/lib/sync.meta.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    readOnly: "This dashboard was started read-only.",
    /** What the page says for each reason a row is locked (the server picks the reason: config.api.ts). */
    lock: {
      path: "Holds a path or program on the computer running claude-manager; change it there.",
      privacy: "Hidden while privacy mode is on.",
      "this-computer": "Change this on the computer running claude-manager (it picks a program or opens the dashboard to the network).",
    } satisfies Record<RowLock, string>,
    advanced: "Advanced",
    onComputer: (labels: string | null) => `${labels === null ? "These settings are" : `${labels} are`} changed on the computer that runs claude-manager, not from this device.`,
    follow: "Follow my messages", hidden: "Hidden", none: "None", save: "Save", saved: "Saved",
    resetTo: (value: string) => `Reset to ${value || "none"}`, reset: "Reset", showing: " Showing the current value.",
    stale: "Settings changed since this page loaded.",
    exposeTitle: "Make the dashboard reachable from other devices?", allow: "Allow",
  },
  {
    readOnly: "Dashboard ini dijalankan hanya-baca.",
    lock: {
      path: "Berisi path atau program di komputer yang menjalankan claude-manager; ubah di sana.",
      privacy: "Disembunyikan selama mode privasi menyala.",
      "this-computer": "Ubah ini di komputer yang menjalankan claude-manager (ini memilih program atau membuka dashboard ke jaringan).",
    },
    advanced: "Lanjutan",
    onComputer: (labels) => `${labels ?? "Pengaturan ini"} diubah di komputer yang menjalankan claude-manager, bukan dari perangkat ini.`,
    follow: "Ikuti bahasa pesan saya", hidden: "Disembunyikan", none: "Tidak ada", save: "Simpan", saved: "Tersimpan",
    resetTo: (value) => `Setel ulang ke ${value || "tidak ada"}`, reset: "Setel ulang", showing: " Menampilkan nilai saat ini.",
    stale: "Pengaturan sudah berubah sejak halaman ini dimuat.",
    exposeTitle: "Buat dashboard bisa dijangkau dari perangkat lain?", allow: "Izinkan",
  },
);

export const READ_ONLY_NOTE = SAY("en").readOnly;
/** The same note in the owner's language; call it while drawing. */
export const readOnlyNote = (): string => SAY().readOnly;
/** The lock of a row that only a page on the computer itself may change. */
export const ON_COMPUTER: RowLock = "this-computer";
export const LOCK_NOTES: Record<RowLock, string> = SAY("en").lock;

/** One entry of a section: label and help, its control, and the anchor `?focus=` scrolls to and highlights. `stack` puts wide content under the label. */
export function SettingBlock({ entry, note, stack, children }: { entry: SettingEntry; note?: ReactNode; stack?: boolean; children: ReactNode }) {
  return (
    <div id={`setting-${entry.id}`}
      className={cn("flex scroll-mt-20 flex-col gap-3 px-4 py-3 transition-colors duration-700 data-[flash]:bg-tone-info-bg", !stack && "flex-row items-center justify-between gap-3 sm:gap-6")}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{entry.label}</span>
        <p className="text-xs text-muted-foreground">{entry.help}</p>
        {note}
      </div>
      <div className={cn("min-w-0", !stack && "max-w-[60%] shrink-0")}>{children}</div>
    </div>
  );
}

/** A card of entries, separated by hairlines, with an optional small heading above it. */
export function SettingGroup({ title, icon: Icon, children }: { title?: string; icon?: LucideIcon; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      {title && (
        <h2 className={cn("px-1 text-[13px] font-medium text-muted-foreground", Icon && "flex items-center gap-1.5")}>
          {Icon && <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}{title}
        </h2>
      )}
      <div className="flex flex-col gap-1 overflow-hidden rounded-lg bg-card">{children}</div>
    </section>
  );
}

/** Rare settings of a section, collapsed. A link to a row inside opens it (see useFocusEntry). */
export function AdvancedFold({ children }: { children: ReactNode }) {
  return (
    <Fold title={SAY().advanced} className="overflow-hidden rounded-lg bg-card">{children}</Fold>
  );
}

interface Props {
  entry: SettingEntry;
  row: ConfigRowView;
  etag: string;
  /** The dashboard accepts writes (not started read-only); a row can still be locked (`row.lock`). */
  write: boolean;
  /** Refetch GET /api/config (after a save, and on a 412). */
  onSaved: () => void;
  /** The card already says once that its rows are changed on the computer itself (OnComputerNote). */
  lockNoted?: boolean;
}

/** Said once above the rows only the computer itself may change, when there are several: a locked field is no fault. */
export function OnComputerNote({ labels, all }: { labels: readonly string[]; all: boolean }) {
  return <p className="px-4 py-3 text-xs text-muted-foreground">{SAY().onComputer(all ? null : labels.join(", "))}</p>;
}

/** A plain config.json key: switch, choice, number, text or list, with Reset and "Applies after …". Saves through PUT /api/config. */
export function GenericSettingRow({ entry, row, etag, write, onSaved, lockNoted }: Props) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState(() => draftOf(row));
  const [invalid, setInvalid] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ change: SettingChange; text: string } | null>(null);
  const locked = !write || row.lock !== undefined;
  const off = locked || busy;
  const t = SAY();

  const save = async (change: SettingChange) => {
    setBusy(true);
    setFailure(null);
    setSaved(false);
    try {
      await putSetting(row.key, change, etag);
      setSaved(true);
      if (language) refreshMeta(); // the interface follows it at once
    } catch (err) {
      setFailure(failureOf(err));
    } finally {
      setBusy(false);
      onSaved(); // success shows the saved value, a 412 the current one
    }
  };
  /** A change that opens the dashboard to other devices is saved only after the owner confirms. */
  const request = (change: SettingChange) => {
    const text = exposureWarning(row.key, change, row.value);
    if (text) setConfirming({ change, text }); else void save(change);
  };
  const submit = () => {
    const parsed = parseDraft(row, draft);
    if ("error" in parsed) { setInvalid(parsed.error); return; }
    setInvalid(null);
    request(parsed);
  };

  const language = entry.control === "language" && !row.hidden;
  let control: ReactNode;
  if (language) {
    control = <LanguagePicker label={entry.label} none={t.follow} saved={typeof row.value === "string" ? row.value : null} disabled={off} onPick={(code) => void save({ value: code })} />;
  } else if (row.type === "bool") {
    control = <Switch showState label={entry.label} checked={row.value === true} disabled={locked} busy={busy} onCheckedChange={(value) => void save({ value })} />;
  } else if (row.values) {
    control = (
      <Select label={entry.label} value={String(row.value ?? "")} disabled={off} onChange={(e) => request({ value: e.target.value })}>
        {visibleValues(row.key, row.values, row.value).map((v) => <option key={v} value={v}>{valueLabel(row.key, v)}</option>)}
      </Select>
    );
  } else {
    const dirty = draft !== draftOf(row);
    const field = { id, value: draft, disabled: off, "aria-label": entry.label, "aria-invalid": invalid ? true : undefined, "aria-describedby": invalid ? `${id}-err` : undefined,
      placeholder: row.hidden ? t.hidden : row.nullable ? t.none : undefined };
    control = (
      <form className="flex flex-wrap items-start gap-2 sm:justify-end" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {row.type === "list"
          ? <textarea {...field} rows={2} onChange={(e) => setDraft(e.target.value)}
              className="min-h-11 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 sm:w-72 dark:bg-input/30" />
          : <Input {...field} type={row.type === "text" ? "text" : "number"} inputMode={row.type === "int" ? "numeric" : undefined}
              min={row.range?.[0]} max={row.range?.[1]} step={row.type === "int" ? 1 : "any"}
              onChange={(e) => setDraft(e.target.value)} className={row.type === "text" ? "w-full sm:w-56" : "w-full tabular-nums sm:w-28"} />}
        {dirty && !locked && <Button type="submit" size="sm" disabled={busy}>{t.save}</Button>}
      </form>
    );
  }

  const canReset = !locked && !row.hidden && !sameValue(row.value, row.default);
  const applies = appliesNote(row.applies);
  const note = (
    <>
      {row.range && row.type !== "bool" && <span className="text-xs text-fg-subtle tabular-nums">{row.range[0]}–{row.range[1]}</span>}
      {applies && <span className="text-xs text-fg-subtle">{applies}</span>}
      {(row.lock || !write) && !(lockNoted && row.lock === ON_COMPUTER) && <span className="text-xs text-fg-subtle"><LineMark icon={Lock} small />{row.lock ? t.lock[row.lock] : t.readOnly}</span>}
      <span role="status" className="text-xs text-muted-foreground empty:hidden">{saved ? t.saved : ""}</span>
      {invalid && <span id={`${id}-err`} role="alert" className="text-xs text-tone-danger-fg"><LineMark icon={TriangleAlert} small />{invalid}</span>}
      {failure && (
        <span role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          <TriangleAlert aria-hidden className="size-3 shrink-0" />{failure.reload ? t.stale : failure.text}{failure.reload && t.showing}
        </span>
      )}
    </>
  );
  return (
    <SettingBlock entry={entry} note={note} stack={language}>
      <ConfirmDialog open={confirming !== null} title={t.exposeTitle} body={confirming?.text} confirmLabel={t.allow} busy={busy}
        onCancel={() => { setConfirming(null); setDraft(draftOf(row)); }} onConfirm={() => { const c = confirming; setConfirming(null); if (c) void save(c.change); }} />
      <div className={cn("flex flex-wrap items-center gap-2", !language && "sm:justify-end")}>
        {control}
        {BIND_KEYS.includes(row.key) && !locked && <BindApply onDone={onSaved} />}
        {row.key === "dashboardHost" && !locked && typeof row.value === "string" && !isLoopbackAddress(row.value) && <AddDevicesFirst />}
        {canReset && (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void save({ reset: true })} title={t.resetTo(draftOf({ type: row.type, value: row.default }))}>
            <RotateCcw aria-hidden />{t.reset}
          </Button>
        )}
      </div>
    </SettingBlock>
  );
}
