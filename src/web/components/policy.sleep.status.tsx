import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { clockOf, SLEEP_REPORT_HREF, timeLeft } from "@/lib/policy.status.ts";
import { SLEEP_NO_END } from "../../policy/policy.sleep.constants.ts";
import type { SleepView } from "../../server/policy.types.ts";

const projectName = (dir: string) => dir.split("/").filter(Boolean).pop() ?? dir;
const saved = (s: SleepView) => `${plural(s.counts.queued, "thing")} saved for you`;
/** "3 manager decisions while you slept". */
export const managerDecisionsLine = (s: SleepView) => `${plural(s.counts.managerDecisions, "manager decision")} while you slept`;
const BTN = "max-sm:min-h-11 max-sm:w-full";
const LINK = buttonVariants({ variant: "outline", className: BTN });

/** "Sleeping until 07:00 · 3 things saved for you" (or "Sleep ended at 07:00 · …" once past `until`). */
export const asleepLine = (s: SleepView): string =>
  s.state === "expired" ? `Sleep ended at ${clockOf(s.until)} · ${saved(s)}` : `Sleeping until ${clockOf(s.until)} · ${saved(s)}`;

/** Asleep or expired: the status line with Wake now (primary) and View report; read-only shows the status only. */
export function SleepActive({ s, writable, busy, onWake }: { s: SleepView; writable: boolean; busy: boolean; onWake: () => void }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1 text-sm">
        <p role="status" className="font-medium">{asleepLine(s)}</p>
        <p className="mt-1 break-words text-muted-foreground">
          {s.state === "expired" ? "Agents still can't ask you until you wake." : s.until === SLEEP_NO_END ? "Until you wake it" : `${timeLeft(s.until)} left`} · project{" "}
          <span title={s.projectDir} className="font-mono text-xs">{projectName(s.projectDir)}</span>
        </p>
      </div>
      <a href={SLEEP_REPORT_HREF} className={LINK}>View report</a>
      {writable && <Button disabled={busy} onClick={onWake} className={BTN}>{busy ? "Waking…" : "Wake now"}</Button>}
    </div>
  );
}

/** A sleep that ended in the last 24 h whose report this viewer hasn't marked read. */
export function SleepEnded({ s, onRead }: { s: SleepView; onRead: () => void }) {
  return (
    <div className="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-center">
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">While you slept ({clockOf(s.since)}–{clockOf(s.endedAt ?? s.until)}): {saved(s)}</span>
        <span className="mt-1 block break-words text-muted-foreground">{managerDecisionsLine(s)} · {plural(s.sessions.length, "session")} wrote a report</span>
      </p>
      <a href={SLEEP_REPORT_HREF} className={LINK}>View report</a>
      <Button variant="ghost" onClick={onRead} className={BTN}>Mark as read</Button>
    </div>
  );
}
