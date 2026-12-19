import { useState, type FormEvent } from "react";
import { AlarmClock, Check, Plus } from "lucide-react";
import { DueChip, ScopeChip } from "@/components/reminder.chips.tsx";
import { SnoozeMenu } from "@/components/reminder.snooze.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { Reminder } from "@/lib/reminders.client.ts";
import { NEXT_SESSION, REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";
import { parseDue } from "../../reminders/reminder.time.ts";

const FIELD = "min-h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 sm:text-sm dark:bg-input/30";

/** The time of the add form, read like `remind add --at`; empty means the next session (the CLI's default). */
export function readWhen(when: string, now: Date): { due: string } | { error: string } {
  if (!when.trim()) return { due: NEXT_SESSION };
  try { return { due: parseDue(when, now) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

/**
 * Text plus "when" (in 2h, tomorrow 9am, next mon, next session) and "Send to Telegram" (on by default); `onAdd` gets the
 * text, the parsed time and that choice. `linked` false (no paired Telegram chat) adds a "Telegram not linked" hint.
 */
export function ReminderAddForm({ onAdd, busy, linked }: { onAdd: (text: string, due: string, telegram: boolean) => Promise<boolean>; busy: boolean; linked?: boolean }) {
  const [text, setText] = useState("");
  const [when, setWhen] = useState("");
  const [telegram, setTelegram] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || busy) return;
    if (t.length > REMINDER_TEXT_MAX) return setError(`Keep it under ${REMINDER_TEXT_MAX} characters (now ${t.length}).`);
    const r = readWhen(when, new Date());
    if ("error" in r) return setError(r.error);
    setError(null);
    if (await onAdd(t, r.due, telegram)) { setText(""); setWhen(""); }
  };
  return (
    <form onSubmit={(e) => void submit(e)} aria-label="New reminder" className="flex flex-col gap-2 rounded-lg border bg-card p-2">
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Remind me to…" aria-label="Reminder text" maxLength={REMINDER_TEXT_MAX + 1} autoComplete="off" className={FIELD} />
      <div className="flex items-center gap-2">
        <input value={when} onChange={(e) => { setWhen(e.target.value); setError(null); }} placeholder="When: in 2h, tomorrow 9am" aria-label="When (empty: next session)" aria-invalid={!!error || undefined} autoComplete="off" className={FIELD} />
        <Button type="submit" size="sm" className="max-sm:min-h-11" disabled={!text.trim() || busy}><Plus aria-hidden />Add</Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-sm">
        <label className="flex min-h-touch cursor-pointer items-center gap-2 md:min-h-0">
          <input type="checkbox" className="size-4 accent-primary" checked={telegram} onChange={(e) => setTelegram(e.target.checked)} />
          Send to Telegram when due
        </label>
        {linked === false && <span className="text-xs text-muted-foreground">Telegram not linked</span>}
      </div>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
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

/** One reminder with Mark done and Snooze; `clamp` keeps the text to 2 lines with the full text on hover (the narrow Overview widget). */
export function ReminderRow({ r, now, busy, onDone, onSnooze, clamp }: Omit<ListProps, "due" | "upcoming"> & { r: Reminder; clamp?: boolean }) {
  return (
    <li data-reminder={r.id} className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-2 hover:bg-surface-hover">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className={clamp ? "line-clamp-2 text-sm break-words" : "text-sm break-words"} title={clamp ? r.text : undefined}>{r.text}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><DueChip r={r} now={now} /><ScopeChip r={r} /></div>
      </div>
      <Button size="icon-sm" variant="ghost" aria-label={`Mark done: ${r.text}`} title="Mark done" disabled={busy} className="max-sm:size-11" onClick={() => onDone(r)}><Check aria-hidden /></Button>
      <SnoozeMenu onPick={(at, label) => onSnooze(r, at, label)}
        trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={`Snooze: ${r.text}`} title="Snooze" disabled={busy} className="max-sm:size-11" {...t}><AlarmClock aria-hidden /></Button>} />
    </li>
  );
}

/** Open reminders: the due ones first, then upcoming; each with Mark done and Snooze. */
export function RemindersFloatList(p: ListProps) {
  if (!p.due.length && !p.upcoming.length) return <p className="px-1 text-sm text-muted-foreground">No open reminders.</p>;
  const group = (title: string, rows: readonly Reminder[]) => rows.length > 0 && (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="px-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{title} · {rows.length}</h3>
      <ul className="flex flex-col">{rows.map((r) => <ReminderRow key={r.id} r={r} now={p.now} busy={p.busy} onDone={p.onDone} onSnooze={p.onSnooze} />)}</ul>
    </section>
  );
  return <>{group("Due", p.due)}{group("Upcoming", p.upcoming)}</>;
}
