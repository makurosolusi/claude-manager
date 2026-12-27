import { useId } from "react";
import { ChevronRight, MessagesSquare } from "lucide-react";
import { factMarks, Mark } from "@/components/workspace.dock.marks.tsx";
import type { RequestDay, RequestRow } from "../../tasks/requests.types.ts";
import { Pager, usePager } from "@/components/pager.tsx";
import { keysOf, Row, type RowContext } from "@/components/requests.row.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { locateParam } from "@/lib/chat.locate.ts";
import { cn } from "@/lib/cn.ts";
import { fmtClock } from "@/lib/format.ts";
import { atManager } from "@/lib/requests.smart.ts";
import { dayOf } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";

const DAY_MS = 86_400_000;

/** "Today", "Yesterday", else the date in the page's language. */
export function dayName(day: string, now: number): string {
  const t = REQUEST_WORDS();
  if (day === dayOf(now)) return t.today;
  if (day === dayOf(now - DAY_MS)) return t.yesterday;
  return new Intl.DateTimeFormat(t.locale, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

/** The day's counts; only those above zero. */
export function dayCounts(rows: readonly RequestRow[]): string[] {
  const t = REQUEST_WORDS();
  const count = (match: (r: RequestRow) => boolean) => rows.filter(match).length;
  const parts: [number, (n: number) => string][] = [
    [rows.length, t.requests],
    [count((r) => r.state === "done"), t.done],
    [count((r) => r.state === "working" || atManager(r)), t.running],
    [count((r) => r.state === "checking" && !atManager(r)), t.toCheck],
    [count((r) => r.state === "waiting"), t.waiting],
    [count((r) => r.state === "cancelled"), t.dropped],
  ];
  return parts.filter(([n]) => n > 0).map(([n, say]) => say(n));
}

/** A day heading's words: its name, then its counts. */
export function DayTitle({ day, now, counts }: { day: string; now: number; counts: readonly string[] }) {
  return (
    <>
      <span className="text-xs font-semibold">{dayName(day, now)}</span>
      <span className="text-xs text-muted-foreground">{factMarks(["", ...counts].join(" · "))}</span>
    </>
  );
}

/** A header that opens and closes what is under it. */
export function Fold({ open, onToggle, children, controls }: { open: boolean; onToggle: () => void; children: React.ReactNode; controls: string }) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle} className={cn("flex min-h-8 w-full min-w-0 cursor-pointer items-start gap-1.5 rounded-md py-1 text-left hover:bg-surface-hover max-sm:min-h-11 max-sm:items-center", FOCUS)}>
      <ChevronRight aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground max-sm:mt-0 motion-safe:transition-transform", open && "rotate-90")} />
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </button>
  );
}

/** A day of a filtered list: always open, without the talks. */
export function MatchDay({ day, rows, keys, ctx }: { day: string; rows: readonly RequestRow[]; keys: readonly string[]; ctx: RowContext }) {
  return (
    <section className="flex min-w-0 flex-col">
      <h3 className="py-1">
        <DayTitle day={day} now={ctx.now} counts={[REQUEST_WORDS().requests(rows.length)]} />
      </h3>
      <ul className="flex flex-col">{rows.map((r) => <Row key={r.key} row={r} keys={keys} ctx={ctx} />)}</ul>
    </section>
  );
}

/** A day's questions and talks, folded. `size`: that many a page (the card); else all. */
export function Talks({ talks, ctx, size }: { talks: RequestDay["talks"]; ctx: RowContext; size?: number }) {
  const t = REQUEST_WORDS();
  const { visible, pager } = usePager(talks, size ?? Math.max(1, talks.length));
  return (
    <details className="border-t text-xs text-muted-foreground">
      <summary className={cn("flex min-h-8 cursor-pointer items-center rounded-md px-1 max-sm:min-h-11", FOCUS)}><Mark icon={MessagesSquare} />{t.talks(talks.length)}</summary>
      <ul className="flex flex-col gap-1.5 px-1 pb-2">
        {visible.map((q) => (
          <li key={q.id} className="break-words">
            <span className="text-foreground">{taskText(q.text, ctx.hidePaths)}</span>{" "}
            <time dateTime={new Date(q.at).toISOString()}>{fmtClock(new Date(q.at))}</time>
            {q.answer ? <p>{t.answered(taskText(q.answer, ctx.hidePaths))}</p> : (
              <p>
                {t.noAnswer}
                {q.uuid && q.chatOpen && <>{" "}<a href={workspaceHref(undefined, q.managerId, { locate: locateParam({ kind: "user", uuid: q.uuid }) })} className={cn("inline-flex items-center rounded-sm text-primary hover:underline max-sm:min-h-11 pointer-coarse:min-h-11", FOCUS)}>{t.openChat}</a></>}
              </p>
            )}
          </li>
        ))}
      </ul>
      <Pager {...pager} label={t.talks(talks.length)} className="px-1 pb-1" />
    </details>
  );
}

export function Day({ day, open, onToggle, ctx }: { day: RequestDay; open: boolean; onToggle: () => void; ctx: RowContext }) {
  const id = useId();
  const t = REQUEST_WORDS();
  return (
    <section className="flex min-w-0 flex-col">
      <h3>
        <Fold open={open} onToggle={onToggle} controls={id}>
          <DayTitle day={day.day} now={ctx.now} counts={dayCounts(day.rows)} />
        </Fold>
      </h3>
      <div id={id} hidden={!open} className="min-w-0">
        {open && (
          <>
            <ul className="flex flex-col">{day.rows.map((r) => <Row key={r.key} row={r} keys={keysOf(day.rows)} ctx={ctx} />)}</ul>
            {day.talks.length > 0 && <Talks talks={day.talks} ctx={ctx} />}
          </>
        )}
      </div>
    </section>
  );
}
