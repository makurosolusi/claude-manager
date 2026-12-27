import { useEffect, useRef, useState, type FormEvent } from "react";
import { CornerDownLeft, Plus, SlidersHorizontal } from "lucide-react";
import { DueChip, ScopeChip } from "@/components/reminder.chips.tsx";
import { Button } from "@/components/ui/button.tsx";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { useNow } from "@/lib/now.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { quickBody } from "@/lib/reminder.form.model.ts";
import { REMINDERS_PATH, writeReminder, type Reminder } from "@/lib/reminders.client.ts";
import { splitQuickAdd } from "../../reminders/reminder.time.ts";
import { NEXT_SESSION, REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";

const SAY = words(
  {
    placeholder: "Remind me to…", long: (max: number, now: number) => `Keep it under ${max} characters (now ${now}).`, addIt: "add the reminder", label: "New reminder, with an optional time such as tomorrow 9am", options: "All options",
    will: "Will remind", repeat: "Reminds once here. To repeat it, use Remind me in a chat's Overview.", next: "No time found: reminds at your next session.", read: (phrase: string) => `Read “${phrase}” as the time.`,
    adding: "Adding…", add: "Add", couldnt: (what: string, why: string) => couldnt(what, why),
  },
  {
    placeholder: "Ingatkan saya untuk…", long: (max, now) => `Maksimal ${fmtInt(max)} karakter (sekarang ${fmtInt(now)}).`, addIt: "menambah pengingat", label: "Pengingat baru, bisa dengan waktu, misalnya besok jam 9", options: "Semua opsi",
    will: "Akan mengingatkan", repeat: "Di sini mengingatkan sekali. Untuk mengulang, pakai Ingatkan saya di Overview sebuah chat.", next: "Waktu tidak ditemukan: diingatkan di sesi Anda berikutnya.", read: (phrase) => `“${phrase}” dibaca sebagai waktu.`,
    adding: "Menambahkan…", add: "Tambah", couldnt: (what, why) => COULDNT("id")(what, why),
  },
);
/** The English of the quick add's placeholder. */
export const QUICK_PLACEHOLDER = SAY("en").placeholder;
/** A line with no time in it reminds at the next session, like `remind add` without `--at`. */
const DEFAULT_DUE = NEXT_SESSION;
const PREVIEW_TICK_MS = 15_000;

interface Props {
  /** Text to start with (an empty-state example); remount with a new `key` to apply another. */
  initial?: string;
  /** The project the page is filtered to (quick add goes there), else undefined for Global. */
  project?: string;
  onAdded: (r: Reminder) => void;
  /** Opens the full sheet with the typed text. */
  onMore: (text: string) => void;
}

/** One-line add with natural times ("tomorrow 9am", "in 2h", "next mon", "next session") and a live preview; `/` focuses it. */
export function QuickAdd({ initial = "", project, onAdded, onMore }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(PREVIEW_TICK_MS);
  const parsed = splitQuickAdd(value, new Date(now));
  const due = parsed.due ?? parsed.repeat?.due ?? DEFAULT_DUE;
  const text = parsed.text.trim();
  const preview: Reminder = { id: "preview", text, due, scope: project ? "project" : "global", ...(project ? { project } : {}), author: "owner", status: "open", createdAt: "", updatedAt: "" };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || t?.closest("input,textarea,select,[contenteditable],dialog")) return;
      e.preventDefault();
      ref.current?.focus();
    };
    document.addEventListener("keydown", on);
    if (initial) ref.current?.focus();
    return () => document.removeEventListener("keydown", on);
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text || busy) return;
    if (text.length > REMINDER_TEXT_MAX) return setError(SAY().long(REMINDER_TEXT_MAX, text.length));
    setBusy(true);
    setError(null);
    try {
      onAdded((await writeReminder("POST", REMINDERS_PATH, quickBody(text, due, project))).reminder);
      setValue("");
    } catch (err) {
      setError(SAY().couldnt(SAY().addIt, err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  };

  const t = SAY();
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 rounded-lg border bg-card p-2 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30">
      <div className="flex items-center gap-2">
        <Plus aria-hidden className="ml-1 size-4 shrink-0 text-muted-foreground" />
        <input ref={ref} value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} placeholder={t.placeholder} aria-label={t.label}
          aria-describedby="quick-add-preview" aria-invalid={!!error || undefined} maxLength={REMINDER_TEXT_MAX + 60} enterKeyHint="done" autoComplete="off"
          className="h-11 min-w-0 flex-1 bg-transparent text-base outline-hidden placeholder:text-muted-foreground sm:h-9 sm:text-sm" />
        <kbd aria-hidden className="hidden rounded bg-foreground/[0.04] px-1.5 text-[11px] text-muted-foreground sm:inline">/</kbd>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={t.options} title={t.options} className="max-sm:size-11" onClick={() => onMore(value)}><SlidersHorizontal aria-hidden /></Button>
      </div>
      {value.trim() && (
        <div id="quick-add-preview" aria-live="polite" className="flex flex-wrap items-center gap-2 px-1 pb-0.5 text-xs text-muted-foreground">
          <span className="sr-only">{t.will}</span>
          <DueChip r={preview} now={now} />
          <ScopeChip r={preview} />
          {parsed.repeat && <span>{t.repeat}</span>}
          {!parsed.due && !parsed.repeat && <span>{t.next}</span>}
          {parsed.phrase && <span>{t.read(parsed.phrase)}</span>}
          <Button type="submit" size="sm" className="ml-auto max-sm:min-h-11" busy={busy && "write"} disabled={!text || busy}>{busy ? t.adding : <>{t.add}<CornerDownLeft aria-hidden /></>}</Button>
        </div>
      )}
      {error && <p role="alert" className="px-1 text-sm text-tone-danger-fg">{error}</p>}
    </form>
  );
}
