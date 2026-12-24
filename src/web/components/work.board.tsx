import { useEffect, useRef } from "react";
import { AlertTriangle, Hourglass, ListChecks, SquareTerminal, User, X } from "lucide-react";
import type { Board, Debt, NowRow, Step, StepState } from "../../board/board.types.ts";
import { WorkCard } from "@/components/work.card.tsx";
import { DebtLine, debtLine } from "@/components/work.card.debt.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { pickTask } from "@/lib/companion.focus.ts";
import { words } from "../../lang/lang.ts";
import { timeTone } from "@/components/worker.watch.badge.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { WORK_BOARD_ID } from "@/lib/workspace.layout.ts";
import { shellOfRow } from "@/lib/shells.view.ts";
import type { ShellInfo } from "../../host/shells.types.ts";
import { takeEscape } from "@/lib/escape.ts";
import { useReturnFocus } from "@/lib/focus.return.ts";
import { SideView, type ViewPlace } from "@/components/workspace.side.view.tsx";

const STATE_LABEL: Record<StepState, { label: string; tone: ToneKey }> = {
  doing: { label: "Doing", tone: "info" }, review: { label: "Review", tone: "warning" }, next: { label: "Next", tone: "neutral" }, blocked: { label: "Blocked", tone: "danger" }, done: { label: "Done", tone: "success" },
};
/** Plain label of a debt kind. */
export const DEBT_LABEL: Record<Debt["kind"], string> = {
  unverified: "Not checked yet", unpushed: "Not pushed", unreleased: "Not in a release yet", skipped: "Tests skipped", todo: "TODO notes added", question: "Waiting for you",
};
/** A board debt line as a sentence: its label, then its plain words ("Not in a release yet: 177 unreleased changes"). */
const labelled = (d: Debt) => { const text = debtLine(d.text.replace(/^waits on you:\s*/i, "")); return text ? `${DEBT_LABEL[d.kind]}: ${text}` : DEBT_LABEL[d.kind]; };

/** The Tasks tab, opened on one task (`?view=tasks&task=T-n`), keeping the open project and chat so Back returns to that chat. */
export const useTaskHref = (): ((stepId: string) => string) => {
  const link = useTasksLink();
  return (stepId) => link({ task: stepId });
};

const Section = ({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-1.5">
    <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}{count !== undefined && <span className="ml-1 font-normal">{count}</span>}</h3>
    {children}
  </section>
);

