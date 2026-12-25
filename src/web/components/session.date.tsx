import { RelativeTime } from "@/components/relative.time.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtTime } from "@/lib/format.ts";
import { fmtSpan } from "@/lib/sessions.day.ts";
import { sessionStatus } from "@/lib/status.level.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ live: "live" }, { live: "aktif" });

const Dash = () =><span className="text-fg-subtle">—</span>;

/** Absolute local date-time ("Nov 21, 2:32 PM") with the full ISO time on hover; "—" when null. */
export function AbsoluteTime({ iso, now, className }: { iso: string | null; now: number; className?: string }) {
  if (!iso) return <Dash />;
  return <time dateTime={iso} title={iso} className={className ?? "whitespace-nowrap tabular-nums"}>{fmtTime(iso, now)}</time>;
}

/** Last active: relative age on top, absolute date-time below in small muted text. */
export function LastActiveCell({ iso, now }: { iso: string | null; now: number }) {
  if (!iso) return <Dash />;
  return (
    <span className="flex flex-col items-end leading-tight">
      <RelativeTime iso={iso} />
      <AbsoluteTime iso={iso} now={now} className="text-xs whitespace-nowrap text-muted-foreground tabular-nums" />
    </span>
  );
}

/** Duration first to last activity ("2h 14m"); "live" while the session is live. */
export function DurationCell({ first, last, now }: { first: string | null; last: string | null; now: number }) {
  if (sessionStatus(last, now) === "live") return <span className={cn("font-medium", TONE_CLASSES.success.text)}>{SAY().live}</span>;
  const text = fmtSpan(first, last);
  return text === "—" ? <Dash /> : <span className="whitespace-nowrap tabular-nums">{text}</span>;
}
