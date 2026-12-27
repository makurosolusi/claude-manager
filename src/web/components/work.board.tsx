import { useEffect, useRef } from "react";
import { Activity, AlertTriangle, History, Hourglass, ListChecks, ListTodo, SquareTerminal, TriangleAlert, User, X, type LucideIcon } from "lucide-react";
import type { Board, Debt, NowRow } from "../../board/board.types.ts";
import { SMART_PAGE_ROWS } from "@/components/requests.smart.list.tsx";
import { WorkBody, workCount } from "@/components/workspace.dock.work.tsx";
import { WorkCard } from "@/components/work.card.tsx";
import { FIND_WORDS, useCardSearch, type CardSearch } from "@/components/search.results.tsx";
import { DebtLine, debtLine } from "@/components/work.card.debt.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { timeTone } from "@/components/worker.watch.badge.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { stripTaskId } from "@/lib/task.title.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { WORK_BOARD_ID } from "@/lib/workspace.layout.ts";
import { shellOfRow } from "@/lib/shells.view.ts";
import type { ShellInfo } from "../../host/shells.types.ts";
import { takeEscape } from "@/lib/escape.ts";
import { useReturnFocus } from "@/lib/focus.return.ts";
import { SideView, type ViewPlace } from "@/components/workspace.side.view.tsx";

const SAY = words(
  {
    debtKind: { unverified: "Not checked yet", unpushed: "Not pushed", unreleased: "Not in a release yet", skipped: "Tests skipped", todo: "TODO notes added", question: "Waiting for you" } as Record<Debt["kind"], string>,
    title: "Work board", close: "Close", now: "Now", tasks: "Tasks", debt: "Debt", last: "Last card",
    idle: "Nothing is running.", noTasks: "No tasks yet.", noDebt: "No debt.", noCard: "No closing card yet.",
    failed: (why: string) => `Could not read the board: ${why}`, loading: "Loading…",
    shell: "shell", manager: "manager", thinking: "thinking", background: "background task",
    openShell: (cmd: string) => `Background command: ${cmd}. Open details`, minutes: (used: number, expected: number) => `${used} / ${expected} min`, stalled: "stalled",
  },
  {
    debtKind: { unverified: "Belum diperiksa", unpushed: "Belum dikirim ke repo", unreleased: "Belum dirilis", skipped: "Tes dilewati", todo: "Catatan TODO ditambahkan", question: "Menunggu Anda" },
    title: "Work board", close: "Tutup", now: "Sekarang", tasks: "Tasks", debt: "Belum beres", last: "Kartu terakhir",
    idle: "Tidak ada yang berjalan.", noTasks: "Belum ada tugas.", noDebt: "Semua sudah beres.", noCard: "Belum ada kartu penutup.",
    failed: (why) => `Work board tidak bisa dibaca: ${why}`, loading: "Memuat…",
    shell: "perintah latar", manager: "manager", thinking: "sedang berpikir", background: "tugas latar",
    openShell: (cmd) => `Perintah latar: ${cmd}. Buka rincian`, minutes: (used, expected) => `${fmtInt(used)} / ${fmtInt(expected)} mnt`, stalled: "tidak bergerak",
  },
);
/** A board debt line as a sentence: its label, then its plain words ("Not in a release yet: 177 unreleased changes"). */
const labelled = (d: Debt) => { const text = debtLine(d.text.replace(/^waits on you:\s*/i, "")); const kind = SAY().debtKind[d.kind]; return text ? `${kind}: ${text}` : kind; };

/** The Tasks tab, opened on one task (`?view=tasks&task=T-n`), keeping the open project and chat so Back returns to that chat. */
export const useTaskHref = (): ((stepId: string) => string) => {
  const link = useTasksLink();
  return (stepId) => link({ task: stepId });
};

