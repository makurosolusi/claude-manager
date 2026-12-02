import { Bot, CircleAlert, CircleCheck, CirclePause, CircleSlash, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtUsd } from "@/lib/format.ts";
import type { Reason } from "@/lib/managers.reason.ts";
import type { RowStatus, StatusKey } from "@/lib/managers.status.ts";

const ICON: Record<StatusKey, LucideIcon> = {
  starting: LoaderCircle, working: LoaderCircle, needs_you: CircleAlert, idle: CircleCheck, stuck: TriangleAlert, sleeping: CirclePause,
  stopped: CircleSlash, paused: CirclePause, crashed: TriangleAlert, "crash-loop": TriangleAlert, ended: CircleSlash, "folder-missing": TriangleAlert,
};

/** Status as a tone badge: icon + text, colour is never the only cue. */
export const StatusBadge = ({ s }: { s: RowStatus }) => <ToneBadge tone={s.tone} icon={ICON[s.key] ?? Bot}>{s.label}</ToneBadge>;

const REASON_TONE = { danger: TONE_CLASSES.danger.text, warning: TONE_CLASSES.warning.text, muted: "text-muted-foreground" } as const;

/** The reason under a status; a health warning brings its own button ("Transcript missing · Restore"). */
export function ReasonLine({ r, canWrite, busy, onAction }: { r: Reason | null; canWrite: boolean; busy: boolean; onAction: (a: NonNullable<Reason["action"]>) => void }) {
  if (!r) return null;
  const text = <span className={cn("text-xs", REASON_TONE[r.tone])}>{r.text}</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5">
      {r.tip ? <Tooltip content={r.tip} focusable>{text}</Tooltip> : text}
      {r.action && canWrite && (
        <>
          <span aria-hidden className="text-xs text-muted-foreground">·</span>
          <Button type="button" variant="link" size="xs" disabled={busy} onClick={() => onAction(r.action!)} className="h-auto p-0 max-sm:min-h-11">{r.action.label}</Button>
        </>
      )}
    </span>
  );
}

/** A manager's spend from the database, the same number on every page ("est. $0.42 today"); "—" until known. */
export const costText = (todayUsd: number | undefined): string => (todayUsd === undefined ? "—" : `est. ${fmtUsd(todayUsd)} today`);
