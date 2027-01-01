import { useState } from "react";
import { Check, CircleAlert, Sparkles, Square, type LucideIcon } from "lucide-react";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { TopicOpen } from "@/components/topic.tag.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { RecapItem, RecapOutcome } from "@/lib/workspace.turn.ts";

const SAY = words(
  {
    ok: "done", failed: "failed", retried: "done after a retry", stopped: "stopped",
    files: (n: number) => plural(n, "file"), open: (words: string, nick: string) => `${words}. Open ${nick}'s live view`,
    recap: "Team recap", recapLine: (tasks: number, failed: number) => `Team recap: ${plural(tasks, "task")}${failed ? `, ${failed} failed` : ""}`,
    showAll: (n: number) => `Show all ${n}`, showFewer: "Show fewer",
  },
  {
    ok: "selesai", failed: "gagal", retried: "selesai setelah diulang", stopped: "dihentikan",
    files: (n) => `${fmtInt(n)} file`, open: (words, nick) => `${words}. Buka tampilan langsung ${nick}`,
    recap: "Rekap tim", recapLine: (tasks, failed) => `Rekap tim: ${fmtInt(tasks)} tugas${failed ? `, ${fmtInt(failed)} gagal` : ""}`,
    showAll: (n) => `Tampilkan semua (${fmtInt(n)})`, showFewer: "Tampilkan lebih sedikit",
  },
);

const OUTCOME: Record<RecapOutcome, { tone: string; Icon: LucideIcon }> = {
  ok: { tone: "text-tone-success-fg", Icon: Check },
  retried: { tone: "text-tone-success-fg", Icon: Check },
  failed: { tone: "text-tone-danger-fg", Icon: CircleAlert },
  stopped: { tone: "text-muted-foreground", Icon: Square },
};
/** Rows shown before "Show all"; failed ones are shown besides. */
const RECAP_ROWS = 5;
/** Takes its columns from the list, so they line up over all rows; in a narrow chat its parts stand under each other. */
const ROW = "col-span-full grid min-h-10 min-w-0 grid-cols-subgrid items-center px-3 py-1.5 text-left text-sm max-sm:min-h-11 @max-md/recap:gap-y-0.5";

/** One bot's job in words: "Cody · Add login · done · 2 files". */
export const recapWords = (r: RecapItem): string => [r.nick, r.task, SAY()[r.outcome], r.files ? SAY().files(r.files) : ""].filter(Boolean).join(" · ");

/** The rows to draw: each helper's tasks together, helpers in order of first appearance; folded, the first ones and every failed one. */
export function recapRows(items: readonly RecapItem[], all: boolean): RecapItem[] {
  const grouped = [...Map.groupBy(items, (r) => r.role).values()].flat();
  return all ? grouped : grouped.filter((r, i) => i < RECAP_ROWS || r.outcome === "failed");
}

interface Props { items: readonly RecapItem[]; hidePaths?: boolean; onOpen?: (taskId: string) => void }

/** The team recap at the end of a reply: who, what task, for which request and how it ended; each row opens that worker when `onOpen` is given. */
export function TeamRecap(props: Props) {
  const [all, setAll] = useState(false);
  return <RecapList {...props} all={all} onAll={setAll} />;
}

export function RecapList({ items, hidePaths, onOpen, all, onAll }: Props & { all: boolean; onAll: (all: boolean) => void }) {
  const t = SAY();
  const rows = recapRows(items, all);
  const folds = recapRows(items, false).length < items.length;
  // All for one request: its name stands once, over the rows.
  const shared = items.every((r) => r.topic?.id === items[0]?.topic?.id) ? items[0]?.topic : undefined;
  return (
    <section aria-label={t.recap} className="@container/recap w-full min-w-0 overflow-hidden rounded-md bg-foreground/[0.04]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs text-muted-foreground">
        <p className="flex items-center gap-1.5"><Sparkles aria-hidden className="size-3.5 shrink-0 text-tone-info-fg" />{t.recapLine(items.length, items.filter((r) => r.outcome === "failed").length)}</p>
        {shared && <TopicOpen topic={shared} hidePaths={hidePaths} />}
      </div>
      <ul className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-3 gap-y-0.5 @max-md/recap:grid-cols-1">
        {rows.map((r, i) => {
          const first = rows[i - 1]?.role !== r.role;
          const { tone, Icon } = OUTCOME[r.outcome];
          const body = (
            <>
              <span className={cn("flex min-w-0 items-center gap-2", !first && "@max-md/recap:hidden")}>
                {first ? <><Face role={r.role} size={22} /><span className="max-w-32 truncate font-medium">{r.nick}</span></> : !onOpen && <span className="sr-only">{r.nick}</span>}
              </span>
              <span className="line-clamp-2 min-w-0 text-muted-foreground [overflow-wrap:anywhere]" title={r.task}>{r.task}</span>
              <span className="contents text-xs @max-md/recap:flex @max-md/recap:flex-wrap @max-md/recap:gap-x-3">
                <span className="text-right whitespace-nowrap text-muted-foreground tabular-nums @max-md/recap:empty:hidden">{r.files > 0 && t.files(r.files)}</span>
                <span className={cn("flex items-center justify-end gap-1 whitespace-nowrap", tone)} data-outcome={r.outcome}><Icon aria-hidden className="size-3.5 shrink-0" />{t[r.outcome]}</span>
              </span>
            </>
          );
          return (
            <li key={r.taskId} className="col-span-full grid min-w-0 grid-cols-subgrid">
              {onOpen ? <button type="button" aria-label={t.open(recapWords(r), r.nick)} onClick={() => onOpen(r.taskId)} className={cn(ROW, "motion-safe:transition-colors", CHIP_CLICKABLE)}>{body}</button> : <span className={ROW}>{body}</span>}
              {/* Beside the row's own button, not in it: its click opens the request. */}
              {r.topic && !shared && <span data-topic={r.topic.id} className="col-start-2 flex min-w-0 pb-1.5 text-xs text-muted-foreground select-none @max-md/recap:col-start-1 @max-md/recap:px-3"><TopicOpen topic={r.topic} hidePaths={hidePaths} /></span>}
            </li>
          );
        })}
      </ul>
      {folds && (
        <button type="button" aria-expanded={all} onClick={() => onAll(!all)} className={cn("w-full cursor-pointer px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-11 motion-safe:transition-colors", FOCUS)}>
          {all ? t.showFewer : t.showAll(items.length)}
        </button>
      )}
    </section>
  );
}
