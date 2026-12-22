import { useState, type ComponentProps } from "react";
import { DockCard } from "@/components/workspace.dock.cards.tsx";
import { ReminderRow } from "@/components/reminders.float.list.tsx";
import { SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Toast } from "@/components/toaster.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useNow } from "@/lib/now.ts";
import { useReminderActions } from "@/lib/reminders.actions.ts";
import { REMINDERS_PATH, type Reminder, type ReminderList } from "@/lib/reminders.client.ts";
import { BADGE_POLL_MS, remindersInOrder } from "@/lib/workspace.floats.ts";

const REMINDERS_HREF = hashHref("/reminders");
const LINK = "inline-flex items-center underline underline-offset-2 max-sm:min-h-11";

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
  const { due, upcoming } = remindersInOrder(list.data?.items ?? [], now);
  return { list, due, upcoming, now, changed };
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

/** The rows: due ones first, then upcoming, capped at SHOW_MORE_WIDGET with "Show more" and "See all"; empty points to the manager and the Reminders page. */
export function RemindersView({ due, upcoming, now, busy, onDone, onSnooze }: ViewProps) {
  const all = [...due, ...upcoming];
  const { visible, left, more } = useShowMore(all, { initial: SHOW_MORE_WIDGET });
  if (!all.length) {
    return (
      <div className="flex flex-col gap-1 px-1 py-2">
        <p className="text-sm font-medium">No reminders</p>
        <p className="text-xs text-muted-foreground">Ask your manager to remind you, or add one on the <a href={REMINDERS_HREF} className={LINK}>Reminders page</a>.</p>
      </div>
    );
  }
  return (
    <>
      <ul aria-label="Reminders" className="flex min-w-0 flex-col">
        {visible.map((r) => <ReminderRow key={r.id} r={r} now={now} busy={busy} onDone={onDone} onSnooze={onSnooze} clamp />)}
      </ul>
      <ShowMore left={left} onMore={more} seeAll={{ href: REMINDERS_HREF, label: "See all reminders" }} />
    </>
  );
}

/** The rows with Done and Snooze, and a link to make a new one on the Reminders page. */
function RemindersBody({ state }: { state: RemindersState }) {
  const { list, due, upcoming, now, changed } = state;
  const acts = useReminderActions(changed);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="flex flex-wrap items-center gap-x-1 px-1 text-xs text-muted-foreground">
        <a href={REMINDERS_HREF} className={`${LINK} font-medium text-foreground`}>New reminder</a> or ask your manager
      </p>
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
