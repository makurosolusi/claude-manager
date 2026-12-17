import type { LedgerResult } from "../../browser/browser.ledger.ts";
import type { HistorySession } from "../../browser/browser.history.ts";
import { Badge } from "@/components/ui/badge.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { fmtDuration, fmtTime, plural } from "@/lib/format.ts";

/** A listed session: the saved summary plus whether it is open now. */
export type Listed = HistorySession & { live: boolean };

const RESULT_TEXT: Record<LedgerResult, string> = { ok: "ok", error: "error", denied: "refused" };
const RESULT_VARIANT: Record<LedgerResult, "secondary" | "destructive" | "outline"> = { ok: "secondary", error: "destructive", denied: "outline" };

/** "5 actions, 2 pictures". */
export const counts = (s: Pick<HistorySession, "actions" | "thumbs">) => `${plural(s.actions, "action")}, ${plural(s.thumbs, "picture")}`;

/** What went wrong in a session, in a few words: "2 failed requests", "1 page error", "loop stopped 3×"; empty when nothing did. */
export const problems = (s: Pick<HistorySession, "net" | "pageErr" | "loops">): string[] =>
  [s.net > 0 && plural(s.net, "failed request"), s.pageErr > 0 && plural(s.pageErr, "page error"), s.loops > 0 && `loop stopped ${s.loops}×`].filter((v): v is string => !!v);

/** The date-time of a session's last action in the dashboard's one date format. */
export const whenText = (ts: number): string => fmtTime(new Date(ts).toISOString());

/** The list of sessions, one button each: who, how it ended, the last page, when, what it cost and what went wrong; the open one is marked. */
export function HistoryList({ sessions, openId, onOpen }: { sessions: readonly Listed[]; openId: string | null; onOpen: (id: string) => void }) {
  return (
    <ul aria-label="Browser sessions" className="flex flex-col divide-y rounded-lg border">
      {sessions.map((s) => {
        const bad = problems(s);
        return (
          <li key={s.id}>
            <button type="button" aria-pressed={openId === s.id} onClick={() => onOpen(s.id)} className="flex w-full min-w-0 flex-col gap-1 px-3 py-2 text-left hover:bg-accent aria-pressed:bg-accent focus-ring-inset max-sm:min-h-11">
              <span className="flex items-center gap-2 text-sm font-medium">
                <span className="truncate">{s.agent}</span>
                <span className="text-xs font-normal text-muted-foreground">{s.profile}</span>
                <span className="flex-1" />
                {s.live && <Badge variant="outline">open now</Badge>}
                <Badge variant={RESULT_VARIANT[s.result]} aria-label={`Last action: ${RESULT_TEXT[s.result]}`}>{RESULT_TEXT[s.result]}</Badge>
              </span>
              {s.lastTarget && <Truncate className="text-xs text-muted-foreground">{s.lastTarget}</Truncate>}
              <span className="text-xs text-muted-foreground">{whenText(s.lastTs)} · {fmtDuration(s.durationMs)} · {counts(s)}</span>
              {bad.length > 0 && <span className="text-xs font-medium text-tone-danger-fg">{bad.join(" · ")}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
