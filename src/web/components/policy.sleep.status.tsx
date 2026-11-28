import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { clockOf, SLEEP_REPORT_HREF, timeLeft } from "@/lib/policy.status.ts";
import type { SleepView } from "../../server/policy.types.ts";

const projectName = (dir: string) => dir.split("/").filter(Boolean).pop() ?? dir;
const countsLine = ({ counts: c }: SleepView) => `${plural(c.decisions, "decision")} · ${plural(c.escalations, "escalation")} · ${c.queued} queued`;
const LINK = buttonVariants({ variant: "outline", className: "max-sm:min-h-11 max-sm:w-full" });

/** Asleep or expired card: until, time left, project and counts, with Wake up / Finish wake-up (state only when read-only). */
export function SleepActive({ s, writable, busy, onWake }: { s: SleepView; writable: boolean; busy: boolean; onWake: () => void }) {
  const expired = s.state === "expired";
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">
          {expired ? `Sleep ended at ${clockOf(s.until)}; prompts are still denied` : `Asleep until ${clockOf(s.until)} (${timeLeft(s.until)} left)`}
        </p>
        <p className="mt-1 break-words text-muted-foreground">
          project <span title={s.projectDir} className="font-mono text-xs">{projectName(s.projectDir)}</span> · {countsLine(s)}
        </p>
      </div>
      <a href={SLEEP_REPORT_HREF} className={LINK}>View report</a>
      {writable && <Button disabled={busy} onClick={onWake} className="max-sm:min-h-11 max-sm:w-full">{expired ? "Finish wake-up" : "Wake up"}</Button>}
    </div>
  );
}

/** Summary of a sleep that ended in the last 24 h. */
export function SleepEnded({ s }: { s: SleepView }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">While you slept ({clockOf(s.since)}–{clockOf(s.endedAt ?? s.until)})</span>
        <span className="mt-1 block break-words text-muted-foreground">{countsLine(s)} · {plural(s.sessions.length, "session")}</span>
      </p>
      <a href={SLEEP_REPORT_HREF} className={LINK}>Open report</a>
    </div>
  );
}
