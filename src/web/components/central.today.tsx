import { createContext, useEffect, useState, type ReactNode } from "react";
import { ChevronRight, CircleCheck, CircleHelp, Clock, Coins, Sun, TriangleAlert, WifiOff, type LucideIcon } from "lucide-react";
import type { SinceView } from "../../since/since.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { dockCardDomId } from "@/components/workspace.dock.cards.tsx";
import { readSince } from "@/components/workspace.dock.since.tsx";
import { workSummary } from "@/components/workspace.dock.work.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useBoard } from "@/lib/board.client.ts";
import { isPaused } from "@/lib/budget.model.ts";
import { todayItems, type ReadState, type TodayItem } from "@/lib/central.today.ts";
import { projectState, useCentralOverview, type OverviewState } from "@/lib/central.overview.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { isHostDownText } from "@/lib/host.down.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { managerStatus } from "@/lib/managers.status.ts";
import { refreshNeeds, useNeeds } from "@/lib/needs.store.ts";
import { useNow } from "@/lib/now.ts";
import { needsNote } from "@/lib/overview.suggest.ts";
import { REMINDERS_PATH, type ReminderList } from "@/lib/reminders.client.ts";
import { useBudget, type BudgetView } from "@/lib/smart.client.ts";
import { taskNumber } from "@/lib/tasks.smart.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { BADGE_POLL_MS } from "@/lib/workspace.floats.ts";
import { words } from "../../lang/lang.ts";

/** The rail shows the verdict: the Overview beside the chat then draws no headline of its own. */
export const RailVerdict = createContext(false);

/** The id of the rail's "Needs you" list, inside "Today". */
export const CENTRAL_NEEDS_ID = "central-needs";

const SINCE_POLL_MS = 60_000;
const SHOWN = 3;

const SAY = words(
  { today: "Today", more: (n: number) => `${n} more` },
  { today: "Hari ini", more: (n) => `${fmtInt(n)} lagi` },
);

interface Args {
  overview: OverviewState;
  /** Central's chat; its stuck tasks count. Undefined until it is there. */
  chat?: string;
  readOnly: boolean;
}

function budgetOf(view: BudgetView | undefined) {
  if (!view?.settings.enabled) return null;
  const { level, spentTodayUsd: spentUsd, limitTodayUsd: limitUsd } = view.state;
  if (limitUsd > 0 && spentUsd >= limitUsd) return { spentUsd, limitUsd };
  return isPaused(level) ? "paused" as const : null;
}

/** Reads what the block judges from; `retry` reads again exactly what failed. */
function useToday({ overview, chat, readOnly }: Args): { items: TodayItem[]; retry: (retryOverview: () => void) => void } {
  // The board and the reminders have no reload of their own: a new attempt number makes their reads run again.
  const [attempt, setAttempt] = useState({ board: 0, reminders: 0 });
  const needs = useNeeds();
  const rows = useManagerRows() ?? [];
  const now = useNow();
  const tick = useNow(BADGE_POLL_MS);
  const budget = useBudget();
  const reminders = useApi<ReminderList>(REMINDERS_PATH, { limit: 1 }, tick + attempt.reminders);
  // A page that may not write cannot say he saw it, and shows none (as the Overview's card does).
  const since = useDockRead<SinceView | null>(readSince, { on: !readOnly, ms: SINCE_POLL_MS, name: "card:since" });
  const board = useBoard(chat, { turns: 0, workers: String(attempt.board) }, !!chat);
  const items = needs.view?.items ?? [];
  const asked = new Set(items.map((i) => i.taskId));
  const loading = ((!overview.data || overview.unchecked) && !overview.problem) || (!budget.fresh && !budget.error) || (!!chat && !board.board && !board.error) || (!readOnly && !since.okAt && !since.fail);
  const failed = !!overview.problem || !!budget.error || !!board.error || !!since.fail;
  const others: ReadState = failed ? "failed" : loading ? "loading" : "ok";
  const needsState: ReadState = !needs.view && !needs.error ? "loading" : needs.allClear || needs.count > 0 ? "ok" : "failed";
  const retry = (retryOverview: () => void) => {
    if (needsState === "failed") void refreshNeeds();
    if (overview.problem) retryOverview();
    if (budget.error) budget.reload();
    if (since.fail) void since.reload();
    if (board.error || reminders.error) setAttempt((n) => ({ board: n.board + (board.error ? 1 : 0), reminders: n.reminders + (reminders.error ? 1 : 0) }));
  };
  const said = todayItems({
    needs: needsState,
    waits: needs.count,
    note: needs.allClear ? undefined : needsNote(needs) ?? undefined,
    readOnly,
    // From an earlier visit only what the live list confirms counts.
    stuckProjects: (overview.data?.projects ?? []).flatMap((p) => (p.manager && (!overview.unchecked || rows.some((r) => r.id === p.manager!.id)) && projectState(p, rows, items, now) === "stuck" ? [{ name: p.project, managerId: p.manager.id }] : [])),
    budget: budget.fresh ? budgetOf(budget.view) : null,
    due: reminders.data?.due ?? 0,
    reminders: reminders.error ? "failed" : reminders.data ? "ok" : "loading",
    stuckTasks: board.board ? workSummary(board.board).stuck.filter((s) => !asked.has(taskNumber(s.id) ?? -1)).length : 0,
    finished: since.data && !since.data.seen ? since.data.finished.count : 0,
    working: rows.filter((r) => !r.central && ["working", "starting"].includes(managerStatus(r, now).key)).length,
    others,
    hostDown: overview.problem === "down" || (needs.error instanceof ManagersApiError && needs.error.startHost) || isHostDownText(board.error),
  });
  return { items: said, retry };
}