const Section = ({ icon: Icon, title, count, children }: { icon: LucideIcon; title: string; count?: number; children: React.ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-1.5">
    <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"><Icon aria-hidden className="size-3.5 shrink-0" /><span>{title}{count !== undefined && <span className="ml-1 font-normal">{count}</span>}</span></h3>
    {children}
  </section>
);

/** One running thing: the manager, a worker or a background command, with its task, last tool and time against the expected time. */
export function NowItem({ row, onOpen }: { row: NowRow; /** A shell row opens its drawer. */ onOpen?: () => void }) {
  const Icon = row.kind === "shell" ? SquareTerminal : row.kind === "manager" ? User : null;
  const timed = row.elapsedMin !== undefined && row.expectedMin !== undefined;
  const box = "flex min-w-0 flex-col gap-0.5 rounded-md bg-foreground/[0.04] px-2 py-1.5 text-xs";
  const t = SAY();
  // The host's own stand-in words are translated; a name, a command or a tool is data.
  const who = row.kind === "shell" && row.who === "shell" ? t.shell : row.kind === "manager" ? t.manager : row.who;
  const last = row.last === "thinking" ? t.thinking : row.last === "background task" ? t.background : row.last;
  const inner = (
    <>
      <span className="flex items-center gap-1.5 truncate">{Icon && <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}<span className="font-medium">{who}</span>{row.task && <span className="truncate text-muted-foreground">{stripTaskId(row.task)}</span>}</span>
      <span className="truncate text-muted-foreground" title={last}>{last}</span>
      {(timed || row.alert || row.stalled) && (
        <span className="flex flex-wrap items-center gap-1">
          {timed && <ToneBadge tone={timeTone(row.elapsedMin!, row.expectedMin!)} icon={Hourglass}>{t.minutes(row.elapsedMin!, row.expectedMin!)}</ToneBadge>}
          {row.stalled && <ToneBadge tone="danger" icon={AlertTriangle}>{t.stalled}</ToneBadge>}
          {row.alert && <ToneBadge tone="danger" icon={AlertTriangle} className="max-w-full">{row.alert}</ToneBadge>}
        </span>
      )}
    </>
  );
  return (
    <li className="min-w-0">
      {onOpen ? <button type="button" onClick={onOpen} aria-label={t.openShell(last)} className={`${box} w-full cursor-pointer text-left hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>{inner}</button> : <div className={box}>{inner}</div>}
    </li>
  );
}

interface Props {
  board: Board | null; loading: boolean; error: string | null; onClose: () => void;
  /** The shells the host lists; a shell row that matches one opens its drawer. */
  shells?: readonly ShellInfo[];
  onOpenShell?: (taskId: string) => void;
  place?: ViewPlace;
  onAsk?: () => void;
}

/** The Work board: what runs now, the tasks, the debt and the last closing card. It takes focus and closes on Esc. */
export function WorkBoard({ board, loading, error, onClose, shells = [], onOpenShell, place, onAsk }: Props) {
  const t = SAY();
  const close = useRef<HTMLButtonElement>(null);
  // The latest onClose without re-running the effect (a new function each render would grab the focus again every time).
  const closeNow = useRef(onClose);
  closeNow.current = onClose;
  useReturnFocus();
  const search = useCardSearch(FIND_WORDS().tasks);
  useEffect(() => {
    close.current?.focus();
    // A dialog stacked over the board (Verify Details) takes the Esc; the board closes on the next one.
    const key = (e: KeyboardEvent) => { if (takeEscape(e)) closeNow.current(); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  return (
    <SideView place={place} id={WORK_BOARD_ID} label={t.title} overlayWidth="w-[min(420px,100vw)]">
      <header className="flex items-center gap-2 border-b p-3">
        <ListChecks aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="flex-1 text-sm font-semibold">{t.title}</h2>
        {!!board?.steps.length && search.button}
        <button ref={close} type="button" aria-label={t.close} onClick={onClose} className={`inline-flex size-8 items-center justify-center rounded-md hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-4" /></button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        <BoardBody board={board} loading={loading} error={error} shells={shells} onOpenShell={onOpenShell} onAsk={onAsk} search={search} />
      </div>
    </SideView>
  );
}

/** The board's sections: Now, Tasks, Debt and the last card. `roomy` (the expanded panel) lays them out in two columns where there is room. */
export function BoardBody({ board, loading, error, shells = [], onOpenShell, roomy = false, onAsk, search }: Pick<Props, "board" | "loading" | "error" | "shells" | "onOpenShell"> & { roomy?: boolean; onAsk?: () => void; search?: CardSearch }) {
  const t = SAY();
  return (
    <>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{t.failed(error)}</p>}
      {!board && !error && loading && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {board && (
        <div className={roomy ? "grid gap-6 lg:grid-cols-2" : "contents"}>
          <div className={roomy ? "flex min-w-0 flex-col gap-6" : "contents"}>
            <Section icon={Activity} title={t.now} count={board.now.length}>{board.now.length ? <ul className="flex flex-col gap-1.5">{board.now.map((r, i) => { const sh = r.kind === "shell" && onOpenShell ? shellOfRow(shells, r.last, r.taskId) : undefined; return <NowItem key={i} row={r} onOpen={sh && (() => onOpenShell!(sh.taskId))} />; })}</ul> : <p className="text-sm text-muted-foreground">{t.idle}</p>}</Section>
            <Section icon={ListTodo} title={t.tasks} count={workCount(board)?.n}>{board.steps.length ? <WorkBody board={board} onAsk={onAsk} readOnly={!onAsk} size={SMART_PAGE_ROWS} search={search} /> : <p className="text-sm text-muted-foreground">{t.noTasks}</p>}</Section>
          </div>
          <div className={roomy ? "flex min-w-0 flex-col gap-6" : "contents"}>
            <Section icon={TriangleAlert} title={t.debt} count={board.debt.length}>{board.debt.length ? <ul className="flex flex-col gap-3">{board.debt.map((d, i) => (d.kind === "unverified" ? <DebtLine key={i} debt={d} at={board.at} /> : <li key={i} className="text-sm break-words">{labelled(d)}</li>))}</ul> : <p className="text-sm text-muted-foreground">{t.noDebt}</p>}</Section>
            <Section icon={History} title={t.last}>{board.card ? <WorkCard card={board.card} /> : <p className="text-sm text-muted-foreground">{t.noCard}</p>}</Section>
          </div>
        </div>
      )}
    </>
  );
}
