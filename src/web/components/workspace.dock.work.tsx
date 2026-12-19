import type { Board, DebtKind, Step } from "../../board/board.types.ts";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { debtLine } from "@/components/work.card.debt.tsx";
import { DEBT_LABEL, StepItem } from "@/components/work.board.tsx";

/** How many open tasks the Work card lists before "Open board". */
export const WORK_TOP = 3;

/** The Work card's numbers: open tasks by state, the first few open ones in board order, and the debt count per kind. */
export function workSummary(board: Pick<Board, "steps" | "debt">) {
  const count = (state: Step["state"]) => board.steps.filter((s) => s.state === state).length;
  // Board order, never re-sorted by state: a task changing state keeps its row (the state shows on it); only done ones leave.
  const top = board.steps.filter((s) => s.state !== "done").slice(0, WORK_TOP);
  // One chip per kind with its short label ("Not pushed", "Skipped checks 2"); the plain words of a single debt ride in its tooltip.
  const debt = new Map<DebtKind, { n: number; text: string }>();
  for (const d of board.debt) debt.set(d.kind, { n: (debt.get(d.kind)?.n ?? 0) + 1, text: d.text });
  const chips = [...debt].map(([kind, { n, text }]) => ({ kind, n, label: n > 1 ? `${DEBT_LABEL[kind]} ${n}` : DEBT_LABEL[kind], tip: n === 1 ? debtLine(text) ?? undefined : undefined }));
  return { doing: count("doing"), review: count("review"), next: count("next"), blocked: count("blocked"), top, debt: chips };
}

/** The one-line summary of the Work card while it is closed. */
export function workMeta(board: Board | null): string {
  if (!board) return "";
  const w = workSummary(board);
  return [w.doing && `${w.doing} doing`, w.review && `${w.review} in review`, w.next && `${w.next} next`, w.blocked && `${w.blocked} blocked`].filter(Boolean).join(" · ") || "No open tasks";
}

/** Work: counts, the first open tasks, debt as chips (amber only for unverified work) and a button for the full board. */
export function WorkBody({ board, onOpenBoard }: { board: Board | null; onOpenBoard: () => void }) {
  const w = board && workSummary(board);
  return (
    <>
      {!w && <p role="status" className="text-xs text-muted-foreground">No board yet.</p>}
      {w && (
        <>
          <p className="flex flex-wrap items-center gap-1">
            <ToneBadge tone="info">Doing {w.doing}</ToneBadge>{w.review > 0 && <ToneBadge tone="warning">Review {w.review}</ToneBadge>}<ToneBadge>Next {w.next}</ToneBadge><ToneBadge tone={w.blocked ? "danger" : "neutral"}>Blocked {w.blocked}</ToneBadge>
          </p>
          {w.top.length > 0 && <ul aria-label="Open tasks" className="-mx-2 flex flex-col">{w.top.map((s) => <StepItem key={s.id} step={s} />)}</ul>}
          {w.debt.length > 0 && <ul aria-label="Debt" className="flex flex-wrap gap-1">{w.debt.map((d) => <li key={d.kind} title={d.tip} className="max-w-full"><ToneBadge tone={d.kind === "unverified" ? "warning" : "neutral"}>{d.label}</ToneBadge></li>)}</ul>}
        </>
      )}
      <button type="button" onClick={onOpenBoard} className={`flex min-h-8 items-center justify-center rounded-md border text-sm hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 ${FOCUS}`}>Open board</button>
    </>
  );
}
