import { useState, type ComponentProps } from "react";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { ReminderAddForm, ReminderRow } from "@/components/reminders.float.list.tsx";
import { Toast } from "@/components/toaster.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useNow } from "@/lib/now.ts";
import { quickBody } from "@/lib/reminder.form.model.ts";
import { useReminderActions } from "@/lib/reminders.actions.ts";
import { REMINDERS_PATH, writeReminder, type Reminder, type ReminderList } from "@/lib/reminders.client.ts";
import { useTelegram } from "@/lib/telegram.client.ts";
import { BADGE_POLL_MS, remindersInOrder } from "@/lib/workspace.floats.ts";

/** Upcoming reminders the widget lists below the due ones; the rest are one link away. */
export const UPCOMING_SHOWN = 3;

/** The header: "1 due · 3 upcoming"; a part with nothing in it is left out, nothing at all is "". */
export function remindersMeta(due: number, upcoming: number): string {
  return [due ? `${due} due` : "", upcoming ? `${upcoming} upcoming` : ""].filter(Boolean).join(" · ");
}

/** The open reminders, read every BADGE_POLL_MS while the tab is visible (the shared clock pauses on a hidden tab) and after each write. */
function useRemindersWidget() {
  const [version, setVersion] = useState(0);
  const tick = useNow(BADGE_POLL_MS) + version;
  const now = useNow();
  const changed = () => setVersion((v) => v + 1);
  const list = useApi<ReminderList>(REMINDERS_PATH, { status: "open" }, tick);
  const linked = useTelegram(tick).data?.status;
  const { due, upcoming } = remindersInOrder(list.data?.items ?? [], now);
  return { list, due, upcoming, now, changed, linked: linked ? !!linked.owner : undefined };
}
type RemindersState = ReturnType<typeof useRemindersWidget>;

interface ViewProps {
  due: readonly Reminder[];
  upcoming: readonly Reminder[];
  now: number;
  busy: boolean;
  onDone: (r: Reminder) => void;
  onSnooze: (r: Reminder, at: string, label: string) => void;
}

/** The rows: every due reminder first, then the next UPCOMING_SHOWN, and a link to the rest. */
export function RemindersView({ due, upcoming, now, busy, onDone, onSnooze }: ViewProps) {
  if (!due.length && !upcoming.length) return <p className="px-1 text-xs text-muted-foreground">No reminders. Add one above.</p>;
  const shown = [...due, ...upcoming.slice(0, UPCOMING_SHOWN)];
  const more = upcoming.length - UPCOMING_SHOWN;
  return (
    <>
      <ul aria-label="Reminders" className="flex min-w-0 flex-col">
        {shown.map((r) => <ReminderRow key={r.id} r={r} now={now} busy={busy} onDone={onDone} onSnooze={onSnooze} clamp />)}
      </ul>
      {more > 0 && <a href={hashHref("/reminders")} className="flex min-h-8 items-center px-1 text-xs text-muted-foreground underline max-sm:min-h-11">See {more} more on the Reminders page</a>}
    </>
  );
}

/** Quick add, then the rows with Done and Snooze. */
function RemindersBody({ state }: { state: RemindersState }) {
  const { list, due, upcoming, now, changed, linked } = state;
  const acts = useReminderActions(changed);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const add = async (text: string, at: string, telegram: boolean): Promise<boolean> => {
    setAdding(true); setAddError(null);
    try {
      await writeReminder("POST", REMINDERS_PATH, quickBody(text, at, undefined, telegram));
      changed();
      return true;
    } catch (e) {
      setAddError(couldnt("add the reminder", e instanceof Error ? e.message : String(e)));
      return false;
    } finally { setAdding(false); }
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ReminderAddForm onAdd={add} busy={adding} linked={linked} />
      {addError && <p role="alert" className="text-xs break-words text-tone-danger-fg">{addError}</p>}
      {acts.problem && <p role="alert" className="text-xs break-words text-tone-danger-fg">{acts.problem}</p>}
      {list.error && !list.data
        ? <p role="alert" className="text-xs break-words text-tone-danger-fg">{couldnt("load the reminders", list.error.message)}</p>
        : list.loading && !list.data
          ? <p role="status" className="px-1 text-xs text-muted-foreground">Loading reminders…</p>
          : <RemindersView due={due} upcoming={upcoming} now={now} busy={acts.busy} onDone={(r) => void acts.complete([r])} onSnooze={(r, at, label) => void acts.snooze([r], at, label)} />}
      {acts.toast && <Toast tone="success" onClose={acts.closeToast} action={acts.toast.undo ? { label: "Undo", onClick: acts.toast.undo } : undefined}>{acts.toast.text}</Toast>}
    </div>
  );
}

/** The Reminders widget: "What do I need to remember?" Its header counts the due and upcoming ones. */
export function RemindersCard(props: Omit<ComponentProps<typeof DockCard>, "meta" | "children">) {
  const state = useRemindersWidget();
  return <DockCard {...props} meta={remindersMeta(state.due.length, state.upcoming.length)}><RemindersBody state={state} /></DockCard>;
}

/** The expanded layer: the same widget, with its own reading. */
export function RemindersPanel() {
  return <RemindersBody state={useRemindersWidget()} />;
}
