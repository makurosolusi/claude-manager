import { useState, type FormEvent } from "react";
import { AlarmClock, Check, Plus } from "lucide-react";
import { RepeatChip, type Repeat } from "@/components/repeat.chip.tsx";
import { DueChip, ScopeChip } from "@/components/reminder.chips.tsx";
import { SnoozeMenu, snoozeLabel } from "@/components/reminder.snooze.menu.tsx";
import { Countdown, QuickTimes, RemindersEmpty } from "@/components/reminders.recent.tsx";
import { PanelSection } from "@/components/panel.section.tsx";
import { SHOW_MORE_PANEL, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useNow } from "@/lib/now.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { ONE_HOUR, presetDue } from "@/lib/reminder.form.model.ts";
import { isDueNow, type Reminder } from "@/lib/reminders.client.ts";
import { keysHint, KEYS_HINT_CLASS, useListKeys, type ListKeys } from "@/lib/list.keys.ts";
import { quickTimes } from "@/lib/reminders.recent.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { NEXT_SESSION, REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";
import { parseDue } from "../../reminders/reminder.time.ts";

const SAY = words(
  {
    long: (max: number, now: number) => `Keep it under ${max} characters (now ${now}).`, repeatNeeds: "Add a time to repeat from, such as in 1h or tomorrow 9am.", form: "New reminder", placeholder: "Remind me to…", text: "Reminder text",
    whenHint: "When: in 2h, tomorrow 9am", when: "When (empty: next session)", add: "Add", reminds: "Reminds you", noTime: "(no time given)", unread: "Can't read that time yet.",
    unlinked: "Telegram not linked.", link: "Link Telegram", toPhone: "to get reminders on your phone.", telegram: "Send to Telegram when due",
    markText: (text: string) => `Mark done: ${text}`, done: "Done", hourText: (text: string) => `Snooze 1 hour: ${text}`, hour: "Snooze 1h", mark: "Mark done", snoozeText: (text: string) => `Snooze: ${text}`, until: "Snooze until…",
    due: "Due", upcoming: "Upcoming", keyDone: "done", keyHour: "snooze 1h",
  },
  {
    long: (max, now) => `Maksimal ${fmtInt(max)} karakter (sekarang ${fmtInt(now)}).`, repeatNeeds: "Tambahkan waktu mulai pengulangan, misalnya 1 jam lagi atau besok jam 9.", form: "Pengingat baru", placeholder: "Ingatkan saya untuk…", text: "Teks pengingat",
    whenHint: "Kapan: 2 jam lagi, besok jam 9", when: "Kapan (kosong: sesi berikutnya)", add: "Tambah", reminds: "Mengingatkan Anda", noTime: "(tanpa waktu)", unread: "Waktu itu belum bisa dibaca.",
    unlinked: "Telegram belum terhubung.", link: "Hubungkan Telegram", toPhone: "agar pengingat sampai ke ponsel.", telegram: "Kirim ke Telegram saat jatuh tempo",
    markText: (text) => `Tandai selesai: ${text}`, done: "Selesai", hourText: (text) => `Tunda 1 jam: ${text}`, hour: "Tunda 1 jam", mark: "Tandai selesai", snoozeText: (text) => `Tunda: ${text}`, until: "Tunda sampai…",
    due: "Jatuh tempo", upcoming: "Akan datang", keyDone: "selesai", keyHour: "tunda 1 jam",
  },
);
const FIELD ="min-h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 sm:text-sm dark:bg-input/30";