const scrollBehavior = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

export function focusNeedsList(): void {
  const list = document.getElementById(CENTRAL_NEEDS_ID);
  list?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  list?.focus({ preventScroll: true });
}

/** To the "Since you left" card, which alone marks it seen; with no card on screen, to the tasks. */
function goToSince(): void {
  const card = document.getElementById(dockCardDomId("since")) as HTMLDetailsElement | null;
  if (!card) { location.hash = "#/tasks"; return; }
  card.open = true;
  card.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
  card.querySelector("summary")?.focus({ preventScroll: true });
}

const ACTION = "max-sm:min-h-11";

/** The icon of each line by its key; any other key (stuck, unknown, unread, partial) warns. */
const MARK: Partial<Record<string, LucideIcon>> = { needs: CircleHelp, budget: Coins, due: Clock, since: CircleCheck, calm: CircleCheck, down: WifiOff };

function TodayMark({ item, className }: { item: TodayItem; className?: string }) {
  if (item.key === "checking") return <ActMark act="look" className={className} />;
  const Icon = MARK[item.key] ?? TriangleAlert;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", TONE_CLASSES[item.tone].text, className)} />;
}

interface ViewProps {
  items: readonly TodayItem[];
  onRetry: () => void;
  onNavigate: () => void;
  /** The questions themselves; they follow the line that counts them. */
  list?: ReactNode;
}

export function TodayView({ items, onRetry, onNavigate, list }: ViewProps) {
  const t = SAY();
  const [all, setAll] = useState(false);
  const run = { retry: onRetry, since: goToSince };
  const lines = all ? items : items.slice(0, SHOWN);
  const waits = lines[0]?.key === "needs";
  const block = (key: string, some: readonly TodayItem[]) => (
    // The live region is a wrapper: a role on the list itself would stop it being read as a list.
    <div key={key} role="status" className="min-w-0 empty:sr-only">
    {some.length > 0 && <ul className="flex min-w-0 flex-col gap-2">
      {some.map((item) => {
        const { key, text, action, hint } = item;
        return (
          <li key={key} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <p className="flex min-w-0 max-w-full grow items-start gap-2 text-sm font-medium [overflow-wrap:anywhere]">
              <TodayMark item={item} className="mt-0.5" />
              <span className="min-w-0">{text}</span>
            </p>
            {action && ("href" in action
              ? <a href={action.href} onClick={onNavigate} className={buttonVariants({ variant: "outline", size: "xs", className: cn("ml-auto focus-ring", ACTION) })}>{action.label}</a>
              : <Button type="button" size="xs" variant="outline" className={cn("ml-auto", ACTION)} onClick={run[action.run]}>{action.label}</Button>)}
            {hint && <p className="w-full text-xs text-muted-foreground">{hint}</p>}
          </li>
        );
      })}
    </ul>}
    </div>
  );
  const head = block("head", waits ? lines.slice(0, 1) : []);
  const rest = block("rest", waits ? lines.slice(1) : lines);
  // One element by its key wherever it stands: what was just answered keeps its Undo when the count drops to zero.
  const slot = <div key="list" id={CENTRAL_NEEDS_ID} tabIndex={-1} className="min-w-0 empty:hidden">{list}</div>;
  return (
    <section aria-label={t.today} className="flex min-w-0 flex-col gap-2 rounded-md bg-card p-3">
      <h2 key="title" className="flex items-center gap-1.5 text-sm font-semibold"><Sun aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.today}</h2>
      {waits ? [head, slot, rest] : [head, rest, slot]}
      {!all && items.length > SHOWN && <Button key="more" type="button" size="sm" variant="ghost" aria-expanded={false} className={cn("self-start", ACTION)} onClick={() => setAll(true)}>{t.more(items.length - SHOWN)}</Button>}
    </section>
  );
}

/** The top of the rail. `onShown` tells the page while the block is on screen. */
export function CentralToday({ onRetryOverview, onNavigate, onShown, list, ...args }: Args & Pick<ViewProps, "list"> & { onRetryOverview: () => void; onNavigate: () => void; onShown?: (shown: boolean) => void }) {
  const { items, retry } = useToday(args);
  useEffect(() => {
    onShown?.(true);
    return () => onShown?.(false);
  }, [onShown]);
  return <TodayView items={items} list={list} onNavigate={onNavigate} onRetry={() => retry(onRetryOverview)} />;
}

/** The phone's one line over the chat: the first thing and how many more; it opens the rail. Nothing to say: no line. */
export function TodayLine({ items, onOpen }: { items: readonly TodayItem[]; onOpen: () => void }) {
  const said = items.filter((i) => !i.calm);
  const first = said[0];
  if (!first) return null;
  return (
    <button type="button" onClick={onOpen} className="flex min-h-11 w-full min-w-0 flex-none items-center gap-2 border-b px-3 py-2 text-left text-sm font-medium focus-ring hover:bg-accent">
      <TodayMark item={first} />
      <span className="min-w-0 flex-1 truncate">{first.text}{said.length > 1 && ` · ${SAY().more(said.length - 1)}`}</span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

export function CentralTodayLine({ onOpen, ...args }: Omit<Args, "overview"> & { onOpen: () => void }) {
  return <TodayLine items={useToday({ ...args, overview: useCentralOverview() }).items} onOpen={onOpen} />;
}
