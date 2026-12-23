import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Plus } from "lucide-react";
import { useRepeatJob } from "@/components/repeat.chip.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { jobAction } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { presetDue, quickBody, snoozePresets } from "@/lib/reminder.form.model.ts";
import { deleteReminder } from "@/lib/reminders.actions.ts";
import { REMINDERS_PATH, writeReminder } from "@/lib/reminders.client.ts";
import { dueChip } from "@/lib/reminders.view.ts";
import { splitQuickAdd, type QuickAdd } from "../../reminders/reminder.time.ts";
import { REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";

/** The words he may start with, since the field says "Remind me…". */
const OPENING = /^(?:(?:tolong )?ingatkan (?:saya|aku)(?: untuk)?|remind me(?: to)?) +/i;
const PREVIEW_TICK_MS = 15_000;
/** How many times to pick from when the line has none. */
const TIMES_MAX = 3;
const LINE = "flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground";
const BTN = "max-sm:h-11";

/** What the line says: the task without "remind me to", and its time. */
export const readLine = (value: string, now: number): QuickAdd => splitQuickAdd(value.trim().replace(OPENING, ""), new Date(now));

const SAY = words(
  {
    locale: "en-GB", days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], hourly: "Every hour", every: (day: string, at: string) => `Every ${day} ${at}`, day: "day",
    setUp: "set up the repeating reminder", sent: "Sent to your Telegram each time", repeat: "Repeat on Telegram", once: "Only once", long: (max: number, now: number) => `Keep it under ${max} characters (now ${now}).`,
    addIt: "add the reminder", will: (what: string) => `I will remind you: ${what}`, me: "Remind me", placeholder: "Remind me…", label: "Remind me: what and when, such as call the bank tomorrow 9am",
    add: "Add", when: "When", pick: "When? Pick one, or add a time, such as besok jam 9.", ask: "When?", inHour: "In 1 hour", couldnt: (what: string, why: string) => couldnt(what, why),
  },
  {
    locale: "id-ID", days: ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"], hourly: "Setiap jam", every: (day, at) => `Setiap ${day} ${at}`, day: "hari",
    setUp: "membuat pengingat berulang", sent: "Dikirim ke Telegram Anda setiap kali", repeat: "Ulangi di Telegram", once: "Sekali saja", long: (max, now) => `Maksimal ${fmtInt(max)} karakter (sekarang ${fmtInt(now)}).`,
    addIt: "menambah pengingat", will: (what) => `Saya akan mengingatkan Anda: ${what}`, me: "Ingatkan saya", placeholder: "Ingatkan saya…", label: "Ingatkan saya: apa dan kapan, misalnya telepon bank besok jam 9",
    add: "Tambah", when: "Kapan", pick: "Kapan? Pilih salah satu, atau tambahkan waktu, misalnya besok jam 9.", ask: "Kapan?", inHour: "1 jam lagi", couldnt: (what, why) => `Tidak bisa ${what}. ${why.replace(/[.!\s]+$/, "")}. Coba lagi.`,
  },
);

/** How the line was understood: "Tomorrow 09:00 · bayar server", "Every Monday 09:00 · bayar kos"; null: no time that means one thing. */
export function understood(q: QuickAdd, now: number): string | null {
  if (q.due) return `${dueChip({ due: q.due, status: "open" }, now).label} · ${q.text}`;
  if (!q.repeat) return null;
  const first = new Date(q.repeat.due);
  const t = SAY();
  const at = first.toLocaleTimeString(t.locale, { hour: "2-digit", minute: "2-digit" });
  const often = q.repeat.every === "hourly" ? t.hourly : t.every(q.repeat.every === "daily" ? t.day : t.days[first.getDay()]!, at);
  return `${often} · ${q.text}`;
}

/** What was added in words, and how to take it back (it rejects when that fails). */
export type Added = (text: string, undo: () => Promise<void>) => void;
interface OfferProps { q: QuickAdd; line: string; busy: boolean; enter: RefObject<(() => void) | null>; run: (what: string, add: () => Promise<{ said: string; undo: () => Promise<unknown> }>) => void; onOnce: () => void }

/** A repeating line: Enter repeats it (a job sends it to Telegram each time), or he takes it once. */
function RepeatOffer({ q, line, busy, enter, run, onOnce }: OfferProps) {
  const job = useRepeatJob();
  const { every } = q.repeat!;
  const t = SAY();
  const repeat = () => run(SAY().setUp, async () => {
    const { note, id } = await job.create(every, q.text, q.repeat!.due);
    return { said: note, undo: () => jobAction("delete", id) };
  });
  useEffect(() => { enter.current = job.project ? repeat : onOnce; return () => { enter.current = null; }; });
  return (
    <div className={LINE}>
      <p role="status" className="min-w-0 basis-full break-words text-foreground">{line}</p>
      {job.project && <Button type="button" size="xs" className={BTN} disabled={busy} title={t.sent} onClick={repeat}>{t.repeat}</Button>}
      <Button type="button" size="xs" variant="outline" className={BTN} disabled={busy} onClick={onOnce}>{t.once}</Button>
    </div>
  );
}