/** The time of the add form, read like `remind add --at`; empty means the next session (the CLI's default). */
export function readWhen(when: string, now: Date): { due: string } | { error: string } {
  if (!when.trim()) return { due: NEXT_SESSION };
  try { return { due: parseDue(when, now) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

interface AddFormProps {
  onAdd: (text: string, due: string, telegram: boolean, repeat: Repeat) => Promise<boolean>;
  busy: boolean;
  /** false: no Telegram chat is paired, so the form offers "Link Telegram" instead of the checkbox (Telegram stays on). */
  linked?: boolean;
  /** Text and time to start with (an empty-state example); remount with a new `key` to apply another. */
  initial?: { text: string; when: string };
  /** true: show the Repeat chips (a project is known to file the repeating job under); absent: hidden. */
  repeatable?: boolean;
  /** Where the typed text is kept while the window is put away; the form starts with it. */
  kept?: { current: { text: string; when: string } };
}

/**
 * Text plus "when" (typed, or a quick-time chip) with a live preview of the time it reads, and "Send to Telegram" (on by
 * default; with no chat linked, a "Link Telegram" hint instead). `onAdd` gets the text, the parsed time and that choice.
 */
export function ReminderAddForm({ onAdd, busy, linked, initial, repeatable, kept }: AddFormProps) {
  const [text, setText] = useState(initial?.text ?? kept?.current.text ?? "");
  const [when, setWhen] = useState(initial?.when ?? kept?.current.when ?? "");
  if (kept) kept.current = { text, when };
  const [telegram, setTelegram] = useState(true);
  const [repeat, setRepeat] = useState<Repeat>("once");
  const [error, setError] = useState<string | null>(null);
  const now = useNow();
  const read = readWhen(when, new Date(now));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || busy) return;
    if (t.length > REMINDER_TEXT_MAX) return setError(SAY().long(REMINDER_TEXT_MAX, t.length));
    const r = readWhen(when, new Date());
    if ("error" in r) return setError(r.error);
    if (repeat !== "once" && r.due === NEXT_SESSION) return setError(SAY().repeatNeeds);
    setError(null);
    // Unlinked keeps the default (on), so the reminder goes out once Telegram is linked.
    if (await onAdd(t, r.due, telegram, repeat)) { setText(""); setWhen(""); setRepeat("once"); }
  };
  const say = SAY();
  return (
    <form onSubmit={(e) => void submit(e)} aria-label={say.form} className="flex flex-col gap-2 rounded-lg border bg-card p-2">
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={say.placeholder} aria-label={say.text} maxLength={REMINDER_TEXT_MAX + 1} autoComplete="off" autoFocus={!!initial} className={FIELD} />
      <div className="flex items-center gap-2">
        <input value={when} onChange={(e) => { setWhen(e.target.value); setError(null); }} placeholder={say.whenHint} aria-label={say.when} aria-describedby="reminder-when-preview" aria-invalid={!!error || undefined} autoComplete="off" className={FIELD} />
        <Button type="submit" size="sm" className="max-sm:min-h-11" disabled={!text.trim() || busy}><Plus aria-hidden />{say.add}</Button>
      </div>
      <QuickTimes presets={quickTimes(new Date(now))} active={when} onPick={(p) => { setWhen(p); setError(null); }} />
      {repeatable && <RepeatChip value={repeat} onChange={setRepeat} />}
      <div id="reminder-when-preview" aria-live="polite" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground">
        {"due" in read
          ? <><span>{say.reminds}</span><DueChip r={{ due: read.due, status: "open" }} now={now} />{read.due === NEXT_SESSION && <span>{say.noTime}</span>}</>
          : <span>{say.unread}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-sm">
        {linked === false
          ? <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">{say.unlinked}
              <a href={settingsHref("notifications", { focus: "telegram" })} className="inline-flex items-center underline max-sm:min-h-touch">{say.link}</a> {say.toPhone}</span>
          : (
            <label className="flex min-h-touch cursor-pointer items-center gap-2 md:min-h-0">
              <input type="checkbox" className="size-4 accent-primary" checked={telegram} onChange={(e) => setTelegram(e.target.checked)} />
              {say.telegram}
            </label>
          )}
      </div>
      {error && <p role="alert" className="text-sm break-words text-tone-danger-fg">{error}</p>}
    </form>
  );
}

interface ListProps {
  due: readonly Reminder[];
  upcoming: readonly Reminder[];
  now: number;
  busy: boolean;
  onDone: (r: Reminder) => void;
  onSnooze: (r: Reminder, at: string, label: string) => void;
}

/** Snooze by one hour from now, the overdue row's one-tap choice. */
function snoozeHour(r: Reminder, onSnooze: ListProps["onSnooze"]) {
  const at = presetDue(ONE_HOUR);
  onSnooze(r, at, snoozeLabel(at, Date.now()));
}

/**
 * One reminder. An overdue one shows "Done" and "Snooze 1h" as words; others Mark done and Snooze icons plus a live
 * countdown. `clamp` keeps the text to 2 lines with the full text on hover (the narrow Overview widget).
 */
export function ReminderRow({ r, now, busy, onDone, onSnooze, clamp, rowProps }: Omit<ListProps, "due" | "upcoming"> & { r: Reminder; clamp?: boolean; rowProps?: ListKeys["rowProps"] }) {
  const overdue = isDueNow(r, now);
  const t = SAY();
  return (
    <li data-reminder={r.id} data-overdue={overdue || undefined} {...rowProps?.(r.id)} className={`${rowProps ? "focus-ring " : ""}flex min-w-0 items-start gap-2 rounded-lg px-2 py-2 hover:bg-surface-hover`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className={clamp ? "line-clamp-2 text-sm break-words" : "text-sm break-words"} title={clamp ? r.text : undefined}>{r.text}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <DueChip r={r} now={now} />{!overdue && <Countdown due={r.due} />}
          {/* One for every project says nothing about it. */}
          {r.scope === "project" && <ScopeChip r={r} />}
          {overdue && <>
            <Button size="xs" variant="outline" className="max-sm:h-11" aria-label={t.markText(r.text)} disabled={busy} onClick={() => onDone(r)}><Check aria-hidden />{t.done}</Button>
            <Button size="xs" variant="outline" className="max-sm:h-11" aria-label={t.hourText(r.text)} disabled={busy} onClick={() => snoozeHour(r, onSnooze)}><AlarmClock aria-hidden />{t.hour}</Button>
          </>}
        </div>
      </div>
      {!overdue && <Button size="icon-sm" variant="ghost" aria-label={t.markText(r.text)} title={t.mark} disabled={busy} className="max-sm:size-11" onClick={() => onDone(r)}><Check aria-hidden /></Button>}
      <SnoozeMenu onPick={(at, label) => onSnooze(r, at, label)}
        trigger={(menu) => <Button size="icon-sm" variant="ghost" aria-label={t.snoozeText(r.text)} title={t.until} disabled={busy} className="max-sm:size-11" {...menu}><AlarmClock aria-hidden /></Button>} />
    </li>
  );
}

/** Open reminders: the due ones first, then upcoming, capped at SHOW_MORE_PANEL with "Show more"; empty teaches with examples. */
export function RemindersFloatList(p: ListProps & { onExample: (text: string, when: string) => void }) {
  const all = [...p.due, ...p.upcoming];
  const { visible, left, more } = useShowMore(all, { initial: SHOW_MORE_PANEL });
  const byId = (id: string) => visible.find((r) => r.id === id);
  const { listProps, rowProps } = useListKeys({ keys: {
    d: (id) => { const r = byId(id); if (r && !p.busy) p.onDone(r); },
    s: (id) => { const r = byId(id); if (r && !p.busy) snoozeHour(r, p.onSnooze); },
  } });
  if (!all.length) return <RemindersEmpty onExample={p.onExample} />;
  const group = (title: string, rows: readonly Reminder[], count: number) => rows.length > 0 && (
    <PanelSection title={title} count={count}>
      <ul className="flex flex-col">{rows.map((r) => <ReminderRow key={r.id} r={r} now={p.now} busy={p.busy} onDone={p.onDone} onSnooze={p.onSnooze} rowProps={rowProps} />)}</ul>
    </PanelSection>
  );
  return (
    <div {...listProps}>
      {group(SAY().due, visible.slice(0, p.due.length), p.due.length)}
      {group(SAY().upcoming, visible.slice(p.due.length), p.upcoming.length)}
      <ShowMore left={left} onMore={more} />
      <p className={KEYS_HINT_CLASS}>{keysHint(["D", SAY().keyDone], ["S", SAY().keyHour])}</p>
    </div>
  );
}
