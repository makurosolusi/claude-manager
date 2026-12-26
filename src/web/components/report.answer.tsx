// The owner's answer to one result, under its block in a report: the row's own buttons, and what came of a click with its Undo.
import { useRef, useState } from "react";
import type { RequestRow } from "../../tasks/requests.types.ts";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { RequestActions, type Notice } from "@/components/requests.actions.tsx";
import { WhyForm } from "@/components/requests.why.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { useNow } from "@/lib/now.ts";
import { sameRead, type RequestStates } from "@/lib/request.state.ts";
import { readDetail, useRequestsState } from "@/lib/requests.store.ts";
import { mainAction } from "@/lib/requests.smart.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";

interface Props {
  id: number;
  name: string;
  row: RequestRow;
  states: RequestStates & { project: string };
  /** The classes of the foot's band; drawn here, so there is none when there is nothing to show. */
  frame: string;
}

export function ReportAnswer({ id, name, row, frame, states: { project, unreadSince, said, say } }: Props) {
  const now = useNow();
  const [asking, setAsking] = useState(false);
  const busy = useRequestsState(project).acting.includes(row.key);
  // A click's answer may come after a newer read of the card, or after this block left the screen.
  const latest = useRef(row);
  latest.current = row;
  const entry = said?.get(id);
  // It came back for review after the decision: that line is about the result before.
  const back = !!entry?.row && entry.row.status !== "review" && row.status === "review" && row.updatedAt > entry.row.updatedAt;
  const note = back ? undefined : entry?.notice;

  const tell = (notice: Notice) => {
    const over = latest.current;
    say?.(id, (before) => ({ notice, over, row: before && sameRead(before.over, over) ? before.row : undefined }));
    // The badge follows at once: the card itself is only read again at the next poll.
    void readDetail(id).then(
      ({ row: read }) => { if (read) say?.(id, (s) => (s && s.notice === notice ? { ...s, row: read } : s!)); },
      (err: unknown) => console.warn(`report: reading request ${id} after a decision failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  };
  const undo = (run: () => void) => {
    say?.(id, (s) => ({ ...s!, notice: { ...s!.notice, undo: undefined } }));
    run();
  };

  // A form he opened stays, however the request moves meanwhile.
  const form = asking && !note?.undo;
  const buttons = !form && !note?.undo && mainAction(row, now) === "accept";
  if (!note && !form && !buttons) return null;

  return (
    <div className={frame}>
      <fieldset disabled={busy || unreadSince !== undefined} data-keep tabIndex={-1} className="flex min-w-0 flex-col gap-2 outline-hidden">
        {note && (
          <div role={note.tone === "danger" ? "alert" : "status"} className={cn("flex min-w-0 flex-wrap items-center justify-end gap-2 text-sm", note.tone === "danger" && "text-tone-danger-fg", TAP_ROW)}>
            <span className="min-w-0 break-words">{note.text}</span>
            {note.undo && <Button type="button" size="xs" variant="outline" className={TAP} onClick={() => undo(note.undo!)}>{REQUEST_WORDS().undo}</Button>}
          </div>
        )}
        {form && (
          <div onKeyDown={(e) => { if (e.key !== "Escape") return; e.preventDefault(); e.stopPropagation(); setAsking(false); }}>
            <WhyForm project={project} row={row} tell={tell} focus onDone={() => setAsking(false)} onBack={() => setAsking(false)} />
          </div>
        )}
        {buttons && (
          <div className="min-w-0 [&>div]:justify-end">
            <RequestActions name={name} project={project} row={row} now={now} tell={tell} onReopen={() => setAsking(true)} />
          </div>
        )}
      </fieldset>
    </div>
  );
}