/** A half-typed line outlives its card: the column moves between a card, one line and nothing. */
const kept = { value: "", open: false };

/**
 * "Remind me…" in one line: what was understood stands under it before Enter adds it, and the toast takes it back. Words without a time,
 * or with one that could mean two, are kept and he picks a time. `quiet`: only "+ Remind me" until he wants it.
 */
export function RemindLine({ quiet = false, onAdded }: { quiet?: boolean; onAdded: Added }) {
  const [value, setText] = useState(kept.value);
  const [open, setOpened] = useState(!quiet || kept.open || kept.value !== "");
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const enter = useRef<(() => void) | null>(null);
  const now = useNow(PREVIEW_TICK_MS);
  const setValue = (v: string) => { kept.value = v; setText(v); setError(null); setAsked(false); };
  const setOpen = (v: boolean) => { kept.open = v; setOpened(v); };
  const q = readLine(value, now);
  const line = value.trim() ? understood(q, now) : null;

  const run: OfferProps["run"] = async (what, add) => {
    if (busy || !q.text) return;
    if (q.text.length > REMINDER_TEXT_MAX) return setError(SAY().long(REMINDER_TEXT_MAX, q.text.length));
    setBusy(true);
    setError(null);
    const typed = value;
    try {
      const { said, undo } = await add();
      setValue("");
      onAdded(said, async () => { await undo(); if (!kept.value) setValue(typed); }); // his words come back too, unless he writes the next one
    } catch (e) {
      setError(SAY().couldnt(what, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };
  const once = (due: string) => run(SAY().addIt, async () => {
    const { reminder } = await writeReminder("POST", REMINDERS_PATH, quickBody(q.text, due));
    return { said: SAY().will(`${understood({ ...q, due }, Date.now())}`), undo: () => deleteReminder(reminder) };
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    if (enter.current) return enter.current();
    // Read again: the shown line may be some seconds old.
    const due = readLine(value, Date.now()).due;
    if (due) once(due); else setAsked(true);
  };

  const t = SAY();
  if (!open) {
    return <button ref={button} type="button" onClick={() => { setOpen(true); requestAnimationFrame(() => input.current?.focus()); }} className={cn("inline-flex min-h-7 items-center gap-1 self-start rounded-sm px-1 text-xs text-muted-foreground hover:text-foreground max-sm:min-h-11", FOCUS)}><Plus aria-hidden className="size-3.5" />{t.me}</button>;
  }
  return (
    <form onSubmit={submit} aria-label={t.me} className="flex min-w-0 flex-col gap-1.5">
      <input ref={input} value={value} onChange={(e) => setValue(e.target.value)} placeholder={t.placeholder} aria-label={t.label} autoComplete="off" enterKeyHint="done"
        maxLength={REMINDER_TEXT_MAX + 60} aria-invalid={!!error || undefined}
        onKeyDown={(e) => { if (e.key !== "Escape" || !quiet || e.nativeEvent.isComposing) return; e.preventDefault(); setOpen(false); requestAnimationFrame(() => button.current?.focus()); }}
        className="h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-sm outline-hidden placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 max-sm:text-base dark:bg-input/30" />
      {line && q.due && (
        <div className={LINE}>
          <p role="status" title={line} className="min-w-0 flex-1 truncate text-foreground">{line}</p>
          <Button type="submit" size="xs" className={BTN} disabled={busy}>{t.add}</Button>
        </div>
      )}
      {line && q.repeat && <RepeatOffer q={q} line={line} busy={busy} enter={enter} run={run} onOnce={() => once(q.repeat!.due)} />}
      {value.trim() && !line && (
        <div role="group" aria-label={t.when} className={LINE}>
          <span role={asked ? "alert" : undefined} className={asked ? "basis-full text-foreground" : undefined}>{asked ? t.pick : t.ask}</span>
          {snoozePresets(new Date(now)).slice(0, TIMES_MAX).map((p) => <Button key={p.id} type="button" size="xs" variant="outline" className={BTN} disabled={busy} onClick={() => once(presetDue(p))}>{p.id === "hour" ? t.inHour : p.label}</Button>)}
        </div>
      )}
      {error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{error}</p>}
    </form>
  );
}