/** One running thing: the manager, a worker or a background command, with its task, last tool and time against the expected time. */
export function NowItem({ row, onOpen }: { row: NowRow; /** A shell row opens its drawer. */ onOpen?: () => void }) {
  const Icon = row.kind === "shell" ? SquareTerminal : row.kind === "manager" ? User : null;
  const timed = row.elapsedMin !== undefined && row.expectedMin !== undefined;
  const box = "flex min-w-0 flex-col gap-0.5 rounded-md border bg-muted/40 px-2 py-1.5 text-xs";
  const inner = (
    <>
      <span className="flex items-center gap-1.5 truncate">{Icon && <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}<span className="font-medium">{row.who}</span>{row.task && <span className="truncate text-muted-foreground">{stripTaskId(row.task)}</span>}</span>
      <span className="truncate text-muted-foreground" title={row.last}>{row.last}</span>
      {(timed || row.alert || row.stalled) && (
        <span className="flex flex-wrap items-center gap-1">
          {timed && <ToneBadge tone={timeTone(row.elapsedMin!, row.expectedMin!)} icon={Hourglass}>{row.elapsedMin} / {row.expectedMin} min</ToneBadge>}
          {row.stalled && <ToneBadge tone="danger" icon={AlertTriangle}>stalled</ToneBadge>}
          {row.alert && <ToneBadge tone="danger" icon={AlertTriangle} className="max-w-full">{row.alert}</ToneBadge>}
        </span>
      )}
    </>
  );
  return (
    <li className="min-w-0">
      {onOpen ? <button type="button" onClick={onOpen} aria-label={`Background command: ${row.last}. Open details`} className={`${box} w-full cursor-pointer text-left hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>{inner}</button> : <div className={box}>{inner}</div>}
    </li>
  );
}

const taskMeta = (s: Step) => [s.owner, s.state === "blocked" ? s.why : undefined].filter(Boolean).join(" · ");

const ASK_SAY = words(
  { ask: "Ask", askAbout: (title: string) => `Ask about: ${title}` },
  { ask: "Tanya", askAbout: (title) => `Tanya tentang: ${title}` },
);

/** Points his next message at this task and opens the message box. Nothing without `onAsk` (read-only, no open chat) or a task number. */
export function AskTask({ step, onAsk }: { step: Pick<Step, "id" | "text">; onAsk?: () => void }) {
  const id = Number(/^(?:T-)?(\d+)$/.exec(step.id)?.[1]);
  if (!onAsk || !id) return null;
  const t = ASK_SAY();
  const title = stripTaskId(step.text);
  return <Button type="button" size="xs" variant="outline" className="shrink-0 max-sm:h-11 max-sm:min-w-11" aria-label={t.askAbout(title)} onClick={() => { pickTask(id, title); onAsk(); }}>{t.ask}</Button>;
}

/** One task as a link to the Tasks tab (state badge, id, text, owner and why it is blocked), with Ask beside it. */
export function StepItem({ step: s, onAsk }: { step: Step; onAsk?: () => void }) {
  const taskHref = useTaskHref();
  return (
    <li className="flex min-w-0 items-center gap-1.5">
      <a href={taskHref(s.id)} className={`flex min-h-8 min-w-0 flex-1 flex-col gap-0.5 rounded-md px-2 py-1 text-sm hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>
        <span className="flex min-w-0 items-center gap-1.5"><ToneBadge tone={STATE_LABEL[s.state].tone} className="shrink-0">{STATE_LABEL[s.state].label}</ToneBadge><span title={stripTaskId(s.text)} className={`min-w-0 truncate ${s.state === "done" ? "text-muted-foreground line-through" : ""}`}>{stripTaskId(s.text)}</span></span>
        {(s.owner || (s.state === "blocked" && s.why)) && <span title={taskMeta(s)} className="truncate pl-1 text-xs text-muted-foreground">{taskMeta(s)}</span>}
      </a>
      <AskTask step={s} onAsk={onAsk} />
    </li>
  );
}

interface Props {
  board: Board | null; loading: boolean; error: string | null; onClose: () => void;
  /** The shells the host lists; a shell row that matches one opens its drawer. */
  shells?: readonly ShellInfo[];
  onOpenShell?: (taskId: string) => void;
  place?: ViewPlace;
}

/** The Work board: what runs now, the tasks, the debt and the last closing card. It takes focus and closes on Esc. */
export function WorkBoard({ board, loading, error, onClose, shells = [], onOpenShell, place }: Props) {
  const close = useRef<HTMLButtonElement>(null);
  // The latest onClose without re-running the effect (a new function each render would grab the focus again every time).
  const closeNow = useRef(onClose);
  closeNow.current = onClose;
  useReturnFocus();
  useEffect(() => {
    close.current?.focus();
    // A dialog stacked over the board (Verify Details) takes the Esc; the board closes on the next one.
    const key = (e: KeyboardEvent) => { if (takeEscape(e)) closeNow.current(); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  return (
    <SideView place={place} id={WORK_BOARD_ID} label="Work board" overlayWidth="w-[min(420px,100vw)]">
      <header className="flex items-center gap-2 border-b p-3">
        <ListChecks aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="flex-1 text-sm font-semibold">Work board</h2>
        <button ref={close} type="button" aria-label="Close" onClick={onClose} className={`inline-flex size-8 items-center justify-center rounded-md hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-4" /></button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        <BoardBody board={board} loading={loading} error={error} shells={shells} onOpenShell={onOpenShell} />
      </div>
    </SideView>
  );
}

/** The board's sections: Now, Tasks, Debt and the last card. `roomy` (the expanded panel) lays them out in two columns where there is room. */
export function BoardBody({ board, loading, error, shells = [], onOpenShell, roomy = false, onAsk }: Pick<Props, "board" | "loading" | "error" | "shells" | "onOpenShell"> & { roomy?: boolean; onAsk?: () => void }) {
  return (
    <>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">Could not read the board: {error}</p>}
      {!board && !error && loading && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {board && (
        <div className={roomy ? "grid gap-6 lg:grid-cols-2" : "contents"}>
          <div className={roomy ? "flex min-w-0 flex-col gap-6" : "contents"}>
            <Section title="Now" count={board.now.length}>{board.now.length ? <ul className="flex flex-col gap-1.5">{board.now.map((r, i) => { const sh = r.kind === "shell" && onOpenShell ? shellOfRow(shells, r.last, r.taskId) : undefined; return <NowItem key={i} row={r} onOpen={sh && (() => onOpenShell!(sh.taskId))} />; })}</ul> : <p className="text-sm text-muted-foreground">Nothing is running.</p>}</Section>
            <Section title="Tasks" count={board.steps.length}>{board.steps.length ? <ul className="flex flex-col">{board.steps.map((s) => <StepItem key={s.id} step={s} onAsk={onAsk} />)}</ul> : <p className="text-sm text-muted-foreground">No tasks yet.</p>}</Section>
          </div>
          <div className={roomy ? "flex min-w-0 flex-col gap-6" : "contents"}>
            <Section title="Debt" count={board.debt.length}>{board.debt.length ? <ul className="flex flex-col gap-3">{board.debt.map((d, i) => (d.kind === "unverified" ? <DebtLine key={i} debt={d} at={board.at} /> : <li key={i} className="text-sm break-words">{labelled(d)}</li>))}</ul> : <p className="text-sm text-muted-foreground">No debt.</p>}</Section>
            <Section title="Last card">{board.card ? <WorkCard card={board.card} /> : <p className="text-sm text-muted-foreground">No closing card yet.</p>}</Section>
          </div>
        </div>
      )}
    </>
  );
}
