import { useCallback, useState } from "react";
import { X } from "lucide-react";
import type { CardView } from "@/components/workspace.dock.cards.tsx";
import type { Board } from "../../board/board.types.ts";
import { LiveDot } from "@/components/live.dot.tsx";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Toast, type ToastAction } from "@/components/toaster.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { useApi } from "@/lib/api.client.ts";
import { sessionsOf } from "@/lib/browser.view.ts";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { jobAction } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { NEXT_UP_SHOWN, nextUp, readDismissed, writeDismissed, type NextAct, type NextItem } from "@/lib/overview.suggest.ts";
import { completeReminder, reopenReminder, snoozeReminderTo } from "@/lib/reminders.actions.ts";
import { REMINDERS_PATH, type ReminderList } from "@/lib/reminders.client.ts";
import { useNeedsYouCount } from "@/lib/use.managers.ts";
import { failOf } from "@/lib/workspace.dock.read.ts";
import { BADGE_POLL_MS } from "@/lib/workspace.floats.ts";
import { useJobsWithRuns } from "@/lib/workspace.floats.use.ts";

const BROWSER_SESSIONS = "/api/browser/sessions";
/** "Snooze 1h" moves the reminder this far from now. */
export const SNOOZE_MS = 60 * 60_000;
const ACT = "max-sm:min-w-11";
/** An action that writes (Open is a plain link). */
export type WriteAct = Exclude<NextAct, { kind: "open" }>;

export interface NextUpViewProps {
  items: readonly NextItem[];
  /** The key of the item whose action is running. */
  busy: string | null;
  onAct: (item: NextItem, act: WriteAct) => void;
  onDismiss: (item: NextItem) => void;
  /** Set while the jobs cannot be read (see `useJobsWithRuns`). */
  jobsStaleAt?: string;
}

/** One suggestion: a dot, what needs the owner (2 lines at most), why, then its actions and Dismiss. */
function NextRow({ item, busy, onAct, onDismiss }: { item: NextItem; busy: boolean } & Pick<NextUpViewProps, "onAct" | "onDismiss">) {
  return (
    <li className="flex min-w-0 items-start gap-2 py-1.5" aria-busy={busy || undefined}>
      <LiveDot tone={item.tone} label={item.tone === "danger" ? "Problem" : "Needs you"} pulse={false} className="mt-1.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="line-clamp-2 min-w-0 text-xs font-medium break-words" title={item.text}>{item.text}</span>
        {item.detail && <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={item.detail}>{item.detail}</span>}
        <span className="flex min-w-0 flex-wrap gap-1.5">
          {item.actions.map(({ label, act }) => act.kind === "open"
            ? <a key={label} href={act.href} className={cn(buttonVariants({ size: "xs", variant: "outline" }), ACT)}>{label}</a>
            : <Button key={label} type="button" size="xs" variant="outline" className={ACT} disabled={busy} onClick={() => onAct(item, act)}>{label}</Button>)}
        </span>
      </div>
      <Button type="button" size="icon-xs" variant="ghost" className="shrink-0 text-muted-foreground max-sm:size-11" aria-label={`Dismiss: ${item.text}`} title="Dismiss" onClick={() => onDismiss(item)}><X aria-hidden /></Button>
    </li>
  );
}

/** The card's one-line summary while closed: "2 need you"; nothing pending says so. */
export const nextUpMeta = (n: number, jobsUnread = false) => (n ? `${n} ${n === 1 ? "needs" : "need"} you` : jobsUnread ? "Jobs not checked" : "Nothing needs you");

/** The Next up widget's body: the 3 most urgent things that need the owner, the rest behind "Show more"; a line when none. */
export function NextUpView({ items, busy, onAct, onDismiss, jobsStaleAt }: NextUpViewProps) {
  const { visible, left, more } = useShowMore(items, { initial: NEXT_UP_SHOWN });
  const stale = jobsStaleAt === undefined ? null : (
    <p role="alert" className="text-xs text-tone-danger-fg">{jobsStaleAt ? `Couldn't check the jobs. Shown as of ${jobsStaleAt}.` : "Couldn't check the jobs."}</p>
  );
  if (!items.length) return stale ?? <p className="text-xs text-muted-foreground">Nothing needs you right now.</p>;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {stale}
      <ul aria-label="Next up" className="flex min-w-0 flex-col divide-y">
        {visible.map((it) => <NextRow key={it.key} item={it} busy={busy === it.key} onAct={onAct} onDismiss={onDismiss} />)}
      </ul>
      <ShowMore left={left} onMore={more} />
    </div>
  );
}

