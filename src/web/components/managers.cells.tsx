import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtUsd } from "@/lib/format.ts";
import type { Reason } from "@/lib/managers.reason.ts";
import { words } from "../../lang/lang.ts";

const REASON_TONE = { danger: TONE_CLASSES.danger.text, warning: TONE_CLASSES.warning.text, muted: "text-muted-foreground" } as const;

/** The reason under a status; a health warning brings its own button ("Transcript missing · Restore"). */
export function ReasonLine({ r, canWrite, busy, onAction, clamp }: { r: Reason | null; canWrite: boolean; busy: boolean; onAction: (a: NonNullable<Reason["action"]>) => void; /** At most 3 lines, all of it in `title`. */ clamp?: boolean }) {
  if (!r) return null;
  const text = <span title={clamp ? r.text : undefined} className={cn("text-xs [overflow-wrap:anywhere]", REASON_TONE[r.tone], clamp && "line-clamp-3")}>{r.text}</span>;
  return (
    <span className="flex min-w-0 flex-col items-start">
      {r.tip ? <Tooltip content={r.tip} focusable>{text}</Tooltip> : text}
      {r.action && canWrite && (
        <Button type="button" variant="link" size="xs" disabled={busy} onClick={() => onAction(r.action!)} className="h-auto p-0 text-left whitespace-normal max-sm:min-h-11">{r.action.label}</Button>
      )}
    </span>
  );
}

const SAY = words({ today: (usd: string) => `est. ${usd} today` }, { today: (usd) => `perkiraan ${usd} hari ini` });

/** A manager's spend from the database, the same number on every page ("est. $0.42 today"); "—" until known. */
export const costText = (todayUsd: number | undefined): string => (todayUsd === undefined ? "—" : SAY().today(fmtUsd(todayUsd)));
