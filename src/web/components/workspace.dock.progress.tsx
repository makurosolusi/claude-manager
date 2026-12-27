// The My requests card's progress line: the request worked on now, its steps done and a bar.
import type { Journey } from "../../board/journey.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { ListTodo } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { of: (done: number, total: number) => `${done} of ${total} tasks done`, progress: (title: string) => `Progress of ${title}` },
  { of: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)} tugas selesai`, progress: (title) => `Kemajuan ${title}` },
);

/** The request to show progress of: an unfinished one with steps, one being worked on first. */
export function progressOf(journeys: readonly Journey[] = []): Journey | undefined {
  const open = journeys.filter((j) => j.state !== "done" && !j.held && j.total > 1 && j.done < j.total);
  return open.find((j) => j.state === "working") ?? open[0];
}

/** The card's closed line while a request is shown. */
export const progressText = (name: string, j: Journey): string => `${name} · ${SAY().of(j.done, j.total)}`;

export function Progress({ j, name }: { j: Journey; name: string }) {
  const text = SAY().of(j.done, j.total);
  return (
    // A long name stands on its own line, so the bar and the whole count keep theirs in a narrow column.
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
      <span title={name} className="max-w-full min-w-0 truncate">{name}</span>
      <span className="flex min-w-0 flex-1 basis-52 items-center gap-2">
        <span role="progressbar" aria-label={SAY().progress(name)} aria-valuemin={0} aria-valuemax={j.total} aria-valuenow={j.done} aria-valuetext={text} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-tone-success-fg" style={{ width: `${Math.round((j.done / j.total) * 100)}%` }} />
        </span>
        <span className="shrink-0"><Mark icon={ListTodo} />{text}</span>
      </span>
    </div>
  );
}