interface Feedback { text: string; tone: "success" | "danger"; undo?: ToastAction }

/** The suggestions over what the page reads anyway (reminders, jobs, approvals, browsers, the board), read every BADGE_POLL_MS and after each action. */
function useNextUp(board: Board | null, on: boolean) {
  const [version, setVersion] = useState(0);
  const tick = useNow(BADGE_POLL_MS) + version;
  const now = useNow();
  const reminders = useApi<ReminderList>(on ? REMINDERS_PATH : null, { status: "open" }, tick).data?.items ?? [];
  const jobsRead = useJobsWithRuns(tick, on);
  const { jobs, lastRun, staleAt } = jobsRead;
  const browsers = sessionsOf(useApi<unknown>(on ? BROWSER_SESSIONS : null, {}, tick).data);
  const approvals = useNeedsYouCount();
  const taskHref = useTaskHref();
  const items = nextUp({ now, reminders, jobs, lastRun, steps: board?.steps ?? [], approvals, browsers, taskHref });
  return { items, now, jobsRead, jobsStaleAt: staleAt, reload: () => setVersion((v) => v + 1) };
}

/** Runs an action; resolves to the words of its toast. */
async function run(act: WriteAct, now: number): Promise<string> {
  switch (act.kind) {
    case "done":
      await completeReminder(act.reminder);
      return `Done: ${act.reminder.text}`;
    case "snooze":
      await snoozeReminderTo(act.reminder, new Date(now + SNOOZE_MS).toISOString());
      return `Snoozed for 1 hour: ${act.reminder.text}`;
    case "retry":
      await jobAction("run", act.job.id);
      return `Started a new run: ${act.job.brief}`;
  }
}

const WHAT: Record<WriteAct["kind"], string> = { done: "mark the reminder done", snooze: "snooze the reminder", retry: "start the job" };

/** The "Next up" widget with its actions: each hides its row at once, then a toast says what happened (Done has Undo). */
export function useNextUpCard(on: boolean, board: Board | null): CardView {
  const { items, now, jobsRead, jobsStaleAt, reload } = useNextUp(board, on);
  const [hidden, setHidden] = useState(readDismissed);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const closeToast = useCallback(() => setFeedback(null), []);
  const hide = (key: string, on: boolean) => setHidden((h) => { const n = new Set(h); if (on) n.add(key); else n.delete(key); return n; });
  const dismiss = (it: NextItem) => {
    const next = new Set(readDismissed()).add(it.key);
    writeDismissed(next);
    hide(it.key, true);
  };
  const act = async (it: NextItem, a: WriteAct) => {
    setBusy(it.key);
    try {
      const text = await run(a, now);
      hide(it.key, true);
      const r = a.kind === "done" ? a.reminder : null;
      setFeedback({ text, tone: "success", undo: r ? { label: "Undo", onClick: () => void reopenReminder(r).then(() => { hide(it.key, false); reload(); }, (e: unknown) => setFeedback({ tone: "danger", text: couldnt("reopen the reminder", (e as Error).message) })) } : undefined });
    } catch (e) {
      setFeedback({ tone: "danger", text: couldnt(WHAT[a.kind], e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(null);
      reload();
    }
  };
  const open = items.filter((it) => !hidden.has(it.key));
  const fail = jobsRead.error ? failOf(jobsRead.error) : null;
  return {
    facts: { content: open.length > 0, loading: jobsRead.loading, fail, okAt: jobsRead.okAt },
    meta: nextUpMeta(open.length, jobsStaleAt !== undefined),
    body: <NextUpView items={open} jobsStaleAt={fail?.offline ? undefined /* the column says it once */ : jobsStaleAt} busy={busy} onAct={(it, a) => void act(it, a)} onDismiss={dismiss} />,
    toast: feedback && <Toast tone={feedback.tone} onClose={closeToast} action={feedback.undo}>{feedback.text}</Toast>,
  };
}
